//! The block of slots through which the host and the module exchange values.

use core::sync::atomic::{AtomicI64, Ordering};

/// Slots in a portfolio record.
pub(crate) const PORTFOLIO: usize = 9;
/// Slots in a settings record.
pub(crate) const SETTINGS: usize = 10;
/// Slots in an action record.
pub(crate) const ACTION: usize = 2;

/// A record of `N` consecutive slots.
///
/// Atomics give the shared static interior mutability without `unsafe`. The module
/// runs on one thread, so `Relaxed` is enough; on WebAssembly without the threads
/// proposal they compile to plain loads and stores.
#[repr(transparent)]
pub(crate) struct Record<const N: usize>([AtomicI64; N]);

impl<const N: usize> Record<N> {
    const fn new() -> Self {
        Self([const { AtomicI64::new(0) }; N])
    }

    /// The values in the record.
    pub(crate) fn read(&self) -> [i64; N] {
        self.0.each_ref().map(|slot| slot.load(Ordering::Relaxed))
    }

    /// Overwrites the record.
    pub(crate) fn write(&self, values: [i64; N]) {
        for (slot, value) in self.0.iter().zip(values) {
            slot.store(value, Ordering::Relaxed);
        }
    }
}

/// Every slot, in ABI order (see the crate documentation).
#[repr(C)]
pub(crate) struct Slots {
    pub(crate) portfolio: Record<PORTFOLIO>,
    pub(crate) settings: Record<SETTINGS>,
    pub(crate) action: Record<ACTION>,
    pub(crate) portfolio_after: Record<PORTFOLIO>,
    pub(crate) next_settings: Record<SETTINGS>,
}

/// The only block. Its address is what `ballast_slots` returns.
pub(crate) static SLOTS: Slots = Slots {
    portfolio: Record::new(),
    settings: Record::new(),
    action: Record::new(),
    portfolio_after: Record::new(),
    next_settings: Record::new(),
};

// The host sees one array of 40 `i64`: `repr(C)` keeps the records in declaration
// order, and equal alignment leaves no padding between them.
const _: () = {
    use core::mem::{offset_of, size_of};
    assert!(offset_of!(Slots, portfolio) == 0);
    assert!(offset_of!(Slots, settings) == size_of::<[i64; 9]>());
    assert!(offset_of!(Slots, action) == size_of::<[i64; 19]>());
    assert!(offset_of!(Slots, portfolio_after) == size_of::<[i64; 21]>());
    assert!(offset_of!(Slots, next_settings) == size_of::<[i64; 30]>());
    assert!(size_of::<Slots>() == size_of::<[i64; 40]>());
};
