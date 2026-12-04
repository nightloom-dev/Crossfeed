//! `close_token_account`, owner only: close one of the account's token accounts and send its
//! lamports, its rent, to the owner (ADR 0008).
//!
//! SPL Token closes it, the PDA signing, and refuses an account that still holds tokens: the
//! owner withdraws them first ([`super::withdraw_tokens`]). An account of wrapped SOL is the
//! exception SPL Token makes: it closes holding its balance, and all its lamports, the wrapped
//! SOL among them, go to the owner. SPL Token also refuses an account whose close authority
//! someone set before giving the account to the Ballast account: only they may close it, once
//! empty, and its rent was theirs. Anyone may create the account again later at its associated
//! address, which is still the account's. Until someone does, a venue cannot pay into it: a
//! withdrawal waiting in Phoenix's queue, paid into the account's account of Phoenix's wrapped
//! USDC, waits for it too.
//!
//! Accounts: [`ACCOUNTS`]. Arguments: none.
//!
//! Emits [`crate::events::FundsMoved`] with
//! [`crate::events::FundsOperation::CloseTokenAccount`]: the closed account's mint and the
//! lamports that left it. No health.

use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;

use super::owner::{ACCOUNT, EVENTS, Frame, WRITABLE_OWNER, no_arguments};
use crate::checked::{self, TokenAccount};
use crate::env::Env;
use crate::events::{FundsMoved, FundsOperation, Health, Moved};
use crate::instruction::{AccountSpec, concat};
use crate::state::PdaSeeds;
use crate::token::{self, Flow, TokenCall};

/// The account's token account to close.
const CLOSED: AccountSpec = AccountSpec::new(
    "token_account",
    "a token account of the Ballast account, holding no tokens",
)
.writable();

/// The accounts, in order: the owner, who receives the lamports; the account; the token
/// account; SPL Token; the event accounts.
pub const ACCOUNTS: [AccountSpec; 6] =
    concat(&[&[WRITABLE_OWNER, ACCOUNT, CLOSED, token::PROGRAM], &EVENTS]);

/// Runs the instruction.
///
/// # Errors
/// - an account check of [`Frame::split`];
/// - an error of [`no_arguments`];
/// - [`crate::error::BallastError::WrongAddress`] if the token program is not SPL Token;
/// - an error of [`TokenAccount::of`] unless the token account is the account's;
/// - SPL Token's: the token account holds tokens.
pub fn process(accounts: &[AccountInfo], args: &[u8], env: &impl Env) -> ProgramResult {
    let (frame, token_accounts) = Frame::split::<{ ACCOUNTS.len() }>(accounts, &WRITABLE_OWNER)?;
    let [closed, token_program] = checked::exactly::<2>(token_accounts)?;
    no_arguments(args)?;
    let now = env.now()?;
    checked::program(token_program, &token::ID)?;
    let closed = TokenAccount::of(closed, frame.account.key())?;

    let pda = PdaSeeds::of(&*frame.account.read()?);
    let before = closed.info().lamports();
    env.invoke_token(
        &TokenCall::CloseAccount,
        [closed.info(), frame.owner.info(), frame.account.info()],
        &pda.seeds(),
    )?;
    let moved = Flow::Out.moved(before, closed.info().lamports())?;

    let moved = Moved {
        operation: FundsOperation::CloseTokenAccount,
        mint: *closed.mint(),
        amount: moved,
        queued: false,
        health: Health::NONE,
    };
    frame.emit(now, env, |account, seq, now| {
        FundsMoved::new(account, seq, now, &moved)
    })
}
