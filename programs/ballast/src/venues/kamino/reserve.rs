//! A klend reserve, read in place: the accounts its instructions name, and when it was last
//! refreshed.
//!
//! The fields sit at fixed offsets of klend's `Reserve` (`klend-interface`'s Pod layout, after
//! the 8-byte discriminator). Only the prefix up to the collateral vault is read; the tests
//! check every offset against `klend-interface`.

use bytemuck::{Pod, Zeroable};
use pinocchio::pubkey::Pubkey;

use super::{FarmKind, KaminoError, LastUpdate, NO_KEY};

/// The discriminator klend writes at the start of a reserve: `sha256("account:Reserve")[..8]`.
pub const RESERVE_DISCRIMINATOR: [u8; 8] = [0x2b, 0xf2, 0xcc, 0xca, 0x1a, 0xf7, 0x3b, 0x7f];

/// The size of a reserve account: the discriminator and klend's `Reserve`.
pub const RESERVE_LEN: usize = 8 + 8616;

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
    /// From `total_available_amount` to `absolute_referral_rate_sf`.
    liquidity_amounts_and_rates: [u8; 184],
    liquidity_token_program: Pubkey,
    /// The rest of `liquidity` and klend's padding after it.
    liquidity_rest: [u8; 2120],
    // `collateral`: klend's `ReserveCollateral`.
    collateral_mint: Pubkey,
    collateral_mint_total_supply: [u8; 8],
    collateral_supply_vault: Pubkey,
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
}

#[cfg(test)]
#[allow(
    clippy::arithmetic_side_effects,
    reason = "sums of field offsets and lengths within a reserve account"
)]
pub(super) mod tests {
    use core::mem::offset_of;

    use klend_interface::state::{
        Reserve as Klend, ReserveCollateral, ReserveLiquidity, SplDiscriminate,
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
                offset_of!(Layout, liquidity_amounts_and_rates),
                klend(liquidity + offset_of!(ReserveLiquidity, total_available_amount)),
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
