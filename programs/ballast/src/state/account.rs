//! `BallastAccount`: one owner's account across the venues.

use bytemuck::{Pod, Zeroable};
use pinocchio::pubkey::Pubkey;

use super::pod::{PodI64, PodU16, PodU64};
use super::settings::SettingsData;
use super::venue::{VenueConfig, VenueRole, VenueSlot};
use crate::error::BallastError;

/// First bytes of every Ballast account. Other account types get other discriminators.
pub const DISCRIMINATOR: [u8; 8] = *b"BLST_ACC";

/// Layout version this program reads and writes.
pub const VERSION: u8 = 1;

/// First seed of an account's address. The full seeds are `[SEED, owner, index]`, the index
/// as two little-endian bytes. They never change (invariant 9, `ballast-tech.md` section 2):
/// the Phoenix trader account is bound to this address for good.
pub const SEED: &[u8] = b"account";

/// The state of one Ballast account, read in place from the account's data.
///
/// The account's address is a PDA of this program from [`SEED`], `owner` and `index`. The
/// same PDA owns the venue positions and the token accounts, and signs every CPI.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable)]
#[repr(C)]
pub struct BallastAccount {
    /// [`DISCRIMINATOR`].
    pub discriminator: [u8; 8],
    /// [`VERSION`].
    pub version: u8,
    /// Bump of the account's address.
    pub bump: u8,
    /// Index among the owner's accounts, a seed of the address.
    pub index: PodU16,
    /// Zero. Room for flags.
    pub reserved_header: [u8; 4],
    /// The owner: the only signer of owner instructions and the only destination of
    /// withdrawals (invariant 2).
    pub owner: Pubkey,
    /// The settings in force.
    pub settings: SettingsData,
    /// A risk-increasing change waiting for its delay.
    pub pending: PendingSettings,
    /// The lending venue.
    pub lending: VenueSlot,
    /// The trading venue.
    pub trading: VenueSlot,
    /// Events emitted about the account so far: the `seq` of the last one (ADR 0005).
    pub event_count: PodU64,
    /// Zero. Room for later fields: a field taken from here must read all-zero as its default,
    /// since accounts created before it hold zeros there.
    pub reserved: [u8; 355],
}

impl BallastAccount {
    /// Size of the account's data in bytes.
    pub const LEN: usize = 1024;

    /// A new account of `owner` with number `index`, at the address with `bump`: `settings`
    /// in force, nothing pending, no venue open.
    #[must_use]
    pub fn new(owner: Pubkey, index: u16, bump: u8, settings: SettingsData) -> Self {
        Self {
            discriminator: DISCRIMINATOR,
            version: VERSION,
            bump,
            index: index.into(),
            owner,
            settings,
            ..Self::zeroed()
        }
    }

    /// Counts one more event about the account and returns its `seq`: 1 for the first.
    ///
    /// # Errors
    /// [`BallastError::MathOverflow`] after `u64::MAX` events.
    pub fn next_event_seq(&mut self) -> Result<u64, BallastError> {
        let seq = self
            .event_count
            .get()
            .checked_add(1)
            .ok_or(BallastError::MathOverflow)?;
        self.event_count = seq.into();
        Ok(seq)
    }

    /// The signer seeds of the account's address, without the bump.
    #[must_use]
    pub fn seeds(&self) -> [&[u8]; 3] {
        [SEED, &self.owner, self.index.bytes()]
    }

    /// The slot of the venue with `role`.
    #[must_use]
    pub const fn slot(&self, role: VenueRole) -> &VenueSlot {
        match role {
            VenueRole::Lending => &self.lending,
            VenueRole::Trading => &self.trading,
        }
    }

    /// The configuration of venue `C`, from the slot of its role.
    ///
    /// # Errors
    /// The slot is empty, holds another venue, or a configuration version this program does
    /// not read ([`VenueSlot::config`]).
    pub fn venue<C: VenueConfig>(&self) -> Result<&C, BallastError> {
        self.slot(C::KIND.role()).config()
    }

    /// The configuration of venue `C`, to change.
    ///
    /// # Errors
    /// As [`Self::venue`].
    pub fn venue_mut<C: VenueConfig>(&mut self) -> Result<&mut C, BallastError> {
        self.slot_mut(C::KIND.role()).config_mut()
    }

    /// Opens venue `C` with `config` in the slot of its role.
    ///
    /// # Errors
    /// [`BallastError::VenueAlreadyOpen`] if that slot is not empty.
    pub fn open_venue<C: VenueConfig>(&mut self, config: &C) -> Result<(), BallastError> {
        self.slot_mut(C::KIND.role()).open(config)
    }

    const fn slot_mut(&mut self, role: VenueRole) -> &mut VenueSlot {
        match role {
            VenueRole::Lending => &mut self.lending,
            VenueRole::Trading => &mut self.trading,
        }
    }
}

const _: () = assert!(size_of::<BallastAccount>() == BallastAccount::LEN);

/// A settings change waiting for [`super::SETTINGS_DELAY_SECONDS`].
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable)]
#[repr(C)]
pub struct PendingSettings {
    /// 1 if `settings` wait to be applied, 0 if nothing is pending.
    pub scheduled: u8,
    /// Unix time from which `settings` may be applied.
    pub effective_at: PodI64,
    /// The settings that will apply.
    pub settings: SettingsData,
}

impl PendingSettings {
    /// Nothing pending.
    pub const NONE: Self = Self {
        scheduled: 0,
        effective_at: PodI64::ZERO,
        settings: SettingsData::ZERO,
    };

    /// `settings` waiting until `effective_at`.
    #[must_use]
    pub fn scheduled(settings: SettingsData, effective_at: i64) -> Self {
        Self {
            scheduled: 1,
            effective_at: effective_at.into(),
            settings,
        }
    }

    /// The pending settings and the time they take effect, if any are pending.
    #[must_use]
    pub fn get(&self) -> Option<(SettingsData, i64)> {
        (self.scheduled != 0).then(|| (self.settings, self.effective_at.get()))
    }
}

#[cfg(test)]
mod tests {
    use core::mem::offset_of;

    use super::*;

    #[test]
    fn the_layout_is_fixed() {
        // Clients and the indexer read these offsets; a change here needs a new VERSION.
        assert_eq!(offset_of!(BallastAccount, discriminator), 0);
        assert_eq!(offset_of!(BallastAccount, version), 8);
        assert_eq!(offset_of!(BallastAccount, bump), 9);
        assert_eq!(offset_of!(BallastAccount, index), 10);
        assert_eq!(offset_of!(BallastAccount, owner), 16);
        assert_eq!(offset_of!(BallastAccount, settings), 48);
        assert_eq!(offset_of!(BallastAccount, pending), 86);
        assert_eq!(offset_of!(BallastAccount, lending), 133);
        assert_eq!(offset_of!(BallastAccount, trading), 397);
        assert_eq!(offset_of!(BallastAccount, event_count), 661);
        assert_eq!(offset_of!(BallastAccount, reserved), 669);
        assert_eq!(offset_of!(PendingSettings, effective_at), 1);
        assert_eq!(offset_of!(PendingSettings, settings), 9);
        assert_eq!(offset_of!(VenueSlot, config_version), 1);
        assert_eq!(offset_of!(VenueSlot, config), 8);
    }

    #[test]
    fn a_new_account_has_only_its_owner_number_bump_and_settings() {
        let settings = SettingsData::from(&crate::state::settings::tests::sample());
        let account = BallastAccount::new([7; 32], 3, 251, settings);
        let mut expected = BallastAccount::zeroed();
        expected.discriminator = DISCRIMINATOR;
        expected.version = VERSION;
        expected.bump = 251;
        expected.index = 3.into();
        expected.owner = [7; 32];
        expected.settings = settings;
        assert_eq!(account, expected);
        assert_eq!(account.pending, PendingSettings::NONE);
        assert_eq!(account.lending, VenueSlot::zeroed());
        assert_eq!(account.trading, VenueSlot::zeroed());
    }

    #[test]
    fn layouts_need_no_alignment() {
        assert_eq!(align_of::<BallastAccount>(), 1);
    }

    #[test]
    fn seeds_are_the_documented_ones() {
        let mut account = BallastAccount::zeroed();
        account.owner = [7; 32];
        account.index = 0x0102.into();
        assert_eq!(
            account.seeds(),
            [b"account".as_slice(), &[7; 32], &[0x02, 0x01]]
        );
    }

    #[test]
    fn each_venue_goes_in_the_slot_of_its_role() {
        use crate::state::venue::tests::{Lending, Trading, lending};

        let mut account = BallastAccount::zeroed();
        account.open_venue(&lending()).unwrap();
        assert_eq!(account.lending.config::<Lending>(), Ok(&lending()));
        assert_eq!(account.trading, VenueSlot::zeroed());
        assert_eq!(account.venue::<Trading>(), Err(BallastError::VenueNotOpen));

        let trading = Trading {
            trader: [5; 32],
            ..Trading::zeroed()
        };
        account.open_venue(&trading).unwrap();
        assert_eq!(account.venue::<Trading>(), Ok(&trading));
        assert_eq!(account.venue::<Lending>(), Ok(&lending()));

        account.venue_mut::<Trading>().unwrap().trader = [6; 32];
        assert_eq!(account.trading.config[..32], [6; 32]);
        assert_eq!(
            account.open_venue(&lending()),
            Err(BallastError::VenueAlreadyOpen)
        );
    }

    #[test]
    fn events_are_counted_from_one_without_wrapping() {
        let mut account = BallastAccount::zeroed();
        assert_eq!(account.next_event_seq(), Ok(1));
        assert_eq!(account.next_event_seq(), Ok(2));
        assert_eq!(account.event_count.get(), 2);

        account.event_count = u64::MAX.into();
        assert_eq!(account.next_event_seq(), Err(BallastError::MathOverflow));
        assert_eq!(account.event_count.get(), u64::MAX);
    }

    #[test]
    fn pending_settings_are_read_back() {
        assert_eq!(PendingSettings::NONE.get(), None);
        let settings = SettingsData::from(&crate::state::settings::tests::sample());
        let pending = PendingSettings::scheduled(settings, 1_700_000_000);
        assert_eq!(pending.get(), Some((settings, 1_700_000_000)));
    }
}
