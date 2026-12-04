//! `open_kamino`, owner only: open the lending venue on Kamino, or open it again after klend
//! closed its obligation (ADR 0008).
//!
//! - With the lending slot empty, klend creates the Ballast account's user metadata, its
//!   obligation in the JLP market and the obligation's accounts in both reserves' farms, the
//!   account's PDA signing and the owner paying the rent. The account then pins the venue
//!   ([`KaminoConfig`]): its addresses never change afterwards (invariant 6).
//! - With Kamino in the slot and its obligation closed by klend, which a withdrawal of
//!   everything does, klend creates the obligation again at the pinned address, and nothing
//!   else: the user metadata and the farm accounts outlive it.
//! - Otherwise the venue is open: [`BallastError::VenueAlreadyOpen`].
//!
//! Accounts: [`ACCOUNTS`]. Arguments: none.
//!
//! Emits [`VenueOpened`].

use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;

use super::owner::{ACCOUNT, EVENTS, Frame, WRITABLE_OWNER};
use crate::env::Env;
use crate::error::BallastError;
use crate::events::VenueOpened;
use crate::instruction::{AccountSpec, concat};
use crate::state::VenueKind;
use crate::venues::kamino::KaminoConfig;
use crate::venues::kamino::accounts::{Open, Owner, Payer, Programs};
use crate::venues::kamino::cpi;

/// The accounts, in order: the owner, who pays the rent of what klend creates; the account;
/// [`Programs`]; [`Open`]; the event accounts.
pub const ACCOUNTS: [AccountSpec; 20] = concat(&[
    &[WRITABLE_OWNER, ACCOUNT],
    &Programs::ACCOUNTS,
    &Open::ACCOUNTS,
    &EVENTS,
]);

/// Runs the instruction.
///
/// # Errors
/// An account check failed; the arguments are not empty; the lending slot holds an open
/// venue; klend refused to create an account.
pub fn process(accounts: &[AccountInfo], args: &[u8], env: &impl Env) -> ProgramResult {
    let (frame, venue) = Frame::split::<{ ACCOUNTS.len() }>(accounts, &WRITABLE_OWNER)?;
    let (programs, open) = venue
        .split_at_checked(Programs::LEN)
        .ok_or(BallastError::WrongAccountCount)?;
    let programs = Programs::new(programs)?;
    let open = Open::new(open)?;
    if !args.is_empty() {
        return Err(BallastError::InvalidInstructionData.into());
    }
    let now = env.now()?;

    let owner = Owner::new(frame.account.info())?;
    let payer = Payer::new(frame.owner.info())?;
    // Copied out, so that no borrow of the account is held while klend runs.
    let pinned = pinned(&frame)?;
    let reopened = if let Some(pinned) = pinned {
        open.reopening(&pinned)?;
        cpi::reopen(&open, &owner, &payer)?;
        true
    } else {
        cpi::open(&programs, &open, &owner, &payer)?;
        frame.account.write()?.open_venue(&open.config())?;
        false
    };

    frame.emit(now, env, |account, seq, now| {
        VenueOpened::new(account, seq, now, VenueKind::Kamino, reopened)
    })
}

/// The Kamino venue the account pinned, or `None` if its lending slot is empty.
///
/// # Errors
/// An error of [`crate::state::BallastAccount::venue`]: the slot holds another venue, or a
/// configuration this program does not read.
fn pinned(frame: &Frame<'_>) -> Result<Option<KaminoConfig>, ProgramError> {
    let state = frame.account.read()?;
    if state.lending.kind()?.is_none() {
        return Ok(None);
    }
    Ok(Some(*state.venue::<KaminoConfig>()?))
}
