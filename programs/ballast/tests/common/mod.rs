//! Runs the program's instructions on the host, without an SBF build.
//!
//! The runtime hands a program one buffer: its accounts, instruction data and program id,
//! serialized in the loader's aligned format. [`run`] builds that buffer from plain account
//! descriptions, lets Pinocchio parse it exactly as the entrypoint does, calls
//! [`ballast_program::processor::process`] with a [`TestEnv`], and reads the accounts back.
//!
//! What this covers: account checks, argument parsing, every state change the program makes
//! itself, its calls to the System program, which [`TestEnv`] models, and its events, which
//! [`TestEnv`] records after running them through the program's own event path. What it does
//! not: a CPI to a venue. Off-chain, Pinocchio's `invoke_signed` checks the accounts and does
//! nothing, and sets no return data: a test queues what a venue's view would have returned
//! ([`TestEnv::will_return`]). Instructions that call Kamino or Phoenix are tested on the fork
//! with an SBF build (ADR 0003).
#![allow(
    unsafe_code,
    dead_code,
    unreachable_pub,
    clippy::arithmetic_side_effects,
    clippy::indexing_slicing,
    clippy::unwrap_used,
    reason = "test harness: it builds the input buffer itself, so a bad offset is a harness bug \
              and panics; each test binary uses a different subset of the helpers"
)]

use core::cell::RefCell;
use core::mem::MaybeUninit;
use std::collections::VecDeque;

use ballast_program::clock::{Clock, Now};
use ballast_program::env::Env;
use ballast_program::events;
use ballast_program::system::{self, SystemCall};
use ballast_program::token::TokenCall;
use pinocchio::ProgramResult;
use pinocchio::account_info::{AccountInfo, MAX_PERMITTED_DATA_INCREASE};
use pinocchio::instruction::Seed;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;
use solana_address::Address;

/// Marks an account entry that is not a duplicate of an earlier one.
const NON_DUP_MARKER: u8 = u8::MAX;
/// Accounts Pinocchio parses at most; the entrypoint uses the same bound.
const MAX_ACCOUNTS: usize = 64;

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
    /// A system-owned wallet with no data.
    pub fn wallet(key: Pubkey) -> Self {
        Self {
            key,
            owner: [0; 32],
            lamports: 1_000_000_000,
            data: Vec::new(),
            signer: false,
            writable: false,
            executable: false,
        }
    }

    /// An account owned by `owner` holding `data`.
    pub fn owned(key: Pubkey, owner: Pubkey, data: Vec<u8>) -> Self {
        Self {
            owner,
            data,
            ..Self::wallet(key)
        }
    }

    /// A deployed program at `key`: executable, owned by the upgradeable loader.
    pub fn program(key: Pubkey) -> Self {
        let loader = Address::from_str_const("BPFLoaderUpgradeab1e11111111111111111111111");
        Self {
            executable: true,
            ..Self::owned(key, loader.to_bytes(), Vec::new())
        }
    }

    /// A sysvar at `key`, holding `len` bytes the program never reads.
    pub fn sysvar(key: Pubkey, len: usize) -> Self {
        let sysvars = Address::from_str_const("Sysvar1111111111111111111111111111111111111");
        Self::owned(key, sysvars.to_bytes(), vec![0; len])
    }

    /// An address that holds nothing yet: no lamports, no data, the System program's.
    pub fn nothing(key: Pubkey) -> Self {
        Self {
            lamports: 0,
            ..Self::wallet(key)
        }
    }

    /// An SPL Token account of `mint` that `owner` owns, initialized, holding `amount`;
    /// writable, as every instruction that moves tokens takes one.
    pub fn token(key: Pubkey, mint: Pubkey, owner: Pubkey, amount: u64) -> Self {
        let mut data = vec![0; ballast_program::token::ACCOUNT_LEN];
        data[..32].copy_from_slice(&mint);
        data[32..64].copy_from_slice(&owner);
        data[ballast_program::token::AMOUNT].copy_from_slice(&amount.to_le_bytes());
        // `AccountState::Initialized`.
        data[108] = 1;
        Self::owned(key, ballast_program::token::ID, data).writable()
    }

    /// An SPL Token mint, its 82 bytes never read.
    pub fn mint(key: Pubkey) -> Self {
        Self::owned(key, ballast_program::token::ID, vec![0; 82])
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
}

/// One entry of an instruction's account list.
#[derive(Clone, Debug)]
pub enum Entry {
    /// An account seen for the first time in the list.
    Account(Account),
    /// The same account as the entry at this index.
    Duplicate(u8),
}

impl From<Account> for Entry {
    fn from(account: Account) -> Self {
        Self::Account(account)
    }
}

/// Rent per byte of an account, its 128 bytes of overhead included: mainnet's rate on
/// 2026-12-03 (`docs/research/phoenix.md`, section 2.7).
pub const RENT_PER_BYTE: u64 = 5_080;

/// The runtime on the host: a clock frozen at one moment, mainnet's rent, the Solana SDK's
/// program-address search, models of the System program and of SPL Token, a recorder of
/// events, and the return data a test queues.
#[derive(Debug)]
pub struct TestEnv {
    now: Now,
    /// The data of each event emitted since the last run, in order.
    events: RefCell<Vec<Vec<u8>>>,
    /// Return data still to be read: each read takes the next, as if the call before it had
    /// just set it.
    return_data: RefCell<VecDeque<(Pubkey, Vec<u8>)>>,
}

impl TestEnv {
    /// The slot of every [`TestEnv`].
    pub const SLOT: u64 = 1_000;

    pub fn at(unix_timestamp: i64) -> Self {
        Self::in_slot(Self::SLOT, unix_timestamp)
    }

    /// A runtime in `slot` at `unix_timestamp`, for instructions that run one after another,
    /// each in its own slot (`tests/sequences.rs`).
    pub fn in_slot(slot: u64, unix_timestamp: i64) -> Self {
        Self {
            now: Now {
                slot,
                unix_timestamp,
            },
            events: RefCell::default(),
            return_data: RefCell::default(),
        }
    }

    /// Queues `data` as the return data of `program`, for the next read of the return data.
    /// On chain a venue's view sets it; off-chain the view does nothing, so the test says
    /// what it would have returned.
    pub fn will_return(&self, program: Pubkey, data: impl Into<Vec<u8>>) {
        self.return_data
            .borrow_mut()
            .push_back((program, data.into()));
    }

    /// Return data queued and not read.
    pub fn unread_return_data(&self) -> usize {
        self.return_data.borrow().len()
    }

    /// The moment a [`TestEnv`] at `unix_timestamp` reports.
    pub const fn moment(unix_timestamp: i64) -> Now {
        Now {
            slot: Self::SLOT,
            unix_timestamp,
        }
    }

    /// Lamports that make an account of `data_len` bytes rent-exempt.
    pub const fn rent(data_len: usize) -> u64 {
        (128 + data_len as u64) * RENT_PER_BYTE
    }
}

impl Clock for TestEnv {
    fn now(&self) -> Result<Now, ProgramError> {
        Ok(self.now)
    }
}

impl Env for TestEnv {
    fn rent_exempt_minimum(&self, data_len: usize) -> Result<u64, ProgramError> {
        Ok(Self::rent(data_len))
    }

    fn find_program_address(&self, seeds: &[&[u8]], program_id: &Pubkey) -> Option<(Pubkey, u8)> {
        Address::try_find_program_address(seeds, &Address::new_from_array(*program_id))
            .map(|(address, bump)| (address.to_bytes(), bump))
    }

    fn invoke_system(
        &self,
        call: &SystemCall,
        accounts: &[&AccountInfo],
        signer: &[Seed<'_>],
    ) -> ProgramResult {
        system_model::run(call, accounts, signer)
    }

    fn invoke_token(
        &self,
        call: &TokenCall,
        accounts: [&AccountInfo; 3],
        signer: &[Seed<'_>],
    ) -> ProgramResult {
        token_model::run(call, accounts, signer)
    }

    fn with_return_data<R>(&self, read: impl FnOnce(&Pubkey, &[u8]) -> R) -> Option<R> {
        let (program, data) = self.return_data.borrow_mut().pop_front()?;
        Some(read(&program, &data))
    }

    fn emit_event(&self, data: &[u8], authority: &AccountInfo) -> ProgramResult {
        // The runtime: a program signs only as the address of the seeds it passes, which on
        // chain are the authority's seed and bump (`Syscalls::emit_event`).
        let signs_as = Address::create_program_address(
            &[events::AUTHORITY_SEED, &[events::AUTHORITY_BUMP]],
            &Address::new_from_array(ballast_program::ID),
        )
        .unwrap();
        if authority.key() != &signs_as.to_bytes() {
            return Err(ProgramError::MissingRequiredSignature);
        }
        // The callee: this program's event path, with the authority signing.
        let signing = Account {
            lamports: 0,
            ..Account::wallet(*authority.key())
        }
        .signer();
        execute(&ballast_program::ID, &[signing.into()], data, self).0?;
        self.events.borrow_mut().push(data.to_vec());
        Ok(())
    }
}

/// Whether `info` signs a CPI: it signed the transaction, or it is the Ballast program's
/// address of `signer`.
fn signs(info: AccountInfo, signer: &[Seed<'_>]) -> bool {
    if info.is_signer() {
        return true;
    }
    let seeds: Vec<&[u8]> = signer.iter().map(|seed| &**seed).collect();
    Address::create_program_address(&seeds, &Address::new_from_array(ballast_program::ID))
        .is_ok_and(|address| address.to_bytes() == *info.key())
}

/// The runtime's checks of a CPI's accounts: it gets no privilege its caller does not have.
fn privileges(
    accounts: &[&AccountInfo],
    flags: &[system::Flags],
    signer: &[Seed<'_>],
) -> ProgramResult {
    if accounts.len() != flags.len() {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    for (&&info, flags) in accounts.iter().zip(flags) {
        if flags.writable && !info.is_writable() {
            return Err(ProgramError::InvalidArgument);
        }
        if flags.signer && !signs(info, signer) {
            return Err(ProgramError::MissingRequiredSignature);
        }
    }
    Ok(())
}

/// The System program and the runtime checks around a CPI to it, as far as the program uses
/// them. Errors are the ones the System program and the runtime return.
mod system_model {
    use super::*;

    /// `SystemError::AccountAlreadyInUse`.
    pub const ACCOUNT_ALREADY_IN_USE: ProgramError = ProgramError::Custom(0);
    /// `SystemError::ResultWithNegativeLamports`.
    pub const RESULT_WITH_NEGATIVE_LAMPORTS: ProgramError = ProgramError::Custom(1);

    pub fn run(call: &SystemCall, accounts: &[&AccountInfo], signer: &[Seed<'_>]) -> ProgramResult {
        privileges(accounts, call.flags(), signer)?;
        match (*call, accounts) {
            (
                SystemCall::CreateAccount {
                    lamports,
                    space,
                    owner,
                },
                &[&from, &to],
            ) => {
                if to.lamports() > 0 {
                    return Err(ACCOUNT_ALREADY_IN_USE);
                }
                // The runtime undoes a failed instruction; checking the balance first keeps
                // this buffer as unchanged as the chain would be.
                if from.lamports() < lamports {
                    return Err(RESULT_WITH_NEGATIVE_LAMPORTS);
                }
                allocate(to, space)?;
                assign(to, &owner)?;
                transfer(from, to, lamports)
            }
            (SystemCall::Transfer { lamports }, &[&from, &to]) => {
                if !from.is_owned_by(&system::ID) || !from.data_is_empty() {
                    return Err(ProgramError::InvalidArgument);
                }
                transfer(from, to, lamports)
            }
            (SystemCall::Allocate { space }, &[&account]) => allocate(account, space),
            (SystemCall::Assign { owner }, &[&account]) => assign(account, &owner),
            _ => unreachable!("account counts were checked above"),
        }
    }

    fn allocate(info: AccountInfo, space: u64) -> ProgramResult {
        if !info.is_owned_by(&system::ID) || !info.data_is_empty() {
            return Err(ACCOUNT_ALREADY_IN_USE);
        }
        info.resize(usize::try_from(space).unwrap())
    }

    fn assign(info: AccountInfo, owner: &Pubkey) -> ProgramResult {
        if info.is_owned_by(owner) {
            return Ok(());
        }
        if !info.is_owned_by(&system::ID) {
            return Err(ProgramError::IncorrectProgramId);
        }
        // SAFETY: nothing borrows the owner: `AccountInfo` hands it out only through `owner()`,
        // which this harness does not call.
        unsafe { info.assign(owner) };
        Ok(())
    }

    fn transfer(from: AccountInfo, to: AccountInfo, lamports: u64) -> ProgramResult {
        {
            let mut balance = from.try_borrow_mut_lamports()?;
            if *balance < lamports {
                return Err(RESULT_WITH_NEGATIVE_LAMPORTS);
            }
            *balance -= lamports;
        }
        *to.try_borrow_mut_lamports()? += lamports;
        Ok(())
    }
}

/// SPL Token and the runtime checks around a CPI to it, as far as the program uses them:
/// `Transfer` and `CloseAccount` of token accounts that have no delegate, no close authority
/// and hold no native SOL, by their owner. Errors are SPL Token's (`spl-token`'s
/// `processor.rs`), in the order it checks.
pub mod token_model {
    use super::*;
    use ballast_program::token;

    /// `TokenError::InsufficientFunds`.
    pub const INSUFFICIENT_FUNDS: ProgramError = ProgramError::Custom(1);
    /// `TokenError::MintMismatch`.
    pub const MINT_MISMATCH: ProgramError = ProgramError::Custom(3);
    /// `TokenError::OwnerMismatch`.
    pub const OWNER_MISMATCH: ProgramError = ProgramError::Custom(4);
    /// `TokenError::NonNativeHasBalance`.
    pub const NON_NATIVE_HAS_BALANCE: ProgramError = ProgramError::Custom(11);
    /// `TokenError::AccountFrozen`.
    pub const ACCOUNT_FROZEN: ProgramError = ProgramError::Custom(17);

    /// The state of an initialized account, and of a frozen one.
    const INITIALIZED: u8 = 1;
    const FROZEN: u8 = 2;

    /// A token account's fields the model reads.
    struct State {
        mint: Pubkey,
        owner: Pubkey,
        amount: u64,
        frozen: bool,
    }

    fn state(info: AccountInfo) -> Result<State, ProgramError> {
        if !info.is_owned_by(&token::ID) {
            return Err(ProgramError::IncorrectProgramId);
        }
        let data = info.try_borrow_data()?;
        if data.len() != token::ACCOUNT_LEN || !matches!(data[108], INITIALIZED | FROZEN) {
            return Err(ProgramError::UninitializedAccount);
        }
        Ok(State {
            mint: data[..32].try_into().unwrap(),
            owner: data[32..64].try_into().unwrap(),
            amount: u64::from_le_bytes(data[64..72].try_into().unwrap()),
            frozen: data[108] == FROZEN,
        })
    }

    fn set_amount(info: AccountInfo, amount: u64) -> ProgramResult {
        info.try_borrow_mut_data()?[64..72].copy_from_slice(&amount.to_le_bytes());
        Ok(())
    }

    /// `validate_owner`: the authority is the owner, and signs.
    fn owner_signs(owner: &Pubkey, authority: AccountInfo, signer: &[Seed<'_>]) -> ProgramResult {
        if authority.key() != owner {
            return Err(OWNER_MISMATCH);
        }
        if !signs(authority, signer) {
            return Err(ProgramError::MissingRequiredSignature);
        }
        Ok(())
    }

    pub fn run(
        call: &TokenCall,
        accounts: [&AccountInfo; 3],
        signer: &[Seed<'_>],
    ) -> ProgramResult {
        privileges(&accounts, call.flags(), signer)?;
        let [&source, &destination, &authority] = accounts;
        match *call {
            TokenCall::Transfer { amount } => {
                let from = state(source)?;
                let to = state(destination)?;
                if from.frozen || to.frozen {
                    return Err(ACCOUNT_FROZEN);
                }
                if from.amount < amount {
                    return Err(INSUFFICIENT_FUNDS);
                }
                if from.mint != to.mint {
                    return Err(MINT_MISMATCH);
                }
                owner_signs(&from.owner, authority, signer)?;
                if source.key() == destination.key() || amount == 0 {
                    return Ok(());
                }
                set_amount(source, from.amount - amount)?;
                set_amount(destination, to.amount.checked_add(amount).unwrap())
            }
            TokenCall::CloseAccount => {
                if source.key() == destination.key() {
                    return Err(ProgramError::InvalidAccountData);
                }
                let closed = state(source)?;
                if closed.amount != 0 {
                    return Err(NON_NATIVE_HAS_BALANCE);
                }
                owner_signs(&closed.owner, authority, signer)?;
                let lamports = source.lamports();
                *destination.try_borrow_mut_lamports()? += lamports;
                *source.try_borrow_mut_lamports()? = 0;
                // `delete_account`: the account goes back to the System program, empty.
                // SAFETY: nothing borrows the owner, as in `system_model::assign`.
                unsafe { source.assign(&system::ID) };
                source.resize(0)
            }
        }
    }
}

/// What an instruction returned, every account as it was left, and its events.
#[derive(Debug)]
pub struct Outcome {
    pub result: Result<(), ProgramError>,
    pub accounts: Vec<Account>,
    /// The CPI data of each event the instruction emitted, in order. They are kept even if
    /// the instruction then failed, so tests can check that a refused instruction emits
    /// nothing; on chain they would vanish with it.
    pub events: Vec<Vec<u8>>,
    /// Return data the test queued that the instruction did not read
    /// ([`TestEnv::will_return`]).
    pub unread_return_data: usize,
}

/// What [`Outcome::events`] holds after an instruction that emits nothing.
pub const NO_EVENTS: [Vec<u8>; 0] = [];

/// Runs `data` against `entries` as program `program_id`, in `env`.
pub fn run_as(program_id: &Pubkey, entries: &[Entry], data: &[u8], env: &TestEnv) -> Outcome {
    let (result, accounts) = execute(program_id, entries, data, env);
    Outcome {
        result,
        accounts,
        events: env.events.take(),
        unread_return_data: env.unread_return_data(),
    }
}

/// Runs `data` against `entries` as the Ballast program.
pub fn run(entries: &[Entry], data: &[u8], env: &TestEnv) -> Outcome {
    run_as(&ballast_program::ID, entries, data, env)
}

/// Runs one instruction and reads its accounts back. Events stay in `env`.
fn execute(
    program_id: &Pubkey,
    entries: &[Entry],
    data: &[u8],
    env: &TestEnv,
) -> (ProgramResult, Vec<Account>) {
    let (mut buffer, headers) = serialize(program_id, entries, data);
    let input = buffer.as_mut_ptr().cast::<u8>();
    let mut infos = [const { MaybeUninit::<AccountInfo>::uninit() }; MAX_ACCOUNTS];
    // SAFETY: `input` is a buffer in the loader's aligned format, written by `serialize`,
    // 8-byte aligned because it is a `Vec<u64>`, and it lives until `buffer` is dropped below,
    // after every use of the parsed accounts and data.
    let (program_id, count, data) =
        unsafe { pinocchio::entrypoint::deserialize::<MAX_ACCOUNTS>(input, &mut infos) };
    // SAFETY: `deserialize` initialised the first `count` entries.
    let infos = unsafe { core::slice::from_raw_parts(infos.as_ptr().cast::<AccountInfo>(), count) };
    let result = ballast_program::processor::process(program_id, infos, data, env);
    let accounts = read_back(&buffer, entries, &headers);
    (result, accounts)
}

/// Lays `entries` out as the loader does for the Ballast program and hands `call` the accounts
/// the entrypoint would parse from them: for a test of one of the program's functions on an
/// instruction's accounts rather than of a whole instruction. Nothing is read back.
pub fn with_accounts<R>(entries: &[Entry], call: impl FnOnce(&[AccountInfo]) -> R) -> R {
    let (mut buffer, _) = serialize(&ballast_program::ID, entries, &[]);
    let input = buffer.as_mut_ptr().cast::<u8>();
    let mut infos = [const { MaybeUninit::<AccountInfo>::uninit() }; MAX_ACCOUNTS];
    // SAFETY: as in `execute`: `input` is a buffer in the loader's aligned format that
    // outlives every use of the parsed accounts, which end with `call`.
    let (_, count, _) =
        unsafe { pinocchio::entrypoint::deserialize::<MAX_ACCOUNTS>(input, &mut infos) };
    // SAFETY: `deserialize` initialised the first `count` entries.
    let infos = unsafe { core::slice::from_raw_parts(infos.as_ptr().cast::<AccountInfo>(), count) };
    call(infos)
}

/// Lays out accounts, data and program id as the loader does. Returns the buffer and, for
/// each entry, the byte offset of its account header (`None` for a duplicate).
fn serialize(
    program_id: &Pubkey,
    entries: &[Entry],
    data: &[u8],
) -> (Vec<u64>, Vec<Option<usize>>) {
    let mut bytes = Vec::new();
    let mut headers = Vec::new();
    bytes.extend_from_slice(&(entries.len() as u64).to_le_bytes());
    for entry in entries {
        match entry {
            Entry::Duplicate(index) => {
                headers.push(None);
                bytes.push(*index);
                bytes.extend_from_slice(&[0; 7]);
            }
            Entry::Account(account) => {
                headers.push(Some(bytes.len()));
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
        }
    }
    bytes.extend_from_slice(&(data.len() as u64).to_le_bytes());
    bytes.extend_from_slice(data);
    bytes.extend_from_slice(program_id);
    let mut buffer = vec![0u64; bytes.len().div_ceil(8)];
    bytemuck::cast_slice_mut::<u64, u8>(&mut buffer)[..bytes.len()].copy_from_slice(&bytes);
    (buffer, headers)
}

/// Reads each account back from the buffer after the instruction ran.
fn read_back(buffer: &[u64], entries: &[Entry], headers: &[Option<usize>]) -> Vec<Account> {
    let bytes: &[u8] = bytemuck::cast_slice(buffer);
    let u64_at = |at: usize| u64::from_le_bytes(bytes[at..at + 8].try_into().unwrap());
    let mut accounts: Vec<Account> = Vec::new();
    for (entry, header) in entries.iter().zip(headers) {
        let account = match (entry, header) {
            (Entry::Account(account), Some(at)) => {
                let data_len = usize::try_from(u64_at(at + 80)).unwrap();
                Account {
                    owner: bytes[at + 40..at + 72].try_into().unwrap(),
                    lamports: u64_at(at + 72),
                    data: bytes[at + 88..at + 88 + data_len].to_vec(),
                    ..account.clone()
                }
            }
            (Entry::Duplicate(index), None) => accounts[usize::from(*index)].clone(),
            _ => unreachable!("every account entry has a header"),
        };
        accounts.push(account);
    }
    accounts
}

pub mod autopilot;
pub mod kamino;
pub mod phoenix;

/// Fixtures: Ballast accounts and instruction data as the tests need them.
pub mod fixtures {
    use ballast_math::{Bps, DeleverageOrder, LendingBand, Mode, Settings, TradingBand, Usd};
    use ballast_program::events::{self, SettingsChanged};
    use ballast_program::instruction::Tag;
    use ballast_program::instructions::create_account::CreateAccountArgs;
    use ballast_program::state::{
        BallastAccount, DISCRIMINATOR, PendingSettings, SEED, SettingsData, VERSION,
    };
    use bytemuck::{Pod, Zeroable};
    use pinocchio::pubkey::Pubkey;
    use solana_address::Address;

    use super::{Account, Entry};

    pub const OWNER: Pubkey = [1; 32];
    pub const ACCOUNT: Pubkey = [2; 32];
    pub const STRANGER: Pubkey = [3; 32];
    pub const OTHER_PROGRAM: Pubkey = [4; 32];

    /// Settings in force in the fixtures: the backtested trading band of 600 / 900 / 1500%.
    pub fn settings() -> Settings {
        Settings {
            mode: Mode::Protect,
            trading: TradingBand {
                min: Bps::new(60_000),
                target: Bps::new(90_000),
                max: Bps::new(150_000),
            },
            lending: LendingBand {
                target: Bps::new(6_000),
                trigger: Bps::new(7_500),
                borrow_cap_ltv: Bps::new(5_000),
            },
            return_threshold: Usd::from_micros(50_000_000),
            max_slippage: Bps::new(50),
            deleverage_order: DeleverageOrder::TradingFirst,
        }
    }

    /// The state of `OWNER`'s account with `settings` in force and `pending`. Its one event
    /// so far is `create_account`'s.
    pub fn state(settings: &Settings, pending: PendingSettings) -> BallastAccount {
        let mut state = BallastAccount::zeroed();
        state.discriminator = DISCRIMINATOR;
        state.version = VERSION;
        state.bump = 254;
        state.owner = OWNER;
        state.settings = settings.into();
        state.pending = pending;
        state.event_count = 1.into();
        state
    }

    /// `OWNER`'s Ballast account, writable, with `settings` in force and nothing pending.
    pub fn ballast(settings: &Settings) -> Account {
        ballast_with(&state(settings, PendingSettings::NONE))
    }

    /// `OWNER`'s Ballast account, writable, holding `state`.
    pub fn ballast_with(state: &BallastAccount) -> Account {
        Account::owned(
            ACCOUNT,
            ballast_program::ID,
            bytemuck::bytes_of(state).to_vec(),
        )
        .writable()
    }

    /// `OWNER`'s account number 0 at its own address, holding `state` with that address's
    /// bump: an account whose PDA can sign, as the models of SPL Token and the System program
    /// check.
    pub fn ballast_at_its_address(state: &BallastAccount) -> Account {
        let (key, bump) = address(&OWNER, 0);
        let state = BallastAccount {
            bump,
            index: 0.into(),
            ..*state
        };
        Account {
            key,
            ..ballast_with(&state)
        }
    }

    /// SPL Token's program account, as a transaction passes it.
    pub fn token_program() -> Account {
        Account::program(ballast_program::token::ID)
    }

    /// The owner's wallet, signing.
    pub fn owner() -> Account {
        Account::wallet(OWNER).signer()
    }

    /// Instruction data of `update_settings` with `settings`.
    pub fn update_settings(settings: &Settings) -> Vec<u8> {
        let data = SettingsData::from(settings);
        [&[Tag::UpdateSettings as u8], bytemuck::bytes_of(&data)].concat()
    }

    /// Instruction data of `apply_settings`.
    pub fn apply_settings() -> Vec<u8> {
        vec![Tag::ApplySettings as u8]
    }

    /// Instruction data of `create_account` for account number `index` with `settings`.
    pub fn create_account(index: u16, settings: &Settings) -> Vec<u8> {
        let args = CreateAccountArgs {
            index: index.into(),
            settings: settings.into(),
        };
        [&[Tag::CreateAccount as u8], bytemuck::bytes_of(&args)].concat()
    }

    /// The address of `owner`'s account number `index` and its canonical bump, as the
    /// Solana SDK finds them.
    pub fn address(owner: &Pubkey, index: u16) -> (Pubkey, u8) {
        let (address, bump) = Address::find_program_address(
            &[SEED, owner, &index.to_le_bytes()],
            &Address::new_from_array(ballast_program::ID),
        );
        (address.to_bytes(), bump)
    }

    /// The System program's account, as a transaction passes it.
    pub fn system_program() -> Account {
        let loader = Address::from_str_const("NativeLoader1111111111111111111111111111111");
        Account {
            executable: true,
            ..Account::owned(ballast_program::system::ID, loader.to_bytes(), Vec::new())
        }
    }

    /// An address that holds nothing yet, writable.
    pub fn nothing_at(key: Pubkey) -> Account {
        Account::nothing(key).writable()
    }

    /// The Ballast state an account holds.
    pub fn read(account: &Account) -> BallastAccount {
        *bytemuck::from_bytes(&account.data)
    }

    /// The event authority, as an instruction that emits receives it: an address that holds
    /// nothing.
    pub fn event_authority() -> Account {
        Account::nothing(events::AUTHORITY)
    }

    /// The Ballast program's account, as an instruction that emits receives it.
    pub fn program() -> Account {
        Account::program(ballast_program::ID)
    }

    /// `accounts`, then the accounts an instruction emits its event with.
    pub fn emitting(accounts: impl IntoIterator<Item = Entry>) -> Vec<Entry> {
        let mut entries: Vec<Entry> = accounts.into_iter().collect();
        entries.extend([event_authority().into(), program().into()]);
        entries
    }

    /// The `SettingsChanged` event of an event's CPI data. Panics on any other data.
    pub fn settings_changed(data: &[u8]) -> SettingsChanged {
        event(data)
    }

    /// The event `E` of an event's CPI data. Panics on data of another length.
    pub fn event<E: Pod>(data: &[u8]) -> E {
        let event = data.strip_prefix(&events::TAG).unwrap();
        bytemuck::pod_read_unaligned(event)
    }

    /// Instruction data of an instruction without arguments.
    pub fn without_arguments(tag: Tag) -> Vec<u8> {
        vec![tag as u8]
    }

    /// The data of `tag` with an amount as its arguments (`AmountArgs`).
    pub fn amount(tag: Tag, amount: u64) -> Vec<u8> {
        [&[tag as u8][..], &amount.to_le_bytes()].concat()
    }

    /// The data of `tag` with an order as its arguments (`OrderArgs`): `side` 0 buy or 1 sell,
    /// `base_lots`, `price_limit`.
    pub fn order(tag: Tag, side: u8, base_lots: u64, price_limit: u64) -> Vec<u8> {
        [
            &[tag as u8, side][..],
            &base_lots.to_le_bytes(),
            &price_limit.to_le_bytes(),
        ]
        .concat()
    }
}
