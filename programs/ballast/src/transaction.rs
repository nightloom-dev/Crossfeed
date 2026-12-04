//! The transaction's top-level instructions, as the instructions sysvar holds them.
//!
//! The runtime writes the sysvar before the transaction runs and updates only its last two
//! bytes, the index of the top-level instruction running, before each one. A program called
//! from another sees the index of the top-level instruction that called it, whatever the depth.
//!
//! The data (`solana-instructions-sysvar` 4.0.0, `serialize_instructions`; the tests read what
//! it writes):
//! - the number of instructions, a `u16`, then each instruction's offset, a `u16`;
//! - at its offset, each instruction: the number of its accounts, a `u16`; 33 bytes per account
//!   (flags, then the address); the program's address; the data's length, a `u16`; the data;
//! - the index of the instruction running, a `u16`, in the last two bytes.
//!
//! Every read is bounds-checked, and an instruction must end before the running index: the
//! runtime writes this layout, and a host test may not.

use pinocchio::pubkey::Pubkey;

use crate::error::BallastError;

/// The size of an account in an instruction: its flags, then its address.
const ACCOUNT_LEN: usize = 33;

/// The top-level instructions of the running transaction.
#[derive(Clone, Copy, Debug)]
pub struct Transaction<'a> {
    /// The data without the running index: the count, the offsets and the instructions.
    body: &'a [u8],
    count: u16,
    current: u16,
}

/// A top-level instruction: the program it runs and its data.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TopLevel<'a> {
    /// The program the instruction runs.
    pub program_id: &'a Pubkey,
    /// The instruction's data.
    pub data: &'a [u8],
}

impl<'a> Transaction<'a> {
    /// Reads the instructions sysvar's data.
    ///
    /// # Errors
    /// [`BallastError::UnreadableInstructions`] if the data is too short for its count, its
    /// offsets and the running index, or the running index names no instruction.
    pub fn new(data: &'a [u8]) -> Result<Self, BallastError> {
        let count = u16_at(data, 0)?;
        let offsets_end = usize::from(count)
            .checked_mul(2)
            .and_then(|offsets| offsets.checked_add(2))
            .ok_or(BallastError::UnreadableInstructions)?;
        let current_at = data
            .len()
            .checked_sub(2)
            .filter(|at| *at >= offsets_end)
            .ok_or(BallastError::UnreadableInstructions)?;
        let current = u16_at(data, current_at)?;
        if current >= count {
            return Err(BallastError::UnreadableInstructions);
        }
        let body = data
            .get(..current_at)
            .ok_or(BallastError::UnreadableInstructions)?;
        Ok(Self {
            body,
            count,
            current,
        })
    }

    /// How many top-level instructions the transaction has.
    #[must_use]
    pub const fn len(&self) -> u16 {
        self.count
    }

    /// Whether the transaction has no instruction: never, for data [`Self::new`] accepted.
    #[must_use]
    pub const fn is_empty(&self) -> bool {
        self.count == 0
    }

    /// The index of the top-level instruction running.
    #[must_use]
    pub const fn current_index(&self) -> u16 {
        self.current
    }

    /// The top-level instruction running: the one that called this program, or this
    /// program's own.
    ///
    /// # Errors
    /// [`BallastError::UnreadableInstructions`] if it does not read.
    pub fn current(&self) -> Result<TopLevel<'a>, BallastError> {
        self.instruction(self.current)
    }

    /// The top-level instruction at `index`.
    ///
    /// # Errors
    /// [`BallastError::UnreadableInstructions`] if `index` names no instruction or it does
    /// not read.
    pub fn instruction(&self, index: u16) -> Result<TopLevel<'a>, BallastError> {
        if index >= self.count {
            return Err(BallastError::UnreadableInstructions);
        }
        let offset_at = usize::from(index)
            .checked_mul(2)
            .and_then(|at| at.checked_add(2))
            .ok_or(BallastError::UnreadableInstructions)?;
        let start = usize::from(u16_at(self.body, offset_at)?);
        let accounts = usize::from(u16_at(self.body, start)?);
        let program_at = accounts
            .checked_mul(ACCOUNT_LEN)
            .and_then(|len| len.checked_add(start))
            .and_then(|at| at.checked_add(2))
            .ok_or(BallastError::UnreadableInstructions)?;
        let data_len_at = program_at
            .checked_add(32)
            .ok_or(BallastError::UnreadableInstructions)?;
        let program_id = self
            .body
            .get(program_at..data_len_at)
            .and_then(|bytes| <&Pubkey>::try_from(bytes).ok())
            .ok_or(BallastError::UnreadableInstructions)?;
        let data_len = usize::from(u16_at(self.body, data_len_at)?);
        let data_at = data_len_at
            .checked_add(2)
            .ok_or(BallastError::UnreadableInstructions)?;
        let data_end = data_at
            .checked_add(data_len)
            .ok_or(BallastError::UnreadableInstructions)?;
        let data = self
            .body
            .get(data_at..data_end)
            .ok_or(BallastError::UnreadableInstructions)?;
        Ok(TopLevel { program_id, data })
    }

    /// Every top-level instruction, in order.
    pub fn instructions(&self) -> impl Iterator<Item = Result<TopLevel<'a>, BallastError>> + '_ {
        (0..self.count).map(|index| self.instruction(index))
    }
}

fn u16_at(data: &[u8], at: usize) -> Result<u16, BallastError> {
    let end = at
        .checked_add(2)
        .ok_or(BallastError::UnreadableInstructions)?;
    data.get(at..end)
        .and_then(|bytes| <[u8; 2]>::try_from(bytes).ok())
        .map(u16::from_le_bytes)
        .ok_or(BallastError::UnreadableInstructions)
}

#[cfg(test)]
pub(crate) mod test_transaction {
    //! The instructions sysvar as the runtime writes it, for the tests here and the guard's.

    use solana_address::Address;
    use solana_instruction::{BorrowedAccountMeta, BorrowedInstruction};

    /// A top-level instruction: its program, its accounts' addresses with their signer and
    /// writable flags, and its data.
    pub(crate) struct Ix {
        pub(crate) program_id: [u8; 32],
        pub(crate) accounts: Vec<([u8; 32], bool, bool)>,
        pub(crate) data: Vec<u8>,
    }

    impl Ix {
        /// An instruction of `program_id` with `data` and no accounts.
        pub(crate) fn new(program_id: [u8; 32], data: &[u8]) -> Self {
            Self {
                program_id,
                accounts: Vec::new(),
                data: data.to_vec(),
            }
        }

        /// The same instruction with accounts.
        pub(crate) fn with_accounts(mut self, count: u8) -> Self {
            self.accounts = (0..count)
                .map(|n| ([n; 32], n % 2 == 0, n % 3 == 0))
                .collect();
            self
        }
    }

    /// The sysvar's data for `instructions`, the one at `current` running, written by the
    /// runtime's own serializer.
    pub(crate) fn sysvar(instructions: &[Ix], current: u16) -> Vec<u8> {
        let programs: Vec<Address> = instructions
            .iter()
            .map(|ix| Address::new_from_array(ix.program_id))
            .collect();
        let keys: Vec<Vec<Address>> = instructions
            .iter()
            .map(|ix| {
                ix.accounts
                    .iter()
                    .map(|(key, _, _)| Address::new_from_array(*key))
                    .collect()
            })
            .collect();
        let borrowed: Vec<BorrowedInstruction<'_>> = instructions
            .iter()
            .enumerate()
            .map(|(index, ix)| BorrowedInstruction {
                program_id: &programs[index],
                accounts: ix
                    .accounts
                    .iter()
                    .zip(&keys[index])
                    .map(
                        |(&(_, is_signer, is_writable), pubkey)| BorrowedAccountMeta {
                            pubkey,
                            is_signer,
                            is_writable,
                        },
                    )
                    .collect(),
                data: &ix.data,
            })
            .collect();
        let mut data = solana_instructions_sysvar::construct_instructions_data(&borrowed)
            .expect("the runtime serializes them");
        solana_instructions_sysvar::store_current_index_checked(&mut data, current)
            .expect("room for the index");
        data
    }
}

#[cfg(test)]
mod tests {
    use proptest::prelude::*;

    use super::test_transaction::{Ix, sysvar};
    use super::*;

    const KLEND: [u8; 32] = [1; 32];
    const BALLAST: [u8; 32] = [2; 32];
    const OTHER: [u8; 32] = [3; 32];

    #[test]
    fn reads_what_the_runtime_writes() {
        let instructions = [
            Ix::new(KLEND, &[9, 8, 7]).with_accounts(5),
            Ix::new(BALLAST, &[0x41]).with_accounts(30),
            Ix::new(OTHER, &[]),
        ];
        let data = sysvar(&instructions, 1);
        let transaction = Transaction::new(&data).expect("a transaction");
        assert_eq!(transaction.len(), 3);
        assert!(!transaction.is_empty());
        assert_eq!(transaction.current_index(), 1);
        assert_eq!(
            transaction.current(),
            Ok(TopLevel {
                program_id: &BALLAST,
                data: &[0x41],
            })
        );
        let read: Vec<TopLevel<'_>> = transaction
            .instructions()
            .collect::<Result<_, _>>()
            .expect("every instruction reads");
        assert_eq!(
            read,
            [
                TopLevel {
                    program_id: &KLEND,
                    data: &[9, 8, 7],
                },
                TopLevel {
                    program_id: &BALLAST,
                    data: &[0x41],
                },
                TopLevel {
                    program_id: &OTHER,
                    data: &[],
                },
            ]
        );
    }

    #[test]
    fn an_index_past_the_last_instruction_does_not_read() {
        let data = sysvar(&[Ix::new(KLEND, &[1])], 0);
        let transaction = Transaction::new(&data).expect("a transaction");
        assert_eq!(
            transaction.instruction(1),
            Err(BallastError::UnreadableInstructions)
        );
        let data = sysvar(&[Ix::new(KLEND, &[1])], 1);
        assert_eq!(
            Transaction::new(&data).map(|_| ()),
            Err(BallastError::UnreadableInstructions)
        );
    }

    #[test]
    fn data_too_short_does_not_read() {
        for data in [
            &[][..],
            &[1][..],
            &[1, 0][..],
            &[1, 0, 0][..],
            &[0, 0, 0, 0][..],
        ] {
            assert_eq!(
                Transaction::new(data).map(|_| ()),
                Err(BallastError::UnreadableInstructions),
                "{data:?}"
            );
        }
    }

    #[test]
    fn a_truncated_instruction_does_not_read() {
        let data = sysvar(&[Ix::new(KLEND, &[1, 2, 3, 4]).with_accounts(2)], 0);
        // Cut inside the data, keeping a running index at the end.
        for cut in 1..data.len().strict_sub(4) {
            let mut short = data[..data.len().strict_sub(2).strict_sub(cut)].to_vec();
            short.extend_from_slice(&0_u16.to_le_bytes());
            let read = Transaction::new(&short).and_then(|transaction| transaction.current());
            assert_eq!(read, Err(BallastError::UnreadableInstructions), "{cut}");
        }
    }

    #[test]
    fn an_offset_outside_the_data_does_not_read() {
        let mut data = sysvar(&[Ix::new(KLEND, &[1])], 0);
        data[2..4].copy_from_slice(&u16::MAX.to_le_bytes());
        let transaction = Transaction::new(&data).expect("the header reads");
        assert_eq!(
            transaction.current(),
            Err(BallastError::UnreadableInstructions)
        );
    }

    proptest! {
        /// Whatever the transaction, each instruction reads back as the runtime wrote it.
        #[test]
        fn every_instruction_reads_back(
            instructions in prop::collection::vec(
                (any::<[u8; 32]>(), 0_u8..40, prop::collection::vec(any::<u8>(), 0..300)),
                1..12,
            ),
            current in any::<prop::sample::Index>(),
        ) {
            let written: Vec<Ix> = instructions
                .iter()
                .map(|(program_id, accounts, data)| {
                    Ix::new(*program_id, data).with_accounts(*accounts)
                })
                .collect();
            let current = u16::try_from(current.index(written.len())).expect("few");
            let data = sysvar(&written, current);
            let transaction = Transaction::new(&data).expect("a transaction");
            prop_assert_eq!(usize::from(transaction.len()), written.len());
            prop_assert_eq!(transaction.current_index(), current);
            for (index, ix) in written.iter().enumerate() {
                let index = u16::try_from(index).expect("few");
                let read = transaction.instruction(index).expect("it reads");
                prop_assert_eq!(read.program_id, &ix.program_id);
                prop_assert_eq!(read.data, &ix.data[..]);
            }
        }
    }
}
