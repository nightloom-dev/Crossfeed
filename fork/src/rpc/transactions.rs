//! The methods that send, simulate and look up transactions.

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use litesvm::types::TransactionMetadata;
use serde_json::{Map, Value, json};
use solana_account::ReadableAccount;
use solana_address_lookup_table_interface::state::AddressLookupTable;
use solana_message::VersionedMessage;
use solana_message::compiled_instruction::CompiledInstruction;
use solana_message::inner_instruction::InnerInstruction;
use solana_signature::Signature;
use solana_transaction::versioned::VersionedTransaction;
use solana_transaction_error::TransactionError;

use super::{
    BLOCKHASH_LIFETIME, Node, RpcError, SLOT, code, config, parse_address, parse_signature,
    string_param,
};
use crate::{Account, Address, MAX_TRANSACTION_SIZE};

/// The most signatures `getSignatureStatuses` takes, and the most `getSignaturesForAddress`
/// returns, as on mainnet.
const MAX_STATUSES: usize = 256;
const MAX_SIGNATURES: usize = 1_000;
/// How a node refuses a transaction whose signatures fail to verify in preflight.
const SIGNATURE_FAILURE: i64 = -32003;

/// A transaction that landed: in a slot, its fee taken, whether it failed or not.
pub(super) struct Landed {
    signature: Signature,
    slot: u64,
    block_time: i64,
    transaction: VersionedTransaction,
    /// What its instructions' indexes name: its own keys, then those it loaded from lookup
    /// tables, writable first.
    keys: Vec<Address>,
    /// How many of `keys` it loaded writable, and how many read-only.
    loaded: (usize, usize),
    err: Option<TransactionError>,
    meta: TransactionMetadata,
    pre_balances: Vec<u64>,
    post_balances: Vec<u64>,
}

/// What a simulation did.
struct Simulated {
    err: Option<TransactionError>,
    meta: TransactionMetadata,
    keys: Vec<Address>,
    /// The writable accounts as it left them.
    after: Vec<(Address, Account)>,
}

impl Node {
    pub(super) fn send_transaction(&mut self, params: &[Value]) -> Result<Value, RpcError> {
        let config = config(params, 1)?;
        let transaction = decoded(params, &config)?;
        let signature = *transaction
            .signatures
            .first()
            .ok_or_else(|| RpcError::invalid_params("a transaction needs a signature"))?;
        let answer = json!(signature.to_string());
        let skip_preflight = config.get("skipPreflight").and_then(Value::as_bool) == Some(true);
        // What a node drops without a word when preflight is skipped: a transaction it has
        // seen, and one whose blockhash it does not know.
        let refusal = if self.by_signature.contains_key(&signature) {
            Some(TransactionError::AlreadyProcessed)
        } else if !self.is_recent(transaction.message.recent_blockhash()) {
            Some(TransactionError::BlockhashNotFound)
        } else {
            None
        };
        if let Some(err) = refusal {
            if skip_preflight {
                return Ok(answer);
            }
            return Err(preflight_failed(&err, &TransactionMetadata::default()));
        }
        if !skip_preflight {
            let simulated = self.simulate(&transaction, true);
            match &simulated.err {
                None => {}
                Some(TransactionError::SignatureFailure) => {
                    return Err(RpcError::new(
                        SIGNATURE_FAILURE,
                        "Transaction signature verification failure",
                    ));
                }
                Some(err) => return Err(preflight_failed(err, &simulated.meta)),
            }
        }
        self.land(transaction, signature)?;
        Ok(answer)
    }

    /// Runs `transaction` for real. One the runtime takes a fee for lands, failed or not, and
    /// moves the clock a slot; one it does not is dropped, as a node drops it.
    fn land(
        &mut self,
        transaction: VersionedTransaction,
        signature: Signature,
    ) -> Result<(), RpcError> {
        let (keys, loaded) = self.keys(&transaction.message);
        let pre_balances = self.balances(&keys);
        let (slot, block_time) = (self.slot(), self.fork.clock().unix_timestamp);
        let result = self.fork.svm_mut().send_transaction(transaction.clone());
        if self.fork.svm().get_transaction(&signature).is_none() {
            return Ok(());
        }
        let post_balances = self.balances(&keys);
        let (err, meta) = match result {
            Ok(meta) => (None, meta),
            Err(failed) => (Some(failed.err), failed.meta),
        };
        self.by_signature.insert(signature, self.history.len());
        self.history.push(Landed {
            signature,
            slot,
            block_time,
            transaction,
            keys,
            loaded,
            err,
            meta,
            pre_balances,
            post_balances,
        });
        self.advance(SLOT)
    }

    pub(super) fn simulate_transaction(&mut self, params: &[Value]) -> Result<Value, RpcError> {
        let config = config(params, 1)?;
        let mut transaction = decoded(params, &config)?;
        let sig_verify = config.get("sigVerify").and_then(Value::as_bool) == Some(true);
        let replace = config
            .get("replaceRecentBlockhash")
            .and_then(Value::as_bool)
            == Some(true);
        if sig_verify && replace {
            return Err(RpcError::invalid_params(
                "sigVerify may not be used with replaceRecentBlockhash",
            ));
        }
        let mut replacement = Value::Null;
        if replace {
            let latest = self.fork.svm().latest_blockhash();
            transaction.message.set_recent_blockhash(latest);
            replacement = json!({
                "blockhash": latest.to_string(),
                "lastValidBlockHeight": self.slot().saturating_add(BLOCKHASH_LIFETIME),
            });
        } else if !self.is_recent(transaction.message.recent_blockhash()) {
            return Ok(self.with_context(simulation(
                Some(&TransactionError::BlockhashNotFound),
                &TransactionMetadata::default(),
                &[],
                Value::Null,
                Value::Null,
                false,
            )));
        }
        let wanted = wanted_accounts(&config)?;
        let simulated = self.simulate(&transaction, sig_verify);
        let accounts = match wanted {
            None => Value::Null,
            Some(addresses) => Value::Array(
                addresses
                    .iter()
                    .map(|address| {
                        simulated
                            .after
                            .iter()
                            .find(|(at, _)| at == address)
                            .map(|(_, account)| account.clone())
                            .or_else(|| self.fork.account(address))
                            .filter(|account| account.lamports > 0)
                            .map_or(Value::Null, |account| {
                                super::accounts::encoded(&account, None)
                            })
                    })
                    .collect(),
            ),
        };
        let inner = config.get("innerInstructions").and_then(Value::as_bool) == Some(true);
        Ok(self.with_context(simulation(
            simulated.err.as_ref(),
            &simulated.meta,
            &simulated.keys,
            accounts,
            replacement,
            inner,
        )))
    }

    /// Simulates `transaction` on the fork as it is, checking its signatures or not.
    fn simulate(&mut self, transaction: &VersionedTransaction, sig_verify: bool) -> Simulated {
        let (keys, _) = self.keys(&transaction.message);
        let checked = self.fork.svm().get_sigverify();
        if checked != sig_verify {
            let svm = std::mem::take(self.fork.svm_mut()).with_sigverify(sig_verify);
            *self.fork.svm_mut() = svm;
        }
        let result = self.fork.svm().simulate_transaction(transaction.clone());
        if checked != sig_verify {
            let svm = std::mem::take(self.fork.svm_mut()).with_sigverify(checked);
            *self.fork.svm_mut() = svm;
        }
        match result {
            Ok(simulated) => Simulated {
                err: None,
                meta: simulated.meta,
                keys,
                after: simulated
                    .post_accounts
                    .into_iter()
                    .map(|(address, account)| (address, Account::from(account)))
                    .collect(),
            },
            Err(failed) => Simulated {
                err: Some(failed.err),
                meta: failed.meta,
                keys,
                after: Vec::new(),
            },
        }
    }

    /// The addresses a message names: its own keys, then those it loads from lookup tables,
    /// writable first, as the runtime orders them; with how many it loads of each kind. A
    /// table the fork lacks loads nothing: the runtime refuses such a transaction anyway.
    fn keys(&self, message: &VersionedMessage) -> (Vec<Address>, (usize, usize)) {
        let mut keys = message.static_account_keys().to_vec();
        let lookups = message.address_table_lookups().unwrap_or_default();
        let mut tables = Vec::new();
        for lookup in lookups {
            tables.push(
                self.fork
                    .account(&lookup.account_key)
                    .map(|account| account.data),
            );
        }
        let mut counts = [0_usize; 2];
        for (writable, count) in [true, false].into_iter().zip(&mut counts) {
            for (lookup, data) in lookups.iter().zip(&tables) {
                let Some(table) = data
                    .as_deref()
                    .and_then(|data| AddressLookupTable::deserialize(data).ok())
                else {
                    continue;
                };
                let indexes = if writable {
                    &lookup.writable_indexes
                } else {
                    &lookup.readonly_indexes
                };
                for index in indexes {
                    if let Some(address) = table.addresses.get(usize::from(*index)) {
                        keys.push(*address);
                        *count = count.saturating_add(1);
                    }
                }
            }
        }
        let [writable, readonly] = counts;
        (keys, (writable, readonly))
    }

    fn balances(&self, keys: &[Address]) -> Vec<u64> {
        keys.iter()
            .map(|key| {
                self.fork
                    .svm()
                    .accounts_db()
                    .inner
                    .get(key)
                    .map_or(0, ReadableAccount::lamports)
            })
            .collect()
    }

    pub(super) fn get_signature_statuses(&self, params: &[Value]) -> Result<Value, RpcError> {
        let signatures = params
            .first()
            .and_then(Value::as_array)
            .ok_or_else(|| RpcError::invalid_params("the signatures must be a list"))?;
        if signatures.len() > MAX_STATUSES {
            return Err(RpcError::invalid_params(format!(
                "Too many inputs provided; max {MAX_STATUSES}"
            )));
        }
        let statuses = signatures
            .iter()
            .map(|signature| {
                let signature = parse_signature(signature.as_str().unwrap_or_default())?;
                Ok(self.landed(&signature).map_or(Value::Null, |landed| {
                    json!({
                        "slot": landed.slot,
                        "confirmations": Value::Null,
                        "err": error_json(landed.err.as_ref()),
                        "status": status_json(landed.err.as_ref()),
                        "confirmationStatus": "finalized",
                    })
                }))
            })
            .collect::<Result<Vec<_>, RpcError>>()?;
        Ok(self.with_context(Value::Array(statuses)))
    }

    pub(super) fn get_signatures_for_address(&self, params: &[Value]) -> Result<Value, RpcError> {
        let address = parse_address(string_param(params, 0, "the address")?)?;
        let config = config(params, 1)?;
        let limit = match config.get("limit").and_then(Value::as_u64) {
            None => MAX_SIGNATURES,
            Some(limit) => usize::try_from(limit)
                .ok()
                .filter(|limit| (1..=MAX_SIGNATURES).contains(limit))
                .ok_or_else(|| {
                    RpcError::invalid_params(format!("Invalid limit; max {MAX_SIGNATURES}"))
                })?,
        };
        let bound = |name: &str| {
            config
                .get(name)
                .and_then(Value::as_str)
                .map(parse_signature)
                .transpose()
        };
        let (before, until) = (bound("before")?, bound("until")?);
        let newest_first = self.history.iter().rev();
        let mut started = before.is_none();
        let mut found = Vec::new();
        for landed in newest_first {
            if Some(landed.signature) == until || found.len() >= limit {
                break;
            }
            if !started {
                started = Some(landed.signature) == before;
                continue;
            }
            if landed.keys.contains(&address) {
                found.push(json!({
                    "signature": landed.signature.to_string(),
                    "slot": landed.slot,
                    "err": error_json(landed.err.as_ref()),
                    "memo": Value::Null,
                    "blockTime": landed.block_time,
                    "confirmationStatus": "finalized",
                }));
            }
        }
        Ok(Value::Array(found))
    }

    pub(super) fn get_transaction(&self, params: &[Value]) -> Result<Value, RpcError> {
        let signature = parse_signature(string_param(params, 0, "the signature")?)?;
        let config = config(params, 1)?;
        let Some(landed) = self.landed(&signature) else {
            return Ok(Value::Null);
        };
        let version = match &landed.transaction.message {
            VersionedMessage::Legacy(_) => None,
            VersionedMessage::V0(_) => Some(0),
            VersionedMessage::V1(_) => Some(1),
        };
        let supported = config
            .get("maxSupportedTransactionVersion")
            .and_then(Value::as_u64);
        if let Some(version) = version
            && supported.is_none_or(|supported| supported < version)
        {
            return Err(RpcError::new(
                code::UNSUPPORTED_VERSION,
                format!(
                    "Transaction version ({version}) is not supported by the requesting client. \
                     Please try the request again with the following configuration parameter: \
                     \"maxSupportedTransactionVersion\": {version}"
                ),
            ));
        }
        let transaction = match config.get("encoding").and_then(Value::as_str) {
            None | Some("json") => transaction_json(&landed.transaction),
            Some("base64") => {
                let bytes = wincode::serialize(&landed.transaction).map_err(|error| {
                    RpcError::new(code::INTERNAL, format!("cannot encode it: {error}"))
                })?;
                json!([BASE64.encode(bytes), "base64"])
            }
            Some(other) => {
                return Err(RpcError::invalid_params(format!(
                    "the fork encodes transactions in json or base64, not {other}"
                )));
            }
        };
        Ok(json!({
            "slot": landed.slot,
            "blockTime": landed.block_time,
            "version": version.map_or_else(|| json!("legacy"), |version| json!(version)),
            "transaction": transaction,
            "meta": meta_json(landed),
        }))
    }

    fn landed(&self, signature: &Signature) -> Option<&Landed> {
        self.by_signature
            .get(signature)
            .and_then(|at| self.history.get(*at))
    }
}

/// The transaction of a `sendTransaction` or `simulateTransaction` request.
fn decoded(
    params: &[Value],
    config: &Map<String, Value>,
) -> Result<VersionedTransaction, RpcError> {
    let text = string_param(params, 0, "the transaction")?;
    let encoding = config
        .get("encoding")
        .and_then(Value::as_str)
        .unwrap_or("base58");
    let bytes = match encoding {
        "base64" => BASE64.decode(text).ok(),
        "base58" => bs58::decode(text).into_vec().ok(),
        _ => None,
    }
    .ok_or_else(|| {
        RpcError::invalid_params(format!(
            "the transaction is not {encoding}, or not an encoding"
        ))
    })?;
    if bytes.len() > MAX_TRANSACTION_SIZE {
        return Err(RpcError::invalid_params(format!(
            "{encoding} encoded solana_transaction::versioned::VersionedTransaction too large: {} \
             bytes (max: encoded/raw {}/{MAX_TRANSACTION_SIZE})",
            bytes.len(),
            text.len()
        )));
    }
    let transaction: VersionedTransaction = wincode::deserialize(&bytes).map_err(|error| {
        RpcError::invalid_params(format!("failed to deserialize the transaction: {error}"))
    })?;
    transaction
        .sanitize()
        .map_err(|error| RpcError::invalid_params(format!("invalid transaction: {error}")))?;
    Ok(transaction)
}

/// The addresses a simulation should return as it left them, if asked.
fn wanted_accounts(config: &Map<String, Value>) -> Result<Option<Vec<Address>>, RpcError> {
    let Some(accounts) = config
        .get("accounts")
        .filter(|accounts| !accounts.is_null())
    else {
        return Ok(None);
    };
    if accounts.get("encoding").and_then(Value::as_str) != Some("base64") {
        return Err(RpcError::invalid_params(
            "the fork returns simulated accounts in base64 only: ask for it",
        ));
    }
    accounts
        .get("addresses")
        .and_then(Value::as_array)
        .ok_or_else(|| RpcError::invalid_params("accounts.addresses must be a list"))?
        .iter()
        .map(|address| parse_address(address.as_str().unwrap_or_default()))
        .collect::<Result<Vec<_>, _>>()
        .map(Some)
}

/// The refusal of a transaction whose preflight simulation failed, as a node words it.
fn preflight_failed(err: &TransactionError, meta: &TransactionMetadata) -> RpcError {
    let mut error = RpcError::new(
        code::PREFLIGHT_FAILED,
        format!("Transaction simulation failed: {err}"),
    );
    error.data = Some(simulation(
        Some(err),
        meta,
        &[],
        Value::Null,
        Value::Null,
        false,
    ));
    error
}

/// A simulation's result, as `simulateTransaction` gives it.
fn simulation(
    err: Option<&TransactionError>,
    meta: &TransactionMetadata,
    keys: &[Address],
    accounts: Value,
    replacement: Value,
    inner: bool,
) -> Value {
    let inner = if inner {
        Value::Array(
            groups(meta)
                .map(|(index, called)| {
                    json!({
                        "index": index,
                        "instructions": called.iter().map(|instruction| {
                            let key = |at: u8| keys.get(usize::from(at)).map_or_else(String::new, ToString::to_string);
                            json!({
                                "programId": key(instruction.instruction.program_id_index),
                                "accounts": instruction.instruction.accounts.iter().map(|at| key(*at)).collect::<Vec<_>>(),
                                "data": bs58::encode(&instruction.instruction.data).into_string(),
                                "stackHeight": instruction.stack_height,
                            })
                        }).collect::<Vec<_>>(),
                    })
                })
                .collect(),
        )
    } else {
        Value::Null
    };
    let mut result = Map::new();
    for (name, value) in [
        ("err", error_json(err)),
        ("logs", json!(meta.logs)),
        ("accounts", accounts),
        ("unitsConsumed", json!(meta.compute_units_consumed)),
        (
            "loadedAccountsDataSize",
            json!(meta.loaded_accounts_data_size),
        ),
        ("returnData", return_data_json(meta)),
        ("innerInstructions", inner),
        ("replacementBlockhash", replacement),
    ] {
        result.insert(name.to_owned(), value);
    }
    Value::Object(result)
}

/// The instructions programs called, grouped by the transaction's instruction that called
/// them; instructions that called none are left out, as a node leaves them out.
fn groups(meta: &TransactionMetadata) -> impl Iterator<Item = (usize, &Vec<InnerInstruction>)> {
    meta.inner_instructions
        .iter()
        .enumerate()
        .filter(|(_, called)| !called.is_empty())
}

fn error_json(err: Option<&TransactionError>) -> Value {
    err.map_or(Value::Null, |err| {
        serde_json::to_value(err).unwrap_or_else(|_| json!(err.to_string()))
    })
}

fn status_json(err: Option<&TransactionError>) -> Value {
    match err {
        None => json!({ "Ok": Value::Null }),
        Some(_) => json!({ "Err": error_json(err) }),
    }
}

fn return_data_json(meta: &TransactionMetadata) -> Value {
    if meta.return_data.data.is_empty() {
        return Value::Null;
    }
    json!({
        "programId": meta.return_data.program_id.to_string(),
        "data": [BASE64.encode(&meta.return_data.data), "base64"],
    })
}

/// An instruction as the `json` encoding gives it: indexes, and its data in base58.
fn instruction_json(instruction: &CompiledInstruction, stack_height: Option<u8>) -> Value {
    json!({
        "programIdIndex": instruction.program_id_index,
        "accounts": instruction.accounts,
        "data": bs58::encode(&instruction.data).into_string(),
        "stackHeight": stack_height,
    })
}

/// A transaction in the `json` encoding.
fn transaction_json(transaction: &VersionedTransaction) -> Value {
    let message = &transaction.message;
    let header = message.header();
    let mut encoded = json!({
        "header": {
            "numRequiredSignatures": header.num_required_signatures,
            "numReadonlySignedAccounts": header.num_readonly_signed_accounts,
            "numReadonlyUnsignedAccounts": header.num_readonly_unsigned_accounts,
        },
        "accountKeys": message
            .static_account_keys()
            .iter()
            .map(ToString::to_string)
            .collect::<Vec<_>>(),
        "recentBlockhash": message.recent_blockhash().to_string(),
        "instructions": message
            .instructions()
            .iter()
            .map(|instruction| instruction_json(instruction, None))
            .collect::<Vec<_>>(),
    });
    if let (Some(lookups), Some(object)) =
        (message.address_table_lookups(), encoded.as_object_mut())
    {
        object.insert(
            "addressTableLookups".to_owned(),
            Value::Array(
                lookups
                    .iter()
                    .map(|lookup| {
                        json!({
                            "accountKey": lookup.account_key.to_string(),
                            "writableIndexes": lookup.writable_indexes,
                            "readonlyIndexes": lookup.readonly_indexes,
                        })
                    })
                    .collect(),
            ),
        );
    }
    json!({
        "signatures": transaction
            .signatures
            .iter()
            .map(ToString::to_string)
            .collect::<Vec<_>>(),
        "message": encoded,
    })
}

/// A landed transaction's meta, as `getTransaction` gives it.
fn meta_json(landed: &Landed) -> Value {
    let (writable, readonly) = landed.loaded;
    let statics = landed
        .keys
        .len()
        .saturating_sub(writable)
        .saturating_sub(readonly);
    let loaded = |from: usize, count: usize| {
        landed
            .keys
            .iter()
            .skip(from)
            .take(count)
            .map(ToString::to_string)
            .collect::<Vec<_>>()
    };
    let mut meta = json!({
        "err": error_json(landed.err.as_ref()),
        "status": status_json(landed.err.as_ref()),
        "fee": landed.meta.fee,
        "preBalances": landed.pre_balances,
        "postBalances": landed.post_balances,
        "innerInstructions": groups(&landed.meta)
            .map(|(index, called)| {
                json!({
                    "index": index,
                    "instructions": called
                        .iter()
                        .map(|inner| instruction_json(&inner.instruction, Some(inner.stack_height)))
                        .collect::<Vec<_>>(),
                })
            })
            .collect::<Vec<_>>(),
        "logMessages": landed.meta.logs,
        "preTokenBalances": [],
        "postTokenBalances": [],
        "rewards": [],
        "loadedAddresses": {
            "writable": loaded(statics, writable),
            "readonly": loaded(statics.saturating_add(writable), readonly),
        },
        "computeUnitsConsumed": landed.meta.compute_units_consumed,
    });
    let returned = return_data_json(&landed.meta);
    if let (false, Some(object)) = (returned.is_null(), meta.as_object_mut()) {
        object.insert("returnData".to_owned(), returned);
    }
    meta
}
