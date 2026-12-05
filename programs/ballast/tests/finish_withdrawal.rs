//! `finish_withdrawal` on the host (ADR 0009): when it repays with a payout it finds, when it
//! notes a payout it misses, when it clears the record without one, and what it refuses.
//!
//! Off-chain a CPI does nothing: Ember unwraps nothing and klend repays nothing, so a payout
//! found reads as unwrapped and repaid zero, as a payout never found does. What the venues do
//! with the amounts needs the venues themselves: the fork, with an SBF build (ADR 0003).
#![allow(
    clippy::indexing_slicing,
    clippy::unwrap_used,
    reason = "test fixtures: a bad index or a fixture that does not build is a test bug, and \
              panics"
)]

mod common;

use ballast_math::{Mode, Settings};
use ballast_program::error::BallastError;
use ballast_program::events::{Header, WithdrawalFinished, WithdrawalUnpaid};
use ballast_program::guard;
use ballast_program::instruction::Tag;
use ballast_program::instructions::finish_withdrawal::PAYOUT_WINDOW_SLOTS;
use ballast_program::state::{AutopilotWithdrawal, PendingWithdrawal};
use ballast_program::venues::phoenix::PhoenixError;
use ballast_program::venues::phoenix::address::{ETERNAL, PHOENIX_USDC_MINT, USDC_MINT};
use common::autopilot::{
    self, KEEPER, REPAID, Request, Venues, our_request, our_withdrawal, recorded,
};
use common::fixtures::{ACCOUNT, event, read, settings, without_arguments};
use common::kamino;
use common::{Account, Entry, NO_EVENTS, Outcome, TestEnv, run};
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;

const NOW: i64 = 1_765_000_000;

/// The remedies that record a withdrawal.
const REMEDIES: [Tag; 2] = [Tag::RepayLending, Tag::ReturnExcess];

/// The accounts of `finish_withdrawal` with `venues`.
fn accounts(venues: &Venues) -> Vec<Account> {
    autopilot::accounts(Tag::FinishWithdrawal, venues)
}

/// The accounts of `finish_withdrawal` with the account recording `record` and the payout
/// account holding `held`.
fn finishing(record: PendingWithdrawal, held: u64) -> Vec<Account> {
    accounts(&Venues::finishing(record, held))
}

/// Runs `finish_withdrawal` on `accounts`.
fn finish(accounts: &[Account]) -> Outcome {
    let env = TestEnv::at(NOW);
    let entries: Vec<Entry> = accounts.iter().cloned().map(Entry::from).collect();
    run(&entries, &without_arguments(Tag::FinishWithdrawal), &env)
}

/// Where `finish_withdrawal` takes the account named `name`.
fn place(name: &str) -> usize {
    Tag::FinishWithdrawal
        .accounts()
        .iter()
        .position(|spec| spec.name == name)
        .unwrap()
}

/// Asserts that `outcome` is refused with `error`, changed nothing of `accounts`, and emitted
/// nothing.
fn assert_refused(outcome: &Outcome, accounts: &[Account], error: impl Into<ProgramError>) {
    assert_eq!(outcome.result, Err(error.into()));
    assert_eq!(outcome.accounts, accounts);
    assert_eq!(outcome.events, NO_EVENTS);
}

/// The withdrawal the account records after `outcome`.
fn record_after(outcome: &Outcome) -> Option<AutopilotWithdrawal> {
    read(&outcome.accounts[place("account")]).withdrawal.get()
}

/// Asserts that `header` is of the account's second event, in this instruction.
fn assert_second_event(header: &Header) {
    assert_eq!(header.account, ACCOUNT);
    // The fixtures' account has counted one event.
    assert_eq!(header.seq.get(), 2);
    assert_eq!(header.slot.get(), TestEnv::SLOT);
    assert_eq!(header.unix_timestamp.get(), NOW);
}

/// The `WithdrawalFinished` event of `outcome`, which succeeded, its only one; asserts that
/// the record is cleared and the event counted.
fn finished(outcome: &Outcome) -> WithdrawalFinished {
    assert_eq!(outcome.result, Ok(()));
    assert_eq!(outcome.events.len(), 1);
    assert_eq!(record_after(outcome), None);
    let state = read(&outcome.accounts[place("account")]);
    assert_eq!(state.withdrawal, PendingWithdrawal::NONE);
    assert_eq!(state.event_count.get(), 2);
    let event: WithdrawalFinished = event(&outcome.events[0]);
    assert_second_event(&event.header);
    event
}

/// The `WithdrawalUnpaid` event of `outcome`, which succeeded, its only one.
fn unpaid(outcome: &Outcome) -> WithdrawalUnpaid {
    assert_eq!(outcome.result, Ok(()));
    assert_eq!(outcome.events.len(), 1);
    let event: WithdrawalUnpaid = event(&outcome.events[0]);
    assert_second_event(&event.header);
    event
}

/// The autopilot's withdrawal of [`REPAID`], its payout first missed `slots` ago.
fn missed(slots: u64) -> PendingWithdrawal {
    recorded(
        REPAID,
        TestEnv::SLOT - 200,
        Some(TestEnv::SLOT.checked_sub(slots).unwrap()),
        Tag::RepayLending,
    )
}

/// Threat: T-42.
#[test]
fn a_payout_found_is_unwrapped_and_repays_lending() {
    for remedy in REMEDIES {
        let record = recorded(REPAID, TestEnv::SLOT - 20, None, remedy);
        let outcome = finish(&finishing(record, REPAID));
        let event = finished(&outcome);
        assert_eq!(event.caller, KEEPER);
        assert_eq!(event.remedy, remedy as u8);
        assert_eq!(event.requested.get(), REPAID);
        // Off-chain Ember unwraps nothing, so nothing reached the account to repay with.
        assert_eq!((event.unwrapped.get(), event.repaid.get()), (0, 0));
    }
}

/// Threat: T-42.
#[test]
fn the_payout_may_be_in_any_token_account_of_the_accounts() {
    // Whoever runs the crank names where Phoenix pays: the account's associated token account
    // of the wrapped USDC, or another the account owns.
    for payout in [
        autopilot::payout_account(REPAID + 1),
        autopilot::wrapped_usdc_at([0x7E; 32], REPAID),
    ] {
        let venues = Venues {
            payout,
            ..Venues::finishing(our_withdrawal(), 0)
        };
        let outcome = finish(&accounts(&venues));
        assert_eq!(finished(&outcome).requested.get(), REPAID);
    }
}

/// Threat: T-04, T-17.
#[test]
fn a_payout_account_not_the_accounts_is_refused() {
    let other: Pubkey = [0x7E; 32];
    for payout in [
        // Another wallet's.
        Account::token(other, PHOENIX_USDC_MINT, [0x99; 32], REPAID),
        // The account's, of USDC itself.
        Account::token(other, USDC_MINT, ACCOUNT, REPAID),
        // Not a token account.
        Account::owned(other, ACCOUNT, vec![0; 165]),
    ] {
        let venues = Venues {
            payout,
            ..Venues::finishing(our_withdrawal(), 0)
        };
        let accounts = accounts(&venues);
        let outcome = finish(&accounts);
        assert_refused(&outcome, &accounts, PhoenixError::WrongTokenAccount);
    }
}

/// Threat: T-42.
#[test]
fn the_first_miss_starts_the_window() {
    for held in [0, REPAID - 1] {
        let outcome = finish(&finishing(our_withdrawal(), held));
        let event = unpaid(&outcome);
        assert_eq!(event.caller, KEEPER);
        assert_eq!(event.remedy, Tag::RepayLending as u8);
        assert_eq!(event.requested.get(), REPAID);
        assert_eq!(
            event.clearable_from.get(),
            TestEnv::SLOT + PAYOUT_WINDOW_SLOTS
        );
        // The record stays, the miss noted.
        let noted = AutopilotWithdrawal {
            unpaid_since: Some(TestEnv::SLOT),
            ..our_withdrawal().get().unwrap()
        };
        assert_eq!(record_after(&outcome), Some(noted));
        assert_eq!(
            read(&outcome.accounts[place("account")]).event_count.get(),
            2
        );
    }
}

/// Threat: T-42.
#[test]
fn the_record_waits_out_the_window_after_a_miss() {
    for slots in [0, 1, PAYOUT_WINDOW_SLOTS - 1] {
        let accounts = finishing(missed(slots), 0);
        let outcome = finish(&accounts);
        assert_refused(&outcome, &accounts, BallastError::PayoutNotFound);
    }
}

/// Threat: T-42, T-76.
#[test]
fn after_the_window_the_record_is_cleared_without_the_payout() {
    for slots in [PAYOUT_WINDOW_SLOTS, TestEnv::SLOT - 1] {
        let outcome = finish(&finishing(missed(slots), REPAID - 1));
        let event = finished(&outcome);
        assert_eq!(event.requested.get(), REPAID);
        assert_eq!((event.unwrapped.get(), event.repaid.get()), (0, 0));
    }
}

/// Threat: T-42.
#[test]
fn a_payout_found_after_a_miss_is_still_repaid() {
    let outcome = finish(&finishing(missed(10), REPAID));
    assert_eq!(finished(&outcome).requested.get(), REPAID);
}

/// Threat: T-28.
#[test]
fn there_is_nothing_to_finish_without_a_withdrawal_of_the_autopilots() {
    let accounts = finishing(PendingWithdrawal::NONE, REPAID);
    let outcome = finish(&accounts);
    assert_refused(&outcome, &accounts, BallastError::NoPendingWithdrawal);
}

/// Threat: T-42.
#[test]
fn a_request_still_in_the_queue_is_not_paid_yet() {
    let in_queue = |requests: &[Request]| Venues {
        queue: autopilot::withdraw_queue(requests),
        ..Venues::finishing(our_withdrawal(), REPAID)
    };
    // The trader's request, waiting for the crank: whatever the payout account holds is not
    // its payout yet.
    let accounts = accounts(&in_queue(&[our_request(REPAID)]));
    let outcome = finish(&accounts);
    assert_refused(&outcome, &accounts, BallastError::WithdrawalNotPaid);

    // Another trader's request is not the account's.
    let theirs = Request {
        trader: [0x99; 32],
        ..our_request(REPAID)
    };
    let outcome = finish(&self::accounts(&in_queue(&[theirs])));
    assert_eq!(finished(&outcome).requested.get(), REPAID);
}

/// Threat: T-42.
#[test]
fn a_withdrawal_is_finished_in_every_mode() {
    // A decision taken under `Protect` is completed even after the owner turned it off.
    for mode in [Mode::Off, Mode::WarnOnly, Mode::Protect] {
        let mut venues = Venues::finishing(our_withdrawal(), REPAID);
        venues.state.settings = (&Settings { mode, ..settings() }).into();
        let outcome = finish(&accounts(&venues));
        assert_eq!(finished(&outcome).requested.get(), REPAID);
    }
}

/// Threat: T-56.
#[test]
fn a_withdrawal_is_finished_on_a_closed_obligation() {
    // klend closed the obligation: nothing to repay, and the payout stays in the account.
    let venues = Venues {
        obligation: Account::nothing(kamino::OBLIGATION).writable(),
        ..Venues::finishing(our_withdrawal(), REPAID)
    };
    let outcome = finish(&accounts(&venues));
    assert_eq!(finished(&outcome).repaid.get(), 0);
}

/// Threat: T-04.
#[test]
fn the_usdc_account_is_the_accounts_associated_one() {
    let mut accounts = finishing(our_withdrawal(), REPAID);
    accounts[place("usdc_account")] = Account::token([0x7F; 32], USDC_MINT, ACCOUNT, 1);
    let outcome = finish(&accounts);
    assert_refused(&outcome, &accounts, BallastError::WrongAddress);
}

#[test]
fn a_finish_takes_no_arguments() {
    let accounts = finishing(our_withdrawal(), REPAID);
    let env = TestEnv::at(NOW);
    let entries: Vec<Entry> = accounts.iter().cloned().map(Entry::from).collect();
    let outcome = run(&entries, &[Tag::FinishWithdrawal as u8, 0], &env);
    assert_refused(&outcome, &accounts, BallastError::InvalidInstructionData);
}

/// Threat: T-29, T-31, T-33.
#[test]
fn a_finish_runs_at_the_top_level_among_what_a_keeper_needs() {
    let own = (ballast_program::ID, vec![Tag::FinishWithdrawal as u8]);
    let in_transaction = |instructions: &[(Pubkey, Vec<u8>)], current: u16| {
        accounts(&Venues {
            sysvar: autopilot::instructions_sysvar(instructions, current),
            ..Venues::finishing(our_withdrawal(), REPAID)
        })
    };
    // After the crank that pays it and beside the remedies, as a keeper sends it.
    let compute_budget = (guard::COMPUTE_BUDGET_ID, vec![2, 0, 0, 0, 0]);
    let crank = (
        ETERNAL,
        phoenix_rise_ix::discriminants::PhoenixInstruction::ConsumeWithdrawQueue
            .discriminant()
            .to_vec(),
    );
    let remedy = (ballast_program::ID, vec![Tag::RepayLending as u8]);
    let accounts = in_transaction(&[compute_budget, crank, own.clone(), remedy], 2);
    let outcome = finish(&accounts);
    assert_eq!(finished(&outcome).requested.get(), REPAID);

    // Anything else could move the venues around it.
    let foreign = ([0x77; 32], vec![1, 2, 3]);
    let accounts = in_transaction(&[foreign, own.clone()], 1);
    let outcome = finish(&accounts);
    assert_refused(&outcome, &accounts, BallastError::ForeignInstruction);
    // The owner's instructions too: a keeper needs none.
    let owner = (ballast_program::ID, vec![Tag::WithdrawMargin as u8]);
    let accounts = in_transaction(&[owner, own.clone()], 1);
    let outcome = finish(&accounts);
    assert_refused(&outcome, &accounts, BallastError::ForeignInstruction);

    // Called by another program.
    let caller = ([0x77; 32], vec![Tag::FinishWithdrawal as u8]);
    let accounts = in_transaction(&[caller, own], 0);
    let outcome = finish(&accounts);
    assert_refused(&outcome, &accounts, BallastError::CalledByProgram);
}

/// Threat: T-86, T-33.
#[test]
fn a_finish_runs_beside_lighthouses_assertions() {
    let own = (ballast_program::ID, vec![Tag::FinishWithdrawal as u8]);
    let in_transaction = |instructions: &[(Pubkey, Vec<u8>)], current: u16| {
        accounts(&Venues {
            sysvar: autopilot::instructions_sysvar(instructions, current),
            ..Venues::finishing(our_withdrawal(), REPAID)
        })
    };
    // As a wallet signs it: an account written to Lighthouse's memory before, a change
    // asserted against it after, and the clock.
    let write = (
        guard::LIGHTHOUSE_ID,
        vec![0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0],
    );
    let delta = (guard::LIGHTHOUSE_ID, vec![4, 0, 0]);
    let clock = (
        guard::LIGHTHOUSE_ID,
        vec![15, 1, 4, 128, 202, 17, 107, 0, 0, 0, 0, 3],
    );
    let compute_budget = (guard::COMPUTE_BUDGET_ID, vec![2, 0, 0, 0, 0]);
    let accounts = in_transaction(&[compute_budget, write, own.clone(), delta, clock], 2);
    let outcome = finish(&accounts);
    assert_eq!(finished(&outcome).requested.get(), REPAID);

    // A program whose address differs from Lighthouse's by a bit is anyone's.
    let mut like = guard::LIGHTHOUSE_ID;
    like[31] ^= 1;
    let accounts = in_transaction(&[(like, vec![15]), own.clone()], 1);
    let outcome = finish(&accounts);
    assert_refused(&outcome, &accounts, BallastError::ForeignInstruction);

    // Lighthouse may run beside it, not call it.
    let caller = (guard::LIGHTHOUSE_ID, vec![Tag::FinishWithdrawal as u8]);
    let accounts = in_transaction(&[caller, own], 0);
    let outcome = finish(&accounts);
    assert_refused(&outcome, &accounts, BallastError::CalledByProgram);
}

/// Threat: T-42, T-66.
#[test]
fn anyone_may_finish_a_withdrawal() {
    let mut accounts = finishing(our_withdrawal(), REPAID);
    let stranger: Pubkey = [0x5E; 32];
    accounts[place("caller")] = Account::wallet(stranger).signer();
    let outcome = finish(&accounts);
    assert_eq!(finished(&outcome).caller, stranger);
}
