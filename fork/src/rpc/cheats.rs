//! The fork's own methods, under `fork_`: what a test does to the world that no transaction
//! can, as the fork's Rust tests do it.

use std::time::Duration;

use serde_json::{Value, json};

use super::{Node, RpcError, parse_address, refused, string_param};
use crate::{Account, KaminoReserve, Scale};

/// The system program, which owns an account that only holds lamports.
const SYSTEM_PROGRAM: [u8; 32] = [0; 32];

impl Node {
    /// `fork_warp [seconds]`: moves time forward, the slot at mainnet's pace, and keeps both
    /// venues' prices fresh. Answers the new slot.
    pub(super) fn warp(&mut self, params: &[Value]) -> Result<Value, RpcError> {
        let seconds = params
            .first()
            .and_then(Value::as_u64)
            .ok_or_else(|| RpcError::invalid_params("fork_warp takes the seconds to move"))?;
        self.advance(Duration::from_secs(seconds))?;
        Ok(json!(self.slot()))
    }

    /// `fork_scalePrice [venue, asset, percent]`: sets a price to `percent` of what it is:
    /// Kamino's oracle price of `JLP` or `USDC`, or Phoenix's mark price of a market (`SOL`,
    /// `BTC`, `ETH`), or of every market (`*`).
    pub(super) fn scale_price(&mut self, params: &[Value]) -> Result<Value, RpcError> {
        let venue = string_param(params, 0, "the venue")?;
        let asset = string_param(params, 1, "the asset")?;
        let percent = params
            .get(2)
            .and_then(Value::as_u64)
            .filter(|percent| *percent > 0)
            .ok_or_else(|| RpcError::invalid_params("the percent must be a positive number"))?;
        let scale = Scale::percent(percent);
        let scaled = match (venue, asset) {
            ("kamino", "JLP") => self.fork.kamino().scale_price(KaminoReserve::Jlp, scale),
            ("kamino", "USDC") => self.fork.kamino().scale_price(KaminoReserve::Usdc, scale),
            ("phoenix", "*") => self.fork.phoenix().scale_mark_prices(scale),
            ("phoenix", symbol) => self.fork.phoenix().scale_mark_price(symbol, scale),
            _ => {
                return Err(RpcError::invalid_params(format!(
                    "no price of {asset} on {venue}: kamino JLP or USDC, phoenix SOL, BTC, ETH or *"
                )));
            }
        };
        scaled.map_err(|error| refused(&error))?;
        self.note_blockhash();
        Ok(Value::Null)
    }

    /// `fork_setTokenBalance [owner, mint, amount]`: the owner's associated token account of
    /// the mint, created if missing, holds `amount`, the mint's supply adjusted. Answers the
    /// token account's address.
    pub(super) fn set_token_balance(&mut self, params: &[Value]) -> Result<Value, RpcError> {
        let owner = parse_address(string_param(params, 0, "the owner")?)?;
        let mint = parse_address(string_param(params, 1, "the mint")?)?;
        let amount = amount(params, 2)?;
        let account = self
            .fork
            .set_token_balance(&owner, &mint, amount)
            .map_err(|error| refused(&error))?;
        Ok(json!(account.to_string()))
    }

    /// `fork_airdrop [address, lamports]`: adds lamports to an account, a new one owned by
    /// the system program if it is missing.
    pub(super) fn airdrop(&mut self, params: &[Value]) -> Result<Value, RpcError> {
        let address = parse_address(string_param(params, 0, "the address")?)?;
        let lamports = amount(params, 1)?;
        let mut account = self.fork.account(&address).unwrap_or_else(|| Account {
            lamports: 0,
            data: Vec::new(),
            owner: SYSTEM_PROGRAM.into(),
            executable: false,
            rent_epoch: u64::MAX,
        });
        account.lamports = account
            .lamports
            .checked_add(lamports)
            .ok_or_else(|| RpcError::invalid_params("the lamports would overflow"))?;
        self.fork
            .set_account(address, account)
            .map_err(|error| refused(&error))?;
        Ok(Value::Null)
    }

    /// `fork_onboardTrader [authority]`: registers a Phoenix trader for `authority` and
    /// activates it, as Phoenix's onboarder would after its checks. Answers the trader's
    /// address.
    pub(super) fn onboard_trader(&mut self, params: &[Value]) -> Result<Value, RpcError> {
        let authority = parse_address(string_param(params, 0, "the authority")?)?;
        let trader = self
            .fork
            .phoenix()
            .register(authority)
            .map_err(|error| refused(&error))?;
        self.fork
            .phoenix()
            .activate(&trader)
            .map_err(|error| refused(&error))?;
        self.note_blockhash();
        Ok(json!(trader.address.to_string()))
    }
}

/// The `at`th parameter, an amount in base units.
fn amount(params: &[Value], at: usize) -> Result<u64, RpcError> {
    params
        .get(at)
        .and_then(Value::as_u64)
        .ok_or_else(|| RpcError::invalid_params("the amount must be a whole number"))
}
