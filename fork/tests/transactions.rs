//! How the fork sends a transaction as a client sends one: v0, with the addresses a lookup
//! table holds loaded from it (ADR 0012), and refused above the bytes a packet carries, as a
//! validator refuses it. `LiteSVM` alone sends a transaction of any size; the fork measures
//! each one first, so that a test that passes on the fork names a transaction mainnet takes.
//!
//! Like the other fork tests, these need the mainnet snapshot (`make fork-test`).
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::arithmetic_side_effects,
    clippy::indexing_slicing,
    missing_docs
)]

mod common;

use ballast_fork::{
    Account, AccountMeta, Address, Fork, ForkError, Instruction, Keypair, MAX_TRANSACTION_SIZE,
    Signer as _, keypair, transaction_size,
};
use solana_instruction::error::InstructionError;
use solana_transaction_error::TransactionError;

/// The System program: it owns wallets and moves their lamports.
const SYSTEM_PROGRAM: Address = Address::from_str_const("11111111111111111111111111111111");
/// System's `Transfer`, as its data begins.
const TRANSFER: u32 = 2;
/// An address's bytes in a message.
const ADDRESS_LEN: usize = 32;
/// More transfers than a packet carries with each recipient's address in the message, and
/// fewer than it carries with each loaded from a table.
const RECIPIENTS: usize = 40;
/// What the payer starts with: 1,000 SOL.
const PAYER_LAMPORTS: u64 = 1_000_000_000_000;
/// The bytes of a v0 transaction of one instruction to System with no accounts and more
/// than 127 bytes of data, besides the data: a count of signatures and the payer's; then the
/// message's version, its header of 3 bytes, a count of its addresses and the two of them,
/// the payer's and System's, the blockhash, a count of instructions; the instruction, which
/// is System's index, a count of no accounts and two bytes of the data's length; and a count
/// of no tables.
const BARE_INSTRUCTION: usize = 1 + 64 + 1 + 3 + 1 + 2 * ADDRESS_LEN + 32 + 1 + 1 + 1 + 2 + 1;

/// A wallet of `lamports`.
fn wallet(lamports: u64) -> Account {
    Account {
        lamports,
        data: Vec::new(),
        owner: SYSTEM_PROGRAM,
        executable: false,
        rent_epoch: 0,
    }
}

/// A keypair named for `name` with [`PAYER_LAMPORTS`] on `fork`.
fn payer(fork: &mut Fork, name: &str) -> Keypair {
    let payer = keypair(name);
    fork.set_account(payer.pubkey(), wallet(PAYER_LAMPORTS))
        .unwrap();
    payer
}

/// System's transfer of `lamports` from `from`, which signs, to `to`.
fn transfer(from: Address, to: Address, lamports: u64) -> Instruction {
    let mut data = TRANSFER.to_le_bytes().to_vec();
    data.extend_from_slice(&lamports.to_le_bytes());
    Instruction {
        program_id: SYSTEM_PROGRAM,
        accounts: vec![AccountMeta::new(from, true), AccountMeta::new(to, false)],
        data,
    }
}

/// [`RECIPIENTS`] new wallets named for `name`, and a transfer from `from` of the least a
/// wallet holds to each.
fn transfers(fork: &Fork, name: &str, from: Address) -> (Vec<Address>, Vec<Instruction>) {
    let lamports = fork.svm().minimum_balance_for_rent_exemption(0);
    let recipients: Vec<Address> = (0..RECIPIENTS)
        .map(|n| keypair(&format!("{name}: recipient {n}")).pubkey())
        .collect();
    let instructions = recipients
        .iter()
        .map(|to| transfer(from, *to, lamports))
        .collect();
    (recipients, instructions)
}

/// An instruction to System of `len` bytes it cannot read.
fn unreadable(len: usize) -> Instruction {
    Instruction {
        program_id: SYSTEM_PROGRAM,
        accounts: Vec::new(),
        data: vec![u8::MAX; len],
    }
}

/// The lamports `address` holds on `fork`.
fn lamports(fork: &Fork, address: &Address) -> u64 {
    fork.account(address).map_or(0, |account| account.lamports)
}

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn the_addresses_a_table_holds_are_loaded_from_it() {
    let mut fork = common::fork();
    let payer = payer(&mut fork, "transactions: table: payer");
    let (recipients, instructions) = transfers(&fork, "transactions: table", payer.pubkey());
    let table = fork
        .set_lookup_table(keypair("transactions: table").pubkey(), &recipients)
        .unwrap();
    let lamports_each = fork.svm().minimum_balance_for_rent_exemption(0);

    let tables = [table];
    let receipt = fork
        .send_versioned(&payer, &instructions, &[], &tables)
        .unwrap();
    for recipient in &recipients {
        assert_eq!(lamports(&fork, recipient), lamports_each);
    }
    assert_eq!(
        lamports(&fork, &payer.pubkey()),
        PAYER_LAMPORTS - lamports_each * RECIPIENTS as u64 - receipt.fee
    );
    assert_eq!(
        receipt.size,
        transaction_size(&payer.pubkey(), &instructions, &tables).unwrap()
    );

    // Each recipient's address took one byte, its place in the table, where it takes 32 in
    // the message; the table took its own address and two counts. Without it, the
    // transaction is larger than a packet carries.
    let bare = transaction_size(&payer.pubkey(), &instructions, &[]).unwrap();
    assert_eq!(
        bare - receipt.size,
        RECIPIENTS * (ADDRESS_LEN - 1) - (ADDRESS_LEN + 2)
    );
    assert!(bare > MAX_TRANSACTION_SIZE);
}

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn a_transaction_larger_than_a_packet_is_refused_unsent() {
    let mut fork = common::fork();
    let payer = payer(&mut fork, "transactions: too large: payer");
    let (recipients, instructions) = transfers(&fork, "transactions: too large", payer.pubkey());
    let bare = transaction_size(&payer.pubkey(), &instructions, &[]).unwrap();

    let refused = fork.send_versioned(&payer, &instructions, &[], &[]);
    assert!(
        matches!(
            refused,
            Err(ForkError::TooLarge { size, limit }) if size == bare && limit == MAX_TRANSACTION_SIZE
        ),
        "{refused:?}"
    );
    // Nothing was sent: the payer paid no fee, and no recipient holds anything.
    assert_eq!(lamports(&fork, &payer.pubkey()), PAYER_LAMPORTS);
    assert!(
        recipients
            .iter()
            .all(|recipient| lamports(&fork, recipient) == 0)
    );

    // A legacy transaction, paid by the fork's payer, is held to the same limit.
    let (_, legacy) = transfers(&fork, "transactions: too large, legacy", fork.payer());
    let refused = fork.send(&legacy);
    assert!(
        matches!(refused, Err(ForkError::TooLarge { .. })),
        "{refused:?}"
    );
}

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn a_packet_carries_1232_bytes_and_no_more() {
    let mut fork = common::fork();
    let payer = payer(&mut fork, "transactions: the limit: payer");
    let fits = MAX_TRANSACTION_SIZE - BARE_INSTRUCTION;
    assert_eq!(
        transaction_size(&payer.pubkey(), &[unreadable(fits)], &[]).unwrap(),
        MAX_TRANSACTION_SIZE
    );

    // The fork sends the transaction that fills a packet: System refuses its data.
    let sent = fork.send_versioned(&payer, &[unreadable(fits)], &[], &[]);
    assert!(
        matches!(
            sent,
            Err(ForkError::Transaction {
                error: TransactionError::InstructionError(
                    0,
                    InstructionError::InvalidInstructionData
                ),
                ..
            })
        ),
        "{sent:?}"
    );

    // One byte more, and the fork refuses it unsent.
    let refused = fork.send_versioned(&payer, &[unreadable(fits + 1)], &[], &[]);
    assert!(
        matches!(
            refused,
            Err(ForkError::TooLarge { size, limit })
                if size == MAX_TRANSACTION_SIZE + 1 && limit == MAX_TRANSACTION_SIZE
        ),
        "{refused:?}"
    );
}

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn a_lookup_table_holds_at_most_256_addresses() {
    let mut fork = common::fork();
    let addresses: Vec<Address> = (0..=256)
        .map(|n| keypair(&format!("transactions: address {n}")).pubkey())
        .collect();
    let table = keypair("transactions: a full table").pubkey();

    let refused = fork.set_lookup_table(table, &addresses);
    assert!(
        matches!(refused, Err(ForkError::OutOfRange(_))),
        "{refused:?}"
    );
    assert!(fork.account(&table).is_none());

    let written = fork.set_lookup_table(table, &addresses[..256]).unwrap();
    assert_eq!(written.addresses, addresses[..256]);
    let account = fork.account(&table).unwrap();
    assert_eq!(
        account.owner,
        Address::from_str_const("AddressLookupTab1e1111111111111111111111111")
    );
}
