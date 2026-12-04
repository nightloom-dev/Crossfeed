//! Events: what each instruction did, recorded as a call from this program to itself
//! (ADR 0005).
//!
//! An instruction emits its event as its last step: a CPI to this program whose data is
//! [`TAG`] and then the event, signed by [`AUTHORITY`]. Only this program can sign as
//! [`AUTHORITY`], and only in a call it makes itself, so an inner instruction to this program
//! signed by it was written by this program. Readers find events among a transaction's inner
//! instructions, which are never cut short. Logs are, silently, so events are not logged.
//!
//! The format is Anchor's, so tools that read Anchor events from an IDL can read these: the
//! tag is Anchor's `EVENT_IX_TAG` in little-endian order, and each event begins with the first
//! eight bytes of sha256("event:<Name>"). The fields follow packed and little-endian, which is
//! how Borsh lays out fixed-size fields.
//!
//! Every event begins with a [`Header`]. A new field goes at the end of an event and raises
//! its [`Event::VERSION`]; any other change makes a new event under a new name. Values of the
//! enumerations in events are only ever appended.

use bytemuck::{Pod, Zeroable};
use pinocchio::pubkey::Pubkey;

use crate::buffer;
use crate::clock::Now;
use crate::instruction::AccountSpec;
use crate::state::SettingsData;
use crate::state::pod::{PodI64, PodU64};

/// The first bytes of an event's CPI data: sha256("anchor:event")[..8] sent little-endian, as
/// Anchor sends its `EVENT_IX_TAG`. No instruction tag is `0xE4`.
pub const TAG: [u8; 8] = [0xE4, 0x45, 0xA5, 0x2E, 0x51, 0xCB, 0x9A, 0x1D];

/// The seed of [`AUTHORITY`].
pub const AUTHORITY_SEED: &[u8] = b"__event_authority";

/// The bump of [`AUTHORITY`], the canonical one under [`crate::ID`]. It changes with the
/// program's address; a test checks it.
pub const AUTHORITY_BUMP: u8 = 255;

/// The event authority: the program address that signs every event. Nothing creates it.
pub const AUTHORITY: Pubkey =
    pinocchio_pubkey::derive_address_const(&[AUTHORITY_SEED], Some(AUTHORITY_BUMP), &crate::ID);

/// The event authority in an instruction that emits, second to last in its accounts.
pub const AUTHORITY_ACCOUNT: AccountSpec = AccountSpec::new(
    "event_authority",
    "the event authority, which signs the instruction's events",
)
.at(AUTHORITY);

/// This program in an instruction that emits, last in its accounts: its events call it.
pub const PROGRAM_ACCOUNT: AccountSpec = AccountSpec::new(
    "program",
    "this program, which the instruction's events call",
)
.at(crate::ID);

/// An event: a fixed layout that begins with a [`Header`].
pub trait Event: Pod {
    /// The event's name, which its discriminator is made from.
    const NAME: &'static str;
    /// The first eight bytes of sha256("event:" + [`Self::NAME`]), Anchor's rule. A test
    /// checks each against its name.
    const DISCRIMINATOR: [u8; 8];
    /// The version of the layout, raised by one with each field added at the end.
    const VERSION: u8;
}

/// What every event begins with.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable)]
#[repr(C)]
pub struct Header {
    /// [`Event::DISCRIMINATOR`] of the event.
    pub discriminator: [u8; 8],
    /// [`Event::VERSION`] of the event.
    pub version: u8,
    /// The Ballast account the event is about.
    pub account: Pubkey,
    /// The account's events so far, this one included: 1 for its first. There are no gaps,
    /// so a reader knows when it has missed one.
    pub seq: PodU64,
    /// The slot of the instruction.
    pub slot: PodU64,
    /// The Unix time the instruction's rules used.
    pub unix_timestamp: PodI64,
}

impl Header {
    /// The header of an event `E` about `account`, its `seq`-th, emitted at `now`.
    #[must_use]
    pub fn of<E: Event>(account: &Pubkey, seq: u64, now: Now) -> Self {
        Self {
            discriminator: E::DISCRIMINATOR,
            version: E::VERSION,
            account: *account,
            seq: seq.into(),
            slot: now.slot.into(),
            unix_timestamp: now.unix_timestamp.into(),
        }
    }
}

/// How an account's settings changed. The values are stable: new ones are appended, and none
/// is reused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum SettingsChange {
    /// The account was created with these settings.
    Created = 1,
    /// The owner sent settings that do not increase risk. They are in force at once, and any
    /// pending change is cleared.
    Applied = 2,
    /// The owner sent riskier settings. They wait for the delay.
    Scheduled = 3,
    /// Pending settings were put in force after their delay.
    AppliedAfterDelay = 4,
}

/// An account's settings changed, or will once their delay has passed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable)]
#[repr(C)]
pub struct SettingsChanged {
    /// The header.
    pub header: Header,
    /// [`SettingsChange`].
    pub change: u8,
    /// From when the settings may be in force: the event's own time for
    /// [`SettingsChange::Created`] and [`SettingsChange::Applied`], the end of the delay for
    /// [`SettingsChange::Scheduled`] and [`SettingsChange::AppliedAfterDelay`].
    pub effective_at: PodI64,
    /// The settings, as the account stores them.
    pub settings: SettingsData,
}

impl Event for SettingsChanged {
    const NAME: &'static str = "SettingsChanged";
    const DISCRIMINATOR: [u8; 8] = [0xF9, 0xCF, 0xA3, 0x02, 0x75, 0x6F, 0x1D, 0xD6];
    const VERSION: u8 = 1;
}

impl SettingsChanged {
    /// The `seq`-th event of `account`, at `now`: `settings` changed as `change` says, in force
    /// from `effective_at`.
    #[must_use]
    pub fn new(
        account: &Pubkey,
        seq: u64,
        now: Now,
        change: SettingsChange,
        effective_at: i64,
        settings: SettingsData,
    ) -> Self {
        Self {
            header: Header::of::<Self>(account, seq, now),
            change: change as u8,
            effective_at: effective_at.into(),
            settings,
        }
    }
}

/// Bytes of the longest event.
pub const MAX_EVENT_LEN: usize = size_of::<SettingsChanged>();

/// Bytes of the CPI data of the longest event: [`TAG`] and the event.
pub const MAX_DATA_LEN: usize = 8 + MAX_EVENT_LEN;

/// The CPI data that emits `event`, at the start of a buffer as long as the longest event's,
/// and its length.
#[must_use]
pub fn data<E: Event>(event: &E) -> ([u8; MAX_DATA_LEN], usize) {
    const {
        assert!(
            size_of::<E>() <= MAX_EVENT_LEN,
            "MAX_EVENT_LEN must be the size of the longest event"
        );
    }
    let mut data = [0; MAX_DATA_LEN];
    let len = buffer::write(&mut data, &[&TAG, bytemuck::bytes_of(event)]);
    (data, len)
}

#[cfg(test)]
mod tests {
    use core::mem::offset_of;

    use sha2::{Digest, Sha256};
    use solana_address::Address;

    use super::*;
    use crate::state::sample_settings as sample;

    fn sha256_prefix(text: &str) -> [u8; 8] {
        let hash = Sha256::digest(text.as_bytes());
        hash.get(..8)
            .and_then(|prefix| prefix.try_into().ok())
            .unwrap()
    }

    #[test]
    fn the_tag_is_anchors_event_tag_little_endian() {
        let mut hash = sha256_prefix("anchor:event");
        hash.reverse();
        assert_eq!(TAG, hash);
        assert!(crate::instruction::Tag::parse(&TAG).is_err());
    }

    #[test]
    fn discriminators_follow_anchors_rule() {
        assert_eq!(
            SettingsChanged::DISCRIMINATOR,
            sha256_prefix(&format!("event:{}", SettingsChanged::NAME))
        );
    }

    #[test]
    fn the_authority_is_the_canonical_address_of_its_seed() {
        let (address, bump) =
            Address::find_program_address(&[AUTHORITY_SEED], &Address::new_from_array(crate::ID));
        assert_eq!(AUTHORITY, address.to_bytes());
        assert_eq!(AUTHORITY_BUMP, bump);
    }

    #[test]
    fn the_header_is_laid_out_as_documented() {
        // ADR 0005 and the readers depend on these offsets: change them only with new names.
        assert_eq!(offset_of!(Header, discriminator), 0);
        assert_eq!(offset_of!(Header, version), 8);
        assert_eq!(offset_of!(Header, account), 9);
        assert_eq!(offset_of!(Header, seq), 41);
        assert_eq!(offset_of!(Header, slot), 49);
        assert_eq!(offset_of!(Header, unix_timestamp), 57);
        assert_eq!(size_of::<Header>(), 65);
        assert_eq!(align_of::<Header>(), 1);
    }

    #[test]
    fn settings_changed_is_laid_out_as_documented() {
        assert_eq!(offset_of!(SettingsChanged, change), 65);
        assert_eq!(offset_of!(SettingsChanged, effective_at), 66);
        assert_eq!(offset_of!(SettingsChanged, settings), 74);
        assert_eq!(size_of::<SettingsChanged>(), 112);
        assert_eq!(align_of::<SettingsChanged>(), 1);
    }

    #[test]
    fn settings_change_values_never_change() {
        let expected = [
            (SettingsChange::Created, 1),
            (SettingsChange::Applied, 2),
            (SettingsChange::Scheduled, 3),
            (SettingsChange::AppliedAfterDelay, 4),
        ];
        for (change, value) in expected {
            assert_eq!(change as u8, value);
        }
    }

    #[test]
    fn an_event_carries_its_header_and_fields() {
        let settings = SettingsData::from(&sample());
        let now = Now {
            slot: 7,
            unix_timestamp: -3,
        };
        let event = SettingsChanged::new(
            &[9; 32],
            42,
            now,
            SettingsChange::Scheduled,
            3_600,
            settings,
        );
        assert_eq!(event.header.discriminator, SettingsChanged::DISCRIMINATOR);
        assert_eq!(event.header.version, 1);
        assert_eq!(event.header.account, [9; 32]);
        assert_eq!(event.header.seq.get(), 42);
        assert_eq!(event.header.slot.get(), 7);
        assert_eq!(event.header.unix_timestamp.get(), -3);
        assert_eq!(event.change, 3);
        assert_eq!(event.effective_at.get(), 3_600);
        assert_eq!(event.settings, settings);
    }

    #[test]
    fn the_cpi_data_is_the_tag_and_the_event() {
        let event = SettingsChanged::new(
            &[9; 32],
            1,
            Now {
                slot: 1,
                unix_timestamp: 1,
            },
            SettingsChange::Created,
            1,
            SettingsData::from(&sample()),
        );
        let (data, len) = data(&event);
        assert_eq!(len, 8 + size_of::<SettingsChanged>());
        assert_eq!(data.get(..8), Some(TAG.as_slice()));
        assert_eq!(data.get(8..len), Some(bytemuck::bytes_of(&event)));
        assert!(data.iter().skip(len).all(|&byte| byte == 0));
    }
}
