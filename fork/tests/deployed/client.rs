//! Ballast's instructions as a client builds them, from the program's own account lists.
//!
//! Each instruction lists its accounts as `AccountSpec`s (`Tag::accounts`): a name, whether it
//! signs, whether it is writable, and the one address it may have, if there is one. A client
//! fills the list by name. [`instruction`] does that here: a spec with an address takes it,
//! every other account comes from the [`Places`] a test names. An account the test does not
//! name is a bug in the test, and panics with the instruction and the account.

use std::collections::BTreeMap;

use ballast_fork::{AccountMeta, Address, ForkError, Instruction, Receipt};
use ballast_program::events::{self, Event, Header};
use ballast_program::instruction::Tag;
use ballast_program::instructions::owner::AmountArgs;
use pinocchio::program_error::ProgramError;
use solana_instruction::error::InstructionError;
use solana_transaction_error::TransactionError;

/// One token of JLP or USDC in its smallest unit: both have 6 decimals. A USDC is a dollar,
/// and a dollar is a million of Phoenix's quote lots.
pub(crate) const TOKEN: u64 = 1_000_000;

/// The line the runtime logs where it stops keeping a transaction's logs.
pub(crate) const TRUNCATED: &str = "Log truncated";
/// What each of the compute budget's instructions uses: the runtime charges a builtin program's
/// instruction its default units.
const COMPUTE_BUDGET_UNITS: u64 = 150;

/// The program's address.
pub(crate) fn program() -> Address {
    Address::new_from_array(ballast_program::ID)
}

/// The addresses a test gives the accounts of its instructions, by the names the program's
/// specs give them. One set serves every instruction: each takes the names it lists.
#[derive(Clone, Debug, Default)]
pub(crate) struct Places(BTreeMap<&'static str, Address>);

impl Places {
    /// No places named yet.
    pub(crate) fn new() -> Self {
        Self::default()
    }

    /// These places, with `name` at `address`.
    #[must_use]
    pub(crate) fn with(mut self, name: &'static str, address: Address) -> Self {
        self.set(name, address);
        self
    }

    /// Names `address` as `name`, in place of what was there.
    pub(crate) fn set(&mut self, name: &'static str, address: Address) {
        self.0.insert(name, address);
    }

    /// Every place of `other`, in place of what was there.
    pub(crate) fn extend(&mut self, other: &Self) {
        self.0
            .extend(other.0.iter().map(|(name, address)| (*name, *address)));
    }

    /// The address named `name`, if there is one.
    pub(crate) fn get(&self, name: &str) -> Option<Address> {
        self.0.get(name).copied()
    }
}

/// The instruction `tag` with `args`, its accounts filled from `places`.
///
/// A place a test names wins over the spec's own address, so that a test can pass a wrong
/// one on purpose; the program refuses it, or the venue does.
pub(crate) fn instruction(tag: Tag, places: &Places, args: &[u8]) -> Instruction {
    let accounts = tag
        .accounts()
        .iter()
        .map(|spec| {
            let pubkey = places
                .get(spec.name)
                .or_else(|| spec.address.map(Address::new_from_array))
                .unwrap_or_else(|| panic!("{}: no address for `{}`", tag.name(), spec.name));
            AccountMeta {
                pubkey,
                is_signer: spec.signer,
                is_writable: spec.writable,
            }
        })
        .collect();
    let mut data = Vec::with_capacity(1 + args.len());
    data.push(tag as u8);
    data.extend_from_slice(args);
    Instruction {
        program_id: program(),
        accounts,
        data,
    }
}

/// The arguments of an owner instruction that moves `amount`: all of it for `u64::MAX`, where
/// the instruction takes that.
pub(crate) fn amount(amount: u64) -> Vec<u8> {
    let args = AmountArgs {
        amount: amount.into(),
    };
    bytemuck::bytes_of(&args).to_vec()
}

/// The code `error` fails an instruction with: Ballast's own, or a venue error's.
pub(crate) fn code(error: impl Into<ProgramError>) -> u32 {
    match error.into() {
        ProgramError::Custom(code) => code,
        other => panic!("{other:?} has no code of its own"),
    }
}

/// The code a transaction failed with, and its logs: the program's error, or a venue's that
/// failed a CPI, which the program passes on.
pub(crate) fn refused(result: Result<Receipt, ForkError>) -> (u32, Vec<String>) {
    match result {
        Err(ForkError::Transaction {
            error: TransactionError::InstructionError(_, InstructionError::Custom(code)),
            logs,
        }) => (code, logs),
        other => panic!("expected the transaction to fail with a code, got {other:?}"),
    }
}

/// Checks that a venue refused the transaction with `refusal`: its code the transaction's
/// error, which the program passes on, and its name, or what it says, in the logs.
pub(crate) fn refused_with(sent: Result<Receipt, ForkError>, refusal: (u32, &str)) {
    let (error, logs) = refused(sent);
    let (expected, name) = refusal;
    assert_eq!(error, expected, "{name}: {logs:#?}");
    assert!(
        logs.iter().any(|log| log.contains(name)),
        "{name}: {logs:#?}"
    );
}

/// The events the program emitted in a transaction, in order: the data of each of its calls
/// to itself that begins with [`events::TAG`], without the tag (ADR 0005). Each call passes the
/// event authority alone, which only the program can sign for.
pub(crate) fn events(receipt: &Receipt) -> Vec<Vec<u8>> {
    let authority = Address::new_from_array(events::AUTHORITY);
    receipt
        .inner_instructions
        .iter()
        .flatten()
        .filter(|inner| inner.program == program())
        .filter_map(|inner| {
            let event = inner.data.strip_prefix(&events::TAG)?;
            assert_eq!(
                inner.accounts,
                [authority],
                "an event passes the event authority alone"
            );
            Some(event.to_vec())
        })
        .collect()
}

/// The one event of type `E` a transaction emitted, checked against the account it is about:
/// its discriminator and version, the account, and its place in the account's events.
pub(crate) fn event<E: Event>(receipt: &Receipt, account: Address, seq: u64) -> E {
    let emitted = events(receipt);
    let [event] = emitted.as_slice() else {
        panic!("expected one event, got {}: {emitted:?}", emitted.len());
    };
    decode(event, account, seq)
}

/// `event` as an event of type `E`, checked against the account it is about: its
/// discriminator and version, the account, and its place in the account's events.
pub(crate) fn decode<E: Event>(event: &[u8], account: Address, seq: u64) -> E {
    assert_eq!(event.len(), size_of::<E>(), "not a {}", E::NAME);
    let event: E = bytemuck::pod_read_unaligned(event);
    let header: Header =
        bytemuck::pod_read_unaligned(&bytemuck::bytes_of(&event)[..size_of::<Header>()]);
    assert_eq!(header.discriminator, E::DISCRIMINATOR, "not a {}", E::NAME);
    assert_eq!(header.version, E::VERSION);
    assert_eq!(Address::new_from_array(header.account), account);
    assert_eq!(header.seq.get(), seq, "the account's events have no gaps");
    event
}

/// The compute units the program used, its CPIs included, in a transaction that calls it once
/// at the top level: without the transaction's other instructions, such as its compute limit.
///
/// The runtime logs what each call consumed as the call returns. A self-CPI that emits an
/// event returns inside the call, so the call's own line is the program's last.
///
/// The runtime keeps the first 10,000 bytes of a transaction's logs, as a validator does, and
/// logs [`TRUNCATED`] where it stops; a call that matches many orders through Phoenix's book
/// can log more (`reduce_trading` on a crossed book). Then the program's own line may be
/// lost, and a line that survives may be a self-CPI's. Of a transaction of the compute
/// budget's two instructions and the program's, the program used the transaction's units less
/// theirs.
pub(crate) fn units(receipt: &Receipt) -> u64 {
    if receipt.logs.iter().any(|log| log == TRUNCATED) {
        assert_eq!(
            receipt.inner_instructions.len(),
            3,
            "the runtime truncated the logs of a transaction of more instructions than the \
             compute budget's and the program's: {:#?}",
            receipt.logs
        );
        return receipt.compute_units - 2 * COMPUTE_BUDGET_UNITS;
    }
    let consumed = format!("Program {} consumed ", program());
    receipt
        .logs
        .iter()
        .rev()
        .find_map(|log| log.strip_prefix(&consumed))
        .and_then(|rest| rest.split_once(" of "))
        .and_then(|(units, _)| units.parse().ok())
        .unwrap_or_else(|| panic!("the program logged no compute units: {:#?}", receipt.logs))
}
