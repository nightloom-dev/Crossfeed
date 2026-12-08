//! `update_settings`, owner only: change the autopilot settings.
//!
//! A change toward safety applies at once. A change that increases risk in any respect, as
//! [`ballast_math::Settings::is_risk_increase_to`] decides, waits
//! [`SETTINGS_DELAY_SECONDS`] as pending settings; then anyone may apply it with
//! [`super::apply_settings`] (invariant 7, `docs/security/audit-package.md` section 4).
//!
//! Each call replaces whatever was pending. The owner cancels a pending change by sending
//! the settings in force: that is no change, so it applies at once and clears the pending one.
//!
//! Accounts: [`ACCOUNTS`]. Arguments: [`SettingsData`].
//!
//! Emits [`SettingsChanged`]: [`SettingsChange::Applied`] or [`SettingsChange::Scheduled`].

use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;

use crate::checked::{self, Ballast, Emitter, Signer};
use crate::env::Env;
use crate::error::BallastError;
use crate::events::{self, SettingsChange, SettingsChanged};
use crate::instruction::AccountSpec;
use crate::state::{PendingSettings, SETTINGS_DELAY_SECONDS, SettingsData};

/// The accounts, in order.
pub const ACCOUNTS: [AccountSpec; 4] = [
    AccountSpec::new("owner", "the owner").signer(),
    AccountSpec::new("account", "the owner's Ballast account").writable(),
    events::AUTHORITY_ACCOUNT,
    events::PROGRAM_ACCOUNT,
];

/// Runs the instruction.
///
/// # Errors
/// An account check failed, or the settings are malformed or invalid.
pub fn process(accounts: &[AccountInfo], args: &[u8], env: &impl Env) -> ProgramResult {
    let [owner, account, authority, program] = checked::exactly::<{ ACCOUNTS.len() }>(accounts)?;
    let owner = Signer::new(owner)?;
    let account = Ballast::writable(account)?.owned_by(&owner)?;
    let emitter = Emitter::new(authority, program)?;

    let data = SettingsData::read(args)?;
    let new = data.settings()?;
    let now = env.now()?;

    let event = {
        let mut state = account.write()?;
        let current = state.settings.settings()?;
        let (change, effective_at) = if current.is_risk_increase_to(&new) {
            let effective_at = now
                .unix_timestamp
                .checked_add(SETTINGS_DELAY_SECONDS)
                .ok_or(BallastError::MathOverflow)?;
            state.pending = PendingSettings::scheduled(data, effective_at);
            (SettingsChange::Scheduled, effective_at)
        } else {
            state.settings = data;
            state.pending = PendingSettings::NONE;
            (SettingsChange::Applied, now.unix_timestamp)
        };
        let seq = state.next_event_seq()?;
        SettingsChanged::new(account.key(), seq, now, change, effective_at, data)
    };
    emitter.emit(&event, env)
}
