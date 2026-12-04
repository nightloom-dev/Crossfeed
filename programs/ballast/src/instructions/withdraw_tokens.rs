//! `withdraw_tokens`, owner only: send `amount` of a token from one of the account's token
//! accounts to the owner's token account of the same mint (ADR 0008). `u64::MAX` sends all of
//! it.
//!
//! With `withdraw_lamports` and the rent `close_token_account` returns, the only way value
//! leaves the account, and the owner is its only destination (invariant 2): the destination
//! must be an SPL Token account the owner owns, of the source's mint. The source may be any of
//! the account's token accounts, of any mint: tokens anyone sends to them become the
//! account's. SPL Token moves them, the PDA signing. Tokens in the account's own token
//! accounts are at no venue, so nothing is checked after.
//!
//! Accounts: [`ACCOUNTS`]. Arguments: [`super::owner::AmountArgs`], in base units of the
//! source's mint, or `u64::MAX` for all the source holds.
//!
//! Emits [`crate::events::FundsMoved`] with [`crate::events::FundsOperation::WithdrawTokens`]:
//! the source's mint and what left the source. No health.

use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;

use super::owner::{ACCOUNT, AmountArgs, EVENTS, Frame, OWNER};
use crate::checked::{self, TokenAccount};
use crate::env::Env;
use crate::error::BallastError;
use crate::events::{FundsMoved, FundsOperation, Health, Moved};
use crate::instruction::{AccountSpec, concat};
use crate::state::PdaSeeds;
use crate::token::{self, Flow, TokenCall};

/// The account's token account the tokens leave.
const SOURCE: AccountSpec = AccountSpec::new(
    "source",
    "a token account of the Ballast account, of any mint",
)
.writable();

/// The owner's token account they reach.
const DESTINATION: AccountSpec = AccountSpec::new(
    "destination",
    "a token account of the owner, of the source's mint",
)
.writable();

/// The accounts, in order: the owner; the account; the source; the destination; SPL Token;
/// the event accounts.
pub const ACCOUNTS: [AccountSpec; 7] = concat(&[
    &[OWNER, ACCOUNT, SOURCE, DESTINATION, token::PROGRAM],
    &EVENTS,
]);

/// Runs the instruction.
///
/// # Errors
/// - an account check of [`Frame::split`];
/// - an error of [`AmountArgs::read`];
/// - [`BallastError::WrongAddress`] if the token program is not SPL Token;
/// - an error of [`TokenAccount::of`] unless the source is the account's and the destination
///   the owner's, and [`BallastError::WrongTokenAccount`] unless they are of the same mint;
/// - [`BallastError::ZeroAmount`] for all of a source that holds nothing;
/// - SPL Token's: more than the source holds.
pub fn process(accounts: &[AccountInfo], args: &[u8], env: &impl Env) -> ProgramResult {
    let (frame, token_accounts) = Frame::split::<{ ACCOUNTS.len() }>(accounts, &OWNER)?;
    let [source, destination, token_program] = checked::exactly::<3>(token_accounts)?;
    let amount = AmountArgs::read(args)?;
    let now = env.now()?;
    checked::program(token_program, &token::ID)?;
    let source = TokenAccount::of(source, frame.account.key())?;
    let destination = TokenAccount::of(destination, frame.owner.key())?;
    if destination.mint() != source.mint() {
        return Err(BallastError::WrongTokenAccount.into());
    }
    let amount = if amount == u64::MAX {
        source.amount()
    } else {
        amount
    };
    if amount == 0 {
        return Err(BallastError::ZeroAmount.into());
    }

    // Copied out, so that no borrow of the account is held while SPL Token runs.
    let pda = PdaSeeds::of(&*frame.account.read()?);
    let moved = token::measure(source.info(), Flow::Out, || {
        env.invoke_token(
            &TokenCall::Transfer { amount },
            [source.info(), destination.info(), frame.account.info()],
            &pda.seeds(),
        )
    })?;

    let moved = Moved {
        operation: FundsOperation::WithdrawTokens,
        mint: *source.mint(),
        amount: moved,
        queued: false,
        health: Health::NONE,
    };
    frame.emit(now, env, |account, seq, now| {
        FundsMoved::new(account, seq, now, &moved)
    })
}
