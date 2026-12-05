//! The transaction around a remedy (ADR 0009; threat model OD-6 and OD-15).
//!
//! A remedy reads both venues and acts on what it read, so nothing may run around it that
//! the program cannot see. `finish_withdrawal` reads a payout and repays with it, and runs in
//! the same transactions, so the same checks apply to it. Two checks, both read from the
//! instructions sysvar ([`crate::transaction`]):
//!
//! - **Top level only** ([`BallastError::CalledByProgram`]). The top-level instruction
//!   running is this program's, with the instruction's tag. A program that called the remedy
//!   would run its own code before and after it, out of the guard's sight (T-33). The check
//!   holds because the runtime refuses a call back into a program already running, unless
//!   it calls itself, and this program calls itself only to emit events, which run no remedy.
//!   It needs no stack height, which only an unsafe syscall reads.
//! - **Only what a keeper needs** ([`BallastError::ForeignInstruction`]). Every top-level
//!   instruction of the transaction is on [`allowed`]'s list. That keeps flash loans, and
//!   every other way to move a venue without capital, out of a remedy's transaction (T-29 to
//!   T-31, T-38); owner instructions too, since a keeper needs none. Beside
//!   `finish_withdrawal` alone, the list also takes Lighthouse's instructions, which wallets
//!   add to what they sign, so that an owner can finish a withdrawal from one (T-86).
//!
//! The guard sees one transaction. A bundle still lets someone trade around a remedy with
//! their own capital; the order's price limit and the band bound that (T-27, T-29).

use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;
use pinocchio::sysvars::instructions::INSTRUCTIONS_ID;
use pinocchio_pubkey::pubkey;

use crate::error::BallastError;
use crate::instruction::Tag;
use crate::system;
use crate::token::ASSOCIATED_TOKEN_ID;
use crate::transaction::{TopLevel, Transaction};
use crate::venues::kamino::KLEND_PROGRAM_ID;
use crate::venues::kamino::encode::discriminator::{
    REFRESH_OBLIGATION, REFRESH_RESERVE, REFRESH_RESERVES_BATCH,
};
use crate::venues::phoenix::address::ETERNAL;

/// The Compute Budget program: a transaction's compute limit and priority fee.
pub const COMPUTE_BUDGET_ID: Pubkey = pubkey!("ComputeBudget111111111111111111111111111111");
/// Scope, the oracle klend reads the venue's prices from.
pub const SCOPE_ID: Pubkey = pubkey!("HFn8GnPADiny6XqUoWE8uRPPxb29ikn4yTuPa9MF2fWJ");
/// Lighthouse, whose assertions Phantom and Solflare add to the transactions they sign: each
/// fails the transaction if an account is not as the wallet's simulation showed it. Nobody can
/// upgrade it: its upgrade authority has been none since slot 302,855,061 (2024-11-22), as
/// read on mainnet at slot 477,682,570 (ADR 0009, refinement of 2026-12-05).
pub const LIGHTHOUSE_ID: Pubkey = pubkey!("L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95");

/// The associated token account program's `CreateIdempotent`: its whole data.
const CREATE_IDEMPOTENT: [u8; 1] = [1];
/// The System program's `Transfer`: its index, then the lamports.
const SYSTEM_TRANSFER: [u8; 4] = 2_u32.to_le_bytes();
/// The size of a `Transfer`'s data.
const SYSTEM_TRANSFER_LEN: usize = 12;
/// Phoenix's `ConsumeWithdrawQueue`, the crank that pays a queued withdrawal.
const CONSUME_WITHDRAW_QUEUE: [u8; 8] =
    phoenix_rise_ix::discriminants::PhoenixInstruction::ConsumeWithdrawQueue.discriminant();

/// Checks the transaction a remedy or `finish_withdrawal` runs in: the instruction `tag` is the
/// top-level instruction running, and every top-level instruction is [`allowed`] beside it.
///
/// # Errors
/// - [`BallastError::WrongAddress`] if `sysvar` is not the instructions sysvar;
/// - [`BallastError::UnreadableInstructions`] if its data does not read;
/// - [`BallastError::CalledByProgram`] if the instruction running at the top level is not
///   this program's `tag`;
/// - [`BallastError::ForeignInstruction`] if a top-level instruction is not allowed;
/// - a borrow error if the sysvar's data is borrowed mutably.
pub fn check(sysvar: &AccountInfo, tag: Tag) -> Result<(), ProgramError> {
    if sysvar.key() != &INSTRUCTIONS_ID {
        return Err(BallastError::WrongAddress.into());
    }
    let data = sysvar.try_borrow_data()?;
    let transaction = Transaction::new(&data)?;
    require_top_level(&transaction, tag)?;
    require_allowed(&transaction, tag)?;
    Ok(())
}

/// Checks that the top-level instruction running is this program's `tag`.
///
/// # Errors
/// [`BallastError::CalledByProgram`] if it is another's, or this program's with another
/// tag; [`BallastError::UnreadableInstructions`] if it does not read.
pub fn require_top_level(transaction: &Transaction<'_>, tag: Tag) -> Result<(), BallastError> {
    let current = transaction.current()?;
    if current.program_id != &crate::ID || current.data.first() != Some(&(tag as u8)) {
        return Err(BallastError::CalledByProgram);
    }
    Ok(())
}

/// Checks that every top-level instruction of the transaction is [`allowed`] beside `running`,
/// the instruction running.
///
/// # Errors
/// [`BallastError::ForeignInstruction`] if one is not;
/// [`BallastError::UnreadableInstructions`] if one does not read.
pub fn require_allowed(transaction: &Transaction<'_>, running: Tag) -> Result<(), BallastError> {
    for instruction in transaction.instructions() {
        if !allowed(&instruction?, running) {
            return Err(BallastError::ForeignInstruction);
        }
    }
    Ok(())
}

/// Whether the instruction `running`, a remedy or `finish_withdrawal`, may run in a transaction
/// with `instruction` at the top level. Allowed beside either:
///
/// - Compute Budget's instructions;
/// - this program's permissionless instructions, `apply_settings`, the remedies and
///   `finish_withdrawal`, for any account: a keeper may batch several;
/// - klend's refreshes, which anyone may send and which only bring a reserve or an obligation
///   up to date ([`klend_refresh`]);
/// - Scope's instructions: to anyone, they only refresh prices, and the rest need Scope's
///   admin, who could change prices in an earlier transaction anyway;
/// - Phoenix's `ConsumeWithdrawQueue`, the crank that pays queued withdrawals;
/// - the associated token account program's `CreateIdempotent`;
/// - the System program's `Transfer`, for a tip.
///
/// Beside `finish_withdrawal` alone, Lighthouse's instructions ([`LIGHTHOUSE_ID`]), whatever
/// their data: a wallet adds them to what it signs, and an owner finishes a withdrawal from a
/// wallet. Lighthouse's code cannot change. It writes only its own memory accounts, through
/// the System program and from a payer who signs, and passes the other programs it calls,
/// SPL Account Compression and Noop, nothing writable or signing: it moves no venue. All of
/// its instructions, since a wallet may copy an account into that memory before and assert a
/// change against it after; data Lighthouse does not know fails Lighthouse itself. A remedy
/// still refuses them: keepers send the remedies, and add none.
#[must_use]
pub fn allowed(instruction: &TopLevel<'_>, running: Tag) -> bool {
    let program = instruction.program_id;
    let data = instruction.data;
    if program == &crate::ID {
        return Tag::parse(data).is_ok_and(|(tag, _)| tag.is_permissionless());
    }
    if program == &LIGHTHOUSE_ID {
        return running == Tag::FinishWithdrawal;
    }
    if program == &KLEND_PROGRAM_ID {
        return klend_refresh(data);
    }
    if program == &ETERNAL {
        return data.starts_with(&CONSUME_WITHDRAW_QUEUE);
    }
    if program == &ASSOCIATED_TOKEN_ID {
        return data == CREATE_IDEMPOTENT;
    }
    if program == &system::ID {
        return data.len() == SYSTEM_TRANSFER_LEN && data.starts_with(&SYSTEM_TRANSFER);
    }
    program == &COMPUTE_BUDGET_ID || program == &SCOPE_ID
}

/// Whether `data` is one of klend's refreshes: `refresh_reserve`, `refresh_obligation`, or
/// `refresh_reserves_batch` with its `skip_price_updates` false, all its data. Skipping the
/// prices would leave a reserve marked fresh at prices no oracle read in the slot; what klend
/// does with that is unverified, so a remedy's transaction refuses it (ADR 0009, F5).
fn klend_refresh(data: &[u8]) -> bool {
    match data.split_first_chunk::<8>() {
        Some((discriminator, skip_price_updates)) if discriminator == &REFRESH_RESERVES_BATCH => {
            skip_price_updates == [0]
        }
        Some((discriminator, _)) => {
            discriminator == &REFRESH_RESERVE || discriminator == &REFRESH_OBLIGATION
        }
        None => false,
    }
}

#[cfg(test)]
mod tests {
    use klend_interface::discriminators as klend;
    use phoenix_rise_ix::discriminants::{EmberInstruction, PhoenixInstruction};
    use solana_address::Address;
    use solana_system_interface::instruction as system_reference;

    use super::*;
    use crate::transaction::test_transaction::{Ix, sysvar};
    use crate::venues::kamino::SYSVAR_INSTRUCTIONS_ID;
    use crate::venues::phoenix::address::EMBER;

    const UNKNOWN: Pubkey = [0xEE; 32];

    /// Lighthouse's address as the chain stores it: the program of the clock assertion inside
    /// transaction
    /// `hBhELSupZVkAa9xS1kJ8hwk7RLwEGJr1N3Eyq8AZVA9PoYaGhDUntW1mksJrwvJdzK74VfqJKR4667KKhgSgdc1`
    /// (slot 476,706,611), static key 9 of its message, read from the bytes `getTransaction`
    /// returns in base64. Lighthouse's source declares the same address (`declare_id!`,
    /// release 2.0.0). No crate of Lighthouse's is a dependency to compare with.
    const LIGHTHOUSE_ON_MAINNET: Pubkey = [
        4, 223, 173, 121, 98, 255, 177, 221, 146, 93, 10, 159, 181, 230, 208, 12, 230, 25, 91, 168,
        187, 58, 145, 253, 7, 239, 152, 96, 197, 233, 123, 184,
    ];

    /// A remedy's instruction: its tag and its accounts.
    fn remedy() -> Ix {
        Ix::new(crate::ID, &[Tag::ApplySettings as u8]).with_accounts(4)
    }

    /// The instruction running, `tag`, with its accounts.
    fn running(tag: Tag) -> Ix {
        Ix::new(crate::ID, &[tag as u8]).with_accounts(4)
    }

    /// Every permissionless instruction: those the guard runs for, and `apply_settings`, which
    /// stands for a remedy here.
    fn guarded() -> impl Iterator<Item = Tag> {
        Tag::ALL
            .iter()
            .copied()
            .filter(|tag| tag.is_permissionless())
    }

    /// Lighthouse's instructions, each by its tag, the first byte, in Lighthouse's order: an
    /// account written to memory, the memory closed, a change against it, a token account's
    /// assertions, and the clock assertion of the transaction above, as sent. Then data
    /// Lighthouse does not know, which fails in Lighthouse itself. The guard reads only the
    /// program.
    fn lighthouse() -> Vec<Ix> {
        vec![
            Ix::new(LIGHTHOUSE_ID, &[0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0]).with_accounts(5),
            Ix::new(LIGHTHOUSE_ID, &[1, 0, 255]).with_accounts(3),
            Ix::new(LIGHTHOUSE_ID, &[4, 0, 0]).with_accounts(2),
            Ix::new(LIGHTHOUSE_ID, &[10, 0, 2]).with_accounts(1),
            Ix::new(LIGHTHOUSE_ID, &[15, 1, 4, 128, 202, 17, 107, 0, 0, 0, 0, 3]),
            Ix::new(LIGHTHOUSE_ID, &[18]),
            Ix::new(LIGHTHOUSE_ID, &[]),
        ]
    }

    /// A System program instruction, as `solana-system-interface` builds it.
    fn system(instruction: &solana_instruction::Instruction) -> Ix {
        assert_eq!(instruction.program_id.to_bytes(), system::ID);
        Ix::new(system::ID, &instruction.data)
    }

    fn address(byte: u8) -> Address {
        Address::new_from_array([byte; 32])
    }

    /// Runs both checks on `instructions`, the one at `current` running as `tag`.
    fn run(instructions: &[Ix], current: u16, tag: Tag) -> Result<(), BallastError> {
        let data = sysvar(instructions, current);
        let transaction = Transaction::new(&data)?;
        require_top_level(&transaction, tag)?;
        require_allowed(&transaction, tag)
    }

    #[test]
    fn the_addresses_are_the_runtimes() {
        assert_eq!(
            INSTRUCTIONS_ID,
            solana_sdk_ids::sysvar::instructions::ID.to_bytes()
        );
        assert_eq!(INSTRUCTIONS_ID, SYSVAR_INSTRUCTIONS_ID);
        assert_eq!(
            COMPUTE_BUDGET_ID,
            solana_sdk_ids::compute_budget::ID.to_bytes()
        );
        assert_eq!(system::ID, solana_sdk_ids::system_program::ID.to_bytes());
    }

    #[test]
    fn the_instructions_are_their_programs() {
        assert_eq!(
            CONSUME_WITHDRAW_QUEUE,
            PhoenixInstruction::ConsumeWithdrawQueue.discriminant()
        );
        let transfer = system_reference::transfer(&address(1), &address(2), u64::MAX);
        assert_eq!(transfer.data.len(), SYSTEM_TRANSFER_LEN);
        assert!(transfer.data.starts_with(&SYSTEM_TRANSFER));
    }

    #[test]
    fn lighthouse_is_the_program_on_mainnet() {
        assert_eq!(LIGHTHOUSE_ID, LIGHTHOUSE_ON_MAINNET);
    }

    #[test]
    fn a_remedy_alone_passes() {
        assert_eq!(run(&[remedy()], 0, Tag::ApplySettings), Ok(()));
        for tag in guarded() {
            assert_eq!(run(&[running(tag)], 0, tag), Ok(()), "{tag:?}");
        }
    }

    /// Threat: T-31.
    #[test]
    fn what_a_keeper_needs_passes() {
        // Beside each instruction the guard runs for, the instruction running at place 8.
        for tag in guarded() {
            let instructions = [
                Ix::new(COMPUTE_BUDGET_ID, &[2, 0x40, 0x42, 0x0F, 0]),
                Ix::new(COMPUTE_BUDGET_ID, &[3, 1, 0, 0, 0, 0, 0, 0, 0]),
                Ix::new(SCOPE_ID, &[1, 2, 3, 4, 5, 6, 7, 8, 9]).with_accounts(6),
                Ix::new(KLEND_PROGRAM_ID, &klend::REFRESH_RESERVE).with_accounts(6),
                Ix::new(
                    KLEND_PROGRAM_ID,
                    &[&klend::REFRESH_RESERVES_BATCH[..], &[0]].concat(),
                )
                .with_accounts(12),
                Ix::new(KLEND_PROGRAM_ID, &klend::REFRESH_OBLIGATION).with_accounts(4),
                Ix::new(
                    ETERNAL,
                    &PhoenixInstruction::ConsumeWithdrawQueue.discriminant(),
                )
                .with_accounts(10),
                Ix::new(ASSOCIATED_TOKEN_ID, &CREATE_IDEMPOTENT).with_accounts(6),
                running(tag),
                Ix::new(crate::ID, &[Tag::ApplySettings as u8]).with_accounts(4),
                system(&system_reference::transfer(
                    &address(1),
                    &address(2),
                    10_000,
                ))
                .with_accounts(2),
            ];
            assert_eq!(run(&instructions, 8, tag), Ok(()), "{tag:?}");
            // Each permissionless instruction of the program's, beside the one running.
            for other in guarded() {
                let instruction = Ix::new(crate::ID, &[other as u8]);
                assert_eq!(
                    run(&[running(tag), instruction], 0, tag),
                    Ok(()),
                    "{other:?} beside {tag:?}"
                );
            }
        }
    }

    /// Threat: T-29, T-30, T-38.
    #[test]
    fn anything_else_is_foreign() {
        let foreign = [
            // A flash loan, and every klend operation besides the refreshes.
            Ix::new(KLEND_PROGRAM_ID, &klend::FLASH_BORROW_RESERVE_LIQUIDITY),
            Ix::new(KLEND_PROGRAM_ID, &klend::FLASH_REPAY_RESERVE_LIQUIDITY),
            Ix::new(KLEND_PROGRAM_ID, &klend::BORROW_OBLIGATION_LIQUIDITY_V2),
            Ix::new(
                KLEND_PROGRAM_ID,
                &klend::LIQUIDATE_OBLIGATION_AND_REDEEM_RESERVE_COLLATERAL_V2,
            ),
            Ix::new(KLEND_PROGRAM_ID, &klend::REFRESH_RESERVE[..7]),
            // The batch refresh that skips the prices, or says neither.
            Ix::new(
                KLEND_PROGRAM_ID,
                &[&klend::REFRESH_RESERVES_BATCH[..], &[1]].concat(),
            ),
            Ix::new(KLEND_PROGRAM_ID, &klend::REFRESH_RESERVES_BATCH),
            Ix::new(
                KLEND_PROGRAM_ID,
                &[&klend::REFRESH_RESERVES_BATCH[..], &[2]].concat(),
            ),
            Ix::new(
                KLEND_PROGRAM_ID,
                &[&klend::REFRESH_RESERVES_BATCH[..], &[0, 0]].concat(),
            ),
            // Phoenix: any instruction but the crank; Ember.
            Ix::new(ETERNAL, &PhoenixInstruction::PlaceLimitOrder.discriminant()),
            Ix::new(ETERNAL, &PhoenixInstruction::WithdrawFunds.discriminant()),
            Ix::new(ETERNAL, &[]),
            Ix::new(EMBER, &EmberInstruction::Withdraw.discriminant()),
            // The owner's instructions, an event, and a tag the program does not know.
            Ix::new(crate::ID, &[Tag::DepositMargin as u8]),
            Ix::new(crate::ID, &[Tag::WithdrawTokens as u8]),
            Ix::new(crate::ID, &crate::events::TAG),
            Ix::new(crate::ID, &[0x7F]),
            Ix::new(crate::ID, &[]),
            // The associated token account program's other instructions.
            Ix::new(ASSOCIATED_TOKEN_ID, &[]),
            Ix::new(ASSOCIATED_TOKEN_ID, &[0]),
            Ix::new(ASSOCIATED_TOKEN_ID, &[2]),
            Ix::new(ASSOCIATED_TOKEN_ID, &[1, 0]),
            // The System program's other instructions, and a transfer cut short.
            system(&system_reference::assign(&address(1), &address(2))),
            system(&system_reference::create_account(
                &address(1),
                &address(2),
                1,
                0,
                &address(3),
            )),
            Ix::new(system::ID, &SYSTEM_TRANSFER),
            // Any other program: SPL Token, a program nobody named.
            Ix::new(crate::token::ID, &[3, 1, 0, 0, 0, 0, 0, 0, 0]),
            Ix::new(UNKNOWN, &[]),
        ];
        // Beside each instruction the guard runs for, `finish_withdrawal` among them.
        for tag in guarded() {
            for (place, instruction) in foreign.iter().enumerate() {
                let copy = || Ix::new(instruction.program_id, &instruction.data);
                for (instructions, current) in
                    [([running(tag), copy()], 0), ([copy(), running(tag)], 1)]
                {
                    assert_eq!(
                        run(&instructions, current, tag),
                        Err(BallastError::ForeignInstruction),
                        "{place} beside {tag:?}"
                    );
                }
            }
        }
    }

    /// Threat: T-86.
    #[test]
    fn lighthouse_passes_beside_finish_withdrawal() {
        let finish = || running(Tag::FinishWithdrawal);
        for (place, instruction) in lighthouse().iter().enumerate() {
            let copy = || Ix::new(instruction.program_id, &instruction.data);
            for (instructions, current) in [([finish(), copy()], 0), ([copy(), finish()], 1)] {
                assert_eq!(
                    run(&instructions, current, Tag::FinishWithdrawal),
                    Ok(()),
                    "{place}"
                );
            }
        }
        // As a wallet signs it: memory written before, the assertions after; beside what a
        // keeper adds, and another account's finish.
        let mut instructions = lighthouse();
        instructions.insert(1, Ix::new(COMPUTE_BUDGET_ID, &[2, 0x40, 0x42, 0x0F, 0]));
        instructions.insert(2, finish());
        instructions.insert(3, finish());
        for current in [2, 3] {
            assert_eq!(run(&instructions, current, Tag::FinishWithdrawal), Ok(()));
        }
    }

    /// Threat: T-29, T-86.
    #[test]
    fn lighthouse_is_foreign_beside_a_remedy() {
        for tag in guarded().filter(|&tag| tag != Tag::FinishWithdrawal) {
            for (place, instruction) in lighthouse().iter().enumerate() {
                let copy = || Ix::new(instruction.program_id, &instruction.data);
                for (instructions, current) in
                    [([running(tag), copy()], 0), ([copy(), running(tag)], 1)]
                {
                    assert_eq!(
                        run(&instructions, current, tag),
                        Err(BallastError::ForeignInstruction),
                        "{place} beside {tag:?}"
                    );
                }
            }
            // A finish in the same transaction passes, and the remedy still refuses it: the
            // transaction fails.
            let instructions = [
                Ix::new(LIGHTHOUSE_ID, &[15]),
                running(Tag::FinishWithdrawal),
                running(tag),
            ];
            assert_eq!(run(&instructions, 1, Tag::FinishWithdrawal), Ok(()));
            assert_eq!(
                run(&instructions, 2, tag),
                Err(BallastError::ForeignInstruction),
                "{tag:?}"
            );
        }
        // Beside a finish, Lighthouse lets nothing else in.
        let instructions = [
            Ix::new(LIGHTHOUSE_ID, &[15]),
            running(Tag::FinishWithdrawal),
            Ix::new(UNKNOWN, &[15]),
        ];
        assert_eq!(
            run(&instructions, 1, Tag::FinishWithdrawal),
            Err(BallastError::ForeignInstruction)
        );
    }

    /// Threat: T-86.
    #[test]
    fn a_program_like_lighthouse_is_foreign() {
        let finish = || running(Tag::FinishWithdrawal);
        // Its address with one bit flipped, each bit in turn.
        for at in 0..LIGHTHOUSE_ID.len() {
            for bit in [1_u8, 2, 4, 8, 16, 32, 64, 128] {
                let mut like = LIGHTHOUSE_ID;
                like[at] ^= bit;
                assert_eq!(
                    run(&[Ix::new(like, &[15]), finish()], 1, Tag::FinishWithdrawal),
                    Err(BallastError::ForeignInstruction),
                    "byte {at}, bit {bit}"
                );
            }
        }
        // Addresses that read like it, one character off.
        for like in [
            pubkey!("K2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95"),
            pubkey!("L2TExMFKdjpN9kozasourPirfHy9P8sbXoAN1qA3S95"),
            pubkey!("L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3SS5"),
            pubkey!("L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S94"),
            pubkey!("L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S96"),
        ] {
            assert_eq!(
                run(&[Ix::new(like, &[15]), finish()], 1, Tag::FinishWithdrawal),
                Err(BallastError::ForeignInstruction)
            );
        }
    }

    /// Threat: T-33.
    #[test]
    fn a_remedy_called_by_another_program_is_refused() {
        // While the remedy runs, the sysvar names the top-level instruction that called it.
        let caller = Ix::new(UNKNOWN, &[Tag::ApplySettings as u8]);
        assert_eq!(
            run(&[caller, remedy()], 0, Tag::ApplySettings),
            Err(BallastError::CalledByProgram)
        );
        // This program's top-level instruction, but not the remedy running.
        let other = Ix::new(crate::ID, &[Tag::DepositMargin as u8]);
        assert_eq!(
            run(&[other], 0, Tag::ApplySettings),
            Err(BallastError::CalledByProgram)
        );
        let empty = Ix::new(crate::ID, &[]);
        assert_eq!(
            run(&[empty], 0, Tag::ApplySettings),
            Err(BallastError::CalledByProgram)
        );
    }

    /// Threat: T-33, T-86.
    #[test]
    fn a_finish_called_by_lighthouse_is_refused() {
        // Allowed beside a finish, Lighthouse still may not call one: the sysvar then names
        // Lighthouse's instruction as the one running.
        let caller = Ix::new(LIGHTHOUSE_ID, &[Tag::FinishWithdrawal as u8]);
        assert_eq!(
            run(
                &[caller, running(Tag::FinishWithdrawal)],
                0,
                Tag::FinishWithdrawal
            ),
            Err(BallastError::CalledByProgram)
        );
        for (place, instruction) in lighthouse().into_iter().enumerate() {
            assert_eq!(
                run(&[instruction], 0, Tag::FinishWithdrawal),
                Err(BallastError::CalledByProgram),
                "{place}"
            );
        }
    }
}
