//! Events on the host (ADR 0005): the event path accepts only a call signed by the event
//! authority, which only this program can sign for, and changes nothing; an account's events
//! are numbered from 1 without gaps, whichever instruction emits them.

mod common;

use ballast_math::{Bps, Mode, Settings};
use ballast_program::error::BallastError;
use ballast_program::events::{self, SettingsChange};
use ballast_program::state::SETTINGS_DELAY_SECONDS;
use common::fixtures::{
    OTHER_PROGRAM, OWNER, STRANGER, address, apply_settings, create_account, emitting,
    event_authority, nothing_at, owner, read, settings, settings_changed, system_program,
    update_settings,
};
use common::{Account, Entry, NO_EVENTS, TestEnv, run, run_as};
use pinocchio::program_error::ProgramError;

const NOW: i64 = 1_765_000_000;

/// The event authority as the event path receives it in this program's own call: signing.
fn signing_authority() -> Account {
    event_authority().signer()
}

/// Event data: the tag, then bytes the event path does not read.
fn event_data(rest: &[u8]) -> Vec<u8> {
    [events::TAG.as_slice(), rest].concat()
}

/// Asserts that the event path refuses `entries` with `data` with `error`.
fn refused(entries: &[Entry], data: &[u8], error: BallastError) {
    let outcome = run(entries, data, &TestEnv::at(NOW));
    assert_eq!(outcome.result, Err(ProgramError::from(error)));
    assert_eq!(outcome.events, NO_EVENTS);
}

mod path {
    use super::*;

    /// Threat: T-73.
    #[test]
    fn the_programs_own_call_succeeds_and_changes_nothing() {
        for rest in [&[][..], &[1, 2, 3], &[0xFF; 300]] {
            let outcome = run(
                &[signing_authority().into()],
                &event_data(rest),
                &TestEnv::at(NOW),
            );
            assert_eq!(outcome.result, Ok(()), "{} bytes", rest.len());
            assert_eq!(outcome.accounts, [signing_authority()]);
            assert_eq!(outcome.events, NO_EVENTS);
        }
    }

    /// Threat: T-73.
    #[test]
    fn without_the_authoritys_signature_it_fails() {
        // A transaction cannot sign for a program address, so this is every top-level call.
        refused(
            &[event_authority().into()],
            &event_data(&[]),
            BallastError::MissingSignature,
        );
    }

    /// Threat: T-73.
    #[test]
    fn another_signer_is_refused() {
        refused(
            &[Account::wallet(STRANGER).signer().into()],
            &event_data(&[]),
            BallastError::WrongAddress,
        );
    }

    /// Threat: T-73.
    #[test]
    fn it_takes_exactly_the_authority() {
        refused(&[], &event_data(&[]), BallastError::WrongAccountCount);
        refused(
            &[signing_authority().into(), Account::wallet(STRANGER).into()],
            &event_data(&[]),
            BallastError::WrongAccountCount,
        );
    }

    /// Threat: T-73.
    #[test]
    fn data_that_only_begins_like_the_tag_is_an_unknown_instruction() {
        let mut almost = events::TAG;
        almost[7] ^= 1;
        for data in [&events::TAG[..1], &events::TAG[..7], &almost[..]] {
            refused(
                &[signing_authority().into()],
                data,
                BallastError::UnknownInstruction,
            );
        }
    }

    /// Threat: T-73.
    #[test]
    fn under_another_address_events_are_refused_too() {
        let outcome = run_as(
            &OTHER_PROGRAM,
            &[signing_authority().into()],
            &event_data(&[]),
            &TestEnv::at(NOW),
        );
        assert_eq!(
            outcome.result,
            Err(ProgramError::from(BallastError::WrongProgramId))
        );
    }
}

mod sequence {
    use super::*;

    /// Threat: T-73.
    #[test]
    fn an_accounts_events_are_numbered_from_one_without_gaps() {
        let riskier = Settings {
            mode: Mode::Off,
            ..settings()
        };
        let mut safer = riskier;
        safer.trading.min = Bps::new(70_000);
        let (key, _) = address(&OWNER, 0);

        let created = run(
            &emitting([
                owner().writable().into(),
                nothing_at(key).into(),
                system_program().into(),
            ]),
            &create_account(0, &settings()),
            &TestEnv::at(NOW),
        );
        let scheduled = run(
            &emitting([owner().into(), created.accounts[1].clone().into()]),
            &update_settings(&riskier),
            &TestEnv::at(NOW),
        );
        let applied = run(
            &emitting([scheduled.accounts[1].clone().into()]),
            &apply_settings(),
            &TestEnv::at(NOW + SETTINGS_DELAY_SECONDS),
        );
        let tightened = run(
            &emitting([owner().into(), applied.accounts[0].clone().into()]),
            &update_settings(&safer),
            &TestEnv::at(NOW + SETTINGS_DELAY_SECONDS + 1),
        );

        let steps = [
            (&created, SettingsChange::Created, NOW),
            (&scheduled, SettingsChange::Scheduled, NOW),
            (
                &applied,
                SettingsChange::AppliedAfterDelay,
                NOW + SETTINGS_DELAY_SECONDS,
            ),
            (
                &tightened,
                SettingsChange::Applied,
                NOW + SETTINGS_DELAY_SECONDS + 1,
            ),
        ];
        for (seq, (outcome, change, at)) in (1..).zip(steps) {
            assert_eq!(outcome.result, Ok(()), "event {seq}");
            assert_eq!(outcome.events.len(), 1, "event {seq}");
            let event = settings_changed(&outcome.events[0]);
            assert_eq!(event.header.account, key, "event {seq}");
            assert_eq!(event.header.seq.get(), seq);
            assert_eq!(event.header.unix_timestamp.get(), at, "event {seq}");
            assert_eq!(event.change, change as u8, "event {seq}");
        }
        assert_eq!(read(&tightened.accounts[1]).event_count.get(), 4);
    }
}
