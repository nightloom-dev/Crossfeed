//! `top_up_trading`, anyone, when the autopilot's rule says so: borrow on the lending venue and
//! deposit it as trading margin (ADR 0009).
//!
//! The rule is the precondition, run on what the instruction reads ([`autopilot`]): the
//! instruction refuses unless its action is `TopUpTrading`, and takes the amount from it. It
//! runs while a withdrawal is pending: a deposit frees nothing to leave the trading venue.
//!
//! It then:
//! 1. borrows the amount of USDC into the account's USDC token account, or the least above it
//!    the lending venue lends ([`lending::Session::borrow`]), and reads the lending venue's
//!    health after it, as the decision read it: the lending envelope must hold
//!    ([`envelope::lending`]);
//! 2. deposits what it asked as trading margin, out of the same token account: what the
//!    deposit took must be what the borrow paid in ([`BallastError::UnexpectedBalance`]), so
//!    nothing of the owner's own moves;
//! 3. reads the trading venue's health again, as the decision read it: equity over
//!    maintenance margin must have risen ([`BallastError::NotHealthier`]).
//!
//! On-chain the transaction holds more accounts than fit in it by address: a keeper sends it
//! with an address lookup table.
//!
//! Accounts: [`ACCOUNTS`]. Arguments: none, checked before anything is read.
//!
//! Emits [`crate::events::Protected`]: the amount deposited.

use ballast_math::{Action, Portfolio};
use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;

use super::autopilot::{
    self, ACCOUNT, Autopilot, CALLER, DEBT, Done, EVENTS, LENDING, Layout, PHOENIX_USDC_ACCOUNT,
    TRADING,
};
use super::owner::no_arguments;
use crate::checked;
use crate::env::Env;
use crate::envelope;
use crate::error::BallastError;
use crate::instruction::{AccountSpec, Tag, merge, places, replaced};
use crate::venues::lending;
use crate::venues::phoenix::ops;
use crate::venues::trading::MarginOperation;

/// The accounts, in order, each once ([`merge`]): the caller and the account; the lending
/// venue's accounts for the decision ([`LENDING`]); its accounts of a borrow ([`DEBT`]); the
/// trading venue's accounts for the decision ([`TRADING`]); its accounts of a deposit
/// ([`DEPOSIT_MARGIN`]); the event accounts.
pub const ACCOUNTS: [AccountSpec; 42] = merge(&[
    &[CALLER, ACCOUNT],
    &LENDING,
    &DEBT,
    &TRADING,
    &DEPOSIT_MARGIN,
    &EVENTS,
]);

/// Phoenix's accounts of a deposit ([`ops::DEPOSIT_MARGIN`]), its token account of the wrapped
/// USDC the account's associated one ([`PHOENIX_USDC_ACCOUNT`]).
pub const DEPOSIT_MARGIN: [AccountSpec; ops::DEPOSIT_MARGIN.len()] = replaced(
    &ops::DEPOSIT_MARGIN,
    PHOENIX_USDC_ACCOUNT.name,
    PHOENIX_USDC_ACCOUNT,
);

const LAYOUT: Layout = Layout::of(&ACCOUNTS);
const BORROW: [usize; DEBT.len()] = places(&ACCOUNTS, &DEBT);
const DEPOSIT: [usize; DEPOSIT_MARGIN.len()] = places(&ACCOUNTS, &DEPOSIT_MARGIN);

/// Runs the instruction.
///
/// # Errors
/// - [`BallastError::InvalidInstructionData`] if there are arguments;
/// - an error of [`Autopilot::begin`]: an account it refuses, the composition guard, the mode,
///   or a health it cannot read;
/// - [`BallastError::NotTriggered`] or [`BallastError::OtherRemedy`] unless the rule's action
///   is a top-up ([`autopilot::refusal`]);
/// - an error of the borrow, of the lending envelope after it, or of the deposit;
/// - [`BallastError::UnexpectedBalance`] if the deposit took other than what the borrow paid;
/// - [`BallastError::NotHealthier`] if the trading venue is not healthier after.
pub fn process(accounts: &[AccountInfo], args: &[u8], env: &impl Env) -> ProgramResult {
    no_arguments(args)?;
    let autopilot = Autopilot::begin(Tag::TopUpTrading, accounts, &LAYOUT, env)?;
    let Action::TopUpTrading { amount } = autopilot.action else {
        return Err(autopilot::refusal(&autopilot.action).into());
    };
    let amount = autopilot::token_amount(amount)?;
    let borrow_accounts = checked::gather(accounts, &BORROW)?;
    let deposit_accounts = checked::gather(accounts, &DEPOSIT)?;

    let borrowed = borrow(&autopilot, &borrow_accounts, amount)?;
    let deposited = autopilot.trading.move_margin(
        MarginOperation::Deposit(borrowed.asked),
        autopilot.account(),
        &deposit_accounts,
        env,
    )?;
    if deposited.amount != borrowed.received {
        return Err(BallastError::UnexpectedBalance.into());
    }

    let (trading, _) = autopilot.trading.decision_health(env)?;
    if !autopilot::trading_rose(&autopilot.before.trading, &trading) {
        return Err(BallastError::NotHealthier.into());
    }
    autopilot.emit(
        &Done {
            amount: deposited.amount,
            fraction_bps: 0,
            queued: false,
            after: Portfolio {
                lending: borrowed.health,
                trading,
            },
        },
        env,
    )
}

/// Borrows at least `amount` for the top-up, and checks the lending envelope on the health
/// after.
fn borrow(
    autopilot: &Autopilot<'_>,
    accounts: &[AccountInfo],
    amount: u64,
) -> Result<lending::Borrowed, pinocchio::program_error::ProgramError> {
    let borrowed = autopilot.lending.borrow(
        autopilot.account(),
        accounts,
        amount,
        autopilot.now,
        &autopilot.settings.lending,
    )?;
    envelope::lending(&borrowed.health, &autopilot.settings.lending)?;
    Ok(borrowed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::venues::phoenix::accounts::USDC_MINT_ACCOUNT;

    #[test]
    fn the_token_accounts_and_the_mint_are_one_account_for_both_venues() {
        for name in [
            autopilot::USDC_ACCOUNT.name,
            USDC_MINT_ACCOUNT.name,
            "token_program",
        ] {
            let count = ACCOUNTS.iter().filter(|spec| spec.name == name).count();
            assert_eq!(count, 1, "{name}");
        }
        // The borrow pays into the account the deposit takes from.
        let usdc_account = crate::instruction::place_of(&ACCOUNTS, autopilot::USDC_ACCOUNT.name);
        assert!(BORROW.iter().any(|place| Some(*place) == usdc_account));
        assert!(DEPOSIT.iter().any(|place| Some(*place) == usdc_account));
        // Both token accounts are described as the associated ones the remedy takes.
        for spec in [autopilot::USDC_ACCOUNT, PHOENIX_USDC_ACCOUNT] {
            assert!(ACCOUNTS.contains(&spec), "{}", spec.name);
        }
    }

    #[test]
    fn the_layout_finds_the_groups_the_frame_checks() {
        assert_eq!(LAYOUT, Layout::of(&ACCOUNTS));
        assert_eq!(ACCOUNTS.first(), Some(&CALLER));
        assert_eq!(ACCOUNTS.last(), EVENTS.last());
    }
}
