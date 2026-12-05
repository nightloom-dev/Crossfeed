//! A mainnet fork for tests (ADR 0003): the programs and accounts Ballast touches,
//! loaded from a snapshot into `LiteSVM` and run in process, with control over prices
//! and time.
//!
//! The snapshot is fetched by `make fork-snapshot` (`fork/snapshot.py`) and records
//! where and when it was taken. The fork runs mainnet's own program binaries under
//! mainnet's runtime features, clock, rent, epoch schedule and last restart slot.
//!
//! ```no_run
//! use ballast_fork::{Fork, KaminoReserve, Scale, Signer as _, keypair};
//!
//! let mut fork = Fork::mainnet()?;
//! // A plain Kamino account: 10,000 JLP of collateral, $15,000 of USDC debt.
//! let owner = keypair("plain account");
//! let jlp = fork.address("tokens.jlp_mint")?;
//! fork.set_token_balance(&owner.pubkey(), &jlp, 10_000_000_000)?;
//! let account = fork.kamino().open_obligation(&owner)?;
//! fork.kamino().deposit(&account, &owner, 10_000_000_000)?;
//! fork.kamino().borrow(&account, &owner, 15_000_000_000)?;
//!
//! // JLP falls 55%; Kamino sees it at the next refresh.
//! fork.kamino().scale_price(KaminoReserve::Jlp, Scale::percent(45))?;
//! assert!(fork.kamino().health(&account)?.is_liquidatable());
//! # Ok::<(), ballast_fork::ForkError>(())
//! ```
//!
//! A [`Fork`] is cheap to clone: clones share nothing mutable, so a test can take a
//! state, try something on a clone, and compare.

use std::{borrow::Cow, collections::BTreeMap, sync::Arc, time::Duration};

use agave_feature_set::FeatureSet;
use litesvm::{LiteSVM, types::TransactionMetadata};
use sha2::{Digest, Sha256};
use solana_address_lookup_table_interface::state::{
    AddressLookupTable, LOOKUP_TABLE_MAX_ADDRESSES, LookupTableMeta,
};
use solana_epoch_schedule::EpochSchedule;
use solana_message::{Hash, VersionedMessage, v0};
use solana_transaction::Transaction;
use solana_transaction::versioned::VersionedTransaction;

mod error;
pub mod kamino;
pub mod phoenix;
pub mod rpc;
mod scale;
mod snapshot;
mod token;

pub use error::ForkError;
pub use kamino::{
    Kamino, KaminoObligation, KaminoReserve, Liquidation, ObligationHealth, PriceChecks,
    ReservePrice, ScopePrice,
};
pub use phoenix::{
    MarkPrice, Phoenix, PhoenixMarket, PhoenixTrader, RestingOrder, Withdrawal, WithdrawalLimits,
};
pub use scale::Scale;
pub use snapshot::{Provenance, SNAPSHOT_DIR_VAR, Snapshot};
// The types of this crate's interface, so that callers use the same versions.
pub use solana_account::Account;
pub use solana_address::Address;
pub use solana_clock::Clock;
pub use solana_instruction::{AccountMeta, Instruction};
pub use solana_keypair::Keypair;
pub use solana_message::AddressLookupTableAccount;
pub use solana_signer::Signer;

/// The most bytes a signed transaction may take on the wire: what one packet carries
/// (`solana-packet`). A validator drops a larger one unread, and so does the fork.
pub const MAX_TRANSACTION_SIZE: usize = solana_packet::PACKET_DATA_SIZE;
/// A signature's bytes on the wire.
const SIGNATURE_LEN: usize = 64;
/// The largest count a compact-u16 writes in one byte.
const ONE_BYTE_COUNT: usize = 0x7f;

/// Mainnet produces a slot every 400 ms.
const SLOT_MILLIS: u64 = 400;
const MILLIS_PER_SECOND: u64 = 1_000;
/// What the fee payer starts with: enough for any test, from `LiteSVM`'s faucet.
const PAYER_LAMPORTS: u64 = 1_000_000_000_000_000;
const FAUCET_LAMPORTS: u64 = 2_000_000_000_000_000;
/// The fee payer's key is fixed, so that every run signs the same transactions.
const PAYER_SECRET: [u8; 32] = *b"ballast-fork fee payer for tests";
/// Separates [`keypair`]'s seeds from other uses of SHA-256.
const KEYPAIR_DOMAIN: &[u8] = b"ballast-fork keypair\0";
/// The loader mainnet deploys upgradeable programs with, Ballast among them (ADR 0014).
pub(crate) const UPGRADEABLE_LOADER: Address =
    Address::from_str_const("BPFLoaderUpgradeab1e11111111111111111111111");
/// The `LastRestartSlot` sysvar: the slot the cluster last restarted at, after a hard fork,
/// as a little-endian `u64`.
const LAST_RESTART_SLOT: Address =
    Address::from_str_const("SysvarLastRestartS1ot1111111111111111111111");

/// A keypair derived from `name`: the same in every run, so that the addresses derived
/// from it, and the compute units their derivation costs, are the same too.
#[must_use]
pub fn keypair(name: &str) -> Keypair {
    let seed: [u8; 32] = Sha256::new()
        .chain_update(KEYPAIR_DOMAIN)
        .chain_update(name)
        .finalize()
        .into();
    Keypair::new_from_array(seed)
}

/// A fork of mainnet in process. See the [crate] documentation.
#[derive(Clone)]
pub struct Fork {
    svm: LiteSVM,
    names: Arc<BTreeMap<String, Address>>,
    provenance: Arc<Provenance>,
    payer: Arc<Keypair>,
}

/// What a transaction did.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Receipt {
    /// The compute units it used.
    pub compute_units: u64,
    /// The program logs, in order.
    pub logs: Vec<String>,
    /// The last return data a program set, and that program; `None` if none did.
    pub return_data: Option<(Address, Vec<u8>)>,
    /// The instructions programs called by CPI, in order, for each of the transaction's
    /// instructions: where a program's self-CPI events land.
    pub inner_instructions: Vec<Vec<InnerInstruction>>,
    /// The bytes the signed transaction took on the wire, at most
    /// [`MAX_TRANSACTION_SIZE`].
    pub size: usize,
    /// The fee its payer paid, in lamports.
    pub fee: u64,
    /// The bytes of account data it loaded, as the runtime counts them against a
    /// transaction's limit (SIMD-0186).
    pub loaded_bytes: u32,
}

/// An instruction a program called by CPI, as the runtime recorded it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InnerInstruction {
    /// The program it called.
    pub program: Address,
    /// The accounts it passed, in order.
    pub accounts: Vec<Address>,
    /// Its data.
    pub data: Vec<u8>,
    /// How deep the call was: 2 for a call by one of the transaction's instructions, 3 for a
    /// call inside that one, and so on.
    pub stack_height: u8,
}

impl Fork {
    /// A fork of the snapshot [`Snapshot::locate`] finds.
    ///
    /// # Errors
    ///
    /// What [`Snapshot::locate`] and [`Fork::new`] return.
    pub fn mainnet() -> Result<Self, ForkError> {
        Self::new(&Snapshot::locate()?)
    }

    /// A fork of `snapshot`: its programs and accounts, under mainnet's runtime features,
    /// at mainnet's clock.
    ///
    /// # Errors
    ///
    /// [`ForkError::Corrupt`] or [`ForkError::Io`] if a snapshot file cannot be read or
    /// differs from the manifest, and [`ForkError::Load`] if `LiteSVM` refuses a program
    /// or an account.
    pub fn new(snapshot: &Snapshot) -> Result<Self, ForkError> {
        let mut features = FeatureSet::default();
        for (id, slot) in snapshot.features() {
            features.activate(id, *slot);
        }
        // No default programs: the snapshot carries mainnet's own SPL programs, so that
        // compute costs match mainnet.
        let mut svm = LiteSVM::default()
            .with_feature_set(features)
            .with_builtins()
            .with_lamports(FAUCET_LAMPORTS)
            .with_sysvars()
            .with_feature_accounts()
            .with_sigverify(true)
            .with_blockhash_check(true);

        // Programs first, while the clock is at slot 0, so that each is deployed before
        // the snapshot's slot and visible from it.
        for (name, program) in snapshot.programs() {
            let elf = snapshot.read_program(name, program)?;
            svm.add_program_with_loader(program.id, &elf, program.loader)
                .map_err(|error| load_error(name, &error))?;
        }
        for (name, stored) in snapshot.accounts() {
            let account = snapshot.read_account(name, stored)?;
            svm.set_account(stored.address, account)
                .map_err(|error| load_error(name, &error))?;
        }
        for (name, stored) in snapshot.sysvars() {
            let account = snapshot.read_sysvar(name, stored)?;
            svm.set_account(stored.address, account)
                .map_err(|error| load_error(name, &error))?;
        }

        let payer = Keypair::new_from_array(PAYER_SECRET);
        svm.airdrop(&payer.pubkey(), PAYER_LAMPORTS)
            .map_err(|failed| load_error("the fee payer", &failed.err))?;

        let names = snapshot
            .names()
            .map(|(name, address)| (name.to_owned(), address))
            .collect();
        Ok(Self {
            svm,
            names: Arc::new(names),
            provenance: Arc::new(snapshot.provenance().clone()),
            payer: Arc::new(payer),
        })
    }

    /// Where and when the snapshot this fork started from was taken.
    #[must_use]
    pub fn provenance(&self) -> &Provenance {
        &self.provenance
    }

    /// The address of a program (`klend`) or an account (`kamino.jlp_reserve`) by the
    /// name `fork/accounts.toml` gives it.
    ///
    /// # Errors
    ///
    /// [`ForkError::UnknownName`] if nothing has this name.
    pub fn address(&self, name: &str) -> Result<Address, ForkError> {
        self.names
            .get(name)
            .copied()
            .ok_or_else(|| ForkError::UnknownName(name.to_owned()))
    }

    /// Keeps at most `limit` bytes of each transaction's logs, as a node's log limit does, or
    /// all of them with `None`. The runtime logs "Log truncated" where it stops. A validator
    /// keeps 10,000 bytes by default, and each node may set its own.
    pub fn set_log_bytes_limit(&mut self, limit: Option<usize>) {
        let svm = std::mem::take(&mut self.svm);
        self.svm = svm.with_log_bytes_limit(limit);
    }

    /// The fee payer of every transaction the fork sends.
    #[must_use]
    pub fn payer(&self) -> Address {
        self.payer.pubkey()
    }

    /// The fork's clock.
    #[must_use]
    pub fn clock(&self) -> Clock {
        self.svm.get_sysvar()
    }

    /// The slot the cluster last restarted at, after a hard fork: the `LastRestartSlot`
    /// sysvar, as the snapshot recorded it unless [`Fork::restart_cluster`] moved it.
    ///
    /// # Errors
    ///
    /// [`ForkError::Layout`] if the sysvar is not the eight bytes the runtime keeps.
    pub fn last_restart_slot(&self) -> Result<u64, ForkError> {
        self.last_restart_sysvar().map(|(_, slot)| slot)
    }

    /// Restarts the cluster at the current slot, as validators do after an outage they
    /// recover from with a hard fork: the `LastRestartSlot` sysvar moves to the slot.
    /// Programs that read it see the restart. Phoenix halts its exchange until its authority
    /// acknowledges the slot ([`Phoenix::acknowledge_restart`]).
    ///
    /// # Errors
    ///
    /// [`ForkError::Layout`] if the sysvar is not the eight bytes the runtime keeps, and
    /// [`ForkError::Load`] if `LiteSVM` refuses the new value.
    pub fn restart_cluster(&mut self) -> Result<(), ForkError> {
        let (mut account, _) = self.last_restart_sysvar()?;
        account.data = self.clock().slot.to_le_bytes().to_vec();
        self.set_account(LAST_RESTART_SLOT, account)
    }

    /// The `LastRestartSlot` sysvar's account, and the slot it holds.
    fn last_restart_sysvar(&self) -> Result<(Account, u64), ForkError> {
        let account = self.account(&LAST_RESTART_SLOT);
        let slot = account
            .as_ref()
            .and_then(|account| <[u8; 8]>::try_from(account.data.as_slice()).ok())
            .map(u64::from_le_bytes);
        account.zip(slot).ok_or_else(|| ForkError::Layout {
            account: "the LastRestartSlot sysvar".to_owned(),
            reason: "not the eight bytes of a slot".to_owned(),
        })
    }

    /// An account as the fork has it now.
    #[must_use]
    pub fn account(&self, address: &Address) -> Option<Account> {
        self.svm.get_account(address)
    }

    /// Replaces an account.
    ///
    /// # Errors
    ///
    /// [`ForkError::Load`] if `LiteSVM` refuses it (an executable account that is not a
    /// valid program, or a sysvar with invalid data).
    pub fn set_account(&mut self, address: Address, account: Account) -> Result<(), ForkError> {
        self.svm
            .set_account(address, account)
            .map_err(|error| load_error(&address.to_string(), &error))
    }

    /// Deploys `elf` at `program` beside the snapshot's programs, as mainnet deploys an
    /// upgradeable program: a program account and its program data under the upgradeable
    /// loader, with no upgrade authority. The program is callable from the current slot on.
    ///
    /// This is how a test runs a program that mainnet does not have yet, such as Ballast's own
    /// SBF build, against the venues' mainnet binaries.
    ///
    /// # Errors
    ///
    /// [`ForkError::Load`] if `LiteSVM` refuses the program: an ELF the runtime does not load
    /// under the snapshot's features, such as one built for an SBPF version mainnet has not
    /// enabled.
    pub fn deploy(&mut self, program: Address, elf: &[u8]) -> Result<(), ForkError> {
        self.svm
            .add_program_with_loader(program, elf, UPGRADEABLE_LOADER)
            .map_err(|error| load_error(&program.to_string(), &error))
    }

    /// Moves time forward by `by`: the clock's unix time by whole seconds, its slot at
    /// mainnet's pace of one per 400 ms, and its epoch along with it.
    ///
    /// Oracle prices keep their timestamps, so they age as they would in an outage; to
    /// keep them fresh, restamp them ([`Kamino::restamp`], [`Phoenix::restamp`]).
    ///
    /// # Errors
    ///
    /// [`ForkError::OutOfRange`] if the clock would overflow.
    pub fn warp(&mut self, by: Duration) -> Result<(), ForkError> {
        let out_of_range = || ForkError::OutOfRange(format!("a warp of {by:?}"));
        let slots = by
            .as_millis()
            .checked_div(u128::from(SLOT_MILLIS))
            .and_then(|slots| u64::try_from(slots).ok())
            .ok_or_else(out_of_range)?;
        let seconds = i64::try_from(by.as_secs()).map_err(|_| out_of_range())?;

        let mut clock = self.clock();
        let slot = clock.slot.checked_add(slots).ok_or_else(out_of_range)?;
        let unix_timestamp = clock
            .unix_timestamp
            .checked_add(seconds)
            .ok_or_else(out_of_range)?;
        let schedule: EpochSchedule = self.svm.get_sysvar();
        let epoch = schedule.get_epoch(slot);
        if epoch != clock.epoch {
            // The new epoch started at its first slot, at mainnet's pace.
            let into_epoch = slot.saturating_sub(schedule.get_first_slot_in_epoch(epoch));
            let seconds_into_epoch = into_epoch
                .checked_mul(SLOT_MILLIS)
                .and_then(|millis| millis.checked_div(MILLIS_PER_SECOND))
                .and_then(|seconds| i64::try_from(seconds).ok())
                .ok_or_else(out_of_range)?;
            clock.epoch_start_timestamp = unix_timestamp
                .checked_sub(seconds_into_epoch)
                .ok_or_else(out_of_range)?;
        }

        // `warp_to_slot` also records the skipped slots in `SlotHashes`.
        self.svm.warp_to_slot(slot);
        clock.slot = slot;
        clock.epoch = epoch;
        clock.leader_schedule_epoch = schedule.get_leader_schedule_epoch(slot);
        clock.unix_timestamp = unix_timestamp;
        self.svm.set_sysvar(&clock);
        self.svm.expire_blockhash();
        Ok(())
    }

    /// Sends a transaction of `instructions`, paid and signed by the fork's payer.
    ///
    /// # Errors
    ///
    /// [`ForkError::Transaction`] with the program logs if it fails.
    pub fn send(&mut self, instructions: &[Instruction]) -> Result<Receipt, ForkError> {
        self.send_signed(instructions, &[])
    }

    /// Sends a transaction of `instructions`, paid by the fork's payer and signed by it
    /// and by `signers`.
    ///
    /// # Errors
    ///
    /// [`ForkError::Sign`] if `signers` are not the transaction's signers, and
    /// [`ForkError::Transaction`] with the program logs if it fails.
    pub fn send_signed(
        &mut self,
        instructions: &[Instruction],
        signers: &[&Keypair],
    ) -> Result<Receipt, ForkError> {
        let transaction = self.transaction(instructions, signers)?;
        let keys = transaction.message.account_keys.clone();
        let size = sized(&VersionedMessage::Legacy(transaction.message.clone()))?;
        let result = self.svm.send_transaction(transaction);
        // The next transaction gets a new blockhash, so it is never a duplicate.
        self.svm.expire_blockhash();
        result
            .map(|meta| receipt(meta, &keys, size))
            .map_err(|failed| ForkError::Transaction {
                error: failed.err,
                logs: failed.meta.logs,
            })
    }

    /// Sends a v0 transaction of `instructions` as a client compiles one: paid and signed
    /// by `payer`, signed by `signers` too, each address that one of `tables` holds loaded
    /// from it, unless the transaction calls it as a program or it signs. Like a validator,
    /// the fork refuses a transaction larger than [`MAX_TRANSACTION_SIZE`].
    ///
    /// # Errors
    ///
    /// [`ForkError::Compile`] if the message cannot be compiled, [`ForkError::TooLarge`] if
    /// it takes more bytes than a packet carries, [`ForkError::Sign`] if `signers` are not the
    /// transaction's other signers, and [`ForkError::Transaction`] with the program logs if it
    /// fails.
    pub fn send_versioned(
        &mut self,
        payer: &Keypair,
        instructions: &[Instruction],
        signers: &[&Keypair],
        tables: &[AddressLookupTableAccount],
    ) -> Result<Receipt, ForkError> {
        let message = compiled(
            &payer.pubkey(),
            instructions,
            tables,
            self.svm.latest_blockhash(),
        )?;
        let keys = loaded_keys(&message, tables)?;
        let message = VersionedMessage::V0(message);
        let size = sized(&message)?;
        let mut keypairs: Vec<&Keypair> = vec![payer];
        keypairs.extend_from_slice(signers);
        let transaction = VersionedTransaction::try_new(message, &keypairs)
            .map_err(|error| ForkError::Sign(error.to_string()))?;
        let result = self.svm.send_transaction(transaction);
        self.svm.expire_blockhash();
        result
            .map(|meta| receipt(meta, &keys, size))
            .map_err(|failed| ForkError::Transaction {
                error: failed.err,
                logs: failed.meta.logs,
            })
    }

    /// Writes an address lookup table at `address` holding `addresses`, as its program
    /// leaves a table extended before this slot and then frozen: active, with no authority,
    /// so that no one can extend, deactivate or close it. Transactions load its addresses
    /// from this slot on.
    ///
    /// # Errors
    ///
    /// [`ForkError::OutOfRange`] for more addresses than a table holds, and
    /// [`ForkError::Load`] if `LiteSVM` refuses the account.
    pub fn set_lookup_table(
        &mut self,
        address: Address,
        addresses: &[Address],
    ) -> Result<AddressLookupTableAccount, ForkError> {
        if addresses.len() > LOOKUP_TABLE_MAX_ADDRESSES {
            return Err(ForkError::OutOfRange(format!(
                "{} addresses: a lookup table holds at most {LOOKUP_TABLE_MAX_ADDRESSES}",
                addresses.len()
            )));
        }
        let table = AddressLookupTable {
            meta: LookupTableMeta {
                deactivation_slot: u64::MAX,
                last_extended_slot: 0,
                last_extended_slot_start_index: 0,
                authority: None,
                _padding: 0,
            },
            addresses: Cow::Borrowed(addresses),
        };
        let data = table
            .serialize_for_tests()
            .map_err(|error| load_error("a lookup table", &error))?;
        let account = Account {
            lamports: self.svm.minimum_balance_for_rent_exemption(data.len()),
            data,
            owner: solana_address_lookup_table_interface::program::ID,
            executable: false,
            rent_epoch: 0,
        };
        self.set_account(address, account)?;
        Ok(AddressLookupTableAccount {
            key: address,
            addresses: addresses.to_vec(),
        })
    }

    /// Runs a transaction of `instructions` without keeping its effects: for views
    /// such as Phoenix's margin.
    ///
    /// # Errors
    ///
    /// [`ForkError::Transaction`] with the program logs if it fails.
    pub fn simulate(&self, instructions: &[Instruction]) -> Result<Receipt, ForkError> {
        self.simulate_accounts(instructions)
            .map(|(receipt, _)| receipt)
    }

    /// Runs a transaction of `instructions` without keeping its effects, and returns the
    /// accounts it named as it left them.
    pub(crate) fn simulate_accounts(
        &self,
        instructions: &[Instruction],
    ) -> Result<(Receipt, Vec<(Address, Account)>), ForkError> {
        let transaction = self.transaction(instructions, &[])?;
        let keys = transaction.message.account_keys.clone();
        let size = sized(&VersionedMessage::Legacy(transaction.message.clone()))?;
        self.svm
            .simulate_transaction(transaction)
            .map(|simulated| {
                let accounts = simulated
                    .post_accounts
                    .into_iter()
                    .map(|(address, account)| (address, Account::from(account)))
                    .collect();
                (receipt(simulated.meta, &keys, size), accounts)
            })
            .map_err(|failed| ForkError::Transaction {
                error: failed.err,
                logs: failed.meta.logs,
            })
    }

    /// Kamino Lend on this fork.
    pub fn kamino(&mut self) -> Kamino<'_> {
        Kamino::new(self)
    }

    /// Phoenix perpetuals on this fork.
    pub fn phoenix(&mut self) -> Phoenix<'_> {
        Phoenix::new(self)
    }

    /// `LiteSVM` itself, for what this crate does not wrap.
    #[must_use]
    pub fn svm(&self) -> &LiteSVM {
        &self.svm
    }

    /// `LiteSVM` itself, for what this crate does not wrap.
    pub fn svm_mut(&mut self) -> &mut LiteSVM {
        &mut self.svm
    }

    fn transaction(
        &self,
        instructions: &[Instruction],
        signers: &[&Keypair],
    ) -> Result<Transaction, ForkError> {
        let mut transaction = Transaction::new_with_payer(instructions, Some(&self.payer()));
        let mut keys: Vec<&Keypair> = vec![&self.payer];
        keys.extend_from_slice(signers);
        transaction
            .try_sign(&keys, self.svm.latest_blockhash())
            .map_err(|error| ForkError::Sign(error.to_string()))?;
        Ok(transaction)
    }
}

/// The bytes a v0 transaction of `instructions`, paid by `payer`, takes signed on the wire,
/// each address that one of `tables` holds loaded from it as [`Fork::send_versioned`] does:
/// for sizing a transaction without sending it.
///
/// # Errors
///
/// [`ForkError::Compile`] if the message cannot be compiled.
pub fn transaction_size(
    payer: &Address,
    instructions: &[Instruction],
    tables: &[AddressLookupTableAccount],
) -> Result<usize, ForkError> {
    let message = compiled(payer, instructions, tables, Hash::default())?;
    Ok(signed_size(&VersionedMessage::V0(message)))
}

/// `instructions` compiled into a v0 message paid by `payer`, loading from `tables`.
fn compiled(
    payer: &Address,
    instructions: &[Instruction],
    tables: &[AddressLookupTableAccount],
    blockhash: Hash,
) -> Result<v0::Message, ForkError> {
    v0::Message::try_compile(payer, instructions, tables, blockhash)
        .map_err(|error| ForkError::Compile(error.to_string()))
}

/// The bytes `message` takes signed: a compact-u16 count of its signatures, the signatures,
/// then the message.
fn signed_size(message: &VersionedMessage) -> usize {
    let signatures = usize::from(message.header().num_required_signatures);
    let count = if signatures > ONE_BYTE_COUNT { 2 } else { 1 };
    signatures
        .saturating_mul(SIGNATURE_LEN)
        .saturating_add(count)
        .saturating_add(message.serialize().len())
}

/// [`signed_size`] of `message`, refused above what a packet carries.
fn sized(message: &VersionedMessage) -> Result<usize, ForkError> {
    let size = signed_size(message);
    if size > MAX_TRANSACTION_SIZE {
        return Err(ForkError::TooLarge {
            size,
            limit: MAX_TRANSACTION_SIZE,
        });
    }
    Ok(size)
}

/// Every account `message` names, in the order the runtime indexes them: its own keys, then
/// the writable addresses it loads from each table, then the read-only ones.
fn loaded_keys(
    message: &v0::Message,
    tables: &[AddressLookupTableAccount],
) -> Result<Vec<Address>, ForkError> {
    let table = |key: &Address| {
        tables
            .iter()
            .find(|table| table.key == *key)
            .ok_or_else(|| ForkError::Compile(format!("no lookup table {key}")))
    };
    let mut keys = message.account_keys.clone();
    for writable in [true, false] {
        for lookup in &message.address_table_lookups {
            let addresses = &table(&lookup.account_key)?.addresses;
            let indexes = if writable {
                &lookup.writable_indexes
            } else {
                &lookup.readonly_indexes
            };
            for index in indexes {
                let address = addresses.get(usize::from(*index)).ok_or_else(|| {
                    ForkError::Compile(format!(
                        "no address {index} in table {}",
                        lookup.account_key
                    ))
                })?;
                keys.push(*address);
            }
        }
    }
    Ok(keys)
}

/// What a transaction of a message with `keys`, `size` bytes signed, did. The runtime
/// records its inner instructions by the message's account indices; the receipt names the
/// accounts.
fn receipt(meta: TransactionMetadata, keys: &[Address], size: usize) -> Receipt {
    let return_data = (!meta.return_data.data.is_empty())
        .then_some((meta.return_data.program_id, meta.return_data.data));
    // `keys` holds every account the message names, its own and those it loads, so every
    // index the runtime recorded is one of them; the default address would show a runtime
    // that broke that.
    let key = |index: u8| keys.get(usize::from(index)).copied().unwrap_or_default();
    let inner_instructions = meta
        .inner_instructions
        .into_iter()
        .map(|called| {
            called
                .into_iter()
                .map(|inner| InnerInstruction {
                    program: key(inner.instruction.program_id_index),
                    accounts: inner
                        .instruction
                        .accounts
                        .iter()
                        .copied()
                        .map(key)
                        .collect(),
                    data: inner.instruction.data,
                    stack_height: inner.stack_height,
                })
                .collect()
        })
        .collect();
    Receipt {
        compute_units: meta.compute_units_consumed,
        logs: meta.logs,
        return_data,
        inner_instructions,
        size,
        fee: meta.fee,
        loaded_bytes: meta.loaded_accounts_data_size,
    }
}

fn load_error(name: &str, error: &impl std::fmt::Display) -> ForkError {
    ForkError::Load {
        name: name.to_owned(),
        reason: error.to_string(),
    }
}
