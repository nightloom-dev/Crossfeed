//! The common attacks of the threat model (`docs/security/threat-model.md`, section 9.1), run
//! against every instruction from its list of accounts ([`Tag::accounts`]).
//!
//! Each instruction has a call that succeeds ([`valid`]). Each test breaks that call in one
//! place at a time: an account that must sign does not, an account the instruction changes is
//! read-only, an account at a fixed address is somewhere else, one account fills two places,
//! an account is missing or extra, the arguments have another length, the program runs under
//! another address. Every such call is refused before it changes anything, and emits nothing.
//!
//! A new instruction gets these tests by adding its successful call to [`valid`]: the match
//! there does not compile until it does.

mod common;

use ballast_math::{Mode, Settings};
use ballast_program::error::BallastError;
use ballast_program::instruction::{AccountSpec, Tag};
use ballast_program::state::{PendingSettings, SETTINGS_DELAY_SECONDS};
use common::fixtures::{
    OTHER_PROGRAM, OWNER, STRANGER, address, apply_settings, ballast, ballast_with, create_account,
    event_authority, nothing_at, owner, program, settings, state, system_program, update_settings,
};
use common::{Account, Entry, NO_EVENTS, Outcome, TestEnv, run, run_as};
use pinocchio::program_error::ProgramError;

const NOW: i64 = 1_765_000_000;

/// A call of an instruction that succeeds.
struct Call {
    tag: Tag,
    accounts: Vec<Account>,
    data: Vec<u8>,
    now: i64,
}

impl Call {
    /// The call's accounts as an instruction's list.
    fn entries(&self) -> Vec<Entry> {
        self.accounts.iter().cloned().map(Entry::from).collect()
    }

    /// Runs the call with `entries` and `data` instead of its own.
    fn run(&self, entries: &[Entry], data: &[u8]) -> Outcome {
        run(entries, data, &TestEnv::at(self.now))
    }

    /// Names the instruction and, for a message, the account at `index`.
    fn at(&self, index: usize) -> String {
        let account = self.specs().get(index).map_or("?", |spec| spec.name);
        format!("{} {account}", self.tag.name())
    }

    fn specs(&self) -> &'static [AccountSpec] {
        self.tag.accounts()
    }
}

/// Settings riskier than [`settings`]: a change to them waits for the delay.
fn riskier() -> Settings {
    Settings {
        mode: Mode::Off,
        ..settings()
    }
}

/// A call of `tag` that succeeds.
fn valid(tag: Tag) -> Call {
    let (accounts, data, now) = match tag {
        Tag::CreateAccount => (
            vec![
                owner().writable(),
                nothing_at(address(&OWNER, 0).0),
                system_program(),
                event_authority(),
                program(),
            ],
            create_account(0, &settings()),
            NOW,
        ),
        Tag::UpdateSettings => (
            vec![owner(), ballast(&settings()), event_authority(), program()],
            update_settings(&riskier()),
            NOW,
        ),
        Tag::ApplySettings => {
            let pending = PendingSettings::scheduled((&riskier()).into(), NOW);
            (
                vec![
                    ballast_with(&state(&settings(), pending)),
                    event_authority(),
                    program(),
                ],
                apply_settings(),
                NOW + SETTINGS_DELAY_SECONDS,
            )
        }
    };
    Call {
        tag,
        accounts,
        data,
        now,
    }
}

/// Every instruction's successful call.
fn every_call() -> impl Iterator<Item = Call> {
    Tag::ALL.iter().map(|&tag| valid(tag))
}

/// The accounts an instruction gets for `entries`, a duplicate being the account it repeats;
/// `None` if a duplicate repeats no earlier entry.
fn resolved(entries: &[Entry]) -> Option<Vec<Account>> {
    let mut accounts: Vec<Account> = Vec::new();
    for entry in entries {
        let account = match entry {
            Entry::Account(account) => account.clone(),
            Entry::Duplicate(index) => accounts.get(usize::from(*index))?.clone(),
        };
        accounts.push(account);
    }
    Some(accounts)
}

/// Asserts that `call` with `entries` and `data` is refused with `error`, or with any error
/// if `error` is `None`, before it changes anything, and emits nothing.
fn assert_refused(
    call: &Call,
    entries: &[Entry],
    data: &[u8],
    error: Option<BallastError>,
    what: &str,
) {
    let outcome = call.run(entries, data);
    match error {
        Some(error) => assert_eq!(outcome.result, Err(ProgramError::from(error)), "{what}"),
        None => assert!(outcome.result.is_err(), "{what}: not refused"),
    }
    assert_eq!(Some(outcome.accounts), resolved(entries), "{what}: changed");
    assert_eq!(outcome.events, NO_EVENTS, "{what}: emitted");
}

/// The successful calls themselves: they pass every account as its entry says, and succeed.
#[test]
fn every_valid_call_succeeds_and_follows_its_list_of_accounts() {
    for call in every_call() {
        assert_eq!(
            call.accounts.len(),
            call.specs().len(),
            "{}",
            call.tag.name()
        );
        for (index, (account, spec)) in call.accounts.iter().zip(call.specs()).enumerate() {
            let what = call.at(index);
            assert_eq!(account.signer, spec.signer, "{what}: signer");
            assert_eq!(account.writable, spec.writable, "{what}: writable");
            if let Some(address) = spec.address {
                assert_eq!(account.key, address, "{what}: address");
            }
        }
        let outcome = call.run(&call.entries(), &call.data);
        assert_eq!(outcome.result, Ok(()), "{}", call.tag.name());
    }
}

/// Threat: T-09.
#[test]
fn each_account_that_signs_must_sign() {
    for call in every_call() {
        for (index, spec) in call.specs().iter().enumerate() {
            if !spec.signer {
                continue;
            }
            let mut entries = call.entries();
            entries[index] = Account {
                signer: false,
                ..call.accounts[index].clone()
            }
            .into();
            let what = call.at(index);
            assert_refused(
                &call,
                &entries,
                &call.data,
                Some(BallastError::MissingSignature),
                &what,
            );
        }
    }
}

/// Threat: T-09.
#[test]
fn each_account_the_instruction_changes_must_be_writable() {
    for call in every_call() {
        for (index, spec) in call.specs().iter().enumerate() {
            if !spec.writable {
                continue;
            }
            let mut entries = call.entries();
            entries[index] = call.accounts[index].clone().read_only().into();
            let what = call.at(index);
            assert_refused(
                &call,
                &entries,
                &call.data,
                Some(BallastError::NotWritable),
                &what,
            );
        }
    }
}

/// A program the instruction calls, or the event authority, at another address.
///
/// Threat: T-05, T-73.
#[test]
fn each_account_at_a_fixed_address_must_be_at_it() {
    for call in every_call() {
        for (index, spec) in call.specs().iter().enumerate() {
            if spec.address.is_none() {
                continue;
            }
            let mut entries = call.entries();
            entries[index] = Account {
                key: STRANGER,
                ..call.accounts[index].clone()
            }
            .into();
            let what = call.at(index);
            assert_refused(
                &call,
                &entries,
                &call.data,
                Some(BallastError::WrongAddress),
                &what,
            );
        }
    }
}

/// No account fills two places: each place is checked for an account of its own.
///
/// Threat: T-08.
#[test]
fn one_account_in_two_places_is_refused() {
    for call in every_call() {
        for later in 1..call.accounts.len() {
            for earlier in 0..later {
                let mut entries = call.entries();
                entries[later] = Entry::Duplicate(u8::try_from(earlier).unwrap());
                let what = format!("{} as {}", call.at(earlier), call.at(later));
                assert_refused(&call, &entries, &call.data, None, &what);
            }
        }
    }
}

/// Threat: T-09.
#[test]
fn missing_or_extra_accounts_are_refused() {
    for call in every_call() {
        let entries = call.entries();
        let name = call.tag.name();
        for count in 0..entries.len() {
            assert_refused(
                &call,
                &entries[..count],
                &call.data,
                Some(BallastError::WrongAccountCount),
                &format!("{name} with {count} accounts"),
            );
        }
        let mut extra = entries;
        extra.push(Account::wallet(STRANGER).into());
        assert_refused(
            &call,
            &extra,
            &call.data,
            Some(BallastError::WrongAccountCount),
            &format!("{name} with an extra account"),
        );
    }
}

/// Threat: T-09.
#[test]
fn arguments_of_another_length_are_refused() {
    for call in every_call() {
        let name = call.tag.name();
        let longer = [call.data.as_slice(), &[0]].concat();
        assert_refused(
            &call,
            &call.entries(),
            &longer,
            Some(BallastError::InvalidInstructionData),
            &format!("{name} with a byte more"),
        );
        // The first byte is the tag: without it, the data names another instruction or none.
        if call.data.len() > 1 {
            let shorter = &call.data[..call.data.len() - 1];
            assert_refused(
                &call,
                &call.entries(),
                shorter,
                Some(BallastError::InvalidInstructionData),
                &format!("{name} with a byte less"),
            );
        }
    }
}

/// Threat: T-61.
#[test]
fn under_another_address_every_instruction_is_refused() {
    for call in every_call() {
        let entries = call.entries();
        let outcome = run_as(&OTHER_PROGRAM, &entries, &call.data, &TestEnv::at(call.now));
        let name = call.tag.name();
        assert_eq!(
            outcome.result,
            Err(ProgramError::from(BallastError::WrongProgramId)),
            "{name}"
        );
        assert_eq!(
            Some(outcome.accounts),
            resolved(&entries),
            "{name}: changed"
        );
        assert_eq!(outcome.events, NO_EVENTS, "{name}: emitted");
    }
}
