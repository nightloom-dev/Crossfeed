//! A klend reserve, read in place: the accounts its instructions name, when it was last
//! refreshed, and what an autopilot decision reads of its price, liquidity and limits.
//!
//! The fields sit at fixed offsets of klend's `Reserve` (`klend-interface`'s Pod layout, after
//! the 8-byte discriminator). Only the prefix up to the withdrawal queue is read; the tests
//! check every offset against `klend-interface`.

use bytemuck::{Pod, Zeroable};
use pinocchio::pubkey::Pubkey;

use super::decision::{OriginationFee, ReserveRoom, WithdrawalCap};
use super::{FarmKind, KaminoError, LastUpdate, NO_KEY};

/// The discriminator klend writes at the start of a reserve: `sha256("account:Reserve")[..8]`.
pub const RESERVE_DISCRIMINATOR: [u8; 8] = [0x2b, 0xf2, 0xcc, 0xca, 0x1a, 0xf7, 0x3b, 0x7f];

/// The size of a reserve account: the discriminator and klend's `Reserve`.
pub const RESERVE_LEN: usize = 8 + 8616;

/// klend's `WithdrawalCaps`, in place: a cap on what may leave the reserve per interval.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable)]
#[repr(C)]
struct CapLayout {
    config_capacity: [u8; 8],
    current_total: [u8; 8],
    last_interval_start_timestamp: [u8; 8],
    config_interval_length_seconds: [u8; 8],
}

/// The part of a reserve account the adapter reads.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable)]
#[repr(C)]
struct Layout {
    discriminator: [u8; 8],
    version: [u8; 8],
    last_update: LastUpdate,
    lending_market: Pubkey,
    farm_collateral: Pubkey,
    farm_debt: Pubkey,
    // `liquidity`: klend's `ReserveLiquidity`.
    liquidity_mint: Pubkey,
    liquidity_supply_vault: Pubkey,
    liquidity_fee_vault: Pubkey,
    total_available_amount: [u8; 8],
    borrowed_amount_sf: [u8; 16],
    market_price_sf: [u8; 16],
    market_price_last_updated_ts: [u8; 8],
    mint_decimals: [u8; 8],
    /// `deposit_limit_crossed_timestamp`, `borrow_limit_crossed_timestamp` and
    /// `cumulative_borrow_rate_bsf`.
    limit_timestamps_and_borrow_rate: [u8; 64],
    accumulated_protocol_fees_sf: [u8; 16],
    accumulated_referrer_fees_sf: [u8; 16],
    pending_referrer_fees_sf: [u8; 16],
    absolute_referral_rate_sf: [u8; 16],
    liquidity_token_program: Pubkey,
    /// The rest of `liquidity` and klend's padding after it.
    liquidity_rest: [u8; 2120],
    // `collateral`: klend's `ReserveCollateral`.
    collateral_mint: Pubkey,
    collateral_mint_total_supply: [u8; 8],
    collateral_supply_vault: Pubkey,
    /// The rest of `collateral` and klend's padding after it.
    collateral_rest: [u8; 2224],
    // `config`: klend's `ReserveConfig`.
    /// `status`: 0 active, 1 obsolete, 2 hidden.
    status: u8,
    /// From `padding_deprecated_asset_tier` to `early_repay_remaining_interest_pct`.
    config_flags: [u8; 7],
    emergency_mode: u8,
    /// From `interest_rate_basis` to `deleveraging_threshold_decrease_bps_per_day`.
    config_head_rest: [u8; 31],
    /// `fees.origination_fee_sf`.
    origination_fee_sf: [u8; 8],
    /// The rest of `fees`, and `borrow_rate_curve`.
    fees_rest_and_curve: [u8; 104],
    borrow_factor_pct: [u8; 8],
    deposit_limit: [u8; 8],
    borrow_limit: [u8; 8],
    /// `token_info` and `deposit_withdrawal_cap`.
    token_info_and_deposit_cap: [u8; 416],
    debt_withdrawal_cap: CapLayout,
    elevation_groups: [u8; 20],
    disable_usage_as_coll_outside_emode: u8,
    utilization_limit_block_borrowing_above_pct: u8,
    /// `autodeleverage_enabled` and `proposer_authority_locked`.
    autodeleverage_and_lock: [u8; 2],
    borrow_limit_outside_elevation_group: [u8; 8],
    /// `borrow_limit_against_this_collateral_in_elevation_group` and
    /// `deleveraging_bonus_increase_bps_per_day`.
    elevation_limits_and_bonus: [u8; 264],
    debt_maturity_timestamp: [u8; 8],
    /// The rest of `config` and klend's padding after it.
    config_rest: [u8; 920],
    borrowed_amount_outside_elevation_group: [u8; 8],
    borrowed_amounts_against_this_reserve_in_elevation_groups: [u8; 256],
    // `withdraw_queue`: klend's `WithdrawQueue`.
    queued_collateral_amount: [u8; 8],
}

/// A klend reserve, read in place.
#[derive(Clone, Copy, Debug)]
pub struct Reserve<'a> {
    layout: &'a Layout,
}

impl<'a> Reserve<'a> {
    /// Reads `data`, a reserve account's data.
    ///
    /// The data may be longer than [`RESERVE_LEN`]: klend's own loader accepts that too.
    ///
    /// # Errors
    /// [`KaminoError::WrongKlendAccountType`] if `data` is shorter than a reserve or does not
    /// start with the reserve discriminator. The caller checks that klend owns the account.
    pub fn new(data: &'a [u8]) -> Result<Self, KaminoError> {
        if data.len() < RESERVE_LEN {
            return Err(KaminoError::WrongKlendAccountType);
        }
        let layout: &Layout = data
            .get(..size_of::<Layout>())
            .and_then(|prefix| bytemuck::try_from_bytes(prefix).ok())
            .ok_or(KaminoError::WrongKlendAccountType)?;
        if layout.discriminator != RESERVE_DISCRIMINATOR {
            return Err(KaminoError::WrongKlendAccountType);
        }
        Ok(Self { layout })
    }

    /// The market the reserve belongs to.
    #[must_use]
    pub const fn lending_market(&self) -> &'a Pubkey {
        &self.layout.lending_market
    }

    /// The reserve's farm of `kind`, or `None` if it has none.
    #[must_use]
    pub fn farm(&self, kind: FarmKind) -> Option<&'a Pubkey> {
        let farm = match kind {
            FarmKind::Collateral => &self.layout.farm_collateral,
            FarmKind::Debt => &self.layout.farm_debt,
        };
        (*farm != NO_KEY).then_some(farm)
    }

    /// The mint of the token the reserve lends (`liquidity.mint_pubkey`).
    #[must_use]
    pub const fn liquidity_mint(&self) -> &'a Pubkey {
        &self.layout.liquidity_mint
    }

    /// The vault that holds the reserve's liquidity: deposits and repayments go in, borrows
    /// and withdrawals come out (`liquidity.supply_vault`).
    #[must_use]
    pub const fn liquidity_supply_vault(&self) -> &'a Pubkey {
        &self.layout.liquidity_supply_vault
    }

    /// The vault that receives borrow fees (`liquidity.fee_vault`).
    #[must_use]
    pub const fn liquidity_fee_vault(&self) -> &'a Pubkey {
        &self.layout.liquidity_fee_vault
    }

    /// The token program of the liquidity mint (`liquidity.token_program`).
    #[must_use]
    pub const fn liquidity_token_program(&self) -> &'a Pubkey {
        &self.layout.liquidity_token_program
    }

    /// The mint of the reserve's collateral tokens (`collateral.mint_pubkey`).
    #[must_use]
    pub const fn collateral_mint(&self) -> &'a Pubkey {
        &self.layout.collateral_mint
    }

    /// The collateral tokens in circulation (`collateral.mint_total_supply`).
    #[must_use]
    pub const fn collateral_mint_total_supply(&self) -> u64 {
        u64::from_le_bytes(self.layout.collateral_mint_total_supply)
    }

    /// The vault that holds the collateral tokens of every obligation
    /// (`collateral.supply_vault`).
    #[must_use]
    pub const fn collateral_supply_vault(&self) -> &'a Pubkey {
        &self.layout.collateral_supply_vault
    }

    /// When the reserve was last refreshed.
    #[must_use]
    pub const fn last_update(&self) -> &'a LastUpdate {
        &self.layout.last_update
    }

    /// The token's price in dollars times 2^60, as of the last refresh
    /// (`liquidity.market_price_sf`).
    #[must_use]
    pub const fn market_price_sf(&self) -> u128 {
        u128::from_le_bytes(self.layout.market_price_sf)
    }

    /// The decimals of the token the reserve lends (`liquidity.mint_decimals`).
    #[must_use]
    pub const fn mint_decimals(&self) -> u64 {
        u64::from_le_bytes(self.layout.mint_decimals)
    }

    /// The borrow factor in percent: how much a debt to the reserve weighs against an
    /// obligation's limits outside an elevation group (`config.borrow_factor_pct`).
    #[must_use]
    pub const fn borrow_factor_pct(&self) -> u64 {
        u64::from_le_bytes(self.layout.borrow_factor_pct)
    }

    /// The fee a borrow owes on top of what it receives (`config.fees.origination_fee_sf`).
    #[must_use]
    pub const fn origination_fee(&self) -> OriginationFee {
        OriginationFee::new(u64::from_le_bytes(self.layout.origination_fee_sf))
    }

    /// Whether klend lends from the reserve at `unix_timestamp`, its limits aside: the reserve
    /// is not obsolete (`ReserveObsolete`), not in emergency mode (`ReserveEmergencyMode`), and
    /// its debt has not matured (`ReserveDebtMaturityReached`).
    #[must_use]
    pub fn lends(&self, unix_timestamp: i64) -> bool {
        const OBSOLETE: u8 = 1;
        let maturity = u64::from_le_bytes(self.layout.debt_maturity_timestamp);
        let matured =
            maturity != 0 && u64::try_from(unix_timestamp).is_ok_and(|now| now >= maturity);
        self.layout.status != OBSOLETE && self.layout.emergency_mode == 0 && !matured
    }

    /// What limits a new borrow from the reserve: its liquidity, net of its withdrawal queue,
    /// and its limits, for an obligation in an elevation group or not.
    #[must_use]
    pub const fn room(&self, in_elevation_group: bool) -> ReserveRoom {
        let layout = self.layout;
        let cap = &layout.debt_withdrawal_cap;
        ReserveRoom {
            available_amount: u64::from_le_bytes(layout.total_available_amount),
            borrowed_amount_sf: u128::from_le_bytes(layout.borrowed_amount_sf),
            fees_sf: [
                u128::from_le_bytes(layout.accumulated_protocol_fees_sf),
                u128::from_le_bytes(layout.accumulated_referrer_fees_sf),
                u128::from_le_bytes(layout.pending_referrer_fees_sf),
            ],
            collateral_supply: u64::from_le_bytes(layout.collateral_mint_total_supply),
            queued_collateral: u64::from_le_bytes(layout.queued_collateral_amount),
            borrow_limit: u64::from_le_bytes(layout.borrow_limit),
            outside_elevation_groups: if in_elevation_group {
                None
            } else {
                Some((
                    u64::from_le_bytes(layout.borrow_limit_outside_elevation_group),
                    u64::from_le_bytes(layout.borrowed_amount_outside_elevation_group),
                ))
            },
            utilization_limit_pct: layout.utilization_limit_block_borrowing_above_pct,
            debt_withdrawal_cap: WithdrawalCap {
                capacity: i64::from_le_bytes(cap.config_capacity),
                current_total: i64::from_le_bytes(cap.current_total),
                interval_start: u64::from_le_bytes(cap.last_interval_start_timestamp),
                interval_seconds: u64::from_le_bytes(cap.config_interval_length_seconds),
            },
        }
    }
}

#[cfg(test)]
#[allow(
    clippy::arithmetic_side_effects,
    reason = "sums of field offsets and lengths within a reserve account"
)]
pub(super) mod tests {
    use core::mem::offset_of;

    use klend_interface::state::{
        PodU128, Reserve as Klend, ReserveCollateral, ReserveConfig, ReserveFees, ReserveLiquidity,
        SplDiscriminate, WithdrawQueue, WithdrawalCaps,
    };

    use super::*;
    use crate::venues::kamino::PriceChecks;

    /// klend's offset of a reserve field: the discriminator, then the struct.
    const fn klend(offset: usize) -> usize {
        8 + offset
    }

    #[test]
    fn offsets_are_klends() {
        let liquidity = offset_of!(Klend, liquidity);
        let collateral = offset_of!(Klend, collateral);
        let pairs = [
            (
                offset_of!(Layout, version),
                klend(offset_of!(Klend, version)),
            ),
            (
                offset_of!(Layout, last_update),
                klend(offset_of!(Klend, last_update)),
            ),
            (
                offset_of!(Layout, lending_market),
                klend(offset_of!(Klend, lending_market)),
            ),
            (
                offset_of!(Layout, farm_collateral),
                klend(offset_of!(Klend, farm_collateral)),
            ),
            (
                offset_of!(Layout, farm_debt),
                klend(offset_of!(Klend, farm_debt)),
            ),
            (
                offset_of!(Layout, liquidity_mint),
                klend(liquidity + offset_of!(ReserveLiquidity, mint_pubkey)),
            ),
            (
                offset_of!(Layout, liquidity_supply_vault),
                klend(liquidity + offset_of!(ReserveLiquidity, supply_vault)),
            ),
            (
                offset_of!(Layout, liquidity_fee_vault),
                klend(liquidity + offset_of!(ReserveLiquidity, fee_vault)),
            ),
            (
                offset_of!(Layout, total_available_amount),
                klend(liquidity + offset_of!(ReserveLiquidity, total_available_amount)),
            ),
            (
                offset_of!(Layout, borrowed_amount_sf),
                klend(liquidity + offset_of!(ReserveLiquidity, borrowed_amount_sf)),
            ),
            (
                offset_of!(Layout, market_price_sf),
                klend(liquidity + offset_of!(ReserveLiquidity, market_price_sf)),
            ),
            (
                offset_of!(Layout, mint_decimals),
                klend(liquidity + offset_of!(ReserveLiquidity, mint_decimals)),
            ),
            (
                offset_of!(Layout, limit_timestamps_and_borrow_rate),
                klend(liquidity + offset_of!(ReserveLiquidity, deposit_limit_crossed_timestamp)),
            ),
            (
                offset_of!(Layout, accumulated_protocol_fees_sf),
                klend(liquidity + offset_of!(ReserveLiquidity, accumulated_protocol_fees_sf)),
            ),
            (
                offset_of!(Layout, accumulated_referrer_fees_sf),
                klend(liquidity + offset_of!(ReserveLiquidity, accumulated_referrer_fees_sf)),
            ),
            (
                offset_of!(Layout, pending_referrer_fees_sf),
                klend(liquidity + offset_of!(ReserveLiquidity, pending_referrer_fees_sf)),
            ),
            (
                offset_of!(Layout, liquidity_token_program),
                klend(liquidity + offset_of!(ReserveLiquidity, token_program)),
            ),
            (
                offset_of!(Layout, collateral_mint),
                klend(collateral + offset_of!(ReserveCollateral, mint_pubkey)),
            ),
            (
                offset_of!(Layout, collateral_mint_total_supply),
                klend(collateral + offset_of!(ReserveCollateral, mint_total_supply)),
            ),
            (
                offset_of!(Layout, collateral_supply_vault),
                klend(collateral + offset_of!(ReserveCollateral, supply_vault)),
            ),
        ];
        for (ours, theirs) in pairs {
            assert_eq!(ours, theirs);
        }
        // The research note's offsets (section 6), with the discriminator.
        assert_eq!(offset_of!(Layout, last_update), 16);
        assert_eq!(offset_of!(Layout, lending_market), 32);
        assert_eq!(offset_of!(Layout, liquidity_mint), 128);
        assert_eq!(offset_of!(Layout, collateral_mint), 2560);
        assert_eq!(offset_of!(Layout, collateral_supply_vault), 2600);
        assert_eq!(RESERVE_LEN, 8 + size_of::<Klend>());
        assert!(size_of::<Layout>() <= RESERVE_LEN);
        assert_eq!(align_of::<Layout>(), 1);
    }

    #[test]
    fn config_and_queue_offsets_are_klends() {
        let config = offset_of!(Klend, config);
        let pairs = [
            (
                offset_of!(Layout, status),
                klend(config + offset_of!(ReserveConfig, status)),
            ),
            (
                offset_of!(Layout, origination_fee_sf),
                klend(
                    config
                        + offset_of!(ReserveConfig, fees)
                        + offset_of!(ReserveFees, origination_fee_sf),
                ),
            ),
            (
                offset_of!(Layout, fees_rest_and_curve),
                klend(
                    config
                        + offset_of!(ReserveConfig, fees)
                        + offset_of!(ReserveFees, flash_loan_fee_sf),
                ),
            ),
            (
                offset_of!(Layout, borrow_factor_pct),
                klend(config + offset_of!(ReserveConfig, borrow_factor_pct)),
            ),
            (
                offset_of!(Layout, borrow_limit),
                klend(config + offset_of!(ReserveConfig, borrow_limit)),
            ),
            (
                offset_of!(Layout, token_info_and_deposit_cap),
                klend(config + offset_of!(ReserveConfig, token_info)),
            ),
            (
                offset_of!(Layout, debt_withdrawal_cap),
                klend(config + offset_of!(ReserveConfig, debt_withdrawal_cap)),
            ),
            (
                offset_of!(Layout, utilization_limit_block_borrowing_above_pct),
                klend(
                    config + offset_of!(ReserveConfig, utilization_limit_block_borrowing_above_pct),
                ),
            ),
            (
                offset_of!(Layout, borrow_limit_outside_elevation_group),
                klend(config + offset_of!(ReserveConfig, borrow_limit_outside_elevation_group)),
            ),
            (
                offset_of!(Layout, elevation_limits_and_bonus),
                klend(
                    config
                        + offset_of!(
                            ReserveConfig,
                            borrow_limit_against_this_collateral_in_elevation_group
                        ),
                ),
            ),
            (
                offset_of!(Layout, borrowed_amount_outside_elevation_group),
                klend(offset_of!(Klend, borrowed_amount_outside_elevation_group)),
            ),
            (
                offset_of!(Layout, queued_collateral_amount),
                klend(
                    offset_of!(Klend, withdraw_queue)
                        + offset_of!(WithdrawQueue, queued_collateral_amount),
                ),
            ),
        ];
        for (ours, theirs) in pairs {
            assert_eq!(ours, theirs);
        }
        // The withdrawal cap's own fields, in klend's order.
        let cap = [
            (
                offset_of!(CapLayout, config_capacity),
                offset_of!(WithdrawalCaps, config_capacity),
            ),
            (
                offset_of!(CapLayout, current_total),
                offset_of!(WithdrawalCaps, current_total),
            ),
            (
                offset_of!(CapLayout, last_interval_start_timestamp),
                offset_of!(WithdrawalCaps, last_interval_start_timestamp),
            ),
            (
                offset_of!(CapLayout, config_interval_length_seconds),
                offset_of!(WithdrawalCaps, config_interval_length_seconds),
            ),
        ];
        for (ours, theirs) in cap {
            assert_eq!(ours, theirs);
        }
        assert_eq!(size_of::<CapLayout>(), size_of::<WithdrawalCaps>());
    }

    #[test]
    fn flag_offsets_are_klends() {
        let config = offset_of!(Klend, config);
        let pairs = [
            (
                offset_of!(Layout, emergency_mode),
                klend(config + offset_of!(ReserveConfig, emergency_mode)),
            ),
            (
                offset_of!(Layout, config_head_rest),
                klend(config + offset_of!(ReserveConfig, interest_rate_basis)),
            ),
            (
                offset_of!(Layout, debt_maturity_timestamp),
                klend(config + offset_of!(ReserveConfig, debt_maturity_timestamp)),
            ),
            (
                offset_of!(Layout, config_rest),
                klend(config + offset_of!(ReserveConfig, debt_term_seconds)),
            ),
        ];
        for (ours, theirs) in pairs {
            assert_eq!(ours, theirs);
        }
    }

    #[test]
    fn the_discriminator_is_klends() {
        assert_eq!(RESERVE_DISCRIMINATOR, Klend::SPL_DISCRIMINATOR_SLICE);
    }

    /// A reserve account's data: `fill` sets the fields, the rest stays zero.
    pub(in super::super) fn reserve_data(fill: impl FnOnce(&mut Klend)) -> Vec<u8> {
        let mut reserve = Klend::zeroed();
        fill(&mut reserve);
        [&RESERVE_DISCRIMINATOR[..], bytemuck::bytes_of(&reserve)].concat()
    }

    /// `key` in `klend-interface`'s key type.
    fn their<T: Pod>(key: Pubkey) -> T {
        bytemuck::cast(key)
    }

    #[test]
    fn it_reads_klends_fields() {
        let data = reserve_data(|reserve| {
            reserve.last_update.slot = 77;
            reserve.last_update.stale = 1;
            reserve.last_update.price_status = 63;
            reserve.lending_market = their([1; 32]);
            reserve.farm_collateral = their([2; 32]);
            reserve.liquidity.mint_pubkey = their([4; 32]);
            reserve.liquidity.supply_vault = their([5; 32]);
            reserve.liquidity.fee_vault = their([6; 32]);
            reserve.liquidity.token_program = their([7; 32]);
            reserve.collateral.mint_pubkey = their([8; 32]);
            reserve.collateral.mint_total_supply = 1_234;
            reserve.collateral.supply_vault = their([9; 32]);
        });
        let reserve = Reserve::new(&data).unwrap();
        assert_eq!(reserve.lending_market(), &[1; 32]);
        assert_eq!(reserve.farm(FarmKind::Collateral), Some(&[2; 32]));
        assert_eq!(reserve.farm(FarmKind::Debt), None);
        assert_eq!(reserve.liquidity_mint(), &[4; 32]);
        assert_eq!(reserve.liquidity_supply_vault(), &[5; 32]);
        assert_eq!(reserve.liquidity_fee_vault(), &[6; 32]);
        assert_eq!(reserve.liquidity_token_program(), &[7; 32]);
        assert_eq!(reserve.collateral_mint(), &[8; 32]);
        assert_eq!(reserve.collateral_mint_total_supply(), 1_234);
        assert_eq!(reserve.collateral_supply_vault(), &[9; 32]);
        assert_eq!(reserve.last_update().slot(), 77);
        assert!(reserve.last_update().is_marked_stale());
        assert_eq!(reserve.last_update().price_checks(), PriceChecks::ALL);
    }

    #[test]
    fn klends_flags_stop_its_lending() {
        let lends = |fill: fn(&mut Klend)| Reserve::new(&reserve_data(fill)).unwrap().lends(100);
        assert!(lends(|_| {}));
        // Hidden still lends; obsolete does not.
        assert!(lends(|reserve| reserve.config.status = 2));
        assert!(!lends(|reserve| reserve.config.status = 1));
        assert!(!lends(|reserve| reserve.config.emergency_mode = 1));
        // The debt matures at its timestamp: klend refuses from that second on.
        assert!(lends(|reserve| reserve.config.debt_maturity_timestamp = 101));
        assert!(!lends(
            |reserve| reserve.config.debt_maturity_timestamp = 100
        ));
        assert!(!lends(|reserve| reserve.config.debt_maturity_timestamp = 1));
    }

    #[test]
    fn it_reads_what_limits_a_borrow() {
        let data = reserve_data(|reserve| {
            reserve.liquidity.total_available_amount = 11;
            reserve.liquidity.borrowed_amount_sf = PodU128::from_primitive(12 << 60);
            reserve.liquidity.market_price_sf = PodU128::from_primitive(13 << 60);
            reserve.liquidity.mint_decimals = 6;
            reserve.liquidity.accumulated_protocol_fees_sf = PodU128::from_primitive(14);
            reserve.liquidity.accumulated_referrer_fees_sf = PodU128::from_primitive(15);
            reserve.liquidity.pending_referrer_fees_sf = PodU128::from_primitive(16);
            reserve.collateral.mint_total_supply = 17;
            reserve.withdraw_queue.queued_collateral_amount = 18;
            reserve.config.fees.origination_fee_sf = 19;
            reserve.config.borrow_factor_pct = 120;
            reserve.config.borrow_limit = 21;
            reserve.config.utilization_limit_block_borrowing_above_pct = 22;
            reserve.config.borrow_limit_outside_elevation_group = 23;
            reserve.borrowed_amount_outside_elevation_group = 24;
            reserve.config.debt_withdrawal_cap = WithdrawalCaps {
                config_capacity: -25,
                current_total: -26,
                last_interval_start_timestamp: 27,
                config_interval_length_seconds: 28,
            };
        });
        let reserve = Reserve::new(&data).unwrap();
        assert_eq!(reserve.market_price_sf(), 13 << 60);
        assert_eq!(reserve.mint_decimals(), 6);
        assert_eq!(reserve.borrow_factor_pct(), 120);
        assert_eq!(reserve.origination_fee(), OriginationFee::new(19));
        let outside = ReserveRoom {
            available_amount: 11,
            borrowed_amount_sf: 12 << 60,
            fees_sf: [14, 15, 16],
            collateral_supply: 17,
            queued_collateral: 18,
            borrow_limit: 21,
            outside_elevation_groups: Some((23, 24)),
            utilization_limit_pct: 22,
            debt_withdrawal_cap: WithdrawalCap {
                capacity: -25,
                current_total: -26,
                interval_start: 27,
                interval_seconds: 28,
            },
        };
        assert_eq!(reserve.room(false), outside);
        // In an elevation group, the limit outside them does not apply.
        assert_eq!(
            reserve.room(true),
            ReserveRoom {
                outside_elevation_groups: None,
                ..outside
            }
        );
    }

    #[test]
    fn klend_interface_reads_the_same_bytes() {
        let data = reserve_data(|reserve| {
            reserve.liquidity.supply_vault = their([5; 32]);
        });
        let theirs: &Klend = klend_interface::from_account_data(&data).unwrap();
        assert_eq!(
            Reserve::new(&data).unwrap().liquidity_supply_vault(),
            &theirs.liquidity.supply_vault.to_bytes()
        );
    }

    #[test]
    fn short_data_or_another_discriminator_is_refused() {
        let data = reserve_data(|_| {});
        assert_eq!(
            Reserve::new(&data[..RESERVE_LEN - 1]).unwrap_err(),
            KaminoError::WrongKlendAccountType
        );
        let mut other = data.clone();
        other[0] ^= 1;
        assert_eq!(
            Reserve::new(&other).unwrap_err(),
            KaminoError::WrongKlendAccountType
        );
        // Longer data is read as klend's loader reads it.
        let longer = [&data[..], &[0; 8]].concat();
        assert!(Reserve::new(&longer).is_ok());
    }
}
