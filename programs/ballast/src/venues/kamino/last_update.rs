//! When klend last refreshed a reserve or an obligation, and which checks its prices passed.
//!
//! klend trusts a reserve's or an obligation's values only in the slot of its last refresh,
//! until an operation marks it stale, and only if its prices passed the checks the operation
//! needs (`LastUpdate::is_stale` in klend's `state/last_update.rs`). Ballast reads the
//! obligation by the same rule.

use bytemuck::{Pod, Zeroable};

use super::KaminoError;

/// The checks a price passed at a refresh: klend's `PriceStatusFlags`.
///
/// A reserve records the checks its own price passed; an obligation records the checks every
/// price it depends on passed. klend requires [`ALL`](Self::ALL) to borrow and to withdraw
/// collateral while in debt, [`LIQUIDATION`](Self::LIQUIDATION) to liquidate, and none to
/// deposit or repay (`docs/research/kamino-jupiter.md`, section 3).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PriceChecks(u8);

impl PriceChecks {
    /// No check.
    pub const NONE: Self = Self(0);
    /// The oracle's price was read.
    pub const LOADED: Self = Self(1);
    /// The price is no older than the reserve allows.
    pub const AGE: Self = Self(1 << 1);
    /// The price is close enough to its TWAP.
    pub const TWAP: Self = Self(1 << 2);
    /// The TWAP is no older than the reserve allows.
    pub const TWAP_AGE: Self = Self(1 << 3);
    /// The price is within the reserve's sanity bounds.
    pub const HEURISTIC: Self = Self(1 << 4);
    /// The reserve's configuration allows the price to be used.
    pub const USAGE_ALLOWED: Self = Self(1 << 5);
    /// Every check: what klend requires to borrow.
    pub const ALL: Self = Self(0b11_1111);
    /// What klend requires to liquidate: the price was read, is recent and may be used.
    pub const LIQUIDATION: Self = Self(Self::LOADED.0 | Self::AGE.0 | Self::USAGE_ALLOWED.0);

    /// The checks recorded as `bits`.
    #[must_use]
    pub const fn from_bits(bits: u8) -> Self {
        Self(bits)
    }

    /// The checks as klend records them.
    #[must_use]
    pub const fn bits(self) -> u8 {
        self.0
    }

    /// Whether every check of `required` passed.
    #[must_use]
    pub const fn contains(self, required: Self) -> bool {
        self.0 & required.0 == required.0
    }

    /// The checks both passed: what klend records for an obligation from its reserves'.
    #[must_use]
    pub const fn and(self, other: Self) -> Self {
        Self(self.0 & other.0)
    }
}

/// klend's `LastUpdate`, in place: 16 bytes at the same offset of every reserve and
/// obligation.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable)]
#[repr(C)]
pub struct LastUpdate {
    /// The slot of the last refresh (`u64`, little-endian).
    slot: [u8; 8],
    /// 1 once an operation changed the account after its refresh.
    stale: u8,
    /// The [`PriceChecks`] of the last refresh.
    price_status: u8,
    /// Unused.
    padding: [u8; 2],
    /// The unix time of the last refresh (`u32`, little-endian).
    timestamp: [u8; 4],
}

impl LastUpdate {
    /// The slot of the last refresh.
    #[must_use]
    pub const fn slot(&self) -> u64 {
        u64::from_le_bytes(self.slot)
    }

    /// Whether an operation changed the account after its last refresh.
    #[must_use]
    pub const fn is_marked_stale(&self) -> bool {
        self.stale != 0
    }

    /// The checks the prices passed at the last refresh.
    #[must_use]
    pub const fn price_checks(&self) -> PriceChecks {
        PriceChecks(self.price_status)
    }

    /// Checks that the values are as of `slot`: the account was refreshed in `slot`, nothing
    /// marked it stale since, and its prices passed every check of `required`. This is klend's
    /// own rule for the operations it runs (`LastUpdate::is_stale`).
    ///
    /// # Errors
    /// - [`KaminoError::ObligationStale`]: refreshed in another slot, or marked stale;
    /// - [`KaminoError::PriceChecksMissing`]: fresh, but a required check did not pass.
    pub const fn check_fresh(&self, slot: u64, required: PriceChecks) -> Result<(), KaminoError> {
        if self.slot() != slot || self.is_marked_stale() {
            return Err(KaminoError::ObligationStale);
        }
        if !self.price_checks().contains(required) {
            return Err(KaminoError::PriceChecksMissing);
        }
        Ok(())
    }
}

#[cfg(test)]
pub(super) mod tests {
    use core::mem::{offset_of, size_of};

    use klend_interface::state::LastUpdate as Klend;
    use proptest::prelude::*;

    use super::*;

    /// A last update in `slot` with `stale` and `checks`.
    pub(in super::super) fn last_update(slot: u64, stale: bool, checks: PriceChecks) -> LastUpdate {
        LastUpdate {
            slot: slot.to_le_bytes(),
            stale: u8::from(stale),
            price_status: checks.bits(),
            padding: [0; 2],
            timestamp: 1_700_000_000_u32.to_le_bytes(),
        }
    }

    #[test]
    fn the_layout_is_klends() {
        assert_eq!(size_of::<LastUpdate>(), size_of::<Klend>());
        assert_eq!(offset_of!(LastUpdate, slot), offset_of!(Klend, slot));
        assert_eq!(offset_of!(LastUpdate, stale), offset_of!(Klend, stale));
        assert_eq!(
            offset_of!(LastUpdate, price_status),
            offset_of!(Klend, price_status)
        );
        assert_eq!(
            offset_of!(LastUpdate, timestamp),
            offset_of!(Klend, timestamp)
        );
        assert_eq!(align_of::<LastUpdate>(), 1);
    }

    #[test]
    fn fields_read_klends_bytes() {
        let klend = Klend {
            slot: 0x0102_0304_0506_0708,
            stale: 1,
            price_status: 0b10_1011,
            alignment_padding: [0; 2],
            timestamp: 42,
        };
        let ours: LastUpdate = bytemuck::cast(klend);
        assert_eq!(ours.slot(), 0x0102_0304_0506_0708);
        assert!(ours.is_marked_stale());
        assert_eq!(ours.price_checks(), PriceChecks::from_bits(0b10_1011));
    }

    #[test]
    fn flags_keep_klends_values() {
        // klend's `PriceStatusFlags` (`state/last_update.rs`), as the research note lists them.
        let flags = [
            (PriceChecks::NONE, 0),
            (PriceChecks::LOADED, 1),
            (PriceChecks::AGE, 2),
            (PriceChecks::TWAP, 4),
            (PriceChecks::TWAP_AGE, 8),
            (PriceChecks::HEURISTIC, 16),
            (PriceChecks::USAGE_ALLOWED, 32),
            (PriceChecks::ALL, 63),
            (PriceChecks::LIQUIDATION, 1 | 2 | 32),
        ];
        for (checks, bits) in flags {
            assert_eq!(checks.bits(), bits, "{checks:?}");
        }
    }

    #[test]
    fn a_refresh_in_this_slot_is_fresh() {
        let update = last_update(100, false, PriceChecks::ALL);
        assert_eq!(update.check_fresh(100, PriceChecks::ALL), Ok(()));
        assert_eq!(update.check_fresh(100, PriceChecks::NONE), Ok(()));
    }

    #[test]
    fn a_refresh_in_another_slot_is_stale() {
        let update = last_update(100, false, PriceChecks::ALL);
        assert_eq!(
            update.check_fresh(101, PriceChecks::NONE),
            Err(KaminoError::ObligationStale)
        );
        // A slot from the future is no more trusted than one from the past.
        assert_eq!(
            update.check_fresh(99, PriceChecks::NONE),
            Err(KaminoError::ObligationStale)
        );
    }

    #[test]
    fn a_change_after_the_refresh_makes_it_stale() {
        let update = last_update(100, true, PriceChecks::ALL);
        assert_eq!(
            update.check_fresh(100, PriceChecks::NONE),
            Err(KaminoError::ObligationStale)
        );
    }

    #[test]
    fn a_missing_price_check_is_refused() {
        let liquidation_only = last_update(100, false, PriceChecks::LIQUIDATION);
        assert_eq!(
            liquidation_only.check_fresh(100, PriceChecks::LIQUIDATION),
            Ok(())
        );
        assert_eq!(
            liquidation_only.check_fresh(100, PriceChecks::ALL),
            Err(KaminoError::PriceChecksMissing)
        );
    }

    proptest! {
        #[test]
        fn fresh_means_klends_rule(
            slot in 0u64..1_000,
            now in 0u64..1_000,
            stale: bool,
            status: u8,
            required: u8,
        ) {
            let update = last_update(slot, stale, PriceChecks::from_bits(status));
            let required = PriceChecks::from_bits(required);
            // klend: `stale || slots_elapsed >= 1 || !status.contains(required)`, where a
            // refresh from a later slot is an error rather than fresh.
            let klend_fresh = !stale && now == slot && status & required.bits() == required.bits();
            prop_assert_eq!(update.check_fresh(now, required).is_ok(), klend_fresh);
        }
    }
}
