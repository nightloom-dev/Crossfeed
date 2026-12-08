//! `return_excess`, anyone, when the autopilot's rule says so: withdraw trading margin above the
//! band's maximum and repay lending debt with it (ADR 0009).
//!
//! The rule is the precondition, run on what the instruction reads ([`autopilot`]): the
//! instruction refuses unless its action is `ReturnExcess`, and takes the amount from it: the
//! margin free above the trading venue's target, up to the debt, once it reaches the settings'
//! return threshold. It refuses while a withdrawal is pending.
//!
//! It only repays (ADR 0009): USDC counts for nothing as collateral in the lending venue's market,
//! and the rule returns at most the debt. It runs the steps it shares with `repay_lending`
//! ([`repayment`]):
//! 1. withdraws the amount from the trading venue;
//! 2. reads the trading venue's health again, a queued request counted as paid: the trading
//!    envelope must hold;
//! 3. if the trading venue paid at once, repays the debt with the USDC that reached the
//!    account: the lending venue's debt over liquidation debt must have fallen;
//! 4. if it queued the request, records it: `finish_withdrawal` repays once the venue pays.
//!
//! On-chain the transaction holds more accounts than fit in it by address: a keeper sends it
//! with an address lookup table.
//!
//! Accounts: [`ACCOUNTS`]. Arguments: none, checked before anything is read.
//!
//! Emits [`crate::events::Protected`]: the amount repaid, or the amount requested if the
//! trading venue queued the withdrawal.

use ballast_math::{Action, Usd};
use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;

#[cfg(doc)]
use super::autopilot;
use super::repayment;
use crate::env::Env;
use crate::instruction::{AccountSpec, Tag};

/// The accounts, in order: those of [`repayment::ACCOUNTS`], which `repay_lending` takes too.
pub const ACCOUNTS: [AccountSpec; repayment::ACCOUNTS.len()] = repayment::ACCOUNTS;

/// Runs the instruction.
///
/// # Errors
/// An error of [`repayment::process`].
pub fn process(accounts: &[AccountInfo], args: &[u8], env: &impl Env) -> ProgramResult {
    repayment::process(Tag::ReturnExcess, amount_of, accounts, args, env)
}

/// The amount of the rule's action if it is this remedy's.
const fn amount_of(action: &Action) -> Option<Usd> {
    match action {
        Action::ReturnExcess { amount } => Some(*amount),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use ballast_math::Bps;

    use super::*;

    #[test]
    fn only_a_return_is_this_remedys_action() {
        let amount = Usd::from_micros(1);
        assert_eq!(amount_of(&Action::ReturnExcess { amount }), Some(amount));
        for action in [
            Action::None,
            Action::TopUpTrading { amount },
            Action::RepayLending { amount },
            Action::ReduceTrading {
                fraction: Bps::new(5_000),
            },
            Action::ReduceLending { collateral: amount },
            Action::NoRemedy,
        ] {
            assert_eq!(amount_of(&action), None, "{action:?}");
        }
    }
}
