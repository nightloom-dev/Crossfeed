//! Pinocchio accounts on the host, and the instruction the Phoenix adapter writes into its
//! CPI buffers.
//!
//! [`Accounts`] lays plain account descriptions out in the loader's format and lets
//! Pinocchio parse them, as the entrypoint does. [`capture`] runs an operation of
//! `venues::phoenix::cpi` on buffers of the program's own sizes and reads back the
//! instruction it built: off-chain, Pinocchio checks a CPI's accounts (each meta's key
//! against the account passed for it, the borrows) and sends nothing.
//!
//! The program's host tests (`tests/phoenix/main.rs`) compare what it captures with
//! `phoenix-rise-ix`'s builders, and the fork tests (`fork/tests/program_phoenix.rs`, which
//! include this file) send it to Phoenix's mainnet programs.
#![allow(
    unsafe_code,
    dead_code,
    unreachable_pub,
    clippy::arithmetic_side_effects,
    clippy::indexing_slicing,
    clippy::unwrap_used,
    clippy::cast_possible_truncation,
    reason = "test harness: it builds the input buffer itself, so a bad offset is a harness bug \
              and panics; each test binary uses a different subset of the helpers"
)]

use core::array;
use core::fmt::Debug;
use core::mem::MaybeUninit;

use ballast_program::state::{BallastAccount, DISCRIMINATOR, VERSION};
use ballast_program::venues::phoenix::PhoenixConfig;
use ballast_program::venues::phoenix::cpi::{MAX_ACCOUNTS, MAX_DATA_LEN};
use bytemuck::Zeroable;
use phoenix_rise_ix::cpi::CpiBuffers;
use pinocchio::account_info::{AccountInfo, MAX_PERMITTED_DATA_INCREASE};
use pinocchio::instruction::AccountMeta;
use pinocchio::pubkey::Pubkey;

/// Marks an account entry that is not a duplicate of an earlier one.
const NON_DUP_MARKER: u8 = u8::MAX;
/// Accounts Pinocchio parses at most here.
const MAX_INPUT_ACCOUNTS: usize = 32;
/// A key no instruction names: it fills the metas before a call, so the ones the call wrote
/// stand out.
const UNWRITTEN: Pubkey = [0xEE; 32];

/// An account as an instruction receives it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Account {
    pub key: Pubkey,
    pub owner: Pubkey,
    pub lamports: u64,
    pub data: Vec<u8>,
    pub signer: bool,
    pub writable: bool,
    pub executable: bool,
}

impl Account {
    /// A read-only account of `owner` holding `data`.
    pub fn new(key: Pubkey, owner: Pubkey, data: Vec<u8>) -> Self {
        Self {
            key,
            owner,
            lamports: 1_000_000_000,
            data,
            signer: false,
            writable: false,
            executable: false,
        }
    }

    /// A program: executable, read-only.
    pub fn program(key: Pubkey) -> Self {
        Self {
            executable: true,
            ..Self::new(key, [0xB0; 32], Vec::new())
        }
    }

    pub fn signer(mut self) -> Self {
        self.signer = true;
        self
    }

    pub fn writable(mut self) -> Self {
        self.writable = true;
        self
    }

    pub fn read_only(mut self) -> Self {
        self.writable = false;
        self
    }

    pub fn with_key(mut self, key: Pubkey) -> Self {
        self.key = key;
        self
    }
}

/// The Ballast account `key` of `owner`, at `index` with `bump`, with Phoenix opened with
/// `config` if given. Read-only: the adapter only reads it.
pub fn ballast_account(
    key: Pubkey,
    owner: Pubkey,
    index: u16,
    bump: u8,
    config: Option<&PhoenixConfig>,
) -> Account {
    let mut state = BallastAccount::zeroed();
    state.discriminator = DISCRIMINATOR;
    state.version = VERSION;
    state.bump = bump;
    state.index = index.into();
    state.owner = owner;
    if let Some(config) = config {
        state.open_venue(config).unwrap();
    }
    Account::new(
        key,
        ballast_program::ID,
        bytemuck::bytes_of(&state).to_vec(),
    )
}

/// Accounts as Pinocchio hands them to a program.
///
/// The [`AccountInfo`]s point into a buffer this value owns: they are valid while it lives,
/// and are only lent out by reference.
pub struct Accounts {
    // Read through the infos' pointers. Its heap allocation never moves.
    _buffer: Vec<u64>,
    infos: Vec<AccountInfo>,
}

impl Accounts {
    pub fn new(accounts: &[Account]) -> Self {
        assert!(accounts.len() <= MAX_INPUT_ACCOUNTS);
        let mut buffer = serialize(accounts);
        let mut parsed = [const { MaybeUninit::<AccountInfo>::uninit() }; MAX_INPUT_ACCOUNTS];
        // SAFETY: `buffer` holds the loader's aligned format, written by `serialize`; it is
        // 8-byte aligned because it is a `Vec<u64>`, and it lives as long as `self`, which
        // only lends the infos out by reference.
        let (_, count, _) = unsafe {
            pinocchio::entrypoint::deserialize::<MAX_INPUT_ACCOUNTS>(
                buffer.as_mut_ptr().cast::<u8>(),
                &mut parsed,
            )
        };
        assert_eq!(count, accounts.len());
        // SAFETY: `deserialize` initialised the first `count` entries.
        let infos =
            unsafe { core::slice::from_raw_parts(parsed.as_ptr().cast::<AccountInfo>(), count) }
                .to_vec();
        Self {
            _buffer: buffer,
            infos,
        }
    }

    pub fn infos(&self) -> &[AccountInfo] {
        &self.infos
    }
}

/// Lays out accounts as the loader does, with no instruction data.
fn serialize(accounts: &[Account]) -> Vec<u64> {
    let mut bytes = Vec::new();
    bytes.extend_from_slice(&(accounts.len() as u64).to_le_bytes());
    for account in accounts {
        bytes.push(NON_DUP_MARKER);
        bytes.push(u8::from(account.signer));
        bytes.push(u8::from(account.writable));
        bytes.push(u8::from(account.executable));
        bytes.extend_from_slice(&[0; 4]);
        bytes.extend_from_slice(&account.key);
        bytes.extend_from_slice(&account.owner);
        bytes.extend_from_slice(&account.lamports.to_le_bytes());
        bytes.extend_from_slice(&(account.data.len() as u64).to_le_bytes());
        bytes.extend_from_slice(&account.data);
        bytes.resize(bytes.len() + MAX_PERMITTED_DATA_INCREASE, 0);
        bytes.resize(bytes.len().next_multiple_of(8), 0);
        bytes.extend_from_slice(&u64::MAX.to_le_bytes()); // rent epoch
    }
    bytes.extend_from_slice(&0_u64.to_le_bytes()); // instruction data: none
    bytes.extend_from_slice(&[0; 32]); // program id
    let mut buffer = vec![0_u64; bytes.len().div_ceil(8)];
    bytemuck::cast_slice_mut::<u64, u8>(&mut buffer)[..bytes.len()].copy_from_slice(&bytes);
    buffer
}

/// An account of an instruction an operation sent.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Meta {
    pub key: Pubkey,
    pub writable: bool,
    pub signer: bool,
}

/// The instruction an operation sent, less its program: the program's account, checked by
/// the operation's accounts, gives it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Sent {
    pub accounts: Vec<Meta>,
    pub data: Vec<u8>,
}

/// Runs `call` on buffers of the program's sizes and returns its result and the last
/// instruction it sent. `fill` is any account, which the buffers hold until written.
///
/// `call` runs twice, on data buffers filled with different bytes: the data it wrote ends
/// where the two runs differ, and the accounts end at the first meta left unwritten. Both
/// runs must agree.
pub fn capture<'a, R: Debug + PartialEq>(
    fill: &'a AccountInfo,
    mut call: impl FnMut(&mut CpiBuffers<'a, '_>) -> R,
) -> (R, Sent) {
    let mut run = |filler: u8| {
        let mut infos = [fill; MAX_ACCOUNTS];
        let mut metas: [AccountMeta<'a>; MAX_ACCOUNTS] =
            array::from_fn(|_| AccountMeta::new(&UNWRITTEN, true, true));
        let mut data = [filler; MAX_DATA_LEN];
        let result = call(&mut CpiBuffers::new(&mut infos, &mut metas, &mut data));
        let accounts: Vec<Meta> = metas
            .iter()
            .take_while(|meta| *meta.pubkey != UNWRITTEN)
            .map(|meta| Meta {
                key: *meta.pubkey,
                writable: meta.is_writable,
                signer: meta.is_signer,
            })
            .collect();
        // Pinocchio checks this only for a call that got as far as the CPI.
        for (info, meta) in infos.iter().zip(&accounts) {
            assert_eq!(
                info.key(),
                &meta.key,
                "an account in another place than its meta"
            );
        }
        (result, accounts, data)
    };
    let (result, accounts, zeros) = run(0x00);
    let (again, accounts_again, ones) = run(0xFF);
    assert_eq!(result, again);
    assert_eq!(accounts, accounts_again);
    let len = zeros
        .iter()
        .zip(&ones)
        .take_while(|(zero, one)| zero == one)
        .count();
    let data = zeros[..len].to_vec();
    (result, Sent { accounts, data })
}
