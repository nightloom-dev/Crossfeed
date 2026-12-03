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

use std::{collections::BTreeMap, sync::Arc, time::Duration};

use agave_feature_set::FeatureSet;
use litesvm::{LiteSVM, types::TransactionMetadata};
use sha2::{Digest, Sha256};
use solana_epoch_schedule::EpochSchedule;
use solana_transaction::Transaction;

mod error;
pub mod kamino;
pub mod phoenix;
mod scale;
mod snapshot;
mod token;

pub use error::ForkError;
pub use kamino::{
    Kamino, KaminoObligation, KaminoReserve, Liquidation, ObligationHealth, PriceChecks,
    ReservePrice, ScopePrice,
};
pub use phoenix::{MarkPrice, Phoenix, PhoenixMarket, PhoenixTrader, Withdrawal, WithdrawalLimits};
pub use scale::Scale;
pub use snapshot::{Provenance, SNAPSHOT_DIR_VAR, Snapshot};
// The types of this crate's interface, so that callers use the same versions.
pub use solana_account::Account;
pub use solana_address::Address;
pub use solana_clock::Clock;
pub use solana_instruction::{AccountMeta, Instruction};
pub use solana_keypair::Keypair;
pub use solana_signer::Signer;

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
        let result = self.svm.send_transaction(transaction);
        // The next transaction gets a new blockhash, so it is never a duplicate.
        self.svm.expire_blockhash();
        result
            .map(receipt)
            .map_err(|failed| ForkError::Transaction {
                error: failed.err,
                logs: failed.meta.logs,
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
        self.svm
            .simulate_transaction(transaction)
            .map(|simulated| {
                let accounts = simulated
                    .post_accounts
                    .into_iter()
                    .map(|(address, account)| (address, Account::from(account)))
                    .collect();
                (receipt(simulated.meta), accounts)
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

fn receipt(meta: TransactionMetadata) -> Receipt {
    let return_data = (!meta.return_data.data.is_empty())
        .then_some((meta.return_data.program_id, meta.return_data.data));
    Receipt {
        compute_units: meta.compute_units_consumed,
        logs: meta.logs,
        return_data,
    }
}

fn load_error(name: &str, error: &impl std::fmt::Display) -> ForkError {
    ForkError::Load {
        name: name.to_owned(),
        reason: error.to_string(),
    }
}
