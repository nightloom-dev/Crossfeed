//! The program's entrypoint, built unless the `no-entrypoint` feature is on.

use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::pubkey::Pubkey;

use crate::env::Syscalls;
use crate::processor;

/// Most accounts an instruction takes. Pinocchio parses at most this many into a stack array
/// and skips the rest; every instruction checks its exact account count, so skipped accounts
/// are refused, never ignored. 64 is the transaction account-lock limit.
const MAX_ACCOUNTS: usize = 64;

pinocchio::program_entrypoint!(process_instruction, MAX_ACCOUNTS);
// Dependencies of the Phoenix CPI crate link `std`, so the standard panic machinery is present.
pinocchio::default_allocator!();
pinocchio::default_panic_handler!();

fn process_instruction(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    data: &[u8],
) -> ProgramResult {
    processor::process(program_id, accounts, data, &Syscalls)
}
