//! A klend lending market, read in place: whether it lends, and the smallest value it lets a
//! position keep.
//!
//! The fields sit at fixed offsets of klend's `LendingMarket` (`klend-interface`'s Pod layout,
//! after the 8-byte discriminator). Only the prefix up to `min_net_value_in_obligation_sf` is
//! read; the tests check every offset against `klend-interface`.

use bytemuck::{Pod, Zeroable};
use pinocchio::pubkey::Pubkey;

use super::KaminoError;
use super::accounts::LENDING_MARKET_DISCRIMINATOR;

/// The size of a lending market account: the discriminator and klend's `LendingMarket`.
pub const MARKET_LEN: usize = 8 + 4656;

/// The part of a lending market account the adapter reads.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable)]
#[repr(C)]
struct Layout {
    discriminator: [u8; 8],
    /// `version` and `bump_seed`.
    version_and_bump: [u8; 16],
    lending_market_owner: Pubkey,
    lending_market_owner_cached: Pubkey,
    quote_currency: [u8; 32],
    referral_fee_bps: [u8; 2],
    emergency_mode: u8,
    autodeleverage_enabled: u8,
    borrow_disabled: u8,
    /// From `price_refresh_trigger_to_max_age_pct` to `elevation_group_padding`.
    rest: [u8; 3099],
    min_net_value_in_obligation_sf: [u8; 16],
}

/// A klend lending market, read in place.
#[derive(Clone, Copy, Debug)]
pub struct Market<'a> {
    layout: &'a Layout,
}

impl<'a> Market<'a> {
    /// Reads `data`, a lending market account's data.
    ///
    /// # Errors
    /// [`KaminoError::WrongKlendAccountType`] if `data` is shorter than a lending market or does
    /// not start with its discriminator. The caller checks that klend owns the account.
    pub fn new(data: &'a [u8]) -> Result<Self, KaminoError> {
        if data.len() < MARKET_LEN {
            return Err(KaminoError::WrongKlendAccountType);
        }
        let layout: &Layout = data
            .get(..size_of::<Layout>())
            .and_then(|prefix| bytemuck::try_from_bytes(prefix).ok())
            .ok_or(KaminoError::WrongKlendAccountType)?;
        if layout.discriminator != LENDING_MARKET_DISCRIMINATOR {
            return Err(KaminoError::WrongKlendAccountType);
        }
        Ok(Self { layout })
    }

    /// Whether the market lends: its owner has not disabled borrowing (`BorrowingDisabled`).
    #[must_use]
    pub const fn lends(&self) -> bool {
        self.layout.borrow_disabled == 0
    }

    /// The smallest value, in dollars times 2^60, a debt may keep after a partial repayment:
    /// klend refuses one that leaves less, but not nothing (`NetValueRemainingTooSmall`).
    #[must_use]
    pub const fn min_net_value_sf(&self) -> u128 {
        u128::from_le_bytes(self.layout.min_net_value_in_obligation_sf)
    }
}

#[cfg(test)]
#[allow(
    clippy::arithmetic_side_effects,
    reason = "field offsets within a lending market account"
)]
pub(super) mod tests {
    use core::mem::offset_of;

    use klend_interface::state::{LendingMarket as Klend, PodU128};

    use super::*;

    const fn klend(offset: usize) -> usize {
        8 + offset
    }

    /// A lending market account's data: `fill` sets the fields, the rest stays zero.
    pub(in super::super) fn market_data(fill: impl FnOnce(&mut Klend)) -> Vec<u8> {
        let mut market = Klend::zeroed();
        fill(&mut market);
        [
            &LENDING_MARKET_DISCRIMINATOR[..],
            bytemuck::bytes_of(&market),
        ]
        .concat()
    }

    #[test]
    fn offsets_are_klends() {
        let pairs = [
            (
                offset_of!(Layout, emergency_mode),
                klend(offset_of!(Klend, emergency_mode)),
            ),
            (
                offset_of!(Layout, borrow_disabled),
                klend(offset_of!(Klend, borrow_disabled)),
            ),
            (
                offset_of!(Layout, rest),
                klend(offset_of!(Klend, price_refresh_trigger_to_max_age_pct)),
            ),
            (
                offset_of!(Layout, min_net_value_in_obligation_sf),
                klend(offset_of!(Klend, min_net_value_in_obligation_sf)),
            ),
        ];
        for (ours, theirs) in pairs {
            assert_eq!(ours, theirs);
        }
        assert_eq!(MARKET_LEN, 8 + size_of::<Klend>());
        assert!(size_of::<Layout>() <= MARKET_LEN);
        assert_eq!(align_of::<Layout>(), 1);
    }

    #[test]
    fn it_reads_klends_fields() {
        let open = market_data(|market| {
            market.min_net_value_in_obligation_sf = PodU128::from_primitive(1 << 50);
        });
        let market = Market::new(&open).unwrap();
        assert!(market.lends());
        assert_eq!(market.min_net_value_sf(), 1 << 50);
        let closed = market_data(|market| market.borrow_disabled = 1);
        assert!(!Market::new(&closed).unwrap().lends());
    }

    #[test]
    fn short_data_or_another_discriminator_is_refused() {
        let data = market_data(|_| {});
        assert_eq!(
            Market::new(&data[..MARKET_LEN - 1]).unwrap_err(),
            KaminoError::WrongKlendAccountType
        );
        let reserve = crate::venues::kamino::reserve::tests::reserve_data(|_| {});
        assert_eq!(
            Market::new(&reserve).unwrap_err(),
            KaminoError::WrongKlendAccountType
        );
    }
}
