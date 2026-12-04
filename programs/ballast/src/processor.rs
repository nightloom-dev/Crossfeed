//! Dispatch: from instruction data to the instruction's handler.

use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::pubkey::Pubkey;

use crate::env::Env;
use crate::error::BallastError;
use crate::events;
use crate::instruction::Tag;
use crate::instructions;

/// Runs one instruction. The entrypoint calls this with the runtime's syscalls; host tests call
/// it with a fixed time and a model of the System program ([`crate::env`]).
///
/// # Errors
/// [`BallastError::WrongProgramId`] if the program runs under another address, so that every
/// account it owns is checked against [`crate::ID`]; otherwise the instruction's error.
/// Data that starts with [`events::TAG`] is an event this program emitted, and goes to the
/// event path before any instruction tag is read (ADR 0005).
pub fn process(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    data: &[u8],
    env: &impl Env,
) -> ProgramResult {
    if program_id != &crate::ID {
        return Err(BallastError::WrongProgramId.into());
    }
    if data.starts_with(&events::TAG) {
        return instructions::event::process(accounts);
    }
    let (tag, args) = Tag::parse(data)?;
    match tag {
        Tag::CreateAccount => instructions::create_account::process(accounts, args, env),
        Tag::UpdateSettings => instructions::update_settings::process(accounts, args, env),
        Tag::ApplySettings => instructions::apply_settings::process(accounts, args, env),
    }
}
