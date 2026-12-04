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
//! nothing, and there is no return data. Instructions that call Kamino or Phoenix are tested
//! on the fork with an SBF build (ADR 0003).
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

use ballast_program::clock::{Clock, Now};
use ballast_program::env::Env;
use ballast_program::events;
use ballast_program::system::{self, SystemCall};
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
/// 2026-12-03 (journal, "Phoenix: trader on the fork").
pub const RENT_PER_BYTE: u64 = 5_080;

/// The runtime on the host: a clock frozen at one moment, mainnet's rent, the Solana SDK's
/// program-address search, a model of the System program and a recorder of events.
#[derive(Debug)]
pub struct TestEnv {
    now: Now,
    /// The data of each event emitted since the last run, in order.
    events: RefCell<Vec<Vec<u8>>>,
}

impl TestEnv {
    /// The slot of every [`TestEnv`].
    pub const SLOT: u64 = 1_000;

    pub fn at(unix_timestamp: i64) -> Self {
        Self {
            now: Self::moment(unix_timestamp),
            events: RefCell::default(),
        }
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

/// The System program and the runtime checks around a CPI to it, as far as the program uses
/// them. Errors are the ones the System program and the runtime return.
mod system_model {
    use super::*;

    /// `SystemError::AccountAlreadyInUse`.
    pub const ACCOUNT_ALREADY_IN_USE: ProgramError = ProgramError::Custom(0);
    /// `SystemError::ResultWithNegativeLamports`.
    pub const RESULT_WITH_NEGATIVE_LAMPORTS: ProgramError = ProgramError::Custom(1);

    pub fn run(call: &SystemCall, accounts: &[&AccountInfo], signer: &[Seed<'_>]) -> ProgramResult {
        if accounts.len() != call.flags().len() {
            return Err(ProgramError::NotEnoughAccountKeys);
        }
        // The runtime: a CPI gets no privilege its caller does not have.
        for (&&info, flags) in accounts.iter().zip(call.flags()) {
            if flags.writable && !info.is_writable() {
                return Err(ProgramError::InvalidArgument);
            }
            if flags.signer && !signs(info, signer) {
                return Err(ProgramError::MissingRequiredSignature);
            }
        }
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

    /// Whether `info` signs the CPI: it signed the transaction, or it is the Ballast
    /// program's address of `signer`.
    fn signs(info: AccountInfo, signer: &[Seed<'_>]) -> bool {
        if info.is_signer() {
            return true;
        }
        let seeds: Vec<&[u8]> = signer.iter().map(|seed| &**seed).collect();
        Address::create_program_address(&seeds, &Address::new_from_array(ballast_program::ID))
            .is_ok_and(|address| address.to_bytes() == *info.key())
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

/// What an instruction returned, every account as it was left, and its events.
#[derive(Debug)]
pub struct Outcome {
    pub result: Result<(), ProgramError>,
    pub accounts: Vec<Account>,
    /// The CPI data of each event the instruction emitted, in order. They are kept even if
    /// the instruction then failed, so tests can check that a refused instruction emits
    /// nothing; on chain they would vanish with it.
    pub events: Vec<Vec<u8>>,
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

/// Fixtures: Ballast accounts and instruction data as the tests need them.
pub mod fixtures {
    use ballast_math::{Bps, DeleverageOrder, LendingBand, Mode, Settings, TradingBand, Usd};
    use ballast_program::events::{self, SettingsChanged};
    use ballast_program::instruction::Tag;
    use ballast_program::instructions::create_account::CreateAccountArgs;
    use ballast_program::state::{
        BallastAccount, DISCRIMINATOR, PendingSettings, SEED, SettingsData, VERSION,
    };
    use bytemuck::Zeroable;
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
        Account {
            lamports: 0,
            ..Account::wallet(key)
        }
        .writable()
    }

    /// The Ballast state an account holds.
    pub fn read(account: &Account) -> BallastAccount {
        *bytemuck::from_bytes(&account.data)
    }

    /// The event authority, as an instruction that emits receives it: an address that holds
    /// nothing.
    pub fn event_authority() -> Account {
        Account {
            lamports: 0,
            ..Account::wallet(events::AUTHORITY)
        }
    }

    /// The Ballast program's account, as an instruction that emits receives it.
    pub fn program() -> Account {
        let loader = Address::from_str_const("BPFLoaderUpgradeab1e11111111111111111111111");
        Account {
            executable: true,
            ..Account::owned(ballast_program::ID, loader.to_bytes(), Vec::new())
        }
    }

    /// `accounts`, then the accounts an instruction emits its event with.
    pub fn emitting(accounts: impl IntoIterator<Item = Entry>) -> Vec<Entry> {
        let mut entries: Vec<Entry> = accounts.into_iter().collect();
        entries.extend([event_authority().into(), program().into()]);
        entries
    }

    /// The `SettingsChanged` event of an event's CPI data. Panics on any other data.
    pub fn settings_changed(data: &[u8]) -> SettingsChanged {
        let event = data.strip_prefix(&events::TAG).unwrap();
        bytemuck::pod_read_unaligned(event)
    }
}
