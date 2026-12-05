//! What each instruction costs as its sender sends it (plan 2.6), on the program's SBF build
//! beside the venues' mainnet binaries: the compute units it uses, and the bytes of its
//! transaction of the 1,232 a packet carries.
//!
//! The other tests of this binary are the scenarios. The account's helpers (`account.rs`)
//! send each transaction as its sender's client builds it: an owner's is v0 with no lookup
//! table, a keeper's is v0 with the keepers' table, and both carry a compute-unit limit and
//! price. The fork refuses a transaction larger than a packet carries, so every scenario checks
//! the size of what it sends. While [`measure`] runs, the helpers [`record`] what each
//! transaction cost.
//!
//! [`every_instruction_runs_within_its_budget`] runs every scenario and holds each instruction
//! to its ceiling. With `BALLAST_UPDATE_REFERENCE` set, it rewrites `docs/reference/compute.md`
//! (`make compute-reference`).

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::path::PathBuf;

use ballast_fork::{MAX_TRANSACTION_SIZE, Provenance, Receipt};
use ballast_program::events::TAG;
use ballast_program::instruction::Tag;

use crate::client::{self, TRUNCATED, program};
use crate::{autopilot, deployed, lifecycle, trading};

/// Rewrites the reference when set.
const UPDATE_VAR: &str = "BALLAST_UPDATE_REFERENCE";
/// The reference, from the repository's root.
const REFERENCE: &str = "docs/reference/compute.md";
/// A kibibyte, for the account data a transaction loads.
const KIB: u32 = 1_024;
/// The bytes of a transaction's logs a validator keeps.
const LOG_LIMIT: usize = 10_000;
/// What a CPI costs on entry, and the bytes of its data per compute unit after (ADR 0005,
/// "Cost").
const CPI_ENTRY: u64 = 946;
const CPI_BYTES_PER_UNIT: u64 = 250;

/// Every scenario of this binary that sends Ballast's instructions, in the order an account
/// lives: the owner's, then the autopilot's.
const SCENARIOS: [fn(); 12] = [
    lifecycle::the_owner_creates_the_account_and_opens_both_venues,
    lifecycle::collateral_and_debt_move_through_kamino,
    lifecycle::the_owner_takes_tokens_rent_and_lamports_out,
    lifecycle::safer_settings_apply_at_once_and_riskier_ones_after_the_delay,
    trading::margin_and_orders_move_through_phoenix,
    trading::a_queued_withdrawal_is_paid_by_the_crank_and_claimed,
    trading::a_withdrawal_inside_phoenixs_deposit_cooldown_succeeds_after_it,
    autopilot::a_rally_tops_up_the_hedge_with_a_borrow,
    autopilot::a_rally_at_the_borrow_cap_reduces_the_hedge,
    autopilot::a_crash_repays_kamino_from_the_hedges_profit,
    autopilot::excess_margin_repays_kamino,
    autopilot::a_queued_return_is_finished_once_phoenix_pays,
];

/// The most compute units `tag` may use in the scenarios: about a third above the most it
/// used on the snapshot the reference names, rounded up to ten thousand. Mainnet moves
/// Phoenix's book and the venues' programs, so a ceiling crossed on a fresh snapshot, as the
/// nightly fork run takes, is a cost to look at before it nears a transaction's 1,400,000.
///
/// What `create_account` and `open_kamino` use varies with the owner: each derives addresses
/// from the owner's, and a derivation tries bumps from 255 down, about 1,500 compute units a
/// try.
#[allow(
    clippy::match_same_arms,
    reason = "each instruction has a ceiling of its own; two are equal only by rounding"
)]
pub(crate) const fn ceiling(tag: Tag) -> u64 {
    match tag {
        Tag::CreateAccount => 30_000,
        Tag::OpenKamino => 200_000,
        Tag::OpenPhoenix => 20_000,
        Tag::UpdateSettings => 10_000,
        Tag::ApplySettings => 10_000,
        Tag::DepositCollateral => 190_000,
        Tag::WithdrawCollateral => 210_000,
        Tag::Borrow => 230_000,
        Tag::Repay => 160_000,
        Tag::DepositMargin => 50_000,
        Tag::WithdrawMargin => 170_000,
        Tag::ClaimMargin => 30_000,
        Tag::PlaceOrder => 370_000,
        Tag::ReducePosition => 210_000,
        Tag::CancelOrders => 130_000,
        Tag::WithdrawTokens => 10_000,
        Tag::CloseTokenAccount => 10_000,
        Tag::WithdrawLamports => 10_000,
        Tag::TopUpTrading => 490_000,
        Tag::RepayLending => 510_000,
        Tag::ReturnExcess => 500_000,
        Tag::ReduceTrading => 1_010_000,
        Tag::FinishWithdrawal => 200_000,
    }
}

/// Who sends a transaction, and so how its client builds it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Sender {
    /// The owner's wallet: v0, the owner pays and signs, with no lookup table.
    Owner,
    /// A keeper, or anyone: v0, the keeper pays and signs, with the keepers' lookup table
    /// (ADR 0012).
    Keeper,
}

/// What a transaction cost.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Measured {
    /// Who sent it.
    sender: Sender,
    /// The compute units Ballast's instruction used, the venues' programs it called among
    /// them, as its program logs them.
    units: u64,
    /// The compute units the whole transaction used, the compute budget's instructions and
    /// the others beside Ballast's among them.
    total: u64,
    /// The bytes of the signed transaction.
    size: usize,
    /// A keeper's transaction: its bytes without the lookup table.
    bare: Option<usize>,
    /// The bytes of account data it loaded.
    loaded: u32,
    /// The program's events: how many it emitted, and what their calls cost ([`events`]);
    /// `None` where the runtime truncated the logs.
    events: Option<(usize, u64)>,
    /// The bytes of the transaction's logs, of the [`LOG_LIMIT`] a validator keeps.
    log_bytes: usize,
}

impl Measured {
    /// What the transaction of `receipt` cost, Ballast's instruction in it using `units`.
    pub(crate) fn of(sender: Sender, receipt: &Receipt, units: u64, bare: Option<usize>) -> Self {
        Self {
            sender,
            units,
            total: receipt.compute_units,
            size: receipt.size,
            bare,
            loaded: receipt.loaded_bytes,
            events: events(receipt),
            log_bytes: receipt.logs.iter().map(String::len).sum(),
        }
    }

    /// The most of each: a scenario may send an instruction more than once.
    fn most(self, other: Self) -> Self {
        Self {
            sender: self.sender,
            units: self.units.max(other.units),
            total: self.total.max(other.total),
            size: self.size.max(other.size),
            bare: self.bare.max(other.bare),
            loaded: self.loaded.max(other.loaded),
            events: self.events.max(other.events),
            log_bytes: self.log_bytes.max(other.log_bytes),
        }
    }
}

/// The program's events in `receipt`: how many, and what their calls cost together, each
/// [`CPI_ENTRY`] on entry, one compute unit per [`CPI_BYTES_PER_UNIT`] bytes of its data, and
/// its handler as the runtime logged it (ADR 0005, "Cost"). What the caller spends encoding an
/// event is not in it. `None` if the runtime truncated the logs, which may then lack a
/// handler's line.
fn events(receipt: &Receipt) -> Option<(usize, u64)> {
    if receipt.logs.iter().any(|log| log == TRUNCATED) {
        return None;
    }
    let emitted = client::events(receipt);
    let invoked = format!("Program {} invoke [2]", program());
    let consumed = format!("Program {} consumed ", program());
    let handlers: Vec<u64> = receipt
        .logs
        .windows(2)
        .filter(|pair| pair[0] == invoked)
        .map(|pair| {
            let rest = pair[1].strip_prefix(&consumed).unwrap();
            rest.split_once(' ').unwrap().0.parse().unwrap()
        })
        .collect();
    assert_eq!(handlers.len(), emitted.len(), "{:#?}", receipt.logs);
    let cost = emitted
        .iter()
        .zip(handlers)
        .map(|(event, handler)| {
            let data = (TAG.len() + event.len()) as u64;
            CPI_ENTRY + data / CPI_BYTES_PER_UNIT + handler
        })
        .sum();
    Some((emitted.len(), cost))
}

thread_local! {
    /// What the transactions sent on this thread cost, by instruction, while [`measure`] runs.
    static MEASURED: RefCell<Option<BTreeMap<&'static str, Measured>>> =
        const { RefCell::new(None) };
}

/// Records what a transaction that sent `instruction` cost, if [`measure`] runs on this
/// thread.
pub(crate) fn record(instruction: &'static str, cost: Measured) {
    MEASURED.with(|measured| {
        if let Some(measured) = measured.borrow_mut().as_mut() {
            measured
                .entry(instruction)
                .and_modify(|kept| *kept = kept.most(cost))
                .or_insert(cost);
        }
    });
}

/// What the transactions `run` sends cost, the most of each instruction's, by its name.
fn measure(run: impl FnOnce()) -> BTreeMap<&'static str, Measured> {
    MEASURED.with(|measured| *measured.borrow_mut() = Some(BTreeMap::new()));
    run();
    MEASURED
        .with(|measured| measured.borrow_mut().take())
        .unwrap_or_default()
}

/// Threat: T-76, T-77.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn every_instruction_runs_within_its_budget() {
    let measured = measure(|| SCENARIOS.iter().for_each(|scenario| scenario()));
    for &tag in Tag::ALL {
        let cost = measured
            .get(tag.name())
            .unwrap_or_else(|| panic!("no scenario sends {}", tag.name()));
        let expected = if tag.is_permissionless() {
            Sender::Keeper
        } else {
            Sender::Owner
        };
        assert_eq!(cost.sender, expected, "{}", tag.name());
        assert!(
            cost.units <= ceiling(tag),
            "{}: {} compute units, above its ceiling of {}",
            tag.name(),
            cost.units,
            ceiling(tag)
        );
        assert!(
            cost.size <= MAX_TRANSACTION_SIZE,
            "{}: {cost:?}",
            tag.name()
        );
    }
    assert_eq!(measured.len(), Tag::ALL.len(), "{:?}", measured.keys());

    let text = reference(&measured, deployed().provenance());
    if std::env::var_os(UPDATE_VAR).is_some() {
        std::fs::write(reference_path(), text).unwrap();
    } else {
        println!("{text}");
    }
}

/// The committed reference has a row for each instruction, in the order of [`Tag::ALL`]. Its
/// numbers move with the snapshot, so only `make compute-reference` rewrites them.
#[test]
fn the_reference_names_every_instruction() {
    let text = std::fs::read_to_string(reference_path()).unwrap();
    let rows: Vec<&str> = text
        .lines()
        .filter_map(|line| line.strip_prefix("| `"))
        .filter_map(|row| row.split_once('`'))
        .map(|(name, _)| name)
        .collect();
    let names: Vec<&str> = Tag::ALL.iter().map(|tag| tag.name()).collect();
    assert_eq!(rows, names, "run `make compute-reference`");
}

/// Where the reference is.
fn reference_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join(REFERENCE)
}

/// The reference: what each instruction cost in the scenarios on `snapshot`.
fn reference(measured: &BTreeMap<&str, Measured>, snapshot: &Provenance) -> String {
    let mut text = String::new();
    let line = &mut text;
    writeln!(
        line,
        "# Compute and transaction size\n\n\
         _Generated on the mainnet fork by `fork/tests/deployed/budget.rs`. Do not edit: run \
         `make compute-reference`._\n\n\
         What each instruction costs as its sender sends it, measured on the program's SBF \
         build beside the venues' mainnet binaries, on the mainnet snapshot of slot {} \
         (fetched {}). The fork tests' scenarios send every instruction; this is the most each \
         cost in them.\n\n\
         - **Sent by.** The owner: a v0 transaction the owner's wallet pays and signs, with a \
         compute-unit limit and price and no lookup table, as the SDK's `compile` builds it. A \
         keeper: the same, paid and signed by the keeper, with the keepers' lookup table \
         (ADR 0012). `apply_settings` takes no signer, and a keeper sends it the same way.\n\
         - **Compute units.** Of the instruction: what its program logged, the venues' \
         programs it called among them. Of the transaction: what the whole transaction used, \
         the compute budget's instructions too. A transaction may use 1,400,000. The fork tests \
         hold each instruction to a ceiling about a third above these \
         (`fork/tests/deployed/budget.rs`).\n\
         - **Bytes.** Of the signed transaction, of the {} a packet carries; a larger one is \
         not sent. For a keeper's transaction, also without the table.\n\
         - **Account data.** What the transaction loaded, in KiB, as the runtime counts it \
         against a transaction's limit of 64 MiB.\n\
         - **Events.** How many the instruction emitted, and their calls' compute units, which \
         the instruction's include: each call's {} on entry, one per {} bytes of its data, and \
         its handler as the runtime logged it (ADR 0005). What the program spends encoding an \
         event is not in it.\n\
         - **Logs.** The bytes of the transaction's logs, of the {} a validator keeps. Events \
         are calls, not logs, and survive a cut.\n\
         - `finish_withdrawal` is measured in the keeper's largest transaction: it creates the \
         account's two token accounts again, after the owner closed them, then runs Phoenix's \
         crank, which pays the request, then the finish.\n\n\
         | Instruction | Sent by | Compute units | Of the transaction | Bytes | Without the \
         table | Account data, KiB | Events, compute units | Logs, bytes |\n\
         |---|---|--:|--:|--:|--:|--:|--:|--:|",
        grouped(snapshot.slot),
        snapshot.fetched_at,
        grouped(MAX_TRANSACTION_SIZE as u64),
        grouped(CPI_ENTRY),
        CPI_BYTES_PER_UNIT,
        grouped(LOG_LIMIT as u64),
    )
    .unwrap();
    for &tag in Tag::ALL {
        let cost = &measured[tag.name()];
        let sender = match cost.sender {
            Sender::Owner => "owner",
            Sender::Keeper => "keeper",
        };
        let bare = cost.bare.map_or_else(
            || "—".to_owned(),
            |bytes| {
                if bytes > MAX_TRANSACTION_SIZE {
                    format!("{} (too large)", grouped(bytes as u64))
                } else {
                    grouped(bytes as u64)
                }
            },
        );
        let events = match cost.events {
            None => "— (logs cut)".to_owned(),
            Some((0, _)) => "—".to_owned(),
            Some((count, units)) => format!("{count}: {}", grouped(units)),
        };
        writeln!(
            line,
            "| `{}` | {sender} | {} | {} | {} | {bare} | {} | {events} | {} |",
            tag.name(),
            grouped(cost.units),
            grouped(cost.total),
            grouped(cost.size as u64),
            grouped(u64::from(cost.loaded.div_ceil(KIB))),
            grouped(cost.log_bytes as u64),
        )
        .unwrap();
    }
    text
}

/// `number` with its thousands set apart by commas.
fn grouped(number: u64) -> String {
    let digits = number.to_string();
    let mut text = String::new();
    for (at, digit) in digits.chars().enumerate() {
        if at > 0 && (digits.len() - at).is_multiple_of(3) {
            text.push(',');
        }
        text.push(digit);
    }
    text
}
