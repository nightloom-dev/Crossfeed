//! `create_account`, owner only: create the owner's Ballast account number `index`.
//!
//! The account is the program address of [`SEED`], the owner and `index` with the canonical
//! bump, so an owner has one account per number and clients find it without an index. It
//! starts with the given settings in force, nothing pending and no venue open; each venue is
//! opened by its own instruction.
//!
//! Anyone can send lamports to the address before the account exists, and the System
//! program's `CreateAccount` refuses an address that holds lamports. So a funded address is
//! created in three steps instead: top it up to the rent-exempt minimum, allocate its data,
//! assign it to this program. Sending lamports there cannot block an owner's account.
//!
//! Accounts: [`ACCOUNTS`]. Arguments: [`CreateAccountArgs`].
//!
//! Emits [`SettingsChanged`] with [`SettingsChange::Created`], the account's first event.

use bytemuck::{Pod, Zeroable};
use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;

use crate::checked::{self, Emitter, Signer, Uncreated};
use crate::env::Env;
use crate::error::BallastError;
use crate::events::{self, SettingsChange, SettingsChanged};
use crate::instruction::AccountSpec;
use crate::state::pod::PodU16;
use crate::state::{BallastAccount, SEED, SettingsData};
use crate::system::{self, SystemCall};

/// The accounts, in order.
pub const ACCOUNTS: [AccountSpec; 5] = [
    AccountSpec::new("owner", "the owner, who pays the rent")
        .signer()
        .writable(),
    AccountSpec::new(
        "account",
        "the new account, at the program address of the owner and its number",
    )
    .writable(),
    AccountSpec::new("system_program", "the System program").at(system::ID),
    events::AUTHORITY_ACCOUNT,
    events::PROGRAM_ACCOUNT,
];

/// Arguments of `create_account`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable)]
#[repr(C)]
pub struct CreateAccountArgs {
    /// The account's number among the owner's accounts, a seed of its address.
    pub index: PodU16,
    /// The settings in force from the start.
    pub settings: SettingsData,
}

impl CreateAccountArgs {
    /// Size of the arguments in bytes.
    pub const LEN: usize = size_of::<Self>();

    /// Reads the arguments from instruction data.
    ///
    /// # Errors
    /// [`BallastError::InvalidInstructionData`] unless `bytes` is exactly [`Self::LEN`] long.
    pub fn read(bytes: &[u8]) -> Result<Self, BallastError> {
        bytemuck::try_pod_read_unaligned(bytes).map_err(|_| BallastError::InvalidInstructionData)
    }
}

/// Runs the instruction.
///
/// # Errors
/// An account check failed, the arguments are malformed, the settings are invalid, or the
/// System program refused.
pub fn process(accounts: &[AccountInfo], args: &[u8], env: &impl Env) -> ProgramResult {
    let [owner, account, system_program, authority, program] =
        checked::exactly::<{ ACCOUNTS.len() }>(accounts)?;
    let owner = Signer::paying(owner)?;
    checked::program(system_program, &system::ID)?;
    let emitter = Emitter::new(authority, program)?;
    let args = CreateAccountArgs::read(args)?;
    args.settings.settings()?;

    let index = args.index.bytes();
    let (address, bump) = env
        .find_program_address(&[SEED, owner.key(), index], &crate::ID)
        .ok_or(BallastError::WrongAddress)?;
    let account = Uncreated::new(account, &address)?;

    let bump = [bump];
    let signer = pinocchio::seeds!(SEED, owner.key(), index, &bump);
    let rent = env.rent_exempt_minimum(BallastAccount::LEN)?;
    let space = u64::try_from(BallastAccount::LEN).map_err(|_| BallastError::MathOverflow)?;
    if account.lamports() == 0 {
        let create = SystemCall::CreateAccount {
            lamports: rent,
            space,
            owner: crate::ID,
        };
        env.invoke_system(&create, &[owner.info(), account.info()], &signer)?;
    } else {
        let missing = rent.saturating_sub(account.lamports());
        if missing > 0 {
            let top_up = SystemCall::Transfer { lamports: missing };
            env.invoke_system(&top_up, &[owner.info(), account.info()], &signer)?;
        }
        env.invoke_system(&SystemCall::Allocate { space }, &[account.info()], &signer)?;
        let assign = SystemCall::Assign { owner: crate::ID };
        env.invoke_system(&assign, &[account.info()], &signer)?;
    }

    let [bump] = bump;
    let mut state = BallastAccount::new(*owner.key(), args.index.get(), bump, args.settings);
    let seq = state.next_event_seq()?;
    let account = account.initialize(&state)?;

    let now = env.now()?;
    let event = SettingsChanged::new(
        account.key(),
        seq,
        now,
        SettingsChange::Created,
        now.unix_timestamp,
        args.settings,
    );
    emitter.emit(&event, env)
}

#[cfg(test)]
mod tests {
    use core::mem::offset_of;

    use super::*;

    #[test]
    fn the_arguments_are_laid_out_as_documented() {
        assert_eq!(CreateAccountArgs::LEN, 40);
        assert_eq!(offset_of!(CreateAccountArgs, index), 0);
        assert_eq!(offset_of!(CreateAccountArgs, settings), 2);
    }

    #[test]
    fn arguments_of_another_length_are_refused() {
        let bytes = [0u8; CreateAccountArgs::LEN + 1];
        assert_eq!(
            CreateAccountArgs::read(&bytes[..CreateAccountArgs::LEN - 1]),
            Err(BallastError::InvalidInstructionData)
        );
        assert_eq!(
            CreateAccountArgs::read(&bytes),
            Err(BallastError::InvalidInstructionData)
        );
        assert!(CreateAccountArgs::read(&bytes[..CreateAccountArgs::LEN]).is_ok());
    }
}
