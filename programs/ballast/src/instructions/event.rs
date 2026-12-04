//! The event path: the instruction this program sends itself to emit an event
//! ([`crate::events`], ADR 0005).
//!
//! Nobody else can send it: it succeeds only when signed by the event authority, which only
//! this program can sign for, and only in a call it makes itself. It reads nothing else and
//! changes nothing; the event is in the instruction data for readers of the transaction.
//!
//! Accounts:
//! 0. `[signer]` the event authority.
//!
//! Data: [`crate::events::TAG`], then the event, which is not read.

use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;

use crate::checked;

/// Runs the event path.
///
/// # Errors
/// The account is not the event authority, did not sign, or is not the only one.
pub fn process(accounts: &[AccountInfo]) -> ProgramResult {
    let [authority] = checked::exactly(accounts)?;
    checked::signing_event_authority(authority)?;
    Ok(())
}
