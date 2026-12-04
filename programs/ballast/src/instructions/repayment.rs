//! What `repay_lending` and `return_excess` share (ADR 0009): both withdraw trading margin and
//! repay lending debt with it, and differ only in the action of the rule they run.
//!
//! After the steps every remedy shares ([`autopilot`]), each:
//! 1. refuses unless the rule's action is its own, and takes the amount from it;
//! 2. refuses while a withdrawal is pending ([`Autopilot::require_no_withdrawal`]): a new
//!    request would replace the pending one and its place in the queue (T-42), or lose track
//!    of a payout not yet repaid;
//! 3. checks the lending venue's accounts of the repayment ([`lending::Session::repayment`]),
//!    before anything is sent;
//! 4. withdraws the amount from the trading venue into the account's associated token account
//!    of Phoenix's wrapped USDC ([`trading::Session::withdraw`]);
//! 5. reads the trading venue's health again, as the decision read it, a queued request
//!    counted as paid: the trading envelope must hold ([`envelope::trading`]);
//! 6. if the trading venue paid at once, its payout was turned into the account's USDC: it
//!    repays the debt with what reached the account ([`lending::Repayment::repay`]), and the
//!    lending venue's debt over liquidation debt must have fallen
//!    ([`BallastError::NotHealthier`]);
//! 7. if the trading venue queued the request, it records it for `finish_withdrawal` and
//!    stops there: the queue holds the trader's one request for the amount asked, which the
//!    withdrawal checked.
//!
//! Not an instruction: the two handlers share it.

use ballast_math::{Action, Portfolio, Usd};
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
use crate::venues::phoenix::protect;
use crate::venues::trading::Withdrawn;
#[cfg(doc)]
use crate::venues::{lending, trading};

/// The accounts of both, in order, each once ([`merge`]): the caller and the account; the
/// lending venue's accounts for the decision ([`LENDING`]); its accounts of a repayment
/// ([`DEBT`]); the trading venue's accounts for the decision ([`TRADING`]); its accounts of a
/// withdrawal ([`WITHDRAW_MARGIN`]); the event accounts.
pub const ACCOUNTS: [AccountSpec; 42] = merge(&[
    &[CALLER, ACCOUNT],
    &LENDING,
    &DEBT,
    &TRADING,
    &WITHDRAW_MARGIN,
    &EVENTS,
]);

/// Phoenix's accounts of the autopilot's withdrawal ([`protect::WITHDRAW`]), its token account
/// of the wrapped USDC the account's associated one ([`PHOENIX_USDC_ACCOUNT`]).
pub const WITHDRAW_MARGIN: [AccountSpec; protect::WITHDRAW.len()] = replaced(
    &protect::WITHDRAW,
    PHOENIX_USDC_ACCOUNT.name,
    PHOENIX_USDC_ACCOUNT,
);

const LAYOUT: Layout = Layout::of(&ACCOUNTS);
const REPAY: [usize; DEBT.len()] = places(&ACCOUNTS, &DEBT);
const WITHDRAW: [usize; WITHDRAW_MARGIN.len()] = places(&ACCOUNTS, &WITHDRAW_MARGIN);

/// Runs the remedy `tag`, whose action `amount_of` recognizes: it returns the action's amount
/// for the remedy's own action, `None` for any other.
///
/// # Errors
/// - [`BallastError::InvalidInstructionData`] if there are arguments;
/// - an error of [`Autopilot::begin`]: an account it refuses, the composition guard, the mode,
///   or a health it cannot read;
/// - [`BallastError::NotTriggered`] or [`BallastError::OtherRemedy`] unless the rule's action
///   is the remedy's own ([`autopilot::refusal`]);
/// - [`BallastError::WithdrawalPending`] while a withdrawal is pending;
/// - an error of the repayment's accounts, of the withdrawal, or of the trading envelope
///   after it;
/// - an error of the repayment, or [`BallastError::NotHealthier`] if the lending venue is not
///   healthier after it.
pub fn process(
    tag: Tag,
    amount_of: fn(&Action) -> Option<Usd>,
    accounts: &[AccountInfo],
    args: &[u8],
    env: &impl Env,
) -> ProgramResult {
    no_arguments(args)?;
    let autopilot = Autopilot::begin(tag, accounts, &LAYOUT, env)?;
    let Some(amount) = amount_of(&autopilot.action) else {
        return Err(autopilot::refusal(&autopilot.action).into());
    };
    autopilot.require_no_withdrawal()?;
    let amount = autopilot::token_amount(amount)?;
    let repay_accounts = checked::gather(accounts, &REPAY)?;
    let withdraw_accounts = checked::gather(accounts, &WITHDRAW)?;
    let repayment = autopilot
        .lending
        .repayment(autopilot.account(), &repay_accounts)?;

    let withdrawn = autopilot
        .trading
        .withdraw(autopilot.account(), &withdraw_accounts, amount)?;
    let (trading, _) = autopilot.trading.decision_health(env)?;
    envelope::trading(&trading, &autopilot.settings.trading)?;
    let done = match withdrawn {
        Withdrawn::Paid(received) => {
            let repaid = repayment.repay(received, autopilot.now, &autopilot.settings.lending)?;
            if !autopilot::lending_fell(&autopilot.before.lending, &repaid.health) {
                return Err(BallastError::NotHealthier.into());
            }
            Done {
                amount: repaid.repaid,
                fraction_bps: 0,
                queued: false,
                after: Portfolio {
                    lending: repaid.health,
                    trading,
                },
            }
        }
        Withdrawn::Queued => {
            autopilot.record_withdrawal(amount)?;
            Done {
                amount,
                fraction_bps: 0,
                queued: true,
                after: Portfolio {
                    lending: autopilot.before.lending,
                    trading,
                },
            }
        }
    };
    autopilot.emit(&done, env)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::instruction::place_of;
    use crate::venues::phoenix::accounts::{USDC_MINT_ACCOUNT, WITHDRAW_QUEUE_ACCOUNT};

    #[test]
    fn the_unwrap_pays_into_the_account_the_repayment_takes_from() {
        for name in [
            autopilot::USDC_ACCOUNT.name,
            USDC_MINT_ACCOUNT.name,
            "token_program",
            WITHDRAW_QUEUE_ACCOUNT.name,
        ] {
            let count = ACCOUNTS.iter().filter(|spec| spec.name == name).count();
            assert_eq!(count, 1, "{name}");
        }
        let usdc_account = place_of(&ACCOUNTS, autopilot::USDC_ACCOUNT.name);
        assert!(REPAY.iter().any(|place| Some(*place) == usdc_account));
        assert!(WITHDRAW.iter().any(|place| Some(*place) == usdc_account));
        // Phoenix pays an immediate withdrawal into the associated token account the frame
        // checks.
        let phoenix_usdc_account = place_of(&ACCOUNTS, PHOENIX_USDC_ACCOUNT.name);
        assert!(
            WITHDRAW
                .iter()
                .any(|place| Some(*place) == phoenix_usdc_account)
        );
        for spec in [autopilot::USDC_ACCOUNT, PHOENIX_USDC_ACCOUNT] {
            assert!(ACCOUNTS.contains(&spec), "{}", spec.name);
        }
    }

    #[test]
    fn the_decision_reads_the_queue_phoenix_writes() {
        let queue = place_of(&ACCOUNTS, WITHDRAW_QUEUE_ACCOUNT.name).unwrap();
        // Phoenix writes the request into it.
        assert!(ACCOUNTS[queue].writable);
        // The decision reads it in the trading venue's group, and the withdrawal finds it at
        // the same place.
        assert!(places(&ACCOUNTS, &TRADING).contains(&queue));
        assert!(WITHDRAW.contains(&queue));
    }

    #[test]
    fn the_layout_finds_the_groups_the_frame_checks() {
        assert_eq!(LAYOUT, Layout::of(&ACCOUNTS));
        assert_eq!(ACCOUNTS.first(), Some(&CALLER));
        assert_eq!(ACCOUNTS.last(), EVENTS.last());
    }
}
