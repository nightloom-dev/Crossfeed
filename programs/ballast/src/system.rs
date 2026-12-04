//! The System program instructions this program sends, to create its own accounts.
//!
//! The data is what the System program decodes: the instruction's index as a little-endian
//! `u32`, then its fields in order, integers little-endian. The tests compare every
//! instruction with the one `solana-system-interface` builds.

use pinocchio::pubkey::Pubkey;

use crate::buffer::write;

/// The System program's address.
pub const ID: Pubkey = [0; 32];

/// Bytes of the longest instruction, `CreateAccount`: index, lamports, space, owner.
pub const MAX_DATA_LEN: usize = 52;

/// How an instruction takes one of its accounts.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Flags {
    /// The instruction changes the account.
    pub writable: bool,
    /// The account signs: a wallet in the transaction, or a program address by its seeds.
    pub signer: bool,
}

const SIGNS: Flags = Flags {
    writable: true,
    signer: true,
};
const RECEIVES: Flags = Flags {
    writable: true,
    signer: false,
};

/// A System program instruction.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SystemCall {
    /// Creates the second account: moves `lamports` to it from the first, gives it `space`
    /// zero bytes and makes `owner` its owner. Both accounts sign. Fails if the second account
    /// already holds lamports.
    CreateAccount {
        /// Lamports moved to the new account.
        lamports: u64,
        /// Bytes of data of the new account.
        space: u64,
        /// The program that will own the new account.
        owner: Pubkey,
    },
    /// Moves `lamports` from the first account, which signs, to the second.
    Transfer {
        /// Lamports moved.
        lamports: u64,
    },
    /// Gives the account, which signs, `space` zero bytes of data.
    Allocate {
        /// Bytes of data.
        space: u64,
    },
    /// Makes `owner` the owner of the account, which signs.
    Assign {
        /// The new owner.
        owner: Pubkey,
    },
}

impl SystemCall {
    /// The instruction data, at the start of a buffer as long as the longest instruction, and
    /// its length.
    #[must_use]
    pub fn data(&self) -> ([u8; MAX_DATA_LEN], usize) {
        let mut data = [0; MAX_DATA_LEN];
        let len = match self {
            Self::CreateAccount {
                lamports,
                space,
                owner,
            } => write(
                &mut data,
                &[
                    &0u32.to_le_bytes(),
                    &lamports.to_le_bytes(),
                    &space.to_le_bytes(),
                    owner,
                ],
            ),
            Self::Assign { owner } => write(&mut data, &[&1u32.to_le_bytes(), owner]),
            Self::Transfer { lamports } => {
                write(&mut data, &[&2u32.to_le_bytes(), &lamports.to_le_bytes()])
            }
            Self::Allocate { space } => {
                write(&mut data, &[&8u32.to_le_bytes(), &space.to_le_bytes()])
            }
        };
        (data, len)
    }

    /// How the instruction takes each of its accounts, in order.
    #[must_use]
    pub const fn flags(&self) -> &'static [Flags] {
        match self {
            Self::CreateAccount { .. } => &[SIGNS, SIGNS],
            Self::Transfer { .. } => &[SIGNS, RECEIVES],
            Self::Allocate { .. } | Self::Assign { .. } => &[SIGNS],
        }
    }
}

#[cfg(test)]
mod tests {
    use solana_address::Address;
    use solana_system_interface::instruction as reference;

    use super::*;

    const FROM: [u8; 32] = [1; 32];
    const TO: [u8; 32] = [2; 32];
    const OWNER: [u8; 32] = [3; 32];

    /// Checks `call` against the instruction `solana-system-interface` builds for the same
    /// accounts and arguments.
    fn assert_same(
        call: SystemCall,
        keys: &[[u8; 32]],
        expected: &solana_instruction::Instruction,
    ) {
        let (data, len) = call.data();
        assert_eq!(&data[..len], expected.data.as_slice(), "{call:?}");
        assert_eq!(data[len..], [0; MAX_DATA_LEN][len..], "{call:?}");
        assert_eq!(expected.program_id.to_bytes(), ID);
        let flags: Vec<Flags> = expected
            .accounts
            .iter()
            .map(|meta| Flags {
                writable: meta.is_writable,
                signer: meta.is_signer,
            })
            .collect();
        assert_eq!(call.flags(), flags.as_slice(), "{call:?}");
        let expected_keys: Vec<[u8; 32]> = expected
            .accounts
            .iter()
            .map(|meta| meta.pubkey.to_bytes())
            .collect();
        assert_eq!(keys, expected_keys.as_slice(), "{call:?}");
    }

    #[test]
    fn create_account_is_the_system_programs() {
        let call = SystemCall::CreateAccount {
            lamports: 8_017_920,
            space: 1_024,
            owner: OWNER,
        };
        let expected = reference::create_account(
            &Address::new_from_array(FROM),
            &Address::new_from_array(TO),
            8_017_920,
            1_024,
            &Address::new_from_array(OWNER),
        );
        assert_same(call, &[FROM, TO], &expected);
        assert_eq!(call.data().1, MAX_DATA_LEN);
    }

    #[test]
    fn transfer_is_the_system_programs() {
        let call = SystemCall::Transfer { lamports: u64::MAX };
        let expected = reference::transfer(
            &Address::new_from_array(FROM),
            &Address::new_from_array(TO),
            u64::MAX,
        );
        assert_same(call, &[FROM, TO], &expected);
    }

    #[test]
    fn allocate_is_the_system_programs() {
        let call = SystemCall::Allocate { space: 1_024 };
        let expected = reference::allocate(&Address::new_from_array(TO), 1_024);
        assert_same(call, &[TO], &expected);
    }

    #[test]
    fn assign_is_the_system_programs() {
        let call = SystemCall::Assign { owner: OWNER };
        let expected = reference::assign(
            &Address::new_from_array(TO),
            &Address::new_from_array(OWNER),
        );
        assert_same(call, &[TO], &expected);
    }
}
