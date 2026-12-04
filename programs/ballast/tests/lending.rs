//! The owner's operations on the lending venue on the host (ADR 0008): `deposit_collateral`,
//! `withdraw_collateral`, `borrow` and `repay` on Kamino. What each checks, when the lending
//! envelope refuses, and the event each emits.
//!
//! Off-chain a CPI does nothing: klend refreshes nothing, moves no token and leaves the
//! obligation as the test built it. So the obligation a test gives is also the one the
//! instruction reads after its operation, and every event records 0 moved: what moved is
//! measured from the account's token account, which klend did not touch. The fork tests send
//! the same calls to klend.
#![allow(
    clippy::indexing_slicing,
    clippy::unwrap_used,
    reason = "test fixtures: a bad index or a fixture that does not build is a test bug, and \
              panics"
)]

mod common;

use ballast_math::{Bps, LendingBand, LendingHealth, Mode, Settings, Usd};
use ballast_program::error::BallastError;
use ballast_program::events::{FundsMoved, FundsOperation, Health, Moved};
use ballast_program::instruction::Tag;
use ballast_program::state::{BallastAccount, PendingSettings};
use ballast_program::venues::kamino::{KaminoError, PriceChecks};
use common::fixtures::{
    ACCOUNT, amount, ballast_with, emitting, event, owner, read, settings, state,
};
use common::kamino::{self, HEALTHY, JLP, OBLIGATION, USDC, Values, obligation_at};
use common::phoenix::{self, MARKETS};
use common::{Account, Entry, NO_EVENTS, Outcome, TestEnv, run};
use pinocchio::program_error::ProgramError;

const NOW: i64 = 1_765_000_000;

/// The four operations, each with the token it moves.
const OPERATIONS: [Tag; 4] = [
    Tag::DepositCollateral,
    Tag::WithdrawCollateral,
    Tag::Borrow,
    Tag::Repay,
];

/// The operations that can add risk, so check the lending envelope after them.
const ADDING_RISK: [Tag; 2] = [Tag::WithdrawCollateral, Tag::Borrow];

/// The operations that only take risk away.
const TAKING_RISK_AWAY: [Tag; 2] = [Tag::DepositCollateral, Tag::Repay];

/// The account's state with `settings` in force and nothing pending, Kamino opened.
fn with_kamino(settings: &Settings) -> BallastAccount {
    kamino::opened(state(settings, PendingSettings::NONE))
}

/// A call of `tag`: the venue's accounts, with `obligation` and the group of `tag`.
struct Call {
    tag: Tag,
    state: BallastAccount,
    obligation: Account,
    amount: u64,
}

impl Call {
    /// `tag` of 1 USDC or JLP (six decimals) for the account with the fixtures' settings and
    /// Kamino opened, on a [`HEALTHY`] obligation.
    fn new(tag: Tag) -> Self {
        Self {
            tag,
            state: with_kamino(&settings()),
            obligation: obligation_at(HEALTHY, |_| {}),
            amount: 1_000_000,
        }
    }

    fn valued(self, values: Values) -> Self {
        Self {
            obligation: obligation_at(values, |_| {}),
            ..self
        }
    }

    fn with_obligation(self, obligation: Account) -> Self {
        Self { obligation, ..self }
    }

    fn with_state(self, state: &BallastAccount) -> Self {
        Self {
            state: *state,
            ..self
        }
    }

    fn of(self, amount: u64) -> Self {
        Self { amount, ..self }
    }

    /// The venue's accounts of the call, in the order the instruction takes them.
    fn venue(&self) -> Vec<Account> {
        let group = match self.tag {
            Tag::DepositCollateral | Tag::WithdrawCollateral => kamino::collateral(),
            _ => kamino::debt(),
        };
        [
            kamino::programs(),
            kamino::refresh_with(self.obligation.clone()),
            group,
        ]
        .concat()
    }

    /// Runs the call with the venue's accounts that `change` makes.
    fn run_with(&self, change: impl FnOnce(&mut Vec<Account>)) -> Outcome {
        let mut venue = self.venue();
        change(&mut venue);
        let accounts = [vec![owner(), ballast_with(&self.state)], venue].concat();
        let entries = emitting(accounts.into_iter().map(Entry::from));
        run(&entries, &amount(self.tag, self.amount), &TestEnv::at(NOW))
    }

    fn run(&self) -> Outcome {
        self.run_with(|_| {})
    }

    /// Asserts that the call succeeded and emitted, as the account's event number 2, what
    /// `moved` records; the account changed only in its count of events.
    fn assert_moved(&self, outcome: &Outcome, moved: &Moved) {
        let what = self.tag.name();
        assert_eq!(outcome.result, Ok(()), "{what}");
        assert_eq!(outcome.events.len(), 1, "{what}");
        let expected = FundsMoved::new(&ACCOUNT, 2, TestEnv::moment(NOW), moved);
        assert_eq!(event::<FundsMoved>(&outcome.events[0]), expected, "{what}");
        let mut after = self.state;
        after.event_count = 2.into();
        assert_eq!(read(&outcome.accounts[1]), after, "{what}");
    }

    /// Asserts that the call was refused with `error`, left the account as it was and
    /// emitted nothing.
    fn assert_refused(&self, outcome: &Outcome, error: impl Into<ProgramError>) {
        let what = self.tag.name();
        assert_eq!(outcome.result, Err(error.into()), "{what}");
        assert_eq!(read(&outcome.accounts[1]), self.state, "{what}");
        assert_eq!(outcome.events, NO_EVENTS, "{what}");
    }
}

/// What `tag` records in its event: what it is, the mint of the token it moves, 0 moved
/// (klend moved nothing off-chain), and `health`.
fn moved(tag: Tag, health: Health) -> Moved {
    let (operation, mint) = match tag {
        Tag::DepositCollateral => (FundsOperation::DepositCollateral, JLP.liquidity_mint),
        Tag::WithdrawCollateral => (FundsOperation::WithdrawCollateral, JLP.liquidity_mint),
        Tag::Borrow => (FundsOperation::Borrow, USDC.liquidity_mint),
        Tag::Repay => (FundsOperation::Repay, USDC.liquidity_mint),
        _ => unreachable!("not a lending operation"),
    };
    Moved {
        operation,
        mint,
        amount: 0,
        queued: false,
        health,
    }
}

/// `values` as the program reads them.
fn health(values: Values) -> LendingHealth {
    let usd = |dollars: u128| {
        Usd::from_micros(i64::try_from(dollars.checked_mul(1_000_000).unwrap()).unwrap())
    };
    LendingHealth::new(
        usd(values.collateral),
        usd(values.debt),
        usd(values.allowed),
        usd(values.liquidation),
    )
    .unwrap()
}

/// $5,500 of debt against $10,000 of collateral: above the fixtures' borrow cap of 50%, and
/// 69% of the way to liquidation, below the trigger of 75%.
const ABOVE_CAP: Values = Values {
    debt: 5_500,
    ..HEALTHY
};

/// $5,000 of debt, at the cap, liquidated at $6,000: 83% of the way, above the trigger.
const ABOVE_TRIGGER: Values = Values {
    debt: 5_000,
    liquidation: 6_000,
    ..HEALTHY
};

// What each operation records -----------------------------------------------------------------

#[test]
fn deposits_and_repayments_move_their_token_and_read_no_health() {
    for tag in TAKING_RISK_AWAY {
        let call = Call::new(tag);
        call.assert_moved(&call.run(), &moved(tag, Health::NONE));
    }
}

#[test]
fn withdrawals_and_borrows_record_the_health_they_checked() {
    for tag in ADDING_RISK {
        let call = Call::new(tag);
        let checked = Health::lending(&health(HEALTHY));
        call.assert_moved(&call.run(), &moved(tag, checked));
    }
}

#[test]
fn everything_may_be_withdrawn_or_repaid() {
    // `u64::MAX` is klend's "all": the instruction passes it on.
    for tag in [Tag::WithdrawCollateral, Tag::Repay] {
        let call = Call::new(tag).of(u64::MAX);
        let health = if tag == Tag::Repay {
            Health::NONE
        } else {
            Health::lending(&health(HEALTHY))
        };
        call.assert_moved(&call.run(), &moved(tag, health));
    }
}

// The lending envelope ------------------------------------------------------------------------

/// Threat: T-20.
#[test]
fn a_withdrawal_or_a_borrow_that_leaves_the_debt_above_the_cap_is_refused() {
    for tag in ADDING_RISK {
        let call = Call::new(tag).valued(ABOVE_CAP);
        call.assert_refused(&call.run(), BallastError::AboveBorrowCap);
    }
}

/// Threat: T-20.
#[test]
fn a_withdrawal_or_a_borrow_that_leaves_the_debt_above_the_trigger_is_refused() {
    for tag in ADDING_RISK {
        let call = Call::new(tag).valued(ABOVE_TRIGGER);
        call.assert_refused(&call.run(), BallastError::AboveLendingTrigger);
    }
}

#[test]
fn the_debt_may_reach_the_cap() {
    let at_cap = Values {
        debt: 5_000,
        ..HEALTHY
    };
    for tag in ADDING_RISK {
        let call = Call::new(tag).valued(at_cap);
        let checked = Health::lending(&health(at_cap));
        call.assert_moved(&call.run(), &moved(tag, checked));
    }
}

/// Threat: T-36.
#[test]
fn a_deposit_or_a_repayment_is_taken_whatever_the_health() {
    // The account is past the envelope: the owner must still be able to bring it back.
    let past_liquidation = Values {
        debt: 9_000,
        ..HEALTHY
    };
    for values in [ABOVE_CAP, ABOVE_TRIGGER, past_liquidation] {
        for tag in TAKING_RISK_AWAY {
            let call = Call::new(tag).valued(values);
            call.assert_moved(&call.run(), &moved(tag, Health::NONE));
        }
    }
}

/// Threat: T-20.
#[test]
fn the_envelope_holds_in_every_mode() {
    for mode in [Mode::Off, Mode::WarnOnly, Mode::Protect] {
        let settings = Settings { mode, ..settings() };
        for tag in ADDING_RISK {
            let call = Call::new(tag)
                .with_state(&with_kamino(&settings))
                .valued(ABOVE_CAP);
            call.assert_refused(&call.run(), BallastError::AboveBorrowCap);
        }
    }
}

/// Threat: T-20, T-53.
#[test]
fn the_envelope_is_the_settings_in_force_not_the_pending_ones() {
    // A wider cap waits for the settings delay; until then the cap in force binds.
    let wider = Settings {
        lending: LendingBand {
            borrow_cap_ltv: Bps::new(6_000),
            ..settings().lending
        },
        ..settings()
    };
    let pending = PendingSettings::scheduled((&wider).into(), NOW + 1);
    let state = kamino::opened(state(&settings(), pending));
    for tag in ADDING_RISK {
        let call = Call::new(tag).with_state(&state).valued(ABOVE_CAP);
        call.assert_refused(&call.run(), BallastError::AboveBorrowCap);
    }
}

// Reading the obligation after the operation ----------------------------------------------------

/// Threat: T-24.
#[test]
fn health_is_read_only_from_an_obligation_refreshed_in_the_slot() {
    let earlier = obligation_at(HEALTHY, |obligation| {
        obligation.last_update.slot = TestEnv::SLOT - 1;
    });
    let marked_stale = obligation_at(HEALTHY, |obligation| {
        obligation.last_update.stale = 1;
    });
    for obligation in [earlier, marked_stale] {
        for tag in ADDING_RISK {
            let call = Call::new(tag).with_obligation(obligation.clone());
            call.assert_refused(&call.run(), KaminoError::ObligationStale);
        }
        // An operation that reads nothing after does not look.
        for tag in TAKING_RISK_AWAY {
            let call = Call::new(tag).with_obligation(obligation.clone());
            call.assert_moved(&call.run(), &moved(tag, Health::NONE));
        }
    }
}

/// Threat: T-24, T-36.
#[test]
fn with_debt_the_prices_must_have_passed_every_check() {
    let unchecked_twap = obligation_at(HEALTHY, |obligation| {
        obligation.last_update.price_status = PriceChecks::ALL.bits() & !PriceChecks::TWAP.bits();
    });
    for tag in ADDING_RISK {
        let call = Call::new(tag).with_obligation(unchecked_twap.clone());
        call.assert_refused(&call.run(), KaminoError::PriceChecksMissing);
    }
}

/// Threat: T-36.
#[test]
fn without_debt_collateral_comes_out_at_any_price() {
    // An oracle that fails a check must not lock the owner's collateral in: with no debt the
    // envelope holds at any price.
    let no_debt = Values { debt: 0, ..HEALTHY };
    let unchecked = obligation_at(no_debt, |obligation| {
        obligation.last_update.price_status = PriceChecks::NONE.bits();
    });
    let call = Call::new(Tag::WithdrawCollateral).with_obligation(unchecked);
    let checked = Health::lending(&health(no_debt));
    call.assert_moved(&call.run(), &moved(Tag::WithdrawCollateral, checked));
}

// Preconditions -------------------------------------------------------------------------------

#[test]
fn nothing_to_move_is_refused() {
    for tag in OPERATIONS {
        let call = Call::new(tag).of(0);
        call.assert_refused(&call.run(), BallastError::ZeroAmount);
    }
}

#[test]
fn the_lending_venue_must_be_open() {
    let no_venue = state(&settings(), PendingSettings::NONE);
    let mut phoenix_only = no_venue;
    phoenix_only
        .open_venue(&phoenix::config(MARKETS.len()))
        .unwrap();
    for state in [no_venue, phoenix_only] {
        for tag in OPERATIONS {
            let call = Call::new(tag).with_state(&state);
            call.assert_refused(&call.run(), BallastError::VenueNotOpen);
        }
    }
}

#[test]
fn after_klend_closed_the_obligation_nothing_runs_until_kamino_opens_again() {
    // klend closes the obligation on the withdrawal of its last position; `open_kamino`
    // creates it again.
    let closed = Account::nothing(OBLIGATION).writable();
    for tag in OPERATIONS {
        let call = Call::new(tag).with_obligation(closed.clone());
        call.assert_refused(&call.run(), KaminoError::ObligationClosed);
    }
}

/// Threat: T-01.
#[test]
fn only_the_pinned_obligation_is_operated_on() {
    let elsewhere = Account {
        key: [0x0C; 32],
        ..obligation_at(HEALTHY, |_| {})
    };
    for tag in OPERATIONS {
        let call = Call::new(tag).with_obligation(elsewhere.clone());
        call.assert_refused(&call.run(), KaminoError::WrongObligation);
    }
}

/// Threat: T-04.
#[test]
fn tokens_move_only_through_the_accounts_own_token_account_of_the_reserves_token() {
    let refresh = kamino::programs().len() + kamino::refresh().len();
    for tag in OPERATIONS {
        let (at, keys, other) = match tag {
            Tag::DepositCollateral | Tag::WithdrawCollateral => {
                (kamino::COLLATERAL_TOKEN_ACCOUNT, JLP, USDC)
            }
            _ => (kamino::DEBT_TOKEN_ACCOUNT, USDC, JLP),
        };
        let call = Call::new(tag);
        // Someone else's token account of the right token.
        let someone_elses = Account::token(keys.token_account, keys.liquidity_mint, [9; 32], 1);
        // The account's own, of the other reserve's token.
        let other_token = kamino::token_account(&other, 1);
        for wrong in [someone_elses, other_token] {
            let outcome = call.run_with(|venue| venue[refresh + at] = wrong.clone());
            call.assert_refused(&outcome, KaminoError::WrongTokenAccount);
        }
    }
}

/// Threat: T-03.
#[test]
fn only_the_pinned_reserves_and_their_vaults_take_part() {
    let programs = kamino::programs().len();
    // The collateral reserve comes after the market and the obligation in the refresh; the
    // liquidity supply vault is the third account of either group.
    let collateral_reserve = programs + 2;
    let supply_vault = programs + kamino::refresh().len() + 2;
    for tag in OPERATIONS {
        let call = Call::new(tag);
        let outcome = call.run_with(|venue| {
            venue[collateral_reserve] = Account {
                key: [0x0E; 32],
                ..venue[collateral_reserve].clone()
            };
        });
        call.assert_refused(&outcome, KaminoError::WrongReserve);
        let outcome = call.run_with(|venue| {
            venue[supply_vault] = Account {
                key: [0x0D; 32],
                ..venue[supply_vault].clone()
            };
        });
        call.assert_refused(&outcome, KaminoError::WrongReserveAccount);
    }
}
