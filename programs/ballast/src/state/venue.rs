//! Venue slots: which venue the account uses for lending and for trading, and the addresses
//! pinned for it when it was opened.
//!
//! The core of the program does not know a venue's accounts. A slot holds the venue's kind
//! and a block of configuration bytes that only that venue's adapter lays out and reads
//! (`ballast-plan.md` section 3.1, ADR 0006). The addresses in it are pinned by the owner's
//! signature when the venue is opened and never change afterwards (invariant 6,
//! `ballast-tech.md` section 2).

use bytemuck::{Pod, Zeroable};

use crate::error::BallastError;

/// Bytes a venue adapter has for its configuration in a slot.
pub const VENUE_CONFIG_LEN: usize = 256;

/// What a venue is used for. The account has one slot for each role.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VenueRole {
    /// Collateral and debt: where the account borrows.
    Lending,
    /// Margin and positions: where the account hedges.
    Trading,
}

/// The venues the program has adapters for. Values are stored in accounts and never reused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum VenueKind {
    /// Kamino Lend: collateral and debt in one obligation.
    Kamino = 1,
    /// Phoenix perpetuals: margin and positions in one trader account.
    Phoenix = 2,
}

impl VenueKind {
    /// The slot this venue goes in.
    #[must_use]
    pub const fn role(self) -> VenueRole {
        match self {
            Self::Kamino => VenueRole::Lending,
            Self::Phoenix => VenueRole::Trading,
        }
    }
}

/// A venue adapter's configuration, kept in the venue's slot.
///
/// The type is exactly [`VENUE_CONFIG_LEN`] bytes with alignment 1: a `#[repr(C)]` struct of
/// byte arrays ending in reserved zero bytes. The slot reads it in place, and a type of another
/// size or alignment does not compile.
pub trait VenueConfig: Pod {
    /// The venue whose adapter owns this configuration.
    const KIND: VenueKind;
    /// Layout version. A changed layout gets a new version, and the adapter migrates slots
    /// written with the old one; the program refuses to read a version it does not know.
    const VERSION: u8;
}

/// One venue of the account. All zero while the venue is not opened.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable)]
#[repr(C)]
pub struct VenueSlot {
    /// [`VenueKind`], or 0 while the slot is empty.
    pub kind: u8,
    /// [`VenueConfig::VERSION`] of the configuration in `config`.
    pub config_version: u8,
    /// Zero. Room for flags.
    pub reserved: [u8; 6],
    /// The venue's configuration, laid out by its adapter.
    pub config: [u8; VENUE_CONFIG_LEN],
}

impl VenueSlot {
    /// The venue in this slot, or `None` if the slot is empty.
    ///
    /// # Errors
    /// [`BallastError::UnknownVenue`] if the kind byte names no venue this program knows.
    pub fn kind(&self) -> Result<Option<VenueKind>, BallastError> {
        match self.kind {
            0 => Ok(None),
            1 => Ok(Some(VenueKind::Kamino)),
            2 => Ok(Some(VenueKind::Phoenix)),
            _ => Err(BallastError::UnknownVenue),
        }
    }

    /// The configuration of venue `C`.
    ///
    /// # Errors
    /// See [`Self::check`].
    pub fn config<C: VenueConfig>(&self) -> Result<&C, BallastError> {
        self.check::<C>()?;
        Ok(bytemuck::must_cast_ref(&self.config))
    }

    /// The configuration of venue `C`, to change.
    ///
    /// # Errors
    /// See [`Self::check`].
    pub fn config_mut<C: VenueConfig>(&mut self) -> Result<&mut C, BallastError> {
        self.check::<C>()?;
        Ok(bytemuck::must_cast_mut(&mut self.config))
    }

    /// Opens venue `C` in this slot with `config`.
    ///
    /// # Errors
    /// [`BallastError::VenueAlreadyOpen`] unless the slot is empty: a venue's addresses are
    /// pinned once (invariant 6).
    pub fn open<C: VenueConfig>(&mut self, config: &C) -> Result<(), BallastError> {
        if *self != Self::zeroed() {
            return Err(BallastError::VenueAlreadyOpen);
        }
        self.kind = C::KIND as u8;
        self.config_version = C::VERSION;
        self.config = bytemuck::must_cast(*config);
        Ok(())
    }

    /// Checks that the slot holds venue `C` in the layout this program reads.
    ///
    /// # Errors
    /// - [`BallastError::UnknownVenue`]: the kind byte names no venue;
    /// - [`BallastError::VenueNotOpen`]: the slot is empty;
    /// - [`BallastError::WrongVenue`]: the slot holds another venue;
    /// - [`BallastError::UnsupportedVenueConfig`]: the configuration has another version.
    fn check<C: VenueConfig>(&self) -> Result<(), BallastError> {
        match self.kind()? {
            None => Err(BallastError::VenueNotOpen),
            Some(kind) if kind != C::KIND => Err(BallastError::WrongVenue),
            Some(_) if self.config_version != C::VERSION => {
                Err(BallastError::UnsupportedVenueConfig)
            }
            Some(_) => Ok(()),
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// A lending configuration: one pinned address and a counter.
    #[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable)]
    #[repr(C)]
    pub(crate) struct Lending {
        pub(crate) market: [u8; 32],
        pub(crate) counter: u8,
        pub(crate) reserved: [u8; 223],
    }

    impl VenueConfig for Lending {
        const KIND: VenueKind = VenueKind::Kamino;
        const VERSION: u8 = 1;
    }

    /// A trading configuration.
    #[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable)]
    #[repr(C)]
    pub(crate) struct Trading {
        pub(crate) trader: [u8; 32],
        pub(crate) reserved: [u8; 224],
    }

    impl VenueConfig for Trading {
        const KIND: VenueKind = VenueKind::Phoenix;
        const VERSION: u8 = 3;
    }

    pub(crate) fn lending() -> Lending {
        Lending {
            market: [7; 32],
            ..Lending::zeroed()
        }
    }

    #[test]
    fn a_zeroed_slot_is_empty() {
        let slot = VenueSlot::zeroed();
        assert_eq!(slot.kind(), Ok(None));
        assert_eq!(slot.config::<Lending>(), Err(BallastError::VenueNotOpen));
    }

    #[test]
    fn kinds_and_roles_keep_their_values() {
        assert_eq!((VenueKind::Kamino as u8, VenueKind::Phoenix as u8), (1, 2));
        assert_eq!(VenueKind::Kamino.role(), VenueRole::Lending);
        assert_eq!(VenueKind::Phoenix.role(), VenueRole::Trading);
    }

    #[test]
    fn an_opened_venue_reads_back_its_configuration() {
        let mut slot = VenueSlot::zeroed();
        slot.open(&lending()).unwrap();
        assert_eq!(slot.kind(), Ok(Some(VenueKind::Kamino)));
        assert_eq!(slot.config_version, Lending::VERSION);
        assert_eq!(slot.config::<Lending>(), Ok(&lending()));
        assert_eq!(slot.config[..32], [7; 32]);
        assert_eq!(slot.reserved, [0; 6]);
    }

    #[test]
    fn a_configuration_changes_in_place() {
        let mut slot = VenueSlot::zeroed();
        slot.open(&lending()).unwrap();
        slot.config_mut::<Lending>().unwrap().counter = 9;
        assert_eq!(slot.config[32], 9);
        assert_eq!(slot.config::<Lending>().unwrap().market, [7; 32]);
    }

    #[test]
    fn an_open_slot_cannot_be_opened_again() {
        let mut slot = VenueSlot::zeroed();
        slot.open(&lending()).unwrap();
        let before = slot;
        let other = Lending {
            market: [8; 32],
            ..Lending::zeroed()
        };
        assert_eq!(slot.open(&other), Err(BallastError::VenueAlreadyOpen));
        assert_eq!(
            slot.open(&Trading::zeroed()),
            Err(BallastError::VenueAlreadyOpen)
        );
        assert_eq!(slot, before);
    }

    #[test]
    fn a_slot_with_any_byte_set_is_not_empty() {
        // Opening checks the whole slot, so a slot is never reopened over leftover bytes.
        for at in 0..size_of::<VenueSlot>() {
            let mut bytes = [0u8; size_of::<VenueSlot>()];
            bytes[at] = 1;
            let mut slot: VenueSlot = bytemuck::cast(bytes);
            assert_eq!(
                slot.open(&lending()),
                Err(BallastError::VenueAlreadyOpen),
                "{at}"
            );
        }
    }

    #[test]
    fn another_venue_is_refused() {
        let mut slot = VenueSlot::zeroed();
        slot.open(&lending()).unwrap();
        assert_eq!(slot.config::<Trading>(), Err(BallastError::WrongVenue));
        assert_eq!(slot.config_mut::<Trading>(), Err(BallastError::WrongVenue));
    }

    #[test]
    fn another_configuration_version_is_refused() {
        let mut slot = VenueSlot::zeroed();
        slot.open(&lending()).unwrap();
        slot.config_version = 2;
        assert_eq!(
            slot.config::<Lending>(),
            Err(BallastError::UnsupportedVenueConfig)
        );
    }

    #[test]
    fn an_unknown_kind_is_refused() {
        let mut slot = VenueSlot::zeroed();
        slot.kind = 3;
        assert_eq!(slot.kind(), Err(BallastError::UnknownVenue));
        assert_eq!(slot.config::<Lending>(), Err(BallastError::UnknownVenue));
    }
}
