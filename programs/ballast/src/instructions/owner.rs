//! What every owner instruction's accounts begin and end with, checked the same way in each
//! (ADR 0008): the owner, signing; the owner's Ballast account, writable; then the venue's
//! accounts, or the token accounts; then the event authority and this program (ADR 0005).
//! And the arguments of those that move an amount ([`AmountArgs`]), or take none
//! ([`no_arguments`]).
//!
//! Not an instruction: the owner instructions' handlers split their accounts here.

use bytemuck::{Pod, Zeroable};
use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;

use crate::checked::{self, Ballast, Emitter, Signer};
use crate::clock::Now;
use crate::env::Env;
use crate::error::BallastError;
use crate::events::{self, Event};
use crate::instruction::AccountSpec;
use crate::state::pod::PodU64;

/// The owner, signing.
pub const OWNER: AccountSpec = AccountSpec::new("owner", "the owner").signer();

/// The owner, signing and writable: the owner pays the rent of what the instruction creates,
/// or receives what it sends out of the account.
pub const WRITABLE_OWNER: AccountSpec = AccountSpec::new(
    "owner",
    "the owner, who pays the rent of what the instruction creates or receives what it sends",
)
.signer()
.writable();

/// The owner's Ballast account. Writable: the instruction counts its event in it, at least.
pub const ACCOUNT: AccountSpec =
    AccountSpec::new("account", "the owner's Ballast account").writable();

/// The accounts every owner instruction ends with.
pub const EVENTS: [AccountSpec; 2] = [events::AUTHORITY_ACCOUNT, events::PROGRAM_ACCOUNT];

/// Arguments of an owner instruction that moves an amount.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable)]
#[repr(C)]
pub struct AmountArgs {
    /// The amount, in base units of the token the instruction names. `u64::MAX` is all of it,
    /// where the instruction says so. Never zero.
    pub amount: PodU64,
}

impl AmountArgs {
    /// Size of the arguments in bytes.
    pub const LEN: usize = size_of::<Self>();

    /// Reads the amount from instruction data.
    ///
    /// # Errors
    /// [`BallastError::InvalidInstructionData`] unless `bytes` is exactly [`Self::LEN`] long;
    /// [`BallastError::ZeroAmount`] if the amount is zero: there is nothing to move.
    pub fn read(bytes: &[u8]) -> Result<u64, BallastError> {
        let args: Self = bytemuck::try_pod_read_unaligned(bytes)
            .map_err(|_| BallastError::InvalidInstructionData)?;
        match args.amount.get() {
            0 => Err(BallastError::ZeroAmount),
            amount => Ok(amount),
        }
    }
}

/// Checks that an instruction without arguments got none.
///
/// # Errors
/// [`BallastError::InvalidInstructionData`] if `args` is not empty.
pub const fn no_arguments(args: &[u8]) -> Result<(), BallastError> {
    if args.is_empty() {
        Ok(())
    } else {
        Err(BallastError::InvalidInstructionData)
    }
}

/// The checked accounts every owner instruction has.
#[derive(Clone, Copy)]
pub struct Frame<'a> {
    /// The owner, who signed.
    pub owner: Signer<'a>,
    /// The owner's Ballast account, writable.
    pub account: Ballast<'a>,
    /// The accounts the instruction emits its event with.
    pub emitter: Emitter<'a>,
}

impl<'a> Frame<'a> {
    /// Splits `accounts`, exactly `N` of them, into the frame, checked, and the accounts
    /// between: the venue's, or the token accounts. `owner` is how the instruction takes the
    /// owner: [`OWNER`] or [`WRITABLE_OWNER`].
    ///
    /// # Errors
    /// [`BallastError::WrongAccountCount`] unless there are `N` accounts;
    /// [`BallastError::MissingSignature`] or [`BallastError::NotWritable`] for the owner;
    /// an error of [`Ballast::writable`] or [`Ballast::owned_by`] for the account; an error of
    /// [`Emitter::new`].
    pub fn split<const N: usize>(
        accounts: &'a [AccountInfo],
        owner: &AccountSpec,
    ) -> Result<(Self, &'a [AccountInfo]), ProgramError> {
        let accounts = checked::exactly::<N>(accounts)?;
        let ([owner_info, account], rest) = accounts
            .split_first_chunk::<2>()
            .ok_or(BallastError::WrongAccountCount)?;
        let (between, [authority, program]) = rest
            .split_last_chunk::<2>()
            .ok_or(BallastError::WrongAccountCount)?;
        let signer = if owner.writable {
            Signer::paying(owner_info)?
        } else {
            Signer::new(owner_info)?
        };
        let account = Ballast::writable(account)?.owned_by(&signer)?;
        let emitter = Emitter::new(authority, program)?;
        Ok((
            Self {
                owner: signer,
                account,
                emitter,
            },
            between,
        ))
    }

    /// Counts the instruction's event in the account and emits it: `event` makes it from the
    /// account's address, its `seq` and `now`. The last step of the instruction.
    ///
    /// # Errors
    /// [`BallastError::MathOverflow`] after `u64::MAX` events; a borrow error; the event
    /// call's error.
    pub fn emit<E: Event>(
        &self,
        now: Now,
        env: &impl Env,
        event: impl FnOnce(&Pubkey, u64, Now) -> E,
    ) -> ProgramResult {
        let seq = self.account.write()?.next_event_seq()?;
        self.emitter.emit(&event(self.account.key(), seq, now), env)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_amount_is_eight_bytes_little_endian() {
        assert_eq!(AmountArgs::LEN, 8);
        assert_eq!(AmountArgs::read(&[1, 2, 0, 0, 0, 0, 0, 0]), Ok(0x0201));
        assert_eq!(AmountArgs::read(&[0xFF; 8]), Ok(u64::MAX));
    }

    #[test]
    fn an_amount_of_another_length_is_refused() {
        for len in [0, 7, 9] {
            assert_eq!(
                AmountArgs::read(&vec![1; len]),
                Err(BallastError::InvalidInstructionData),
                "{len} bytes"
            );
        }
    }

    #[test]
    fn nothing_to_move_is_refused() {
        assert_eq!(AmountArgs::read(&[0; 8]), Err(BallastError::ZeroAmount));
    }

    #[test]
    fn an_instruction_without_arguments_takes_no_data() {
        assert_eq!(no_arguments(&[]), Ok(()));
        assert_eq!(
            no_arguments(&[0]),
            Err(BallastError::InvalidInstructionData)
        );
    }
}
