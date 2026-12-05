//! The autopilot's remedies on the host (ADR 0009): what each reads, when the rule refuses it,
//! what it checks after, and the event it emits. `top_up_trading`, `repay_lending` and
//! `return_excess`; `finish_withdrawal` has its own file.
//!
//! Off-chain a CPI does nothing: klend refreshes and lends nothing, Ember wraps nothing and
//! Phoenix credits nothing. So the obligation and the reserves read the same before and after,
//! the amount a remedy measures is zero, and a test says what Hawkeye's views return before
//! the action and after it ([`TestEnv::will_return`]). A withdrawal Phoenix neither pays nor
//! queues is refused, so on the host a repayment ends there. What the venues really do with
//! the amounts the rule asks for needs the venues themselves: the fork, with an SBF build
//! (ADR 0003).
#![allow(
    clippy::indexing_slicing,
    clippy::unwrap_used,
    reason = "test fixtures: a bad index or a fixture that does not build is a test bug, and \
              panics"
)]

mod common;

use ballast_math::{Mode, Settings};
use ballast_program::error::BallastError;
use ballast_program::events::{DecisionHealth, Protected};
use ballast_program::guard;
use ballast_program::instruction::Tag;
use ballast_program::state::{BallastAccount, PendingSettings, PendingWithdrawal};
use ballast_program::venues::kamino::{KaminoError, PriceChecks};
use ballast_program::venues::phoenix::PhoenixError;
use common::autopilot::{
    self, ABOVE_MAX, ABOVE_TRIGGER, FREE, KEEPER, Request, Venues, our_request, our_withdrawal,
    views,
};
use common::fixtures::{ACCOUNT, event, read, settings, state, without_arguments};
use common::kamino::{self, HEALTHY, Values, their};
use common::phoenix::{PHOENIX_USDC_ACCOUNT, USDC_ACCOUNT};
use common::{Account, Entry, NO_EVENTS, Outcome, TestEnv, run};
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;

const NOW: i64 = 1_765_000_000;

/// A dollar of USDC, in base units: the unit of a decision.
const USDC: i64 = 1_000_000;

/// The trader below the fixtures' minimum of 600%: $1,000 of equity against $200 of
/// maintenance margin, 500%. Reaching the target of 900% takes $800.
const BELOW: (i64, u64) = (1_000, 200);

/// The trader after the top-up's $800: 900%.
const TOPPED_UP: (i64, u64) = (1_800, 200);

/// Runs `tag` on `accounts`, with Hawkeye's views returning `before`, then `after`.
fn remedy(
    tag: Tag,
    accounts: &[Account],
    before: (i64, u64),
    after: Option<(i64, u64)>,
) -> Outcome {
    remedy_with(tag, accounts, &[views(before.0, before.1)], after)
}

/// Runs `tag` on `accounts`, with Hawkeye's views returning each of `reads`, then `after`.
fn remedy_with(
    tag: Tag,
    accounts: &[Account],
    reads: &[Vec<Vec<u8>>],
    after: Option<(i64, u64)>,
) -> Outcome {
    let env = TestEnv::at(NOW);
    for read in reads {
        common::phoenix::will_view(&env, read);
    }
    if let Some((equity, maintenance)) = after {
        common::phoenix::will_view(&env, &views(equity, maintenance));
    }
    let entries: Vec<Entry> = accounts.iter().cloned().map(Entry::from).collect();
    run(&entries, &without_arguments(tag), &env)
}

/// The top-up's accounts with `venues`.
fn top_up_accounts(venues: &Venues) -> Vec<Account> {
    autopilot::accounts(Tag::TopUpTrading, venues)
}

/// Where `tag` takes the account named `name`.
fn place(tag: Tag, name: &str) -> usize {
    tag.accounts()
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

/// The account's state with `edit` made to it, both venues open.
fn opened_with(edit: impl FnOnce(&mut BallastAccount)) -> BallastAccount {
    let mut state = autopilot::opened();
    edit(&mut state);
    state
}

/// The `Protected` event of `outcome`, its only one.
fn protected(outcome: &Outcome) -> Protected {
    assert_eq!(outcome.events.len(), 1);
    event(&outcome.events[0])
}

/// The decision's lending health, in whole dollars of USDC: collateral, debt, allowed debt,
/// liquidation debt.
fn lending_dollars(health: &DecisionHealth) -> [i64; 4] {
    let lending = &health.lending;
    [
        lending.collateral.get(),
        lending.debt.get(),
        lending.allowed_debt.get(),
        lending.liquidation_debt.get(),
    ]
    .map(|units| units / USDC)
}

/// The decision's trading health, in whole dollars of USDC: equity and maintenance margin.
fn trading_dollars(health: &DecisionHealth) -> [i64; 2] {
    [
        health.trading.equity.get(),
        health.trading.maintenance.get(),
    ]
    .map(|units| units / USDC)
}

#[test]
fn a_top_up_borrows_deposits_and_emits_protected() {
    let accounts = top_up_accounts(&Venues::healthy(Tag::TopUpTrading));
    let outcome = remedy(Tag::TopUpTrading, &accounts, BELOW, Some(TOPPED_UP));
    assert_eq!(outcome.result, Ok(()));
    assert_eq!(outcome.unread_return_data, 0);

    let event = protected(&outcome);
    assert_eq!(event.header.account, ACCOUNT);
    // The account's second event: `create_account`'s was the first.
    assert_eq!(event.header.seq.get(), 2);
    assert_eq!(event.remedy, Tag::TopUpTrading as u8);
    assert_eq!(event.caller, KEEPER);
    // Off-chain nothing moved: the event records what the deposit took from the account.
    assert_eq!(event.amount.get(), 0);
    assert_eq!(event.fraction_bps.get(), 0);
    assert_eq!(event.queued, 0);
    // $10,000 of collateral and $4,000 of debt: the borrow cap of 50% allows $5,000, the
    // nearest of the obligation's $7,000 and the trigger's $6,000, less the unit the read
    // after a borrow may round up.
    let [collateral, debt, _, liquidation] = lending_dollars(&event.before);
    assert_eq!([collateral, debt, liquidation], [10_000, 4_000, 8_000]);
    assert_eq!(event.before.lending.allowed_debt.get(), 5_000 * USDC - 1);
    assert_eq!(trading_dollars(&event.before), [1_000, 200]);
    // klend's accounts read the same after, off-chain; Hawkeye's views say the top-up landed.
    assert_eq!(event.after.lending, event.before.lending);
    assert_eq!(trading_dollars(&event.after), [1_800, 200]);

    // The account counts the event, and nothing else of it changes.
    let mut expected = read(&accounts[1]);
    expected.event_count = 2.into();
    assert_eq!(read(&outcome.accounts[1]), expected);
}

/// Threat: T-20, T-25.
#[test]
fn a_top_up_takes_no_arguments() {
    let accounts = top_up_accounts(&Venues::healthy(Tag::TopUpTrading));
    let env = TestEnv::at(NOW);
    let entries: Vec<Entry> = accounts.iter().cloned().map(Entry::from).collect();
    let data = [Tag::TopUpTrading as u8, 1, 0, 0, 0, 0, 0, 0, 0];
    let outcome = run(&entries, &data, &env);
    assert_refused(&outcome, &accounts, BallastError::InvalidInstructionData);
}

/// Threat: T-23.
#[test]
fn a_top_up_runs_only_while_the_autopilot_protects() {
    for mode in [Mode::Off, Mode::WarnOnly] {
        let off = Settings { mode, ..settings() };
        let venues = Venues {
            state: opened_with(|state| state.settings = (&off).into()),
            ..Venues::healthy(Tag::TopUpTrading)
        };
        let accounts = top_up_accounts(&venues);
        let outcome = remedy(Tag::TopUpTrading, &accounts, BELOW, None);
        assert_refused(&outcome, &accounts, BallastError::AutopilotOff);
    }
}

/// Threat: T-53.
#[test]
fn settings_waiting_for_their_delay_are_not_in_force() {
    // Protection off, waiting: the settings in force still protect.
    let off = Settings {
        mode: Mode::Off,
        ..settings()
    };
    let venues = Venues {
        state: opened_with(|state| {
            state.pending = PendingSettings::scheduled((&off).into(), NOW + 1);
        }),
        ..Venues::healthy(Tag::TopUpTrading)
    };
    let accounts = top_up_accounts(&venues);
    let outcome = remedy(Tag::TopUpTrading, &accounts, BELOW, Some(TOPPED_UP));
    assert_eq!(outcome.result, Ok(()));
}

/// Threat: T-22.
#[test]
fn a_trader_within_its_band_needs_no_top_up() {
    let accounts = top_up_accounts(&Venues::healthy(Tag::TopUpTrading));
    // 750%: between the minimum and the maximum.
    let outcome = remedy(Tag::TopUpTrading, &accounts, (1_500, 200), None);
    assert_refused(&outcome, &accounts, BallastError::NotTriggered);
}

/// Threat: T-22, T-44.
#[test]
fn another_action_belongs_to_another_remedy() {
    let refused = |venues: &Venues, before: (i64, u64)| {
        let accounts = top_up_accounts(venues);
        let outcome = remedy(Tag::TopUpTrading, &accounts, before, None);
        assert_refused(&outcome, &accounts, BallastError::OtherRemedy);
    };
    // Lending above its trigger: $6,500 of debt against $8,000 at liquidation, 81% of the way
    // against 75%. The trader is within its band, so the rule repays or reduces.
    let above_trigger = Values {
        debt: 6_500,
        ..HEALTHY
    };
    refused(&Venues::at(Tag::TopUpTrading, above_trigger), (1_500, 200));
    // The trader below its minimum and nothing to borrow: the obligation at the borrow cap.
    let at_cap = Values {
        debt: 5_000,
        ..HEALTHY
    };
    refused(&Venues::at(Tag::TopUpTrading, at_cap), BELOW);
    // Room for less than the minimum needs: $4,850 of debt leaves $150 under the cap, short
    // of the $200 that reaches 600%.
    let little_room = Values {
        debt: 4_850,
        ..HEALTHY
    };
    refused(&Venues::at(Tag::TopUpTrading, little_room), BELOW);
    // The same when the room is the reserve's: it lends $150.
    let little = Venues {
        debt_reserve: autopilot::debt_reserve_with(|reserve| {
            reserve.liquidity.total_available_amount = 150_000_000;
        }),
        ..Venues::healthy(Tag::TopUpTrading)
    };
    refused(&little, BELOW);
}

/// Threat: T-24, T-36.
#[test]
fn a_lending_venue_without_a_position_to_act_on_lends_nothing() {
    // klend closed the obligation: no position, nothing to borrow against.
    let closed = Venues {
        obligation: Account::nothing(kamino::OBLIGATION).writable(),
        ..Venues::healthy(Tag::TopUpTrading)
    };
    let accounts = top_up_accounts(&closed);
    let outcome = remedy(Tag::TopUpTrading, &accounts, BELOW, None);
    assert_refused(&outcome, &accounts, BallastError::OtherRemedy);

    // The obligation's prices without the checks liquidation needs: read as no position.
    let unchecked = Venues {
        obligation: kamino::obligation_at(HEALTHY, |obligation| {
            obligation.last_update.price_status = PriceChecks::NONE.bits();
        }),
        ..Venues::healthy(Tag::TopUpTrading)
    };
    let accounts = top_up_accounts(&unchecked);
    let outcome = remedy(Tag::TopUpTrading, &accounts, BELOW, None);
    assert_refused(&outcome, &accounts, BallastError::OtherRemedy);
}

/// Threat: T-24.
#[test]
fn a_top_up_reads_only_fresh_health() {
    // Off-chain klend's refresh does nothing, so an obligation of another slot stays stale.
    let stale = Venues {
        obligation: kamino::obligation_at(HEALTHY, |obligation| {
            obligation.last_update.slot = TestEnv::SLOT - 1;
        }),
        ..Venues::healthy(Tag::TopUpTrading)
    };
    let accounts = top_up_accounts(&stale);
    let outcome = remedy_with(Tag::TopUpTrading, &accounts, &[], None);
    assert_refused(&outcome, &accounts, KaminoError::ObligationStale);
}

/// Threat: T-14.
#[test]
fn the_trading_venue_must_be_healthier_after() {
    let accounts = top_up_accounts(&Venues::healthy(Tag::TopUpTrading));
    // Nothing landed.
    let outcome = remedy(Tag::TopUpTrading, &accounts, BELOW, Some(BELOW));
    assert_refused(&outcome, &accounts, BallastError::NotHealthier);
    // More equity against a requirement that grew more: 450%.
    let outcome = remedy(Tag::TopUpTrading, &accounts, BELOW, Some((1_800, 400)));
    assert_refused(&outcome, &accounts, BallastError::NotHealthier);
}

/// Threat: T-42.
#[test]
fn a_top_up_runs_while_a_withdrawal_is_pending() {
    // The autopilot's own withdrawal, recorded.
    let recorded = Venues {
        state: opened_with(|state| {
            state.withdrawal =
                PendingWithdrawal::asked(100_000_000, TestEnv::SLOT, Tag::TopUpTrading as u8);
        }),
        ..Venues::healthy(Tag::TopUpTrading)
    };
    let accounts = top_up_accounts(&recorded);
    let outcome = remedy(Tag::TopUpTrading, &accounts, BELOW, Some(TOPPED_UP));
    assert_eq!(outcome.result, Ok(()));

    // A request of the trader's in Phoenix's queue: $100 and the crank's fee of $0.50 count as
    // paid, before and after.
    let queued = Venues {
        queue: autopilot::withdraw_queue(&[our_request(100_000_000)]),
        ..Venues::healthy(Tag::TopUpTrading)
    };
    let accounts = top_up_accounts(&queued);
    let outcome = remedy(Tag::TopUpTrading, &accounts, BELOW, Some(TOPPED_UP));
    assert_eq!(outcome.result, Ok(()));
    let event = protected(&outcome);
    assert_eq!(event.before.trading.equity.get(), 899_500_000);
    assert_eq!(event.after.trading.equity.get(), 1_699_500_000);
}

/// Threat: T-42.
#[test]
fn another_traders_request_is_not_the_accounts() {
    let theirs = Request {
        trader: [0x99; 32],
        ..our_request(100_000_000)
    };
    let venues = Venues {
        queue: autopilot::withdraw_queue(&[theirs, our_request(0)]),
        ..Venues::healthy(Tag::TopUpTrading)
    };
    let accounts = top_up_accounts(&venues);
    let outcome = remedy(Tag::TopUpTrading, &accounts, BELOW, Some(TOPPED_UP));
    assert_eq!(outcome.result, Ok(()));
    // Only the account's own request of nothing counts, with the crank's fee.
    let event = protected(&outcome);
    assert_eq!(event.before.trading.equity.get(), 999_500_000);
}

/// Threat: T-04, T-17.
#[test]
fn the_token_accounts_are_the_accounts_associated_ones() {
    for (name, elsewhere) in [
        (
            "usdc_account",
            Account::token(
                USDC_ACCOUNT,
                ballast_program::venues::phoenix::address::USDC_MINT,
                ACCOUNT,
                1,
            ),
        ),
        (
            "phoenix_usdc_account",
            Account::token(
                PHOENIX_USDC_ACCOUNT,
                ballast_program::venues::phoenix::address::PHOENIX_USDC_MINT,
                ACCOUNT,
                1,
            ),
        ),
    ] {
        let mut accounts = top_up_accounts(&Venues::healthy(Tag::TopUpTrading));
        accounts[place(Tag::TopUpTrading, name)] = elsewhere;
        let outcome = remedy(Tag::TopUpTrading, &accounts, BELOW, None);
        assert_refused(&outcome, &accounts, BallastError::WrongAddress);
    }
}

/// Threat: T-03.
#[test]
fn the_lending_venue_must_lend_the_usdc_the_trading_venue_takes() {
    let other_dollar = Venues {
        debt_reserve: autopilot::debt_reserve_with(|reserve| {
            reserve.liquidity.mint_pubkey = their([0x21; 32]);
        }),
        ..Venues::healthy(Tag::TopUpTrading)
    };
    let accounts = top_up_accounts(&other_dollar);
    let outcome = remedy(Tag::TopUpTrading, &accounts, BELOW, None);
    assert_refused(&outcome, &accounts, KaminoError::WrongReserveAccount);
}

/// A transaction of `instructions`, running the one at `current`, as the top-up's sysvar.
fn in_transaction(instructions: &[(Pubkey, Vec<u8>)], current: u16) -> Vec<Account> {
    let venues = Venues {
        sysvar: autopilot::instructions_sysvar(instructions, current),
        ..Venues::healthy(Tag::TopUpTrading)
    };
    top_up_accounts(&venues)
}

/// Threat: T-29, T-30, T-31, T-33.
#[test]
fn a_top_up_runs_at_the_top_level_among_what_a_keeper_needs() {
    let top_up = (ballast_program::ID, vec![Tag::TopUpTrading as u8]);
    let compute_budget = (guard::COMPUTE_BUDGET_ID, vec![2, 0, 0, 0, 0]);
    let accounts = in_transaction(&[compute_budget.clone(), top_up.clone()], 1);
    let outcome = remedy(Tag::TopUpTrading, &accounts, BELOW, Some(TOPPED_UP));
    assert_eq!(outcome.result, Ok(()));

    // Anything else in the transaction could act between the read and the action.
    let foreign = ([0x77; 32], vec![1, 2, 3]);
    let accounts = in_transaction(&[foreign, top_up.clone()], 1);
    let outcome = remedy(Tag::TopUpTrading, &accounts, BELOW, None);
    assert_refused(&outcome, &accounts, BallastError::ForeignInstruction);

    // Called by another program: the instruction at the top level is not the top-up.
    let caller = ([0x77; 32], vec![Tag::TopUpTrading as u8]);
    let accounts = in_transaction(&[caller, top_up], 0);
    let outcome = remedy(Tag::TopUpTrading, &accounts, BELOW, None);
    assert_refused(&outcome, &accounts, BallastError::CalledByProgram);
}

/// Threat: T-66.
#[test]
fn anyone_may_call_a_remedy() {
    let mut accounts = top_up_accounts(&Venues::healthy(Tag::TopUpTrading));
    let stranger: Pubkey = [0x5E; 32];
    accounts[0] = Account::wallet(stranger).signer();
    let outcome = remedy(Tag::TopUpTrading, &accounts, BELOW, Some(TOPPED_UP));
    assert_eq!(outcome.result, Ok(()));
    assert_eq!(protected(&outcome).caller, stranger);
    // The owner too.
    let owner_state: BallastAccount = state(&settings(), PendingSettings::NONE);
    accounts[0] = Account::wallet(owner_state.owner).signer();
    let outcome = remedy(Tag::TopUpTrading, &accounts, BELOW, Some(TOPPED_UP));
    assert_eq!(outcome.result, Ok(()));
}

// Repayments ---------------------------------------------------------------------------------

/// The remedies that withdraw margin to repay lending debt.
const REPAYMENTS: [Tag; 2] = [Tag::RepayLending, Tag::ReturnExcess];

/// What makes the rule name the repayment `tag`: the obligation's values and the trader's
/// health. `repay_lending` for a lending venue above its trigger with margin free to repay
/// it; `return_excess` for a trader above its maximum.
fn triggering(tag: Tag) -> (Values, (i64, u64)) {
    match tag {
        Tag::RepayLending => (ABOVE_TRIGGER, FREE),
        _ => (HEALTHY, ABOVE_MAX),
    }
}

/// The accounts of the repayment `tag` on what makes the rule name it, with `edit` made to the
/// venues.
fn repayment_accounts(tag: Tag, edit: impl FnOnce(&mut Venues)) -> Vec<Account> {
    let mut venues = Venues::at(tag, triggering(tag).0);
    edit(&mut venues);
    autopilot::accounts(tag, &venues)
}

/// Runs the repayment `tag` on `accounts`, the trader as what makes the rule name it.
fn repayment(tag: Tag, accounts: &[Account]) -> Outcome {
    remedy(tag, accounts, triggering(tag).1, None)
}

/// Threat: T-42.
#[test]
fn a_withdrawal_phoenix_neither_paid_nor_queued_is_refused() {
    for tag in REPAYMENTS {
        let accounts = repayment_accounts(tag, |_| {});
        let outcome = repayment(tag, &accounts);
        // Off-chain Phoenix's withdrawal does nothing: the account's wrapped USDC did not
        // rise, so it reads as queued, and the queue does not hold the trader's request for
        // the amount (T-42). Nothing is recorded.
        assert_refused(&outcome, &accounts, PhoenixError::WithdrawalNotQueued);
        assert_eq!(outcome.unread_return_data, 0, "{tag:?}");
    }
}

/// Threat: T-42.
#[test]
fn a_repayment_waits_for_any_pending_withdrawal() {
    for tag in REPAYMENTS {
        // The autopilot's own, recorded.
        let accounts = repayment_accounts(tag, |venues| {
            venues.state.withdrawal = our_withdrawal();
        });
        let outcome = repayment(tag, &accounts);
        assert_refused(&outcome, &accounts, BallastError::WithdrawalPending);

        // The owner's, in Phoenix's queue: $100 and the crank's fee count as paid, and the
        // rule still names the repayment.
        let accounts = repayment_accounts(tag, |venues| {
            venues.queue = autopilot::withdraw_queue(&[our_request(100_000_000)]);
        });
        let outcome = repayment(tag, &accounts);
        assert_refused(&outcome, &accounts, BallastError::WithdrawalPending);
    }
}

/// Threat: T-22.
#[test]
fn each_repayment_runs_only_its_own_action() {
    let refused = |tag: Tag, values: Values, trader: (i64, u64), error: BallastError| {
        let accounts = autopilot::accounts(tag, &Venues::at(tag, values));
        let outcome = remedy(tag, &accounts, trader, None);
        assert_refused(&outcome, &accounts, error);
    };
    for tag in REPAYMENTS {
        // Lending within its trigger, the trader at 750%, within its band: nothing to do.
        refused(tag, HEALTHY, (1_500, 200), BallastError::NotTriggered);
        // The trader below its minimum: a top-up.
        refused(tag, HEALTHY, BELOW, BallastError::OtherRemedy);
    }
    // Each the other's case.
    refused(
        Tag::RepayLending,
        HEALTHY,
        ABOVE_MAX,
        BallastError::OtherRemedy,
    );
    refused(
        Tag::ReturnExcess,
        ABOVE_TRIGGER,
        FREE,
        BallastError::OtherRemedy,
    );
    // Lending above its trigger, with less free margin than reaches it: a reduction. $2,250
    // of equity leaves $450 above the target, short of the $500 to the trigger.
    refused(
        Tag::RepayLending,
        ABOVE_TRIGGER,
        (2_250, 200),
        BallastError::OtherRemedy,
    );
}

/// Threat: T-25.
#[test]
fn the_rule_returns_at_most_the_debt_once_it_reaches_the_threshold() {
    // $40 of debt: the most the rule would return, below the threshold of $50.
    let little_debt = Values {
        debt: 40,
        ..HEALTHY
    };
    for values in [little_debt, Values { debt: 0, ..HEALTHY }] {
        let accounts =
            autopilot::accounts(Tag::ReturnExcess, &Venues::at(Tag::ReturnExcess, values));
        let outcome = remedy(Tag::ReturnExcess, &accounts, ABOVE_MAX, None);
        assert_refused(&outcome, &accounts, BallastError::NotTriggered);
    }
}

/// Threat: T-23.
#[test]
fn a_repayment_runs_only_while_the_autopilot_protects() {
    for tag in REPAYMENTS {
        for mode in [Mode::Off, Mode::WarnOnly] {
            let off = Settings { mode, ..settings() };
            let accounts = repayment_accounts(tag, |venues| {
                venues.state.settings = (&off).into();
            });
            let outcome = repayment(tag, &accounts);
            assert_refused(&outcome, &accounts, BallastError::AutopilotOff);
        }
    }
}

/// Threat: T-25.
#[test]
fn a_repayment_takes_no_arguments() {
    for tag in REPAYMENTS {
        let accounts = repayment_accounts(tag, |_| {});
        let env = TestEnv::at(NOW);
        let entries: Vec<Entry> = accounts.iter().cloned().map(Entry::from).collect();
        let outcome = run(&entries, &[tag as u8, 0], &env);
        assert_refused(&outcome, &accounts, BallastError::InvalidInstructionData);
    }
}

/// Threat: T-04, T-17.
#[test]
fn a_repayments_token_accounts_are_the_accounts_associated_ones() {
    for tag in REPAYMENTS {
        for (name, elsewhere) in [
            (
                "usdc_account",
                Account::token(
                    USDC_ACCOUNT,
                    ballast_program::venues::phoenix::address::USDC_MINT,
                    ACCOUNT,
                    1,
                ),
            ),
            (
                "phoenix_usdc_account",
                autopilot::wrapped_usdc_at(PHOENIX_USDC_ACCOUNT, 1),
            ),
        ] {
            let mut accounts = repayment_accounts(tag, |_| {});
            accounts[place(tag, name)] = elsewhere;
            let outcome = repayment(tag, &accounts);
            assert_refused(&outcome, &accounts, BallastError::WrongAddress);
        }
    }
}

/// Threat: T-03.
#[test]
fn the_repayments_accounts_are_checked_before_anything_is_sent() {
    for tag in REPAYMENTS {
        // A debt reserve that lends another dollar than Phoenix's: refused before the
        // withdrawal, which on the host would end in `WithdrawalNotQueued`.
        let accounts = repayment_accounts(tag, |venues| {
            venues.debt_reserve = autopilot::debt_reserve_with(|reserve| {
                reserve.liquidity.mint_pubkey = their([0x21; 32]);
            });
        });
        let outcome = repayment(tag, &accounts);
        assert_refused(&outcome, &accounts, KaminoError::WrongReserveAccount);
    }
}

/// Threat: T-29, T-30, T-31, T-33.
#[test]
fn a_repayment_runs_at_the_top_level_among_what_a_keeper_needs() {
    for tag in REPAYMENTS {
        let own = (ballast_program::ID, vec![tag as u8]);
        let in_transaction = |instructions: &[(Pubkey, Vec<u8>)], current: u16| {
            repayment_accounts(tag, |venues| {
                venues.sysvar = autopilot::instructions_sysvar(instructions, current);
            })
        };
        // Beside the crank and `finish_withdrawal`, which a keeper sends with it: the guard
        // passes, and the host stops at the withdrawal.
        let crank = (
            ballast_program::venues::phoenix::address::ETERNAL,
            phoenix_rise_ix::discriminants::PhoenixInstruction::ConsumeWithdrawQueue
                .discriminant()
                .to_vec(),
        );
        let finish = (ballast_program::ID, vec![Tag::FinishWithdrawal as u8]);
        let accounts = in_transaction(&[crank, finish, own.clone()], 2);
        let outcome = repayment(tag, &accounts);
        assert_refused(&outcome, &accounts, PhoenixError::WithdrawalNotQueued);

        let foreign = ([0x77; 32], vec![1, 2, 3]);
        let accounts = in_transaction(&[foreign, own.clone()], 1);
        let outcome = repayment(tag, &accounts);
        assert_refused(&outcome, &accounts, BallastError::ForeignInstruction);

        let caller = ([0x77; 32], vec![tag as u8]);
        let accounts = in_transaction(&[caller, own], 0);
        let outcome = repayment(tag, &accounts);
        assert_refused(&outcome, &accounts, BallastError::CalledByProgram);
    }
}

/// Threat: T-86, T-29.
#[test]
fn a_remedy_refuses_lighthouses_assertions() {
    // A clock assertion, as wallets add them: before the remedy, or after it.
    let clock = (
        guard::LIGHTHOUSE_ID,
        vec![15, 1, 4, 128, 202, 17, 107, 0, 0, 0, 0, 3],
    );
    let top_up = (ballast_program::ID, vec![Tag::TopUpTrading as u8]);
    for (instructions, current) in [
        ([clock.clone(), top_up.clone()], 1),
        ([top_up, clock.clone()], 0),
    ] {
        let accounts = in_transaction(&instructions, current);
        let outcome = remedy(Tag::TopUpTrading, &accounts, BELOW, None);
        assert_refused(&outcome, &accounts, BallastError::ForeignInstruction);
    }
    // Each repayment too, even beside the `finish_withdrawal` Lighthouse may run beside.
    let finish = (ballast_program::ID, vec![Tag::FinishWithdrawal as u8]);
    for tag in REPAYMENTS {
        let own = (ballast_program::ID, vec![tag as u8]);
        for (instructions, current) in [
            (vec![clock.clone(), own.clone()], 1),
            (vec![own.clone(), clock.clone()], 0),
            (vec![clock.clone(), finish.clone(), own.clone()], 2),
        ] {
            let accounts = repayment_accounts(tag, |venues| {
                venues.sysvar = autopilot::instructions_sysvar(&instructions, current);
            });
            let outcome = repayment(tag, &accounts);
            assert_refused(&outcome, &accounts, BallastError::ForeignInstruction);
        }
    }
}
