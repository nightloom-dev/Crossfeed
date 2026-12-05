//! The fork as a JSON-RPC node (ADR 0018): the methods Ballast's clients call, answered in
//! the shapes mainnet's nodes answer them, so that the SDK, the keeper and close-all run
//! against the program on the fork as they would against mainnet.
//!
//! One [`Node`] holds one [`Fork`] and answers one request at a time. Every answer is
//! `finalized`: the fork has no forks. A transaction that lands moves the clock one slot,
//! as a validator would, and restamps both venues' prices so that they stay fresh however
//! many land. A transaction may use any blockhash handed out in the last 150 slots.
//!
//! Besides mainnet's methods, the node has the fork's own, under `fork_`: move time, scale a
//! price, set a token balance, give lamports, onboard a Phoenix trader. They exist only here.
//!
//! The node runs mainnet's address lookup table program, which the snapshot does not carry,
//! and its `SlotHashes` holds the slots before the snapshot's: clients make their own tables
//! with it (`keeper table`), from a recent slot.

mod accounts;
mod cheats;
mod http;
mod transactions;

use std::collections::{HashMap, VecDeque};
use std::time::Duration;

use litesvm::LiteSVM;
use serde_json::{Map, Value, json};
use solana_clock::Clock;
use solana_message::Hash;
use solana_signature::Signature;

pub use http::serve;
use transactions::Landed;

use crate::{Address, Fork, ForkError, UPGRADEABLE_LOADER};

/// How many slots a blockhash stays valid for after it was handed out, as on mainnet.
const BLOCKHASH_LIFETIME: u64 = 150;
/// The version of the node API the answers claim: the context of each answer carries it.
const API_VERSION: &str = "3.0.0";
/// Mainnet's genesis hash: clients that ask which cluster they talk to are told mainnet's,
/// since the fork runs mainnet's programs and accounts.
const MAINNET_GENESIS: &str = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
/// A slot on the fork, as `warp` counts it.
const SLOT: Duration = Duration::from_millis(400);
/// The address lookup table program: a Core BPF program on mainnet since SIMD-0128.
const LOOKUP_TABLE_PROGRAM: Address = solana_address_lookup_table_interface::program::ID;
/// What an upgradeable program's data holds before its ELF: the state's tag, the slot it was
/// deployed in, and an optional upgrade authority.
const PROGRAM_DATA_HEADER: usize = 4 + 8 + 1 + 32;
/// How many slots `SlotHashes` holds: those before the slot being processed.
const SLOT_HASHES: u64 = 512;

/// JSON-RPC's error codes, and the node's own that clients read.
mod code {
    pub(super) const PARSE: i64 = -32700;
    pub(super) const INVALID_REQUEST: i64 = -32600;
    pub(super) const METHOD_NOT_FOUND: i64 = -32601;
    pub(super) const INVALID_PARAMS: i64 = -32602;
    pub(super) const INTERNAL: i64 = -32603;
    /// A transaction's preflight simulation failed.
    pub(super) const PREFLIGHT_FAILED: i64 = -32002;
    /// A transaction's version is above what the request supports.
    pub(super) const UNSUPPORTED_VERSION: i64 = -32015;
}

/// An error answer.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct RpcError {
    code: i64,
    message: String,
    data: Option<Value>,
}

impl RpcError {
    fn new(code: i64, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            data: None,
        }
    }

    fn invalid_params(message: impl Into<String>) -> Self {
        Self::new(code::INVALID_PARAMS, message)
    }

    fn to_json(&self) -> Value {
        let mut error = json!({ "code": self.code, "message": self.message });
        if let (Some(data), Some(object)) = (&self.data, error.as_object_mut()) {
            object.insert("data".to_owned(), data.clone());
        }
        error
    }
}

impl From<ForkError> for RpcError {
    fn from(error: ForkError) -> Self {
        Self::new(code::INTERNAL, error.to_string())
    }
}

/// The fork, serving JSON-RPC.
pub struct Node {
    fork: Fork,
    /// The blockhashes handed out, oldest first, each with the slot it became the latest.
    recent: VecDeque<(Hash, u64)>,
    /// Every transaction that landed, in order.
    history: Vec<Landed>,
    /// Where each landed transaction is in `history`.
    by_signature: HashMap<Signature, usize>,
}

impl Node {
    /// A node over `fork`. It checks signatures as `fork` does, and blockhashes itself:
    /// against every one handed out in the last 150 slots, where `LiteSVM` takes only the
    /// latest. It runs the address lookup table program, as mainnet does, if `fork` lacks it,
    /// and its `SlotHashes` holds the 512 slots before the fork's.
    ///
    /// # Errors
    ///
    /// [`ForkError::Load`] if the lookup table program does not load.
    pub fn new(mut fork: Fork) -> Result<Self, ForkError> {
        if fork.account(&LOOKUP_TABLE_PROGRAM).is_none() {
            fork.deploy(LOOKUP_TABLE_PROGRAM, &lookup_table_program()?)?;
        }
        fill_slot_hashes(&mut fork);
        let svm = std::mem::take(fork.svm_mut()).with_blockhash_check(false);
        *fork.svm_mut() = svm;
        let mut node = Self {
            fork,
            recent: VecDeque::new(),
            history: Vec::new(),
            by_signature: HashMap::new(),
        };
        node.note_blockhash();
        Ok(node)
    }

    /// The fork, as it is now.
    #[must_use]
    pub fn fork(&self) -> &Fork {
        &self.fork
    }

    /// Answers a request body: one JSON-RPC request, or a batch of them.
    #[must_use]
    pub fn handle(&mut self, body: &[u8]) -> Value {
        match serde_json::from_slice::<Value>(body) {
            Ok(Value::Array(requests)) => Value::Array(
                requests
                    .iter()
                    .map(|request| self.answer(request))
                    .collect(),
            ),
            Ok(request) => self.answer(&request),
            Err(error) => reply(
                &Value::Null,
                Err(RpcError::new(code::PARSE, format!("Parse error: {error}"))),
            ),
        }
    }

    fn answer(&mut self, request: &Value) -> Value {
        let id = request.get("id").cloned().unwrap_or(Value::Null);
        let Some(method) = request.get("method").and_then(Value::as_str) else {
            return reply(
                &id,
                Err(RpcError::new(code::INVALID_REQUEST, "Invalid request")),
            );
        };
        let params = match request.get("params") {
            None | Some(Value::Null) => Vec::new(),
            Some(Value::Array(params)) => params.clone(),
            Some(_) => {
                return reply(
                    &id,
                    Err(RpcError::invalid_params("params must be an array")),
                );
            }
        };
        reply(&id, self.dispatch(method, &params))
    }

    fn dispatch(&mut self, method: &str, params: &[Value]) -> Result<Value, RpcError> {
        match method {
            "getAccountInfo" => self.get_account_info(params),
            "getMultipleAccounts" => self.get_multiple_accounts(params),
            "getProgramAccounts" => self.get_program_accounts(params),
            "getTokenAccountsByOwner" => self.get_token_accounts_by_owner(params),
            "getBalance" => self.get_balance(params),
            "getMinimumBalanceForRentExemption" => self.get_minimum_balance(params),
            "getLatestBlockhash" => Ok(self.get_latest_blockhash()),
            "isBlockhashValid" => self.is_blockhash_valid(params),
            "getSlot" => self.get_slot(params),
            "getBlockHeight" => Ok(json!(self.slot())),
            "getEpochInfo" => Ok(self.get_epoch_info()),
            "getRecentPrioritizationFees" => Ok(json!([])),
            "getHealth" => Ok(json!("ok")),
            "getVersion" => Ok(json!({ "solana-core": API_VERSION, "feature-set": 0 })),
            "getGenesisHash" => Ok(json!(MAINNET_GENESIS)),
            "sendTransaction" => self.send_transaction(params),
            "simulateTransaction" => self.simulate_transaction(params),
            "getSignatureStatuses" => self.get_signature_statuses(params),
            "getSignaturesForAddress" => self.get_signatures_for_address(params),
            "getTransaction" => self.get_transaction(params),
            "fork_warp" => self.warp(params),
            "fork_scalePrice" => self.scale_price(params),
            "fork_setTokenBalance" => self.set_token_balance(params),
            "fork_airdrop" => self.airdrop(params),
            "fork_onboardTrader" => self.onboard_trader(params),
            _ => Err(RpcError::new(
                code::METHOD_NOT_FOUND,
                format!("Method not found: {method}"),
            )),
        }
    }

    /// The current slot, which is also the block height: every slot on the fork has its
    /// block.
    fn slot(&self) -> u64 {
        self.fork.clock().slot
    }

    /// An answer's context.
    fn context(&self) -> Value {
        json!({ "apiVersion": API_VERSION, "slot": self.slot() })
    }

    /// `value` with its context, as the methods that answer `RpcResponse` do.
    fn with_context(&self, value: Value) -> Value {
        let mut answer = Map::new();
        answer.insert("context".to_owned(), self.context());
        answer.insert("value".to_owned(), value);
        Value::Object(answer)
    }

    fn get_latest_blockhash(&self) -> Value {
        let (blockhash, issued) = self
            .recent
            .back()
            .copied()
            .unwrap_or((self.fork.svm().latest_blockhash(), self.slot()));
        self.with_context(json!({
            "blockhash": blockhash.to_string(),
            "lastValidBlockHeight": issued.saturating_add(BLOCKHASH_LIFETIME),
        }))
    }

    fn is_blockhash_valid(&self, params: &[Value]) -> Result<Value, RpcError> {
        let blockhash = parse_hash(string_param(params, 0, "blockhash")?)?;
        Ok(self.with_context(json!(self.is_recent(&blockhash))))
    }

    /// `getSlot`: at `processed`, the slot the next transaction lands in; at `confirmed` and
    /// at `finalized`, the default, the slot before it, the latest complete one. A validator's
    /// `SlotHashes` holds that slot and never the one it is processing, and the lookup table
    /// program takes its recent slot from `SlotHashes`.
    fn get_slot(&self, params: &[Value]) -> Result<Value, RpcError> {
        let commitment = config(params, 0)?;
        let slot = if commitment.get("commitment").and_then(Value::as_str) == Some("processed") {
            self.slot()
        } else {
            self.slot().saturating_sub(1)
        };
        Ok(json!(slot))
    }

    fn get_epoch_info(&self) -> Value {
        let clock = self.fork.clock();
        json!({
            "absoluteSlot": clock.slot,
            "blockHeight": clock.slot,
            "epoch": clock.epoch,
            "slotIndex": 0,
            "slotsInEpoch": 432_000,
            "transactionCount": self.history.len(),
        })
    }

    /// Whether a transaction may use `blockhash` now.
    fn is_recent(&self, blockhash: &Hash) -> bool {
        let now = self.slot();
        self.recent.iter().any(|(hash, issued)| {
            hash == blockhash && now.saturating_sub(*issued) <= BLOCKHASH_LIFETIME
        })
    }

    /// Notes the fork's latest blockhash as handed out from now, and forgets those past
    /// their lifetime.
    fn note_blockhash(&mut self) {
        let now = self.slot();
        let latest = self.fork.svm().latest_blockhash();
        if self.recent.back().map(|(hash, _)| hash) != Some(&latest) {
            self.recent.push_back((latest, now));
        }
        while self
            .recent
            .front()
            .is_some_and(|(_, issued)| now.saturating_sub(*issued) > BLOCKHASH_LIFETIME)
        {
            self.recent.pop_front();
        }
    }

    /// Moves the clock by `by` and keeps both venues' prices fresh, as the fork's tests
    /// do between steps.
    fn advance(&mut self, by: Duration) -> Result<(), RpcError> {
        self.fork.warp(by)?;
        self.fork.phoenix().restamp()?;
        self.fork.kamino().restamp()?;
        self.note_blockhash();
        Ok(())
    }
}

/// The address lookup table program's ELF, the build `LiteSVM` bundles: the snapshot carries
/// only the programs Ballast's instructions reach. It is not checked against mainnet's
/// deployment, as the snapshot's programs are; it only makes the keeper's table.
fn lookup_table_program() -> Result<Vec<u8>, ForkError> {
    let (program_data, _) =
        Address::find_program_address(&[LOOKUP_TABLE_PROGRAM.as_ref()], &UPGRADEABLE_LOADER);
    LiteSVM::new()
        .get_account(&program_data)
        .and_then(|account| account.data.get(PROGRAM_DATA_HEADER..).map(<[u8]>::to_vec))
        .ok_or_else(|| ForkError::Load {
            name: "the address lookup table program".to_owned(),
            reason: "LiteSVM bundles no build of it".to_owned(),
        })
}

/// Fills `SlotHashes` with the slots before the fork's, as a validator's holds them while it
/// processes a slot: the snapshot does not carry the sysvar, and the lookup table program takes
/// its recent slot from it. `LiteSVM` records the slots a warp passes: the clock is set that
/// far back, warped to its slot, and put back as it was.
fn fill_slot_hashes(fork: &mut Fork) {
    let clock = fork.clock();
    let svm = fork.svm_mut();
    svm.set_sysvar(&Clock {
        slot: clock.slot.saturating_sub(SLOT_HASHES),
        ..clock.clone()
    });
    svm.warp_to_slot(clock.slot);
    svm.set_sysvar(&clock);
}

/// A JSON-RPC response to the request `id`.
fn reply(id: &Value, result: Result<Value, RpcError>) -> Value {
    match result {
        Ok(result) => json!({ "jsonrpc": "2.0", "result": result, "id": id }),
        Err(error) => json!({ "jsonrpc": "2.0", "error": error.to_json(), "id": id }),
    }
}

/// The `at`th parameter, a string.
fn string_param<'a>(params: &'a [Value], at: usize, what: &str) -> Result<&'a str, RpcError> {
    params
        .get(at)
        .and_then(Value::as_str)
        .ok_or_else(|| RpcError::invalid_params(format!("{what} must be a string")))
}

/// The `at`th parameter, a configuration object; an empty one if missing.
fn config(params: &[Value], at: usize) -> Result<Map<String, Value>, RpcError> {
    match params.get(at) {
        None | Some(Value::Null) => Ok(Map::new()),
        Some(Value::Object(config)) => Ok(config.clone()),
        Some(_) => Err(RpcError::invalid_params(format!(
            "parameter {at} must be a configuration object"
        ))),
    }
}

/// `count` bytes decoded from base58.
fn base58<const N: usize>(text: &str, what: &str) -> Result<[u8; N], RpcError> {
    let bytes = bs58::decode(text)
        .into_vec()
        .map_err(|_| RpcError::invalid_params(format!("Invalid param: {what} is not base58")))?;
    <[u8; N]>::try_from(bytes.as_slice())
        .map_err(|_| RpcError::invalid_params(format!("Invalid param: {what} has a wrong length")))
}

fn parse_address(text: &str) -> Result<Address, RpcError> {
    base58::<32>(text, "an address").map(Address::new_from_array)
}

fn parse_hash(text: &str) -> Result<Hash, RpcError> {
    base58::<32>(text, "a blockhash").map(Hash::new_from_array)
}

fn parse_signature(text: &str) -> Result<Signature, RpcError> {
    base58::<64>(text, "a signature").map(Signature::from)
}

/// The fork's own error, for the cheats: a refusal of what was asked, with its reason.
fn refused(error: &ForkError) -> RpcError {
    RpcError::invalid_params(error.to_string())
}
