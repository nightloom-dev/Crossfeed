//! `update_settings` and `apply_settings` on the host: a change toward safety applies at once,
//! a risk-increasing one waits for the delay (invariant 7), and only the owner sends changes.
//! Each change is recorded as an event; a refused call changes nothing and records nothing.

mod common;

use ballast_math::{Bps, Mode, Settings};
use ballast_program::error::BallastError;
use ballast_program::events::{SettingsChange, SettingsChanged};
use ballast_program::state::{PendingSettings, SETTINGS_DELAY_SECONDS, SettingsData};
use common::fixtures::{
    ACCOUNT, OTHER_PROGRAM, STRANGER, apply_settings, ballast, ballast_with, emitting, owner, read,
    settings, settings_changed, state, update_settings,
};
use common::{Account, Entry, NO_EVENTS, Outcome, TestEnv, run};
use pinocchio::program_error::ProgramError;

const NOW: i64 = 1_765_000_000;

fn err(error: BallastError) -> Result<(), ProgramError> {
    Err(error.into())
}

/// A change toward safety: a higher trading minimum tops margin up sooner.
fn safer() -> Settings {
    let mut safer = settings();
    safer.trading.min = Bps::new(70_000);
    safer
}

/// A risk-increasing change: protection off.
fn riskier() -> Settings {
    Settings {
        mode: Mode::Off,
        ..settings()
    }
}

fn scheduled(settings: &Settings, effective_at: i64) -> PendingSettings {
    PendingSettings::scheduled(settings.into(), effective_at)
}

/// The accounts of `update_settings`: the owner's wallet, the Ballast account, the event's.
fn update_accounts(owner: Account, account: Account) -> Vec<Entry> {
    emitting([owner.into(), account.into()])
}

/// The accounts of `apply_settings`: the Ballast account, the event's.
fn apply_accounts(account: Account) -> Vec<Entry> {
    emitting([account.into()])
}

/// The second event of the fixture account, emitted at `NOW`: the first was its creation.
fn second_event(change: SettingsChange, effective_at: i64, settings: &Settings) -> SettingsChanged {
    SettingsChanged::new(
        &ACCOUNT,
        2,
        TestEnv::moment(NOW),
        change,
        effective_at,
        settings.into(),
    )
}

/// Asserts that `outcome` emitted exactly `expected`.
fn assert_emitted(outcome: &Outcome, expected: &SettingsChanged) {
    let emitted: Vec<SettingsChanged> = outcome
        .events
        .iter()
        .map(|data| settings_changed(data))
        .collect();
    assert_eq!(emitted, [*expected]);
}

mod update {
    use super::*;

    /// Threat: T-53.
    #[test]
    fn a_change_toward_safety_applies_at_once() {
        let outcome = run(
            &update_accounts(owner(), ballast(&settings())),
            &update_settings(&safer()),
            &TestEnv::at(NOW),
        );
        assert_eq!(outcome.result, Ok(()));
        let after = read(&outcome.accounts[1]);
        assert_eq!(after.settings.settings(), Ok(safer()));
        assert_eq!(after.pending, PendingSettings::NONE);
        assert_eq!(after.event_count.get(), 2);
        assert_emitted(
            &outcome,
            &second_event(SettingsChange::Applied, NOW, &safer()),
        );
    }

    /// Threat: T-53.
    #[test]
    fn a_risk_increasing_change_waits_for_the_delay() {
        let outcome = run(
            &update_accounts(owner(), ballast(&settings())),
            &update_settings(&riskier()),
            &TestEnv::at(NOW),
        );
        assert_eq!(outcome.result, Ok(()));
        let after = read(&outcome.accounts[1]);
        assert_eq!(after.settings.settings(), Ok(settings()));
        assert_eq!(
            after.pending,
            scheduled(&riskier(), NOW + SETTINGS_DELAY_SECONDS)
        );
        assert_emitted(
            &outcome,
            &second_event(
                SettingsChange::Scheduled,
                NOW + SETTINGS_DELAY_SECONDS,
                &riskier(),
            ),
        );
    }

    /// Threat: T-53.
    #[test]
    fn a_new_change_replaces_the_pending_one_and_restarts_the_delay() {
        let mut lower_slippage_cap = riskier();
        lower_slippage_cap.max_slippage = Bps::new(100);
        let before = state(&settings(), scheduled(&riskier(), NOW - 10));
        let outcome = run(
            &update_accounts(owner(), ballast_with(&before)),
            &update_settings(&lower_slippage_cap),
            &TestEnv::at(NOW),
        );
        assert_eq!(outcome.result, Ok(()));
        let after = read(&outcome.accounts[1]);
        assert_eq!(
            after.pending,
            scheduled(&lower_slippage_cap, NOW + SETTINGS_DELAY_SECONDS)
        );
        assert_emitted(
            &outcome,
            &second_event(
                SettingsChange::Scheduled,
                NOW + SETTINGS_DELAY_SECONDS,
                &lower_slippage_cap,
            ),
        );
    }

    /// Threat: T-53.
    #[test]
    fn sending_the_settings_in_force_cancels_a_pending_change() {
        let before = state(&settings(), scheduled(&riskier(), NOW + 60));
        let outcome = run(
            &update_accounts(owner(), ballast_with(&before)),
            &update_settings(&settings()),
            &TestEnv::at(NOW),
        );
        assert_eq!(outcome.result, Ok(()));
        let after = read(&outcome.accounts[1]);
        assert_eq!(after.settings.settings(), Ok(settings()));
        assert_eq!(after.pending, PendingSettings::NONE);
        assert_emitted(
            &outcome,
            &second_event(SettingsChange::Applied, NOW, &settings()),
        );
    }

    /// Threat: T-53.
    #[test]
    fn a_safe_change_also_clears_a_pending_risky_one() {
        let before = state(&settings(), scheduled(&riskier(), NOW + 60));
        let outcome = run(
            &update_accounts(owner(), ballast_with(&before)),
            &update_settings(&safer()),
            &TestEnv::at(NOW),
        );
        assert_eq!(outcome.result, Ok(()));
        let after = read(&outcome.accounts[1]);
        assert_eq!(after.settings.settings(), Ok(safer()));
        assert_eq!(after.pending, PendingSettings::NONE);
        assert_emitted(
            &outcome,
            &second_event(SettingsChange::Applied, NOW, &safer()),
        );
    }

    /// Threat: T-54.
    #[test]
    fn invalid_settings_are_refused() {
        let mut inverted = settings();
        inverted.trading.target = inverted.trading.max;
        let outcome = run(
            &update_accounts(owner(), ballast(&settings())),
            &update_settings(&inverted),
            &TestEnv::at(NOW),
        );
        assert_eq!(outcome.result, err(BallastError::InvalidTradingBand));
        assert_eq!(outcome.events, NO_EVENTS);
    }

    /// Threat: T-54.
    #[test]
    fn unknown_enumeration_values_are_refused() {
        let mut data = update_settings(&settings());
        data[1] = 7; // the mode byte
        let outcome = run(
            &update_accounts(owner(), ballast(&settings())),
            &data,
            &TestEnv::at(NOW),
        );
        assert_eq!(outcome.result, err(BallastError::UnknownMode));
        assert_eq!(outcome.events, NO_EVENTS);
    }

    #[test]
    fn arguments_of_the_wrong_length_are_refused() {
        let data = update_settings(&safer());
        for bad in [&data[..data.len() - 1], &[data.as_slice(), &[0]].concat()] {
            let outcome = run(
                &update_accounts(owner(), ballast(&settings())),
                bad,
                &TestEnv::at(NOW),
            );
            assert_eq!(outcome.result, err(BallastError::InvalidInstructionData));
            assert_eq!(
                read(&outcome.accounts[1]).settings.settings(),
                Ok(settings())
            );
            assert_eq!(outcome.events, NO_EVENTS);
        }
        assert_eq!(data.len(), 1 + SettingsData::LEN);
    }
}

/// Attacks on `update_settings`: each one leaves the account as it was and emits nothing.
mod update_attacks {
    use super::*;

    fn refused(entries: &[Entry], error: BallastError) {
        let outcome = run(entries, &update_settings(&riskier()), &TestEnv::at(NOW));
        assert_eq!(outcome.result, err(error));
        for (after, entry) in outcome.accounts.iter().zip(entries) {
            if let Entry::Account(before) = entry {
                assert_eq!(after, before, "an account changed although the call failed");
            }
        }
        assert_eq!(outcome.events, NO_EVENTS, "a refused call emitted an event");
    }

    /// Threat: T-09.
    #[test]
    fn a_stranger_cannot_change_the_settings() {
        refused(
            &update_accounts(Account::wallet(STRANGER).signer(), ballast(&settings())),
            BallastError::NotTheOwner,
        );
    }

    /// Threat: T-11.
    #[test]
    fn an_account_of_another_program_is_refused() {
        // The same bytes, owned by another program: data alone proves nothing.
        let mut forged = ballast(&settings());
        forged.owner = OTHER_PROGRAM;
        refused(
            &update_accounts(owner(), forged),
            BallastError::WrongAccountOwner,
        );
    }

    /// Threat: T-11.
    #[test]
    fn an_account_that_is_not_a_ballast_account_is_refused() {
        let mut other_type = ballast(&settings());
        other_type.data[0] ^= 1;
        refused(
            &update_accounts(owner(), other_type),
            BallastError::WrongAccountType,
        );

        let mut short = ballast(&settings());
        short.data.pop();
        refused(
            &update_accounts(owner(), short),
            BallastError::WrongAccountType,
        );
    }

    /// Threat: T-11.
    #[test]
    fn an_account_of_an_unknown_version_is_refused() {
        let mut newer = ballast(&settings());
        newer.data[8] = 2;
        refused(
            &update_accounts(owner(), newer),
            BallastError::UnsupportedAccountVersion,
        );
    }

    /// Threat: T-11.
    #[test]
    fn the_owner_wallet_cannot_stand_in_for_the_account() {
        // The same writable wallet passed twice, as a fee payer would be.
        refused(
            &emitting([owner().writable().into(), Entry::Duplicate(0)]),
            BallastError::WrongAccountOwner,
        );
    }
}

mod apply {
    use super::*;

    fn pending_riskier() -> Account {
        ballast_with(&state(&settings(), scheduled(&riskier(), NOW)))
    }

    /// Threat: T-21.
    #[test]
    fn pending_settings_apply_once_due_and_anyone_may_apply_them() {
        // No signer at all: the account and the event's accounts are all there is.
        let outcome = run(
            &apply_accounts(pending_riskier()),
            &apply_settings(),
            &TestEnv::at(NOW),
        );
        assert_eq!(outcome.result, Ok(()));
        let after = read(&outcome.accounts[0]);
        assert_eq!(after.settings.settings(), Ok(riskier()));
        assert_eq!(after.pending, PendingSettings::NONE);
        assert_eq!(after.event_count.get(), 2);
        assert_emitted(
            &outcome,
            &second_event(SettingsChange::AppliedAfterDelay, NOW, &riskier()),
        );
    }

    #[test]
    fn the_event_records_when_the_delay_ended_and_when_the_settings_were_applied() {
        let late = ballast_with(&state(&settings(), scheduled(&riskier(), NOW - 100)));
        let outcome = run(&apply_accounts(late), &apply_settings(), &TestEnv::at(NOW));
        assert_eq!(outcome.result, Ok(()));
        let event = settings_changed(&outcome.events[0]);
        assert_eq!(event.effective_at.get(), NOW - 100);
        assert_eq!(event.header.unix_timestamp.get(), NOW);
    }

    /// Threat: T-21.
    #[test]
    fn pending_settings_do_not_apply_a_second_early() {
        let outcome = run(
            &apply_accounts(pending_riskier()),
            &apply_settings(),
            &TestEnv::at(NOW - 1),
        );
        assert_eq!(outcome.result, err(BallastError::SettingsNotDue));
        assert_eq!(
            read(&outcome.accounts[0]).settings.settings(),
            Ok(settings())
        );
        assert_eq!(outcome.events, NO_EVENTS);
    }

    /// Threat: T-21.
    #[test]
    fn there_must_be_something_to_apply() {
        let outcome = run(
            &apply_accounts(ballast(&settings())),
            &apply_settings(),
            &TestEnv::at(NOW),
        );
        assert_eq!(outcome.result, err(BallastError::NoPendingSettings));
        assert_eq!(outcome.events, NO_EVENTS);
    }

    /// Threat: T-21.
    #[test]
    fn a_cancelled_change_cannot_be_applied() {
        let cancel = run(
            &update_accounts(owner(), pending_riskier()),
            &update_settings(&settings()),
            &TestEnv::at(NOW - 100),
        );
        assert_eq!(cancel.result, Ok(()));
        let later = run(
            &apply_accounts(cancel.accounts[1].clone()),
            &apply_settings(),
            &TestEnv::at(NOW + SETTINGS_DELAY_SECONDS),
        );
        assert_eq!(later.result, err(BallastError::NoPendingSettings));
        assert_eq!(later.events, NO_EVENTS);
    }

    #[test]
    fn a_read_only_or_foreign_account_is_refused() {
        let outcome = run(
            &apply_accounts(pending_riskier().read_only()),
            &apply_settings(),
            &TestEnv::at(NOW),
        );
        assert_eq!(outcome.result, err(BallastError::NotWritable));

        let mut forged = pending_riskier();
        forged.owner = OTHER_PROGRAM;
        let outcome = run(
            &apply_accounts(forged),
            &apply_settings(),
            &TestEnv::at(NOW),
        );
        assert_eq!(outcome.result, err(BallastError::WrongAccountOwner));
        assert_eq!(ACCOUNT, outcome.accounts[0].key);
        assert_eq!(outcome.events, NO_EVENTS);
    }

    /// Threat: T-73.
    #[test]
    fn a_caller_cannot_apply_without_the_event() {
        // Anyone may call this; leaving the event out or faking its accounts is refused.
        let outcome = run(
            &[pending_riskier().into()],
            &apply_settings(),
            &TestEnv::at(NOW),
        );
        assert_eq!(outcome.result, err(BallastError::WrongAccountCount));

        let mut entries = apply_accounts(pending_riskier());
        entries[1] = Account::wallet(STRANGER).into();
        let outcome = run(&entries, &apply_settings(), &TestEnv::at(NOW));
        assert_eq!(outcome.result, err(BallastError::WrongAddress));
        assert_eq!(
            read(&outcome.accounts[0]).settings.settings(),
            Ok(settings())
        );
        assert_eq!(outcome.events, NO_EVENTS);
    }
}

/// Invariant 7 over random settings: whatever the owner sends, a risk-increasing change never
/// takes effect before the delay, and a change toward safety never waits. Every step that
/// succeeds is recorded, in order.
#[allow(
    clippy::arithmetic_side_effects,
    reason = "sums of small bounded ranges and of the delay with a fixed time; none overflows"
)]
mod timelock_properties {
    use ballast_math::{DeleverageOrder, LendingBand, TradingBand, Usd};
    use proptest::prelude::*;
    use proptest::sample::select;

    use super::*;

    fn valid_settings() -> impl Strategy<Value = Settings> {
        (
            (
                select(&[Mode::Off, Mode::WarnOnly, Mode::Protect][..]),
                select(&[DeleverageOrder::TradingFirst, DeleverageOrder::LendingFirst][..]),
            ),
            (10_001u32..200_000, 1u32..50_000, 1u32..50_000),
            (1u32..9_000, 1u32..999, 1u32..10_000),
            (0u32..=1_000, 0i64..1_000_000_000_000),
        )
            .prop_map(
                |((mode, order), (min, up, top), (target, gap, cap), (slippage, threshold))| {
                    Settings {
                        mode,
                        trading: TradingBand {
                            min: Bps::new(min),
                            target: Bps::new(min + up),
                            max: Bps::new(min + up + top),
                        },
                        lending: LendingBand {
                            target: Bps::new(target),
                            trigger: Bps::new(target + gap),
                            borrow_cap_ltv: Bps::new(cap.min(9_999)),
                        },
                        return_threshold: Usd::from_micros(threshold),
                        max_slippage: Bps::new(slippage),
                        deleverage_order: order,
                    }
                },
            )
    }

    proptest! {
        /// Threat: T-53.
        #[test]
        fn a_risky_change_waits_and_a_safe_one_does_not(
            current in valid_settings(),
            new in valid_settings(),
            early in 1i64..SETTINGS_DELAY_SECONDS,
        ) {
            prop_assume!(current.validate().is_ok() && new.validate().is_ok());
            let sent = run(
                &update_accounts(owner(), ballast(&current)),
                &update_settings(&new),
                &TestEnv::at(NOW),
            );
            prop_assert_eq!(sent.result, Ok(()));
            let after = read(&sent.accounts[1]);
            let event = settings_changed(&sent.events[0]);
            prop_assert_eq!(event.header.seq.get(), 2);
            prop_assert_eq!(event.settings, SettingsData::from(&new));
            if current.is_risk_increase_to(&new) {
                prop_assert_eq!(after.settings.settings(), Ok(current));
                prop_assert_eq!(after.pending, scheduled(&new, NOW + SETTINGS_DELAY_SECONDS));
                prop_assert_eq!(event.change, SettingsChange::Scheduled as u8);

                let too_early = run(
                    &apply_accounts(sent.accounts[1].clone()),
                    &apply_settings(),
                    &TestEnv::at(NOW + SETTINGS_DELAY_SECONDS - early),
                );
                prop_assert_eq!(too_early.result, err(BallastError::SettingsNotDue));
                prop_assert_eq!(too_early.events, NO_EVENTS);
                let due = run(
                    &apply_accounts(sent.accounts[1].clone()),
                    &apply_settings(),
                    &TestEnv::at(NOW + SETTINGS_DELAY_SECONDS),
                );
                prop_assert_eq!(due.result, Ok(()));
                prop_assert_eq!(read(&due.accounts[0]).settings.settings(), Ok(new));
                let applied = settings_changed(&due.events[0]);
                prop_assert_eq!(applied.header.seq.get(), 3);
                prop_assert_eq!(applied.change, SettingsChange::AppliedAfterDelay as u8);
            } else {
                prop_assert_eq!(after.settings.settings(), Ok(new));
                prop_assert_eq!(after.pending, PendingSettings::NONE);
                prop_assert_eq!(event.change, SettingsChange::Applied as u8);
            }
        }
    }
}
