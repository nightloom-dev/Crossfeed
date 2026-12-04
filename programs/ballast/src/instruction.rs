//! What a client needs to call an instruction: its tag and its accounts.
//!
//! Instruction data: the first byte names the instruction, the rest are its arguments.
//! Tags are stable: a tag is never reused or renumbered, even after its instruction is removed.
//! Owner instructions take tags from `0x00..=0x3F`, permissionless ones from `0x40..=0x7F`.
//!
//! Each instruction lists its accounts as [`AccountSpec`]s, `ACCOUNTS` in its own module under
//! [`crate::instructions`], next to its arguments. Clients build the list from them, and the
//! references and vectors are generated from them. Host tests check that every instruction
//! refuses an account that breaks its entry.

use pinocchio::pubkey::Pubkey;

use crate::error::BallastError;
use crate::instructions::{apply_settings, create_account, update_settings};

/// An account an instruction takes, at its place in the instruction's list.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AccountSpec {
    /// Its name in clients, references and vectors.
    pub name: &'static str,
    /// What it is.
    pub description: &'static str,
    /// Whether it must sign.
    pub signer: bool,
    /// Whether it must be passed writable.
    pub writable: bool,
    /// The one address it may have, if there is one: a program the instruction calls, or the
    /// event authority.
    pub address: Option<Pubkey>,
}

impl AccountSpec {
    /// An account passed read-only that does not sign, at an address the instruction checks
    /// by other means, if at all.
    #[must_use]
    pub const fn new(name: &'static str, description: &'static str) -> Self {
        Self {
            name,
            description,
            signer: false,
            writable: false,
            address: None,
        }
    }

    /// The same account, signing.
    #[must_use]
    pub const fn signer(self) -> Self {
        Self {
            signer: true,
            ..self
        }
    }

    /// The same account, writable.
    #[must_use]
    pub const fn writable(self) -> Self {
        Self {
            writable: true,
            ..self
        }
    }

    /// The same account, at `address` only.
    #[must_use]
    pub const fn at(self, address: Pubkey) -> Self {
        Self {
            address: Some(address),
            ..self
        }
    }
}

/// Which instruction to run.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Tag {
    /// Owner: create a Ballast account ([`crate::instructions::create_account`]).
    CreateAccount = 0x00,
    /// Owner: change the autopilot settings ([`crate::instructions::update_settings`]).
    UpdateSettings = 0x10,
    /// Anyone: apply pending settings once their delay has passed
    /// ([`crate::instructions::apply_settings`]).
    ApplySettings = 0x40,
}

impl Tag {
    /// Every instruction, in tag order.
    pub const ALL: &[Self] = &[
        Self::CreateAccount,
        Self::UpdateSettings,
        Self::ApplySettings,
    ];

    /// Splits instruction data into the instruction and its arguments.
    ///
    /// # Errors
    /// [`BallastError::UnknownInstruction`] if the data is empty or its first byte names no
    /// instruction.
    pub fn parse(data: &[u8]) -> Result<(Self, &[u8]), BallastError> {
        let (&tag, args) = data.split_first().ok_or(BallastError::UnknownInstruction)?;
        let tag = match tag {
            0x00 => Self::CreateAccount,
            0x10 => Self::UpdateSettings,
            0x40 => Self::ApplySettings,
            _ => return Err(BallastError::UnknownInstruction),
        };
        Ok((tag, args))
    }

    /// Whether anyone may call the instruction, not only the owner.
    #[must_use]
    pub const fn is_permissionless(self) -> bool {
        self as u8 >= 0x40
    }

    /// The instruction's name in clients, references and vectors: the name of its module.
    #[must_use]
    pub const fn name(self) -> &'static str {
        match self {
            Self::CreateAccount => "create_account",
            Self::UpdateSettings => "update_settings",
            Self::ApplySettings => "apply_settings",
        }
    }

    /// The accounts the instruction takes, in order.
    #[must_use]
    pub const fn accounts(self) -> &'static [AccountSpec] {
        match self {
            Self::CreateAccount => &create_account::ACCOUNTS,
            Self::UpdateSettings => &update_settings::ACCOUNTS,
            Self::ApplySettings => &apply_settings::ACCOUNTS,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::events;

    #[test]
    fn tags_never_change() {
        // A changed line here breaks every client that encodes the old tag: add, never edit.
        let expected = [
            (Tag::CreateAccount, 0x00),
            (Tag::UpdateSettings, 0x10),
            (Tag::ApplySettings, 0x40),
        ];
        assert_eq!(expected.map(|(tag, _)| tag).as_slice(), Tag::ALL);
        for (tag, byte) in expected {
            assert_eq!(tag as u8, byte);
            assert_eq!(Tag::parse(&[byte, 9]), Ok((tag, [9].as_slice())));
        }
    }

    #[test]
    fn owner_and_permissionless_tags_keep_to_their_ranges() {
        for &tag in Tag::ALL {
            let range = if tag.is_permissionless() {
                0x40..=0x7F
            } else {
                0x00..=0x3F
            };
            assert!(range.contains(&(tag as u8)), "{tag:?}");
        }
        assert!(!Tag::CreateAccount.is_permissionless());
        assert!(!Tag::UpdateSettings.is_permissionless());
        assert!(Tag::ApplySettings.is_permissionless());
    }

    #[test]
    fn names_are_unique_and_snake_case() {
        let mut names: Vec<&str> = Tag::ALL.iter().map(|tag| tag.name()).collect();
        for name in &names {
            assert!(
                name.bytes()
                    .all(|byte| byte.is_ascii_lowercase() || byte == b'_'),
                "{name}"
            );
        }
        names.sort_unstable();
        names.dedup();
        assert_eq!(names.len(), Tag::ALL.len());
    }

    #[test]
    fn account_names_are_unique_within_an_instruction() {
        for &tag in Tag::ALL {
            let mut names: Vec<&str> = tag.accounts().iter().map(|spec| spec.name).collect();
            names.sort_unstable();
            names.dedup();
            assert_eq!(names.len(), tag.accounts().len(), "{}", tag.name());
        }
    }

    #[test]
    fn the_event_accounts_come_last() {
        // ADR 0005: an instruction that emits takes the event authority and this program last.
        let event_accounts = [events::AUTHORITY_ACCOUNT, events::PROGRAM_ACCOUNT];
        for &tag in Tag::ALL {
            let accounts = tag.accounts();
            let emits = accounts.contains(&events::AUTHORITY_ACCOUNT)
                || accounts.contains(&events::PROGRAM_ACCOUNT);
            if emits {
                assert!(accounts.ends_with(&event_accounts), "{}", tag.name());
            }
        }
    }

    #[test]
    fn an_account_at_a_fixed_address_neither_signs_nor_changes() {
        // Programs and the event authority: no transaction can sign for them, and no
        // instruction writes to them.
        for &tag in Tag::ALL {
            for spec in tag.accounts().iter().filter(|spec| spec.address.is_some()) {
                assert!(
                    !spec.signer && !spec.writable,
                    "{} {}",
                    tag.name(),
                    spec.name
                );
            }
        }
    }

    #[test]
    fn unknown_or_missing_tags_are_refused() {
        assert_eq!(Tag::parse(&[]), Err(BallastError::UnknownInstruction));
        for byte in (0..=u8::MAX).filter(|byte| !Tag::ALL.iter().any(|&tag| tag as u8 == *byte)) {
            assert_eq!(
                Tag::parse(&[byte]),
                Err(BallastError::UnknownInstruction),
                "{byte:#x}"
            );
        }
    }
}
