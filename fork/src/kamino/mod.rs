//! Kamino Lend on the fork: the JLP market's reserves, the Scope prices they read, which
//! tests can move, and accounts that borrow in the market ([`KaminoObligation`]).
//!
//! A reserve's price is the product of a chain of Scope price entries, and its TWAP
//! another chain. Moving the first entry of a chain moves the price, and stamping every
//! entry with the clock makes it fresh.

use klend_interface::{
    ReserveInfo, from_account_data, helpers::refresh::refresh_reserve, state::Reserve,
};

use crate::{Account, AccountMeta, Address, Fork, ForkError, Instruction, Receipt, Scale};

mod lending;
mod scope;

pub use lending::{KaminoObligation, Liquidation, ObligationHealth};
pub use scope::ScopePrice;
use scope::{Feed, check_prices_account, links, read_price, write_price};

/// A reserve of the JLP market, the one Ballast borrows in.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum KaminoReserve {
    /// JLP, the collateral.
    Jlp,
    /// USDC, the debt.
    Usdc,
}

impl KaminoReserve {
    /// Every reserve the fork knows.
    pub const ALL: [Self; 2] = [Self::Jlp, Self::Usdc];

    /// Its name in `fork/accounts.toml`.
    #[must_use]
    pub const fn name(self) -> &'static str {
        match self {
            Self::Jlp => "kamino.jlp_reserve",
            Self::Usdc => "kamino.usdc_reserve",
        }
    }
}

/// A reserve's price as of its last refresh.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ReservePrice {
    /// The price in dollars, scaled by 2^60 (Kamino's `market_price_sf`).
    pub market_price_sf: u128,
    /// The slot of the last refresh.
    pub refreshed_slot: u64,
    /// When the oracle published the price the last refresh read, in unix seconds.
    pub published_at: u64,
    /// The checks the price passed at the last refresh.
    pub checks: PriceChecks,
}

/// The checks a reserve's price passed at its last refresh (Kamino's `PriceStatusFlags`).
///
/// Borrowing, and withdrawing collateral while in debt, need all of them. Liquidations
/// need [`LOADED`](Self::LOADED), [`AGE`](Self::AGE) and
/// [`USAGE_ALLOWED`](Self::USAGE_ALLOWED). Deposits and repayments need none, only a
/// refresh in the same slot.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PriceChecks(u8);

impl PriceChecks {
    /// The oracle price was read.
    pub const LOADED: Self = Self(1);
    /// It is no older than the reserve allows.
    pub const AGE: Self = Self(1 << 1);
    /// It is close enough to the TWAP.
    pub const TWAP: Self = Self(1 << 2);
    /// The TWAP is no older than the reserve allows.
    pub const TWAP_AGE: Self = Self(1 << 3);
    /// It is within the reserve's sanity bounds.
    pub const HEURISTIC: Self = Self(1 << 4);
    /// The reserve's configuration allows using it.
    pub const USAGE_ALLOWED: Self = Self(1 << 5);
    /// All of the above.
    pub const ALL: Self = Self(0b11_1111);

    /// Whether every check in `checks` passed.
    #[must_use]
    pub const fn passed(self, checks: Self) -> bool {
        self.0 & checks.0 == checks.0
    }

    /// The raw flags.
    #[must_use]
    pub const fn bits(self) -> u8 {
        self.0
    }
}

/// Kamino Lend on a [`Fork`]: see [`Fork::kamino`].
pub struct Kamino<'a> {
    fork: &'a mut Fork,
}

impl<'a> Kamino<'a> {
    pub(crate) fn new(fork: &'a mut Fork) -> Self {
        Self { fork }
    }

    /// A reserve's price as of its last refresh.
    ///
    /// # Errors
    ///
    /// [`ForkError::Layout`] if the reserve account is not what Kamino's interface reads.
    pub fn price(&self, reserve: KaminoReserve) -> Result<ReservePrice, ForkError> {
        let account = self.reserve_account(reserve)?;
        let state = decode_reserve(reserve.name(), &account)?;
        Ok(ReservePrice {
            market_price_sf: u128::from(state.liquidity.market_price_sf),
            refreshed_slot: state.last_update.slot,
            published_at: state.liquidity.market_price_last_updated_ts,
            checks: PriceChecks(state.last_update.price_status),
        })
    }

    /// The liquidity in a reserve's vault, which its borrowers may take
    /// (`liquidity.total_available_amount`), in base units of its token.
    ///
    /// # Errors
    ///
    /// [`ForkError::Layout`] if the reserve account is not what Kamino's interface reads.
    pub fn liquidity(&self, reserve: KaminoReserve) -> Result<u64, ForkError> {
        let account = self.reserve_account(reserve)?;
        Ok(decode_reserve(reserve.name(), &account)?
            .liquidity
            .total_available_amount)
    }

    /// The Scope entry a reserve's price starts from: what the oracle publishes now.
    ///
    /// # Errors
    ///
    /// [`ForkError::Layout`] if the reserve or its Scope account is not as expected.
    pub fn oracle_price(&self, reserve: KaminoReserve) -> Result<ScopePrice, ForkError> {
        let feed = self.feed(reserve)?;
        let entry = links(feed.price_chain)
            .next()
            .ok_or_else(|| layout(reserve.name(), "the price chain is empty"))?;
        read_price(&feed.account.data, entry)
    }

    /// Moves a reserve's oracle price by `scale`, and its TWAP with it, published now: a
    /// price that has been there long enough for the TWAP to follow. Kamino sees it at
    /// the reserve's next refresh.
    ///
    /// # Errors
    ///
    /// [`ForkError::Layout`] if the reserve or its Scope account is not as expected, and
    /// [`ForkError::OutOfRange`] if the scaled price does not fit.
    pub fn scale_price(&mut self, reserve: KaminoReserve, scale: Scale) -> Result<(), ForkError> {
        self.move_price(reserve, scale, Twap::Follows)
    }

    /// Moves a reserve's oracle price by `scale`, published now, and leaves its TWAP
    /// where it was: the first minutes of a crash, before the TWAP catches up. If the
    /// price strays from the TWAP further than the reserve allows, Kamino's
    /// [`PriceChecks::TWAP`] fails at the next refresh.
    ///
    /// # Errors
    ///
    /// As [`Kamino::scale_price`].
    pub fn scale_spot_price(
        &mut self,
        reserve: KaminoReserve,
        scale: Scale,
    ) -> Result<(), ForkError> {
        self.move_price(reserve, scale, Twap::Stays)
    }

    /// Stamps every Scope entry the reserves read with the current clock, keeping the
    /// prices: oracles that kept publishing the same price.
    ///
    /// # Errors
    ///
    /// [`ForkError::Layout`] if a reserve or its Scope account is not as expected.
    pub fn restamp(&mut self) -> Result<(), ForkError> {
        let now = self.now()?;
        for reserve in KaminoReserve::ALL {
            let mut feed = self.feed(reserve)?;
            for entry in links(feed.price_chain).chain(links(feed.twap_chain)) {
                let price = read_price(&feed.account.data, entry)?;
                write_price(&mut feed.account.data, entry, now.stamp(price))?;
            }
            self.fork.set_account(feed.address, feed.account)?;
        }
        Ok(())
    }

    /// Refreshes reserves in one transaction: Kamino reads their oracles.
    ///
    /// # Errors
    ///
    /// [`ForkError::Layout`] if a reserve is not what Kamino's interface reads, and
    /// [`ForkError::Transaction`] if the refresh fails.
    pub fn refresh(&mut self, reserves: &[KaminoReserve]) -> Result<Receipt, ForkError> {
        let instructions = reserves
            .iter()
            .map(|reserve| self.refresh_reserve(self.fork.address(reserve.name())?))
            .collect::<Result<Vec<_>, ForkError>>()?;
        self.fork.send(&instructions)
    }

    /// Moves the first entry of the price chain, and of the TWAP chain if the TWAP
    /// follows, and stamps every entry of both with the clock.
    fn move_price(
        &mut self,
        reserve: KaminoReserve,
        scale: Scale,
        twap: Twap,
    ) -> Result<(), ForkError> {
        let now = self.now()?;
        let mut feed = self.feed(reserve)?;
        let mut moved: Vec<usize> = links(feed.price_chain).take(1).collect();
        if twap == Twap::Follows {
            moved.extend(links(feed.twap_chain).take(1));
        }
        let mut stamped = Vec::new();
        for entry in links(feed.price_chain).chain(links(feed.twap_chain)) {
            if stamped.contains(&entry) {
                continue;
            }
            stamped.push(entry);
            let price = read_price(&feed.account.data, entry)?;
            let value = if moved.contains(&entry) {
                scale.apply(price.value)?
            } else {
                price.value
            };
            write_price(
                &mut feed.account.data,
                entry,
                ScopePrice {
                    value,
                    ..now.stamp(price)
                },
            )?;
        }
        self.fork.set_account(feed.address, feed.account)
    }

    /// The instruction that refreshes the reserve at `address`.
    fn refresh_reserve(&self, address: Address) -> Result<Instruction, ForkError> {
        let name = address.to_string();
        let account = self
            .fork
            .account(&address)
            .ok_or_else(|| layout(&name, "the reserve does not exist"))?;
        let info = ReserveInfo::from_account_data(to_key(address), &account.data)
            .map_err(|error| layout(&name, error))?;
        self.klend(refresh_reserve(&info))
    }

    /// A klend-interface instruction as the fork's, checked to call the fork's Kamino.
    fn klend(
        &self,
        instruction: solana_instruction_v2::Instruction,
    ) -> Result<Instruction, ForkError> {
        let instruction = from_v2(instruction);
        if instruction.program_id != self.fork.address("klend")? {
            return Err(layout("klend", "the interface targets another program id"));
        }
        Ok(instruction)
    }

    fn reserve_account(&self, reserve: KaminoReserve) -> Result<Account, ForkError> {
        let address = self.fork.address(reserve.name())?;
        let account = self
            .fork
            .account(&address)
            .ok_or_else(|| layout(reserve.name(), "the account does not exist"))?;
        if account.owner != self.fork.address("klend")? {
            return Err(layout(reserve.name(), "not owned by Kamino Lend"));
        }
        Ok(account)
    }

    /// The Scope account a reserve reads, and the chains it reads from it.
    fn feed(&self, reserve: KaminoReserve) -> Result<Feed, ForkError> {
        let state = *decode_reserve(reserve.name(), &self.reserve_account(reserve)?)?;
        let scope = state.config.token_info.scope_configuration;
        let address = to_address(scope.price_feed);
        let account = self
            .fork
            .account(&address)
            .ok_or_else(|| layout(reserve.name(), "its Scope account does not exist"))?;
        check_prices_account(&address, &account)?;
        Ok(Feed {
            address,
            account,
            price_chain: scope.price_chain,
            twap_chain: scope.twap_chain,
        })
    }

    fn now(&self) -> Result<Now, ForkError> {
        let clock = self.fork.clock();
        let unix_timestamp = u64::try_from(clock.unix_timestamp)
            .map_err(|_| ForkError::OutOfRange(format!("unix time {}", clock.unix_timestamp)))?;
        Ok(Now {
            slot: clock.slot,
            unix_timestamp,
        })
    }
}

/// Whether a price move takes the TWAP along.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Twap {
    Follows,
    Stays,
}

/// The fork's clock, as Scope stamps prices.
#[derive(Clone, Copy)]
struct Now {
    slot: u64,
    unix_timestamp: u64,
}

impl Now {
    fn stamp(self, price: ScopePrice) -> ScopePrice {
        ScopePrice {
            slot: self.slot,
            unix_timestamp: self.unix_timestamp,
            ..price
        }
    }
}

fn decode_reserve<'a>(name: &str, account: &'a Account) -> Result<&'a Reserve, ForkError> {
    from_account_data::<Reserve>(&account.data).map_err(|error| layout(name, error))
}

/// klend-interface's key type: it builds Solana 2.x instructions.
type Key = solana_pubkey_v2::Pubkey;

/// An address as klend-interface's key.
fn to_key(address: Address) -> Key {
    Key::new_from_array(address.to_bytes())
}

/// A klend-interface key as the fork's address.
fn to_address(key: Key) -> Address {
    Address::new_from_array(key.to_bytes())
}

/// A klend-interface instruction (Solana 2.x types) as the fork's.
fn from_v2(instruction: solana_instruction_v2::Instruction) -> Instruction {
    Instruction {
        program_id: to_address(instruction.program_id),
        accounts: instruction
            .accounts
            .into_iter()
            .map(|meta| AccountMeta {
                pubkey: to_address(meta.pubkey),
                is_signer: meta.is_signer,
                is_writable: meta.is_writable,
            })
            .collect(),
        data: instruction.data,
    }
}

fn layout(account: &str, reason: impl std::fmt::Display) -> ForkError {
    ForkError::Layout {
        account: account.to_owned(),
        reason: reason.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checks_pass_only_when_all_flags_are_set() {
        let checks = PriceChecks(0b01_1101);
        assert!(checks.passed(PriceChecks::LOADED));
        assert!(!checks.passed(PriceChecks::AGE));
        assert!(!checks.passed(PriceChecks::ALL));
        assert!(PriceChecks(0b11_1111).passed(PriceChecks::ALL));
    }
}
