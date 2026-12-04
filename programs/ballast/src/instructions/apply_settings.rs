//! `apply_settings`, anyone: put pending settings in force once their delay has passed.
//!
//! The instruction applies only settings the owner signed with [`super::update_settings`],
//! and only after [`crate::state::SETTINGS_DELAY_SECONDS`]. Anyone may call it, so a
//! risk-increasing change the owner asked for does not depend on our keeper.
//!
//! Accounts: [`ACCOUNTS`]. Arguments: none.
//!
//! Emits [`SettingsChanged`] with [`SettingsChange::AppliedAfterDelay`].

use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;

use crate::checked::{self, Ballast, Emitter};
use crate::env::Env;
use crate::error::BallastError;
use crate::events::{self, SettingsChange, SettingsChanged};
use crate::instruction::AccountSpec;
use crate::state::PendingSettings;

/// The accounts, in order.
pub const ACCOUNTS: [AccountSpec; 3] = [
    AccountSpec::new("account", "a Ballast account with pending settings").writable(),
    events::AUTHORITY_ACCOUNT,
    events::PROGRAM_ACCOUNT,
];

/// Runs the instruction.
///
/// # Errors
/// An account check failed; there are no pending settings, or they are not due yet.
pub fn process(accounts: &[AccountInfo], args: &[u8], env: &impl Env) -> ProgramResult {
    let [account, authority, program] = checked::exactly::<{ ACCOUNTS.len() }>(accounts)?;
    let account = Ballast::writable(account)?;
    let emitter = Emitter::new(authority, program)?;
    if !args.is_empty() {
        return Err(BallastError::InvalidInstructionData.into());
    }
    let now = env.now()?;

    let event = {
        let mut state = account.write()?;
        let (pending, effective_at) = state.pending.get().ok_or(BallastError::NoPendingSettings)?;
        if now.unix_timestamp < effective_at {
            return Err(BallastError::SettingsNotDue.into());
        }
        // Settings are validated when sent; check again under the rules of the program in
        // force.
        pending.settings()?;

        state.settings = pending;
        state.pending = PendingSettings::NONE;
        let seq = state.next_event_seq()?;
        SettingsChanged::new(
            account.key(),
            seq,
            now,
            SettingsChange::AppliedAfterDelay,
            effective_at,
            pending,
        )
    };
    emitter.emit(&event, env)
}
