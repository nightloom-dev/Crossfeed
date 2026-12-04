//! `open_phoenix`, owner only: pin the trading venue on Phoenix (ADR 0008).
//!
//! Ballast does not register the trader account: Phoenix registers and activates it, with its
//! onboarder's co-signature, in its own instructions. This instruction pins a trader account
//! that exists and is the Ballast account's, and one to three of Phoenix's markets, each with
//! its asset read from its order book ([`crate::venues::phoenix::accounts::Open::config`]). An
//! unused market is passed as this program's address, for both of its accounts.
//!
//! The venue opens once: its addresses never change afterwards (invariant 6). With the trading
//! slot taken: [`crate::error::BallastError::VenueAlreadyOpen`].
//!
//! Accounts: [`ACCOUNTS`]. Arguments: none.
//!
//! Emits [`VenueOpened`].

use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;

use super::owner::{ACCOUNT, EVENTS, Frame, OWNER};
use crate::env::Env;
use crate::error::BallastError;
use crate::events::VenueOpened;
use crate::instruction::{AccountSpec, concat};
use crate::state::VenueKind;
use crate::venues::phoenix::accounts::Open;

/// The accounts, in order: the owner; the account; [`Open`]: the trader account, then each
/// market's order book and splines; the event accounts.
pub const ACCOUNTS: [AccountSpec; 11] = concat(&[&[OWNER, ACCOUNT], &Open::ACCOUNTS, &EVENTS]);

/// Runs the instruction.
///
/// # Errors
/// An account check failed; the arguments are not empty; the trading slot is taken.
pub fn process(accounts: &[AccountInfo], args: &[u8], env: &impl Env) -> ProgramResult {
    let (frame, venue) = Frame::split::<{ ACCOUNTS.len() }>(accounts, &OWNER)?;
    let config = Open::config(frame.account.key(), venue, env)?;
    if !args.is_empty() {
        return Err(BallastError::InvalidInstructionData.into());
    }
    let now = env.now()?;

    frame.account.write()?.open_venue(&config)?;

    frame.emit(now, env, |account, seq, now| {
        VenueOpened::new(account, seq, now, VenueKind::Phoenix, false)
    })
}
