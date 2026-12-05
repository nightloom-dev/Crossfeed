//! The methods that read accounts.

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use serde_json::{Map, Value, json};
use solana_account::ReadableAccount;

use super::{Node, RpcError, config, parse_address, string_param};
use crate::{Account, Address};

/// The token programs whose accounts `getTokenAccountsByOwner` finds.
const TOKEN_PROGRAMS: [Address; 2] = [
    Address::from_str_const("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"),
    Address::from_str_const("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"),
];
/// A token account's bytes before its extensions, and where its mint and owner are.
const TOKEN_ACCOUNT_LEN: usize = 165;
const MINT_AT: usize = 0;
const OWNER_AT: usize = 32;
const ADDRESS_LEN: usize = 32;

/// The part of an account's data an answer carries: all of it, or a slice.
#[derive(Clone, Copy)]
pub(super) struct Slice {
    offset: usize,
    length: usize,
}

/// How an answer encodes accounts: `base64` only, the one encoding the clients ask for.
fn slice_of(config: &Map<String, Value>) -> Result<Option<Slice>, RpcError> {
    match config.get("encoding").and_then(Value::as_str) {
        Some("base64") => {}
        Some(other) => {
            return Err(RpcError::invalid_params(format!(
                "the fork encodes accounts in base64, not {other}"
            )));
        }
        None => {
            return Err(RpcError::invalid_params(
                "the fork encodes accounts in base64 only: ask for it",
            ));
        }
    }
    let Some(slice) = config.get("dataSlice") else {
        return Ok(None);
    };
    let field = |name: &str| {
        slice
            .get(name)
            .and_then(Value::as_u64)
            .and_then(|value| usize::try_from(value).ok())
            .ok_or_else(|| RpcError::invalid_params(format!("dataSlice.{name} must be a number")))
    };
    Ok(Some(Slice {
        offset: field("offset")?,
        length: field("length")?,
    }))
}

/// An account as an answer gives it, its data in base64.
pub(super) fn encoded(account: &Account, slice: Option<Slice>) -> Value {
    let data = account.data.as_slice();
    let data = match slice {
        None => data,
        Some(Slice { offset, length }) => {
            let start = offset.min(data.len());
            let end = start.saturating_add(length).min(data.len());
            data.get(start..end).unwrap_or_default()
        }
    };
    json!({
        "data": [BASE64.encode(data), "base64"],
        "executable": account.executable,
        "lamports": account.lamports,
        "owner": account.owner.to_string(),
        "rentEpoch": account.rent_epoch,
        "space": account.data.len(),
    })
}

/// A memcmp or a dataSize filter of `getProgramAccounts`.
enum Filter {
    Size(usize),
    Bytes { offset: usize, bytes: Vec<u8> },
}

impl Filter {
    fn parse(filter: &Value) -> Result<Self, RpcError> {
        if let Some(size) = filter.get("dataSize") {
            return size
                .as_u64()
                .and_then(|size| usize::try_from(size).ok())
                .map(Self::Size)
                .ok_or_else(|| RpcError::invalid_params("dataSize must be a number"));
        }
        let memcmp = filter
            .get("memcmp")
            .ok_or_else(|| RpcError::invalid_params("a filter is dataSize or memcmp"))?;
        let offset = memcmp
            .get("offset")
            .and_then(Value::as_u64)
            .and_then(|offset| usize::try_from(offset).ok())
            .ok_or_else(|| RpcError::invalid_params("memcmp.offset must be a number"))?;
        let text = memcmp
            .get("bytes")
            .and_then(Value::as_str)
            .ok_or_else(|| RpcError::invalid_params("memcmp.bytes must be a string"))?;
        let bytes = match memcmp.get("encoding").and_then(Value::as_str) {
            None | Some("base58") => bs58::decode(text).into_vec().ok(),
            Some("base64") => BASE64.decode(text).ok(),
            Some(_) => None,
        }
        .ok_or_else(|| RpcError::invalid_params("memcmp.bytes cannot be decoded"))?;
        Ok(Self::Bytes { offset, bytes })
    }

    fn admits(&self, data: &[u8]) -> bool {
        match self {
            Self::Size(size) => data.len() == *size,
            Self::Bytes { offset, bytes } => offset
                .checked_add(bytes.len())
                .and_then(|end| data.get(*offset..end))
                .is_some_and(|found| found == bytes.as_slice()),
        }
    }
}

impl Node {
    /// An account that exists: one with lamports, as a node keeps none without.
    fn existing(&self, address: &Address) -> Option<Account> {
        self.fork
            .account(address)
            .filter(|account| account.lamports > 0)
    }

    /// Every account the fork holds, of `owner`, that `admits` lets through, in the order of
    /// their addresses so that answers repeat.
    fn scan(&self, owner: &Address, admits: impl Fn(&[u8]) -> bool) -> Vec<(Address, Account)> {
        let mut found: Vec<(Address, Account)> = self
            .fork
            .svm()
            .accounts_db()
            .inner
            .iter()
            .filter(|(_, account)| {
                account.lamports() > 0 && account.owner() == owner && admits(account.data())
            })
            .map(|(address, account)| (*address, Account::from(account.clone())))
            .collect();
        found.sort_by_key(|(address, _)| *address);
        found
    }

    pub(super) fn get_account_info(&self, params: &[Value]) -> Result<Value, RpcError> {
        let address = parse_address(string_param(params, 0, "the address")?)?;
        let slice = slice_of(&config(params, 1)?)?;
        let account = self.existing(&address);
        Ok(self.with_context(account.map_or(Value::Null, |account| encoded(&account, slice))))
    }

    pub(super) fn get_multiple_accounts(&self, params: &[Value]) -> Result<Value, RpcError> {
        let addresses = params
            .first()
            .and_then(Value::as_array)
            .ok_or_else(|| RpcError::invalid_params("the addresses must be a list"))?;
        let slice = slice_of(&config(params, 1)?)?;
        let accounts = addresses
            .iter()
            .map(|address| {
                let address = parse_address(address.as_str().unwrap_or_default())?;
                Ok(self
                    .existing(&address)
                    .map_or(Value::Null, |account| encoded(&account, slice)))
            })
            .collect::<Result<Vec<_>, RpcError>>()?;
        Ok(self.with_context(Value::Array(accounts)))
    }

    pub(super) fn get_program_accounts(&self, params: &[Value]) -> Result<Value, RpcError> {
        let program = parse_address(string_param(params, 0, "the program")?)?;
        let config = config(params, 1)?;
        let slice = slice_of(&config)?;
        let filters = match config.get("filters") {
            None | Some(Value::Null) => Vec::new(),
            Some(Value::Array(filters)) => filters
                .iter()
                .map(Filter::parse)
                .collect::<Result<Vec<_>, _>>()?,
            Some(_) => return Err(RpcError::invalid_params("filters must be a list")),
        };
        let found = self.scan(&program, |data| {
            filters.iter().all(|filter| filter.admits(data))
        });
        let list = keyed(&found, slice);
        if config.get("withContext").and_then(Value::as_bool) == Some(true) {
            Ok(self.with_context(list))
        } else {
            Ok(list)
        }
    }

    pub(super) fn get_token_accounts_by_owner(&self, params: &[Value]) -> Result<Value, RpcError> {
        let owner = parse_address(string_param(params, 0, "the owner")?)?;
        let which = params.get(1).and_then(Value::as_object).ok_or_else(|| {
            RpcError::invalid_params("the second parameter is {mint} or {programId}")
        })?;
        let mint = which
            .get("mint")
            .and_then(Value::as_str)
            .map(parse_address)
            .transpose()?;
        let programs = match which.get("programId").and_then(Value::as_str) {
            Some(program) => vec![parse_address(program)?],
            None if mint.is_some() => TOKEN_PROGRAMS.to_vec(),
            None => {
                return Err(RpcError::invalid_params(
                    "the second parameter is {mint} or {programId}",
                ));
            }
        };
        let slice = slice_of(&config(params, 2)?)?;
        let field = |data: &[u8], at: usize| {
            at.checked_add(ADDRESS_LEN)
                .and_then(|end| data.get(at..end))
                .map(<[u8]>::to_vec)
        };
        let mut found = Vec::new();
        for program in &programs {
            found.extend(self.scan(program, |data| {
                data.len() >= TOKEN_ACCOUNT_LEN
                    && field(data, OWNER_AT).as_deref() == Some(owner.as_ref())
                    && mint
                        .is_none_or(|mint| field(data, MINT_AT).as_deref() == Some(mint.as_ref()))
            }));
        }
        Ok(self.with_context(keyed(&found, slice)))
    }

    pub(super) fn get_balance(&self, params: &[Value]) -> Result<Value, RpcError> {
        let address = parse_address(string_param(params, 0, "the address")?)?;
        let lamports = self
            .existing(&address)
            .map_or(0, |account| account.lamports);
        Ok(self.with_context(json!(lamports)))
    }

    pub(super) fn get_minimum_balance(&self, params: &[Value]) -> Result<Value, RpcError> {
        let size = params
            .first()
            .and_then(Value::as_u64)
            .and_then(|size| usize::try_from(size).ok())
            .ok_or_else(|| RpcError::invalid_params("the size must be a number"))?;
        Ok(json!(
            self.fork.svm().minimum_balance_for_rent_exemption(size)
        ))
    }
}

/// Accounts as `getProgramAccounts` lists them: each with its address.
fn keyed(found: &[(Address, Account)], slice: Option<Slice>) -> Value {
    Value::Array(
        found
            .iter()
            .map(|(address, account)| {
                json!({ "pubkey": address.to_string(), "account": encoded(account, slice) })
            })
            .collect(),
    )
}
