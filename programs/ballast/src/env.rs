//! What the program asks of the runtime besides its accounts: the rent-exempt minimum,
//! program addresses, the System program, SPL Token, the call that emits an event and the
//! return data of the last call, on top of the time ([`Clock`]).
//!
//! On-chain these are syscalls and CPIs. Off-chain Pinocchio's syscalls return nothing
//! useful and a CPI does nothing, so the host tests supply an [`Env`] of their own: a fixed
//! time, the Solana SDK's program-address search, models of the System program and of SPL
//! Token, a recorder of events that runs the program's own event path, and return data the
//! test queues. The System program and SPL Token are modelled because the instructions this
//! program sends them are few, small and fixed, and the event call is this program's own.
//! The venues are not: a model of Kamino or Phoenix would test the model, so their calls are
//! tested on the fork (ADR 0003). What a venue returns is data a test can give, though: the
//! host tests check how the program reads it.

use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::cpi::invoke_signed;
use pinocchio::instruction::{AccountMeta, Instruction, Seed, Signer};
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;
use pinocchio::sysvars::Sysvar;
use pinocchio::sysvars::rent::Rent;

use crate::clock::{Clock, Now};
use crate::error::BallastError;
use crate::events;
use crate::system::{self, SystemCall};
use crate::token::{self, TokenCall};

/// The runtime as an instruction sees it.
pub trait Env: Clock {
    /// Lamports that make an account of `data_len` bytes rent-exempt.
    ///
    /// # Errors
    /// The Rent sysvar could not be read.
    fn rent_exempt_minimum(&self, data_len: usize) -> Result<u64, ProgramError>;

    /// The program address of `seeds` under `program_id` with the canonical bump: the highest
    /// bump whose address is off the curve. `None` if no bump gives one.
    fn find_program_address(&self, seeds: &[&[u8]], program_id: &Pubkey) -> Option<(Pubkey, u8)>;

    /// Sends `call` to the System program, with `accounts` in the order [`SystemCall::flags`]
    /// lists them. `signer` are the seeds of this program's address that signs, bump included.
    ///
    /// # Errors
    /// The System program's error, or [`BallastError::WrongAccountCount`] if `accounts` do not
    /// match the call.
    fn invoke_system(
        &self,
        call: &SystemCall,
        accounts: &[&AccountInfo],
        signer: &[Seed<'_>],
    ) -> ProgramResult;

    /// Sends `call` to SPL Token, with `accounts` in the order [`TokenCall::flags`] lists
    /// them. `signer` are the seeds of this program's address that signs, bump included.
    ///
    /// # Errors
    /// SPL Token's error.
    fn invoke_token(
        &self,
        call: &TokenCall,
        accounts: [&AccountInfo; 3],
        signer: &[Seed<'_>],
    ) -> ProgramResult;

    /// Emits an event: sends `data`, [`events::TAG`] and then the event, to this program,
    /// signed by `authority`, the event authority (ADR 0005).
    ///
    /// # Errors
    /// The runtime refused the call, or the event path did.
    fn emit_event(&self, data: &[u8], authority: &AccountInfo) -> ProgramResult;

    /// Reads the return data the instruction's last call left: `read` gets the program that
    /// set it and the bytes. `None` if no program set any.
    fn with_return_data<R>(&self, read: impl FnOnce(&Pubkey, &[u8]) -> R) -> Option<R>;
}

/// The runtime itself: sysvars and program addresses through syscalls, the System program by
/// CPI.
#[derive(Clone, Copy, Debug, Default)]
pub struct Syscalls;

impl Clock for Syscalls {
    fn now(&self) -> Result<Now, ProgramError> {
        let clock = pinocchio::sysvars::clock::Clock::get()?;
        Ok(Now {
            slot: clock.slot,
            unix_timestamp: clock.unix_timestamp,
        })
    }
}

impl Env for Syscalls {
    fn rent_exempt_minimum(&self, data_len: usize) -> Result<u64, ProgramError> {
        Ok(Rent::get()?.minimum_balance(data_len))
    }

    fn find_program_address(&self, seeds: &[&[u8]], program_id: &Pubkey) -> Option<(Pubkey, u8)> {
        pinocchio::pubkey::try_find_program_address(seeds, program_id)
    }

    fn invoke_system(
        &self,
        call: &SystemCall,
        accounts: &[&AccountInfo],
        signer: &[Seed<'_>],
    ) -> ProgramResult {
        let (data, len) = call.data();
        let data = data
            .get(..len)
            .ok_or(ProgramError::InvalidInstructionData)?;
        let signers = [Signer::from(signer)];
        match (call.flags(), accounts) {
            ([only], [account]) => {
                let metas = [AccountMeta::new(account.key(), only.writable, only.signer)];
                let instruction = Instruction {
                    program_id: &system::ID,
                    data,
                    accounts: &metas,
                };
                invoke_signed(&instruction, &[*account], &signers)
            }
            ([first, second], [from, to]) => {
                let metas = [
                    AccountMeta::new(from.key(), first.writable, first.signer),
                    AccountMeta::new(to.key(), second.writable, second.signer),
                ];
                let instruction = Instruction {
                    program_id: &system::ID,
                    data,
                    accounts: &metas,
                };
                invoke_signed(&instruction, &[*from, *to], &signers)
            }
            _ => Err(BallastError::WrongAccountCount.into()),
        }
    }

    fn invoke_token(
        &self,
        call: &TokenCall,
        accounts: [&AccountInfo; 3],
        signer: &[Seed<'_>],
    ) -> ProgramResult {
        let (data, len) = call.data();
        let data = data
            .get(..len)
            .ok_or(ProgramError::InvalidInstructionData)?;
        let [first, second, third] = call.flags();
        let [one, two, three] = accounts;
        let metas = [
            AccountMeta::new(one.key(), first.writable, first.signer),
            AccountMeta::new(two.key(), second.writable, second.signer),
            AccountMeta::new(three.key(), third.writable, third.signer),
        ];
        let instruction = Instruction {
            program_id: &token::ID,
            data,
            accounts: &metas,
        };
        invoke_signed(&instruction, &accounts, &[Signer::from(signer)])
    }

    // The only place the event authority's seeds sign: the account is never passed on to
    // another program.
    fn emit_event(&self, data: &[u8], authority: &AccountInfo) -> ProgramResult {
        let metas = [AccountMeta::readonly_signer(authority.key())];
        let instruction = Instruction {
            program_id: &crate::ID,
            data,
            accounts: &metas,
        };
        let bump = [events::AUTHORITY_BUMP];
        let seeds = pinocchio::seeds!(events::AUTHORITY_SEED, &bump);
        invoke_signed(&instruction, &[authority], &[Signer::from(&seeds)])
    }

    fn with_return_data<R>(&self, read: impl FnOnce(&Pubkey, &[u8]) -> R) -> Option<R> {
        pinocchio::cpi::get_return_data().map(|data| read(data.program_id(), data.as_slice()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_runtime_is_not_available_off_chain() {
        // Host tests must pass an environment; off-chain the syscalls fail or find nothing
        // instead of inventing a time, a rent or an address.
        assert_eq!(Syscalls.now(), Err(ProgramError::UnsupportedSysvar));
        assert_eq!(
            Syscalls.rent_exempt_minimum(1),
            Err(ProgramError::UnsupportedSysvar)
        );
        assert_eq!(Syscalls.find_program_address(&[b"seed"], &crate::ID), None);
        assert_eq!(Syscalls.with_return_data(|_, _| ()), None);
    }
}
