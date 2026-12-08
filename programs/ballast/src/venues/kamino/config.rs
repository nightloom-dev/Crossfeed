//! What the account pins when the Kamino venue is opened.
//!
//! Pinned, because an operation compares the accounts it is given with them and they never
//! change (invariant 6, `docs/security/audit-package.md` section 4):
//! - the lending market;
//! - the obligation, owned by the Ballast account's PDA;
//! - the reserve the collateral goes to, and the reserve the debt comes from.
//!
//! Read instead of pinned, and why:
//! - **A reserve's vaults, mints and token program** are read from the reserve, which is
//!   pinned. klend never changes them, so pinning them would add only bytes, and the JLP
//!   market's reserves keep vaults other than the PDAs `klend-interface` derives
//!   (`docs/research/kamino-jupiter.md`, section 7), so they cannot be derived either.
//! - **A reserve's farm and the obligation's account in it** can change: the market's owner may
//!   point a reserve at a new farm (klend's `UpdateFarmCollateral` and `UpdateFarmDebt` modes).
//!   A pinned farm would then stop every operation, the owner's exit included, for good. The
//!   farm state is compared with the reserve's farm at each operation, and klend checks that
//!   the obligation's farm account belongs to the obligation and to that farm.
//! - **The lending market authority** is derived by klend from the market in every instruction
//!   that takes it, with the bump the market records. It holds nothing of Ballast's and is never
//!   signed for by Ballast.
//! - **The user metadata** is taken only when the obligation is created; klend derives it from
//!   the owner.
//! - **The oracles** of a reserve are checked by klend against the reserve's configuration at
//!   each refresh, and the market's owner may change them.

use bytemuck::{Pod, Zeroable};
use pinocchio::pubkey::Pubkey;

use crate::state::{VENUE_CONFIG_LEN, VenueConfig, VenueKind};

/// The Kamino venue's configuration in the account's lending slot.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable)]
#[repr(C)]
pub struct KaminoConfig {
    /// The lending market of the obligation and of both reserves.
    pub lending_market: Pubkey,
    /// The obligation, owned by the Ballast account's PDA: klend's default obligation of the
    /// PDA in `lending_market` (tag 0, id 0).
    pub obligation: Pubkey,
    /// The reserve the collateral is deposited to (JLP).
    pub collateral_reserve: Pubkey,
    /// The reserve the debt is borrowed from (USDC).
    pub debt_reserve: Pubkey,
    /// Zero. Room for later fields.
    pub reserved: [u8; 128],
}

impl VenueConfig for KaminoConfig {
    const KIND: VenueKind = VenueKind::Kamino;
    const VERSION: u8 = 1;
}

const _: () = assert!(size_of::<KaminoConfig>() == VENUE_CONFIG_LEN);

impl KaminoConfig {
    /// The configuration of a venue opened with these accounts.
    #[must_use]
    pub const fn new(
        lending_market: Pubkey,
        obligation: Pubkey,
        collateral_reserve: Pubkey,
        debt_reserve: Pubkey,
    ) -> Self {
        Self {
            lending_market,
            obligation,
            collateral_reserve,
            debt_reserve,
            reserved: [0; 128],
        }
    }
}

#[cfg(test)]
mod tests {
    use core::mem::offset_of;

    use super::*;
    use crate::error::BallastError;
    use crate::state::{BallastAccount, VenueSlot};

    fn config() -> KaminoConfig {
        KaminoConfig::new([1; 32], [2; 32], [3; 32], [4; 32])
    }

    #[test]
    fn offsets_never_change() {
        // Clients and the indexer decode these bytes: add fields in `reserved`, never move one.
        assert_eq!(offset_of!(KaminoConfig, lending_market), 0);
        assert_eq!(offset_of!(KaminoConfig, obligation), 32);
        assert_eq!(offset_of!(KaminoConfig, collateral_reserve), 64);
        assert_eq!(offset_of!(KaminoConfig, debt_reserve), 96);
        assert_eq!(offset_of!(KaminoConfig, reserved), 128);
        assert_eq!(size_of::<KaminoConfig>(), VENUE_CONFIG_LEN);
        assert_eq!(align_of::<KaminoConfig>(), 1);
    }

    #[test]
    fn it_is_the_lending_venue_in_its_first_layout() {
        assert_eq!(KaminoConfig::KIND, VenueKind::Kamino);
        assert_eq!(KaminoConfig::VERSION, 1);
        assert_eq!(config().reserved, [0; 128]);
    }

    #[test]
    fn it_opens_in_the_lending_slot_and_reads_back() {
        let mut account = BallastAccount::zeroed();
        account.open_venue(&config()).unwrap();
        assert_eq!(account.venue::<KaminoConfig>(), Ok(&config()));
        assert_eq!(account.lending.config[32..64], [2; 32]);
        assert_eq!(account.trading, VenueSlot::zeroed());
        assert_eq!(
            account.open_venue(&config()),
            Err(BallastError::VenueAlreadyOpen)
        );
    }
}
