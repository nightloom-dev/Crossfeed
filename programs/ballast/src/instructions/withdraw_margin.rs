//! `withdraw_margin`, owner only: move `amount` of margin from the trading venue back to the
//! account's USDC (ADR 0008).
//!
//! On Phoenix: Phoenix pays at once when its withdrawal budget covers the amount and its queue
//! is empty, and Ember then unwraps the payout into the account's USDC, the PDA signing both.
//! Otherwise Phoenix queues the request and pays nothing: a permissionless
//! `ConsumeWithdrawQueue`, which the client sends to Phoenix directly, pays it later, and
//! [`crate::instructions::claim_margin`] turns the payout into USDC. A new request replaces a
//! pending one. A withdrawal Phoenix paid nothing for is refused unless its queue then holds
//! the trader's one request for the amount (`WithdrawalNotQueued`), as the autopilot's is:
//! Phoenix refuses one it cannot take, a full queue's or one above its budget's maximum, and the
//! program does not rely on that. Phoenix refuses more than the trader may withdraw now, whatever its budget, so
//! the amount is never "all" as `u64::MAX` is for klend: the client asks for what Hawkeye
//! reports withdrawable.
//!
//! While the autopilot's own withdrawal is pending (ADR 0009), this one is refused
//! (`WithdrawalPending`): Phoenix would replace the autopilot's request with it, and the
//! autopilot would lose track of a payout it owes to the lending debt. The owner's own pending
//! requests are the owner's to replace.
//!
//! A withdrawal can add risk, so the trading envelope is checked on the trader's health as
//! Hawkeye then reports it: equity over maintenance margin not below the band's minimum. A
//! queued withdrawal counts as paid, because Phoenix keeps the collateral until the payout; the
//! fee the queue takes when it pays is not counted.
//!
//! Accounts: [`ACCOUNTS`]. Arguments: [`super::owner::AmountArgs`], in base units of USDC.
//!
//! Emits [`crate::events::FundsMoved`] with
//! [`crate::events::FundsOperation::WithdrawMargin`]: the USDC mint; what reached the
//! account's USDC token account, or, if Phoenix queued the request, the amount requested;
//! whether it queued; and the trading health read for the check.

use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;

use super::owner::AmountArgs;
use super::trading;
use crate::env::Env;
use crate::instruction::AccountSpec;
use crate::venues::trading::MarginOperation;

/// The accounts, in order: the owner; the account; Phoenix's, Ember's and Hawkeye's accounts
/// of a withdrawal, each once; the event accounts ([`trading::WITHDRAW_ACCOUNTS`]).
pub const ACCOUNTS: [AccountSpec; 22] = trading::WITHDRAW_ACCOUNTS;

/// Runs the instruction.
///
/// # Errors
/// See [`trading::margin`].
pub fn process(accounts: &[AccountInfo], args: &[u8], env: &impl Env) -> ProgramResult {
    trading::margin::<{ ACCOUNTS.len() }>(accounts, args, env, |args| {
        AmountArgs::read(args).map(MarginOperation::Withdraw)
    })
}
