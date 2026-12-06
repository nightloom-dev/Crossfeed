//! A klend obligation, read in place: its owner, market and positions, and its health as klend
//! values it at a refresh.
//!
//! klend keeps an obligation's values as `_sf` fields: dollars as U68F60 fixed point (the raw
//! `u128` divided by 2^60). [`Obligation::health`] turns them into micro-dollars, rounding each
//! the way that makes the obligation look no healthier than it is: collateral and both limits
//! down, debt up. It does so only for values from a refresh in the current slot, as klend does
//! (`docs/research/kamino-jupiter.md`, sections 3 and 6).

use ballast_math::{LendingHealth, Rounding, Usd};
use bytemuck::{Pod, Zeroable};
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;

use super::{KaminoError, LastUpdate, NO_KEY, PriceChecks};
use crate::error::BallastError;

/// The discriminator klend writes at the start of an obligation:
/// `sha256("account:Obligation")[..8]`.
pub const OBLIGATION_DISCRIMINATOR: [u8; 8] = [0xa8, 0xce, 0x8d, 0x6a, 0x58, 0x4c, 0xac, 0xa7];

/// The size of an obligation account: the discriminator and klend's `Obligation`.
pub const OBLIGATION_LEN: usize = 8 + 3336;

/// Deposits an obligation holds at most.
const DEPOSITS: usize = 8;
/// Borrows an obligation holds at most.
const BORROWS: usize = 5;

/// `_sf` values are dollars times 2^60.
const SF_BITS: u32 = 60;
/// The fraction bits of an `_sf` value.
const SF_FRACTION: u128 = (1 << SF_BITS) - 1;
/// Micro-dollars in a dollar.
const MICROS: u128 = 1_000_000;

/// klend's `ObligationCollateral`, in place.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable)]
#[repr(C)]
struct CollateralLayout {
    deposit_reserve: Pubkey,
    deposited_amount: [u8; 8],
    market_value_sf: [u8; 16],
    rest: [u8; 80],
}

/// klend's `ObligationLiquidity`, in place.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable)]
#[repr(C)]
struct LiquidityLayout {
    borrow_reserve: Pubkey,
    cumulative_borrow_rate_bsf: [u8; 48],
    last_borrowed_at_timestamp: [u8; 8],
    borrowed_amount_sf: [u8; 16],
    market_value_sf: [u8; 16],
    borrow_factor_adjusted_market_value_sf: [u8; 16],
    rest: [u8; 64],
}

/// The part of an obligation account the adapter reads.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable)]
#[repr(C)]
struct Layout {
    discriminator: [u8; 8],
    tag: [u8; 8],
    last_update: LastUpdate,
    lending_market: Pubkey,
    owner: Pubkey,
    deposits: [CollateralLayout; DEPOSITS],
    lowest_reserve_deposit_liquidation_ltv: [u8; 8],
    deposited_value_sf: [u8; 16],
    borrows: [LiquidityLayout; BORROWS],
    borrow_factor_adjusted_debt_value_sf: [u8; 16],
    borrowed_assets_market_value_sf: [u8; 16],
    allowed_borrow_value_sf: [u8; 16],
    unhealthy_borrow_value_sf: [u8; 16],
    padding_deprecated_asset_tiers: [u8; 13],
    elevation_group: u8,
    num_of_obsolete_deposit_reserves: u8,
    has_debt: u8,
    referrer: Pubkey,
    borrowing_disabled: u8,
    /// `autodeleverage_target_ltv_pct` and `lowest_reserve_deposit_max_ltv_pct`.
    ltv_pcts: [u8; 2],
    num_of_obsolete_borrow_reserves: u8,
    /// `ownership_transfer_state`, `reserved` and `highest_borrow_factor_pct`.
    transfer_and_borrow_factor: [u8; 12],
    autodeleverage_margin_call_started_timestamp: [u8; 8],
}

/// The obligation's deposit in one reserve.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Deposit {
    /// The reserve.
    pub reserve: Pubkey,
    /// The reserve's collateral tokens deposited.
    pub collateral_amount: u64,
    /// Their value at the last refresh, in dollars times 2^60.
    pub market_value_sf: u128,
}

/// The obligation's debt to one reserve.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Borrow {
    /// The reserve.
    pub reserve: Pubkey,
    /// The debt, interest included as of the last refresh, in the reserve's token times 2^60.
    pub borrowed_amount_sf: u128,
    /// Its value at the last refresh, in dollars times 2^60.
    pub market_value_sf: u128,
}

/// The positions of a Ballast obligation: at most one deposit and one borrow.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Positions {
    /// The deposit, if any.
    pub deposit: Option<Deposit>,
    /// The borrow, if any.
    pub borrow: Option<Borrow>,
}

/// The obligation's values at its last refresh, in dollars times 2^60, as klend keeps them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Values {
    /// What the deposits are worth (`deposited_value_sf`).
    pub deposited_value_sf: u128,
    /// What the debt is worth, each borrow weighted by its reserve's borrow factor
    /// (`borrow_factor_adjusted_debt_value_sf`): the value klend holds against both limits.
    pub borrow_factor_adjusted_debt_value_sf: u128,
    /// The debt value up to which the obligation may borrow: each deposit's value times its
    /// loan-to-value ratio, within the market's cap (`allowed_borrow_value_sf`).
    pub allowed_borrow_value_sf: u128,
    /// The debt value from which anyone may liquidate the obligation: each deposit's value
    /// times its liquidation threshold (`unhealthy_borrow_value_sf`).
    pub unhealthy_borrow_value_sf: u128,
}

/// A klend obligation, read in place.
#[derive(Clone, Copy, Debug)]
pub struct Obligation<'a> {
    layout: &'a Layout,
}

impl<'a> Obligation<'a> {
    /// Reads `data`, an obligation account's data.
    ///
    /// The data may be longer than [`OBLIGATION_LEN`]: klend's own loader accepts that too.
    ///
    /// # Errors
    /// [`KaminoError::WrongKlendAccountType`] if `data` is shorter than an obligation or does
    /// not start with the obligation discriminator. The caller checks that klend owns the
    /// account.
    pub fn new(data: &'a [u8]) -> Result<Self, KaminoError> {
        if data.len() < OBLIGATION_LEN {
            return Err(KaminoError::WrongKlendAccountType);
        }
        let layout: &Layout = data
            .get(..size_of::<Layout>())
            .and_then(|prefix| bytemuck::try_from_bytes(prefix).ok())
            .ok_or(KaminoError::WrongKlendAccountType)?;
        if layout.discriminator != OBLIGATION_DISCRIMINATOR {
            return Err(KaminoError::WrongKlendAccountType);
        }
        Ok(Self { layout })
    }

    /// The obligation's owner, who signs its operations.
    #[must_use]
    pub const fn owner(&self) -> &'a Pubkey {
        &self.layout.owner
    }

    /// The market the obligation is in.
    #[must_use]
    pub const fn lending_market(&self) -> &'a Pubkey {
        &self.layout.lending_market
    }

    /// When the obligation was last refreshed.
    #[must_use]
    pub const fn last_update(&self) -> &'a LastUpdate {
        &self.layout.last_update
    }

    /// The obligation's deposit and borrow. klend keeps a position in the first free entry and
    /// zeroes the entry when the position is closed, so the entries are searched, not indexed.
    ///
    /// # Errors
    /// [`KaminoError::UnexpectedPosition`] if the obligation holds more than one deposit or
    /// more than one borrow: a Ballast obligation never does.
    pub fn positions(&self) -> Result<Positions, KaminoError> {
        let deposits = self
            .layout
            .deposits
            .iter()
            .filter(|deposit| deposit.deposit_reserve != NO_KEY)
            .map(|deposit| Deposit {
                reserve: deposit.deposit_reserve,
                collateral_amount: u64::from_le_bytes(deposit.deposited_amount),
                market_value_sf: u128::from_le_bytes(deposit.market_value_sf),
            });
        let borrows = self
            .layout
            .borrows
            .iter()
            .filter(|borrow| borrow.borrow_reserve != NO_KEY)
            .map(|borrow| Borrow {
                reserve: borrow.borrow_reserve,
                borrowed_amount_sf: u128::from_le_bytes(borrow.borrowed_amount_sf),
                market_value_sf: u128::from_le_bytes(borrow.market_value_sf),
            });
        Ok(Positions {
            deposit: at_most_one(deposits)?,
            borrow: at_most_one(borrows)?,
        })
    }

    /// The obligation's values at its last refresh, whatever its freshness.
    #[must_use]
    pub const fn values(&self) -> Values {
        Values {
            deposited_value_sf: u128::from_le_bytes(self.layout.deposited_value_sf),
            borrow_factor_adjusted_debt_value_sf: u128::from_le_bytes(
                self.layout.borrow_factor_adjusted_debt_value_sf,
            ),
            allowed_borrow_value_sf: u128::from_le_bytes(self.layout.allowed_borrow_value_sf),
            unhealthy_borrow_value_sf: u128::from_le_bytes(self.layout.unhealthy_borrow_value_sf),
        }
    }

    /// The obligation's health in micro-dollars, if klend refreshed it in `slot` and its prices
    /// passed every check of `required`.
    ///
    /// Which checks to require is the caller's: [`PriceChecks::ALL`] before anything that adds
    /// risk, as klend requires to borrow; [`PriceChecks::LIQUIDATION`] to act against a
    /// liquidation, since those are the prices klend liquidates on, and a crash that fails the
    /// TWAP or sanity checks must not stop the account from repaying.
    ///
    /// # Errors
    /// - see [`LastUpdate::check_fresh`];
    /// - [`BallastError::MathOverflow`] if a value exceeds what [`Usd`] holds (about nine
    ///   trillion dollars).
    pub fn health(&self, slot: u64, required: PriceChecks) -> Result<LendingHealth, ProgramError> {
        self.last_update().check_fresh(slot, required)?;
        Ok(lending_health(&self.values())?)
    }

    /// Whether the obligation is in an elevation group: klend then weighs its debt with a
    /// borrow factor of one (`elevation_group`, zero for none).
    #[must_use]
    pub const fn in_elevation_group(&self) -> bool {
        self.layout.elevation_group != 0
    }

    /// Whether klend lends to the obligation, its limits aside: borrowing is not disabled for
    /// it outside an elevation group (`BorrowingDisabledOutsideElevationGroup`), it is not
    /// marked for deleveraging (`ObligationCurrentlyMarkedForDeleveraging`), and none of its
    /// reserves is obsolete (`ObligationInObsoleteReserve`).
    #[must_use]
    pub fn may_borrow(&self) -> bool {
        let layout = self.layout;
        let disabled = !self.in_elevation_group() && layout.borrowing_disabled != 0;
        let deleveraging = layout.autodeleverage_margin_call_started_timestamp != [0; 8];
        let obsolete = layout.num_of_obsolete_deposit_reserves != 0
            || layout.num_of_obsolete_borrow_reserves != 0;
        !disabled && !deleveraging && !obsolete
    }
}

/// The only item of `items`, if any.
fn at_most_one<T>(mut items: impl Iterator<Item = T>) -> Result<Option<T>, KaminoError> {
    let first = items.next();
    if items.next().is_some() {
        return Err(KaminoError::UnexpectedPosition);
    }
    Ok(first)
}

/// `values` in micro-dollars, each rounded against the account: collateral, the borrow limit
/// and the liquidation limit down, the debt up.
///
/// # Errors
/// [`BallastError::MathOverflow`] if a value exceeds what [`Usd`] holds.
pub fn lending_health(values: &Values) -> Result<LendingHealth, BallastError> {
    Ok(LendingHealth::new(
        usd(values.deposited_value_sf, Rounding::Down)?,
        usd(values.borrow_factor_adjusted_debt_value_sf, Rounding::Up)?,
        usd(values.allowed_borrow_value_sf, Rounding::Down)?,
        usd(values.unhealthy_borrow_value_sf, Rounding::Down)?,
    )?)
}

/// `sf`, dollars times 2^60, in micro-dollars rounded as asked.
///
/// The whole dollars and the fraction are scaled apart, so no product exceeds 2^88 and only the
/// result can be out of range.
///
/// # Errors
/// [`BallastError::MathOverflow`] if the result exceeds what [`Usd`] holds.
pub fn usd(sf: u128, rounding: Rounding) -> Result<Usd, BallastError> {
    let overflow = || BallastError::MathOverflow;
    // `checked_shr` fails only for a shift of 128 bits or more, `checked_mul` only above
    // 2^128: neither happens here, but the program keeps no unchecked arithmetic.
    let whole = sf
        .checked_shr(SF_BITS)
        .and_then(|dollars| dollars.checked_mul(MICROS))
        .ok_or_else(overflow)?;
    let scaled_fraction = (sf & SF_FRACTION)
        .checked_mul(MICROS)
        .ok_or_else(overflow)?;
    let fraction = scaled_fraction.checked_shr(SF_BITS).ok_or_else(overflow)?;
    let remainder = scaled_fraction & SF_FRACTION;
    let round_up = u128::from(matches!(rounding, Rounding::Up) && remainder != 0);
    let micros = whole
        .checked_add(fraction)
        .and_then(|micros| micros.checked_add(round_up))
        .ok_or_else(overflow)?;
    Ok(Usd::from_micros(
        i64::try_from(micros).map_err(|_| overflow())?,
    ))
}

#[cfg(test)]
#[allow(
    clippy::arithmetic_side_effects,
    reason = "dollar amounts below 2^100 times 10^6 and fixed offsets: none overflows a u128"
)]
pub(super) mod tests {
    use core::mem::offset_of;

    use klend_interface::state::{
        Obligation as Klend, ObligationCollateral, ObligationLiquidity, PodU128, SplDiscriminate,
    };
    use proptest::prelude::*;

    use super::*;
    use crate::venues::kamino::last_update::tests::last_update;

    const fn klend(offset: usize) -> usize {
        8 + offset
    }

    #[test]
    fn offsets_are_klends() {
        let pairs = [
            (offset_of!(Layout, tag), klend(offset_of!(Klend, tag))),
            (
                offset_of!(Layout, last_update),
                klend(offset_of!(Klend, last_update)),
            ),
            (
                offset_of!(Layout, lending_market),
                klend(offset_of!(Klend, lending_market)),
            ),
            (offset_of!(Layout, owner), klend(offset_of!(Klend, owner))),
            (
                offset_of!(Layout, deposits),
                klend(offset_of!(Klend, deposits)),
            ),
            (
                offset_of!(Layout, deposited_value_sf),
                klend(offset_of!(Klend, deposited_value_sf)),
            ),
            (
                offset_of!(Layout, borrows),
                klend(offset_of!(Klend, borrows)),
            ),
            (
                offset_of!(Layout, borrow_factor_adjusted_debt_value_sf),
                klend(offset_of!(Klend, borrow_factor_adjusted_debt_value_sf)),
            ),
            (
                offset_of!(Layout, borrowed_assets_market_value_sf),
                klend(offset_of!(Klend, borrowed_assets_market_value_sf)),
            ),
            (
                offset_of!(Layout, allowed_borrow_value_sf),
                klend(offset_of!(Klend, allowed_borrow_value_sf)),
            ),
            (
                offset_of!(Layout, unhealthy_borrow_value_sf),
                klend(offset_of!(Klend, unhealthy_borrow_value_sf)),
            ),
            (
                offset_of!(Layout, elevation_group),
                klend(offset_of!(Klend, elevation_group)),
            ),
            (
                offset_of!(CollateralLayout, deposited_amount),
                offset_of!(ObligationCollateral, deposited_amount),
            ),
            (
                offset_of!(CollateralLayout, market_value_sf),
                offset_of!(ObligationCollateral, market_value_sf),
            ),
            (
                size_of::<CollateralLayout>(),
                size_of::<ObligationCollateral>(),
            ),
            (
                offset_of!(LiquidityLayout, borrowed_amount_sf),
                offset_of!(ObligationLiquidity, borrowed_amount_sf),
            ),
            (
                offset_of!(LiquidityLayout, market_value_sf),
                offset_of!(ObligationLiquidity, market_value_sf),
            ),
            (
                offset_of!(LiquidityLayout, borrow_factor_adjusted_market_value_sf),
                offset_of!(ObligationLiquidity, borrow_factor_adjusted_market_value_sf),
            ),
            (
                size_of::<LiquidityLayout>(),
                size_of::<ObligationLiquidity>(),
            ),
        ];
        for (ours, theirs) in pairs {
            assert_eq!(ours, theirs);
        }
        // The research note's offsets (section 6), with the discriminator.
        assert_eq!(offset_of!(Layout, last_update), 16);
        assert_eq!(offset_of!(Layout, owner), 64);
        assert_eq!(offset_of!(Layout, deposits), 96);
        assert_eq!(offset_of!(Layout, deposited_value_sf), 1192);
        assert_eq!(offset_of!(Layout, borrows), 1208);
        assert_eq!(offset_of!(Layout, allowed_borrow_value_sf), 2240);
        assert_eq!(offset_of!(Layout, unhealthy_borrow_value_sf), 2256);
        assert_eq!(OBLIGATION_LEN, 8 + size_of::<Klend>());
        assert!(size_of::<Layout>() <= OBLIGATION_LEN);
        assert_eq!(align_of::<Layout>(), 1);
    }

    #[test]
    fn the_discriminator_is_klends() {
        assert_eq!(OBLIGATION_DISCRIMINATOR, Klend::SPL_DISCRIMINATOR_SLICE);
    }

    /// `key` in `klend-interface`'s key type.
    fn their<T: Pod>(key: Pubkey) -> T {
        bytemuck::cast(key)
    }

    /// An obligation account's data: `fill` sets the fields, the rest stays zero.
    pub(in super::super) fn obligation_data(fill: impl FnOnce(&mut Klend)) -> Vec<u8> {
        let mut obligation = Klend::zeroed();
        fill(&mut obligation);
        [
            &OBLIGATION_DISCRIMINATOR[..],
            bytemuck::bytes_of(&obligation),
        ]
        .concat()
    }

    /// One dollar, as `_sf`.
    const DOLLAR: u128 = 1 << 60;

    #[test]
    fn it_reads_klends_fields() {
        let data = obligation_data(|obligation| {
            obligation.last_update.slot = 9;
            obligation.last_update.price_status = 63;
            obligation.lending_market = their([1; 32]);
            obligation.owner = their([2; 32]);
            // klend fills the first free entry; a closed position leaves a zeroed one behind.
            obligation.deposits[3].deposit_reserve = their([3; 32]);
            obligation.deposits[3].deposited_amount = 500;
            obligation.deposits[3].market_value_sf = PodU128::from_primitive(7 * DOLLAR);
            obligation.borrows[1].borrow_reserve = their([4; 32]);
            obligation.borrows[1].borrowed_amount_sf = PodU128::from_primitive(2 * DOLLAR);
            obligation.borrows[1].market_value_sf = PodU128::from_primitive(3 * DOLLAR);
            obligation.deposited_value_sf = PodU128::from_primitive(10 * DOLLAR);
            obligation.borrow_factor_adjusted_debt_value_sf = PodU128::from_primitive(4 * DOLLAR);
            obligation.allowed_borrow_value_sf = PodU128::from_primitive(8 * DOLLAR);
            obligation.unhealthy_borrow_value_sf = PodU128::from_primitive(9 * DOLLAR);
        });
        let obligation = Obligation::new(&data).unwrap();
        assert!(!obligation.in_elevation_group());
        assert_eq!(obligation.owner(), &[2; 32]);
        assert_eq!(obligation.lending_market(), &[1; 32]);
        assert_eq!(obligation.last_update().slot(), 9);
        assert_eq!(
            obligation.positions(),
            Ok(Positions {
                deposit: Some(Deposit {
                    reserve: [3; 32],
                    collateral_amount: 500,
                    market_value_sf: 7 * DOLLAR,
                }),
                borrow: Some(Borrow {
                    reserve: [4; 32],
                    borrowed_amount_sf: 2 * DOLLAR,
                    market_value_sf: 3 * DOLLAR,
                }),
            })
        );
        assert_eq!(
            obligation.values(),
            Values {
                deposited_value_sf: 10 * DOLLAR,
                borrow_factor_adjusted_debt_value_sf: 4 * DOLLAR,
                allowed_borrow_value_sf: 8 * DOLLAR,
                unhealthy_borrow_value_sf: 9 * DOLLAR,
            }
        );
        let health = obligation.health(9, PriceChecks::ALL).unwrap();
        let dollars = |n: i64| Usd::from_micros(n * 1_000_000);
        assert_eq!(
            health,
            LendingHealth::new(dollars(10), dollars(4), dollars(8), dollars(9)).unwrap()
        );
    }

    #[test]
    fn an_elevation_group_is_read() {
        let data = obligation_data(|obligation| obligation.elevation_group = 3);
        assert!(Obligation::new(&data).unwrap().in_elevation_group());
    }

    #[test]
    fn flag_offsets_are_klends() {
        let pairs = [
            (
                offset_of!(Layout, num_of_obsolete_deposit_reserves),
                klend(offset_of!(Klend, num_of_obsolete_deposit_reserves)),
            ),
            (
                offset_of!(Layout, borrowing_disabled),
                klend(offset_of!(Klend, borrowing_disabled)),
            ),
            (
                offset_of!(Layout, num_of_obsolete_borrow_reserves),
                klend(offset_of!(Klend, num_of_obsolete_borrow_reserves)),
            ),
            (
                offset_of!(Layout, autodeleverage_margin_call_started_timestamp),
                klend(offset_of!(
                    Klend,
                    autodeleverage_margin_call_started_timestamp
                )),
            ),
        ];
        for (ours, theirs) in pairs {
            assert_eq!(ours, theirs);
        }
        // The research note's offset (section 6), with the discriminator.
        assert_eq!(offset_of!(Layout, borrowing_disabled), 2320);
    }

    #[test]
    fn klends_flags_stop_its_lending() {
        let may_borrow = |fill: fn(&mut Klend)| {
            Obligation::new(&obligation_data(fill))
                .unwrap()
                .may_borrow()
        };
        assert!(may_borrow(|_| {}));
        assert!(!may_borrow(|obligation| obligation.borrowing_disabled = 1));
        // klend disables borrowing only outside elevation groups.
        assert!(may_borrow(|obligation| {
            obligation.borrowing_disabled = 1;
            obligation.elevation_group = 2;
        }));
        assert!(!may_borrow(|obligation| {
            obligation.autodeleverage_margin_call_started_timestamp = 1;
        }));
        assert!(!may_borrow(|obligation| {
            obligation.num_of_obsolete_deposit_reserves = 1;
        }));
        assert!(!may_borrow(|obligation| {
            obligation.num_of_obsolete_borrow_reserves = 1;
        }));
    }

    #[test]
    fn klend_interface_reads_the_same_bytes() {
        let data = obligation_data(|obligation| {
            obligation.owner = their([2; 32]);
            obligation.unhealthy_borrow_value_sf = PodU128::from_primitive(9 * DOLLAR + 5);
        });
        let theirs: &Klend = klend_interface::from_account_data(&data).unwrap();
        let ours = Obligation::new(&data).unwrap();
        assert_eq!(ours.owner(), &theirs.owner.to_bytes());
        assert_eq!(
            ours.values().unhealthy_borrow_value_sf,
            theirs.unhealthy_borrow_value()
        );
    }

    #[test]
    fn an_empty_obligation_has_no_positions() {
        let data = obligation_data(|_| {});
        assert_eq!(
            Obligation::new(&data).unwrap().positions(),
            Ok(Positions {
                deposit: None,
                borrow: None
            })
        );
    }

    #[test]
    fn a_second_deposit_or_borrow_is_refused() {
        let two_deposits = obligation_data(|obligation| {
            obligation.deposits[0].deposit_reserve = their([3; 32]);
            obligation.deposits[7].deposit_reserve = their([5; 32]);
        });
        assert_eq!(
            Obligation::new(&two_deposits).unwrap().positions(),
            Err(KaminoError::UnexpectedPosition)
        );
        let two_borrows = obligation_data(|obligation| {
            obligation.borrows[0].borrow_reserve = their([4; 32]);
            obligation.borrows[4].borrow_reserve = their([6; 32]);
        });
        assert_eq!(
            Obligation::new(&two_borrows).unwrap().positions(),
            Err(KaminoError::UnexpectedPosition)
        );
    }

    #[test]
    fn short_data_or_another_discriminator_is_refused() {
        let data = obligation_data(|_| {});
        assert_eq!(
            Obligation::new(&data[..OBLIGATION_LEN - 1]).unwrap_err(),
            KaminoError::WrongKlendAccountType
        );
        let reserve = crate::venues::kamino::reserve::tests::reserve_data(|_| {});
        assert_eq!(
            Obligation::new(&reserve).unwrap_err(),
            KaminoError::WrongKlendAccountType
        );
    }

    #[test]
    fn health_needs_a_fresh_refresh() {
        let data = obligation_data(|obligation| {
            obligation.last_update =
                bytemuck::cast(last_update(9, false, PriceChecks::LIQUIDATION));
        });
        let obligation = Obligation::new(&data).unwrap();
        assert!(obligation.health(9, PriceChecks::LIQUIDATION).is_ok());
        assert_eq!(
            obligation.health(10, PriceChecks::LIQUIDATION),
            Err(KaminoError::ObligationStale.into())
        );
        assert_eq!(
            obligation.health(9, PriceChecks::ALL),
            Err(KaminoError::PriceChecksMissing.into())
        );
        let stale = obligation_data(|obligation| {
            obligation.last_update = bytemuck::cast(last_update(9, true, PriceChecks::ALL));
        });
        assert_eq!(
            Obligation::new(&stale)
                .unwrap()
                .health(9, PriceChecks::NONE),
            Err(KaminoError::ObligationStale.into())
        );
    }

    #[test]
    fn values_round_against_the_account() {
        // A third of a micro-dollar above 1.5 dollars.
        let sf = 3 * DOLLAR / 2 + DOLLAR / 3_000_000;
        assert_eq!(usd(sf, Rounding::Down), Ok(Usd::from_micros(1_500_000)));
        assert_eq!(usd(sf, Rounding::Up), Ok(Usd::from_micros(1_500_001)));
        // Exact values do not move.
        assert_eq!(usd(DOLLAR, Rounding::Up), Ok(Usd::from_micros(1_000_000)));
        assert_eq!(usd(0, Rounding::Up), Ok(Usd::ZERO));
        let health = lending_health(&Values {
            deposited_value_sf: sf,
            borrow_factor_adjusted_debt_value_sf: sf,
            allowed_borrow_value_sf: sf,
            unhealthy_borrow_value_sf: sf,
        })
        .unwrap();
        assert_eq!(health.collateral(), Usd::from_micros(1_500_000));
        assert_eq!(health.debt(), Usd::from_micros(1_500_001));
        assert_eq!(health.allowed_debt(), Usd::from_micros(1_500_000));
        assert_eq!(health.liquidation_debt(), Usd::from_micros(1_500_000));
    }

    #[test]
    fn values_beyond_usd_are_refused() {
        let max_micros = u128::try_from(i64::MAX).unwrap();
        // The largest value that fits, and the smallest that does not.
        let fits = max_micros * DOLLAR / MICROS;
        assert!(usd(fits, Rounding::Down).is_ok());
        let beyond = (max_micros + 1) * DOLLAR / MICROS + 1;
        assert_eq!(usd(beyond, Rounding::Down), Err(BallastError::MathOverflow));
        assert_eq!(
            usd(u128::MAX, Rounding::Up),
            Err(BallastError::MathOverflow)
        );
    }

    proptest! {
        #[test]
        fn rounding_brackets_the_exact_value(sf in 0u128..(1 << 100)) {
            // Below 2^100, `sf * 10^6` fits in a u128, so the exact micro-dollars are
            // `sf * 10^6 / 2^60`.
            let exact_scaled = sf * MICROS;
            let down = u128::try_from(usd(sf, Rounding::Down).unwrap().micros()).unwrap();
            let up = u128::try_from(usd(sf, Rounding::Up).unwrap().micros()).unwrap();
            prop_assert!(down * DOLLAR <= exact_scaled);
            prop_assert!(exact_scaled < (down + 1) * DOLLAR);
            prop_assert!(up * DOLLAR >= exact_scaled);
            prop_assert!(up - down <= 1);
            prop_assert_eq!(up == down, exact_scaled.is_multiple_of(DOLLAR));
        }

        #[test]
        fn rounding_is_monotonic(a in 0u128..(1 << 100), b in 0u128..(1 << 100)) {
            let (low, high) = (a.min(b), a.max(b));
            for rounding in [Rounding::Down, Rounding::Up] {
                prop_assert!(usd(low, rounding).unwrap() <= usd(high, rounding).unwrap());
            }
        }

        #[test]
        fn health_is_never_better_than_exact(
            collateral in 0u128..(1 << 100),
            debt in 0u128..(1 << 100),
            allowed in 0u128..(1 << 100),
            unhealthy in 0u128..(1 << 100),
        ) {
            let health = lending_health(&Values {
                deposited_value_sf: collateral,
                borrow_factor_adjusted_debt_value_sf: debt,
                allowed_borrow_value_sf: allowed,
                unhealthy_borrow_value_sf: unhealthy,
            })
            .unwrap();
            let scaled = |usd: Usd| u128::try_from(usd.micros()).unwrap() * DOLLAR;
            prop_assert!(scaled(health.collateral()) <= collateral * MICROS);
            prop_assert!(scaled(health.allowed_debt()) <= allowed * MICROS);
            prop_assert!(scaled(health.liquidation_debt()) <= unhealthy * MICROS);
            prop_assert!(scaled(health.debt()) >= debt * MICROS);
        }
    }
}
