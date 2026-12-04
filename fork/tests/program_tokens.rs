//! The program's token operations (ADR 0008) against SPL Token's mainnet program.
//!
//! `withdraw_tokens` sends SPL Token a `Transfer`, and `close_token_account` a `CloseAccount`,
//! signed by the Ballast account's program address. The host tests run both on a model of SPL
//! Token (`programs/ballast/tests/common/token_model.rs`); these send the program's own
//! instructions ([`TokenCall`]: its data, and its accounts in the order the instructions pass
//! them) to the real one. A keypair stands in for the Ballast account and signs where the
//! program's seeds would. The program's check of a token account ([`TokenAccount::of`]) reads
//! the accounts SPL Token itself wrote.
//!
//! They also pin what the program leaves to SPL Token and does not check itself:
//! - a token account that holds tokens does not close, except one of wrapped SOL, which closes
//!   with its balance, all of it going where the lamports go;
//! - the destination of a withdrawal may be any token account the owner owns, not only the
//!   owner's associated one (threat model, T-04), because whoever created such an account
//!   for the owner keeps no power over its tokens: SPL Token clears the delegate when the
//!   owner changes, and a close authority left on it closes it only once empty, or never, on
//!   wrapped SOL, whose close authority SPL Token clears too.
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

#[path = "../../programs/ballast/tests/phoenix/host.rs"]
mod host;

mod common;

use std::ops::Range;
use std::slice;

use ballast_fork::{
    AccountMeta, Address, Fork, ForkError, Instruction, Keypair, Receipt, Signer as _, keypair,
};
use ballast_program::checked::TokenAccount;
use ballast_program::system::{self, SystemCall};
use ballast_program::token::{self, TokenCall};
use common::fork;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;
use solana_instruction::error::InstructionError;
use solana_transaction_error::TransactionError;

/// One dollar: one USDC in its smallest unit.
const DOLLAR: u64 = 1_000_000;
/// One SOL in lamports.
const SOL: u64 = 1_000_000_000;
/// The mint of wrapped SOL, whose token accounts hold lamports as their balance.
const NATIVE_MINT: Address = Address::from_str_const("So11111111111111111111111111111111111111112");

/// SPL Token's instructions the program never sends, which these tests set accounts up with,
/// and the kinds of authority `SetAuthority` changes (`spl-token`'s `instruction.rs`).
const APPROVE: u8 = 4;
const SET_AUTHORITY: u8 = 6;
const INITIALIZE_ACCOUNT_3: u8 = 18;
const ACCOUNT_OWNER: u8 = 2;
const CLOSE_AUTHORITY: u8 = 3;

/// SPL Token's errors (`spl-token`'s `error.rs`): the signer is not the account's authority,
/// and an account that holds tokens may not close.
const OWNER_MISMATCH: u32 = 4;
const NON_NATIVE_HAS_BALANCE: u32 = 11;

/// Where an SPL Token account keeps its optional delegate, what the delegate may spend, and
/// its optional close authority. An option is a four-byte tag, 1 for some, then the value.
const DELEGATE_TAG: Range<usize> = 72..76;
const DELEGATED_AMOUNT: Range<usize> = 121..129;
const CLOSE_AUTHORITY_OPTION: Range<usize> = 129..165;

/// The Ballast account's stand-in, and its owner.
fn parties() -> (Keypair, Keypair) {
    (
        keypair("tokens: the Ballast account"),
        keypair("tokens: its owner"),
    )
}

fn usdc(fork: &Fork) -> Address {
    fork.address("tokens.usdc_mint").unwrap()
}

fn lamports(fork: &Fork, address: &Address) -> u64 {
    fork.account(address).map_or(0, |account| account.lamports)
}

fn token_account_rent(fork: &Fork) -> u64 {
    fork.svm()
        .minimum_balance_for_rent_exemption(token::ACCOUNT_LEN)
}

/// SPL Token's instruction the program sends for `call`, as the program builds it: `call`'s
/// data, and `accounts` in the order the program passes them, flagged as `call` takes them.
fn sent(call: TokenCall, accounts: [Address; 3]) -> Instruction {
    let (data, len) = call.data();
    Instruction {
        program_id: Address::new_from_array(token::ID),
        accounts: accounts
            .iter()
            .zip(call.flags())
            .map(|(key, flags)| AccountMeta {
                pubkey: *key,
                is_signer: flags.signer,
                is_writable: flags.writable,
            })
            .collect(),
        data: data[..len].to_vec(),
    }
}

/// The program's `Transfer` of `amount` from `source` to `destination`, signed by `authority`.
fn transfer(
    source: &Address,
    destination: &Address,
    authority: &Address,
    amount: u64,
) -> Instruction {
    sent(
        TokenCall::Transfer { amount },
        [*source, *destination, *authority],
    )
}

/// The program's `CloseAccount` of `closed`, its lamports to `destination`, signed by
/// `authority`.
fn close(closed: &Address, destination: &Address, authority: &Address) -> Instruction {
    sent(TokenCall::CloseAccount, [*closed, *destination, *authority])
}

/// SPL Token's instruction `index` with `fields`, on `accounts`.
fn spl(index: u8, fields: &[&[u8]], accounts: Vec<AccountMeta>) -> Instruction {
    Instruction {
        program_id: Address::new_from_array(token::ID),
        accounts,
        data: [&[index][..], &fields.concat()].concat(),
    }
}

/// `owner` lets `delegate` spend `amount` of `account`'s tokens.
fn approve(account: &Address, delegate: &Address, owner: &Address, amount: u64) -> Instruction {
    spl(
        APPROVE,
        &[&amount.to_le_bytes()],
        vec![
            AccountMeta::new(*account, false),
            AccountMeta::new_readonly(*delegate, false),
            AccountMeta::new_readonly(*owner, true),
        ],
    )
}

/// `authority` makes `new` the `kind` of authority of `account`.
fn set_authority(account: &Address, authority: &Address, kind: u8, new: &Address) -> Instruction {
    spl(
        SET_AUTHORITY,
        &[&[kind, 1], new.as_ref()],
        vec![
            AccountMeta::new(*account, false),
            AccountMeta::new_readonly(*authority, true),
        ],
    )
}

/// Creates a token account of `mint` at `new`'s address, owned by `owner` and holding
/// `lamports`, as anyone may create one for anyone: the System program creates it, with the
/// program's own encoding of `CreateAccount`, and SPL Token initializes it.
fn create_token_account(
    fork: &mut Fork,
    new: &Keypair,
    mint: &Address,
    owner: &Address,
    lamports: u64,
) {
    let create = SystemCall::CreateAccount {
        lamports,
        space: u64::try_from(token::ACCOUNT_LEN).unwrap(),
        owner: token::ID,
    };
    let (data, len) = create.data();
    let create = Instruction {
        program_id: Address::new_from_array(system::ID),
        accounts: [fork.payer(), new.pubkey()]
            .iter()
            .zip(create.flags())
            .map(|(key, flags)| AccountMeta {
                pubkey: *key,
                is_signer: flags.signer,
                is_writable: flags.writable,
            })
            .collect(),
        data: data[..len].to_vec(),
    };
    let initialize = spl(
        INITIALIZE_ACCOUNT_3,
        &[owner.as_ref()],
        vec![
            AccountMeta::new(new.pubkey(), false),
            AccountMeta::new_readonly(*mint, false),
        ],
    );
    fork.send_signed(&[create, initialize], &[new]).unwrap();
}

/// What the program's check of a token account of `owner` makes of the account at `address`,
/// as the fork holds it and passed writable: its mint and balance, or the refusal.
fn as_the_program_reads_it(
    fork: &Fork,
    address: &Address,
    owner: &Address,
) -> Result<(Pubkey, u64), ProgramError> {
    let account = fork.account(address).unwrap();
    let accounts = host::Accounts::new(&[host::Account {
        key: address.to_bytes(),
        owner: account.owner.to_bytes(),
        lamports: account.lamports,
        data: account.data,
        signer: false,
        writable: true,
        executable: false,
    }]);
    TokenAccount::of(&accounts.infos()[0], &owner.to_bytes())
        .map(|checked| (*checked.mint(), checked.amount()))
}

/// The error SPL Token refused a transaction with.
fn token_error(result: Result<Receipt, ForkError>) -> u32 {
    match result {
        Err(ForkError::Transaction {
            error: TransactionError::InstructionError(_, InstructionError::Custom(code)),
            ..
        }) => code,
        other => panic!("expected SPL Token to refuse, got {other:?}"),
    }
}

// withdraw_tokens ------------------------------------------------------------------------------

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn the_programs_transfer_moves_the_amount_to_the_owners_token_account() {
    let mut fork = fork();
    let (account, owner) = parties();
    let usdc = usdc(&fork);
    let source = fork
        .set_token_balance(&account.pubkey(), &usdc, 5 * DOLLAR)
        .unwrap();
    let destination = fork.set_token_balance(&owner.pubkey(), &usdc, 0).unwrap();
    // The checks of `withdraw_tokens` accept both, and read what SPL Token wrote.
    assert_eq!(
        as_the_program_reads_it(&fork, &source, &account.pubkey()),
        Ok((usdc.to_bytes(), 5 * DOLLAR))
    );
    assert_eq!(
        as_the_program_reads_it(&fork, &destination, &owner.pubkey()),
        Ok((usdc.to_bytes(), 0))
    );

    let moved = transfer(&source, &destination, &account.pubkey(), 400_000);
    fork.send_signed(&[moved], &[&account]).unwrap();

    assert_eq!(
        fork.token_balance(&account.pubkey(), &usdc).unwrap(),
        4_600_000
    );
    assert_eq!(fork.token_balance(&owner.pubkey(), &usdc).unwrap(), 400_000);
}

// close_token_account --------------------------------------------------------------------------

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn an_empty_token_account_closes_and_its_rent_goes_to_the_owner() {
    let mut fork = fork();
    let (account, owner) = parties();
    let closed = fork
        .set_token_balance(&account.pubkey(), &usdc(&fork), 0)
        .unwrap();
    let rent = lamports(&fork, &closed);
    let before = lamports(&fork, &owner.pubkey());

    let closing = close(&closed, &owner.pubkey(), &account.pubkey());
    fork.send_signed(&[closing], &[&account]).unwrap();

    assert_eq!(lamports(&fork, &closed), 0);
    assert_eq!(lamports(&fork, &owner.pubkey()), before + rent);
}

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn a_token_account_that_holds_tokens_stays_open() {
    let mut fork = fork();
    let (account, owner) = parties();
    let usdc = usdc(&fork);
    let closed = fork.set_token_balance(&account.pubkey(), &usdc, 1).unwrap();

    let closing = close(&closed, &owner.pubkey(), &account.pubkey());
    assert_eq!(
        token_error(fork.send_signed(&[closing], &[&account])),
        NON_NATIVE_HAS_BALANCE
    );
    assert_eq!(fork.token_balance(&account.pubkey(), &usdc).unwrap(), 1);
}

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn a_wrapped_sol_account_closes_with_its_balance_and_the_owner_gets_all_of_it() {
    let mut fork = fork();
    let (account, owner) = parties();
    let wrapped = keypair("tokens: the Ballast account's wrapped SOL");
    let rent = token_account_rent(&fork);
    create_token_account(
        &mut fork,
        &wrapped,
        &NATIVE_MINT,
        &account.pubkey(),
        rent + SOL,
    );
    // The program takes it as the account's: what it holds above its rent is its balance.
    assert_eq!(
        as_the_program_reads_it(&fork, &wrapped.pubkey(), &account.pubkey()),
        Ok((NATIVE_MINT.to_bytes(), SOL))
    );
    let before = lamports(&fork, &owner.pubkey());

    let closing = close(&wrapped.pubkey(), &owner.pubkey(), &account.pubkey());
    fork.send_signed(&[closing], &[&account]).unwrap();

    assert_eq!(lamports(&fork, &wrapped.pubkey()), 0);
    assert_eq!(lamports(&fork, &owner.pubkey()), before + rent + SOL);
}

// A token account someone else created for the owner (T-04) ------------------------------------

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn only_the_owner_moves_the_tokens_of_a_token_account_someone_else_made_for_the_owner() {
    let mut fork = fork();
    let (account, owner) = parties();
    let stranger = keypair("tokens: a stranger");
    let usdc = usdc(&fork);
    let made = keypair("tokens: the stranger's token account for the owner");
    let rent = token_account_rent(&fork);
    create_token_account(&mut fork, &made, &usdc, &stranger.pubkey(), rent);
    // The stranger makes themselves its delegate and its close authority, then gives it to the
    // owner.
    fork.send_signed(
        &[
            approve(
                &made.pubkey(),
                &stranger.pubkey(),
                &stranger.pubkey(),
                u64::MAX,
            ),
            set_authority(
                &made.pubkey(),
                &stranger.pubkey(),
                CLOSE_AUTHORITY,
                &stranger.pubkey(),
            ),
            set_authority(
                &made.pubkey(),
                &stranger.pubkey(),
                ACCOUNT_OWNER,
                &owner.pubkey(),
            ),
        ],
        &[&stranger],
    )
    .unwrap();
    let data = fork.account(&made.pubkey()).unwrap().data;
    assert_eq!(data[DELEGATE_TAG], [0; 4], "the delegate is gone");
    assert_eq!(data[DELEGATED_AMOUNT], [0; 8]);
    assert_eq!(
        data[CLOSE_AUTHORITY_OPTION],
        [&[1, 0, 0, 0][..], stranger.pubkey().as_ref()].concat(),
        "the close authority stays"
    );
    // The program takes it as the owner's, so `withdraw_tokens` may send to it.
    assert_eq!(
        as_the_program_reads_it(&fork, &made.pubkey(), &owner.pubkey()),
        Ok((usdc.to_bytes(), 0))
    );
    let source = fork
        .set_token_balance(&account.pubkey(), &usdc, 5 * DOLLAR)
        .unwrap();
    let withdrawal = transfer(&source, &made.pubkey(), &account.pubkey(), 400_000);
    fork.send_signed(&[withdrawal], &[&account]).unwrap();

    // The stranger can neither take the tokens nor close the account while it holds them.
    let strangers = fork
        .set_token_balance(&stranger.pubkey(), &usdc, 0)
        .unwrap();
    let taking = transfer(&made.pubkey(), &strangers, &stranger.pubkey(), 400_000);
    assert_eq!(
        token_error(fork.send_signed(&[taking], &[&stranger])),
        OWNER_MISMATCH
    );
    let closing = close(&made.pubkey(), &stranger.pubkey(), &stranger.pubkey());
    assert_eq!(
        token_error(fork.send_signed(slice::from_ref(&closing), &[&stranger])),
        NON_NATIVE_HAS_BALANCE
    );

    // The owner takes the tokens out. The empty account is the stranger's to close, not the
    // owner's, and the rent the stranger gets back is the rent the stranger paid.
    let owners = fork.set_token_balance(&owner.pubkey(), &usdc, 0).unwrap();
    let taking = transfer(&made.pubkey(), &owners, &owner.pubkey(), 400_000);
    fork.send_signed(&[taking], &[&owner]).unwrap();
    assert_eq!(fork.token_balance(&owner.pubkey(), &usdc).unwrap(), 400_000);
    let owners_closing = close(&made.pubkey(), &owner.pubkey(), &owner.pubkey());
    assert_eq!(
        token_error(fork.send_signed(&[owners_closing], &[&owner])),
        OWNER_MISMATCH
    );
    let before = lamports(&fork, &stranger.pubkey());
    fork.send_signed(&[closing], &[&stranger]).unwrap();
    assert_eq!(lamports(&fork, &stranger.pubkey()), before + rent);
}

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn wrapped_sol_someone_else_made_for_the_owner_closes_only_for_the_owner() {
    let mut fork = fork();
    let (_, owner) = parties();
    let stranger = keypair("tokens: a stranger");
    let made = keypair("tokens: the stranger's wrapped SOL for the owner");
    let rent = token_account_rent(&fork);
    create_token_account(
        &mut fork,
        &made,
        &NATIVE_MINT,
        &stranger.pubkey(),
        rent + SOL,
    );
    fork.send_signed(
        &[
            set_authority(
                &made.pubkey(),
                &stranger.pubkey(),
                CLOSE_AUTHORITY,
                &stranger.pubkey(),
            ),
            set_authority(
                &made.pubkey(),
                &stranger.pubkey(),
                ACCOUNT_OWNER,
                &owner.pubkey(),
            ),
        ],
        &[&stranger],
    )
    .unwrap();
    let data = fork.account(&made.pubkey()).unwrap().data;
    assert_eq!(
        data[CLOSE_AUTHORITY_OPTION.start..CLOSE_AUTHORITY_OPTION.start + 4],
        [0; 4],
        "the close authority is gone"
    );

    // It closes with its balance, so a close authority left on it could take the wrapped SOL.
    let strangers_closing = close(&made.pubkey(), &stranger.pubkey(), &stranger.pubkey());
    assert_eq!(
        token_error(fork.send_signed(&[strangers_closing], &[&stranger])),
        OWNER_MISMATCH
    );
    let before = lamports(&fork, &owner.pubkey());
    let closing = close(&made.pubkey(), &owner.pubkey(), &owner.pubkey());
    fork.send_signed(&[closing], &[&owner]).unwrap();
    assert_eq!(lamports(&fork, &owner.pubkey()), before + rent + SOL);
}
