//! Scope's `OraclePrices` account, where Kamino reads the prices of the JLP market's
//! reserves.
//!
//! A reserve's price is the product of a chain of up to four Scope price entries, and
//! its TWAP another chain; Kamino takes the oldest entry's timestamp as the price's age
//! (`programs/klend/src/utils/prices/scope.rs`).

use sha2::{Digest, Sha256};

use super::layout;
use crate::{Account, Address, ForkError};

/// The Scope oracle program: it owns the price accounts Kamino reads.
const SCOPE_PROGRAM: Address =
    Address::from_str_const("HFn8GnPADiny6XqUoWE8uRPPxb29ikn4yTuPa9MF2fWJ");

/// An 8-byte discriminator, the oracle mappings address, then 512 dated prices of 56
/// bytes each.
const PRICES_START: usize = 40;
const PRICE_LEN: usize = 56;
const PRICE_ENTRIES: usize = 512;
const PRICES_ACCOUNT_LEN: usize = PRICES_START + PRICE_LEN * PRICE_ENTRIES;
/// A dated price: value and decimal exponent, then the slot and unix time it was
/// published at, then 24 bytes Kamino does not read.
const VALUE_AT: usize = 0;
const EXP_AT: usize = 8;
const SLOT_AT: usize = 16;
const TIMESTAMP_AT: usize = 24;

/// One Scope price entry: what an oracle last published.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ScopePrice {
    /// The price is `value / 10^exp` dollars.
    pub value: u64,
    /// The number of decimals in `value`.
    pub exp: u64,
    /// The slot it was published at.
    pub slot: u64,
    /// The unix time it was published at.
    pub unix_timestamp: u64,
}

/// A Scope account a reserve reads, and the entries it reads from it.
pub(super) struct Feed {
    pub(super) address: Address,
    pub(super) account: Account,
    pub(super) price_chain: [u16; 4],
    pub(super) twap_chain: [u16; 4],
}

/// The entries of a chain: Kamino reads up to the first index past the price list.
pub(super) fn links(chain: [u16; 4]) -> impl Iterator<Item = usize> {
    chain
        .into_iter()
        .map(usize::from)
        .take_while(|entry| *entry < PRICE_ENTRIES)
}

pub(super) fn check_prices_account(address: &Address, account: &Account) -> Result<(), ForkError> {
    let name = address.to_string();
    if account.owner != SCOPE_PROGRAM {
        return Err(layout(&name, "not owned by Scope"));
    }
    if account.data.len() != PRICES_ACCOUNT_LEN {
        return Err(layout(
            &name,
            format!("{} bytes, not {PRICES_ACCOUNT_LEN}", account.data.len()),
        ));
    }
    let discriminator = Sha256::digest(b"account:OraclePrices");
    if account.data.get(..8) != discriminator.get(..8) {
        return Err(layout(&name, "not an OraclePrices account"));
    }
    Ok(())
}

pub(super) fn read_price(data: &[u8], entry: usize) -> Result<ScopePrice, ForkError> {
    let start = entry_start(entry)?;
    let field = |at: usize| -> Result<u64, ForkError> {
        start
            .checked_add(at)
            .and_then(|from| data.get(from..from.checked_add(8)?))
            .and_then(|bytes| bytes.try_into().ok())
            .map(u64::from_le_bytes)
            .ok_or_else(|| layout("Scope prices", format!("entry {entry} is out of bounds")))
    };
    Ok(ScopePrice {
        value: field(VALUE_AT)?,
        exp: field(EXP_AT)?,
        slot: field(SLOT_AT)?,
        unix_timestamp: field(TIMESTAMP_AT)?,
    })
}

pub(super) fn write_price(
    data: &mut [u8],
    entry: usize,
    price: ScopePrice,
) -> Result<(), ForkError> {
    let start = entry_start(entry)?;
    for (at, value) in [
        (VALUE_AT, price.value),
        (EXP_AT, price.exp),
        (SLOT_AT, price.slot),
        (TIMESTAMP_AT, price.unix_timestamp),
    ] {
        start
            .checked_add(at)
            .and_then(|from| data.get_mut(from..from.checked_add(8)?))
            .ok_or_else(|| layout("Scope prices", format!("entry {entry} is out of bounds")))?
            .copy_from_slice(&value.to_le_bytes());
    }
    Ok(())
}

fn entry_start(entry: usize) -> Result<usize, ForkError> {
    entry
        .checked_mul(PRICE_LEN)
        .and_then(|offset| offset.checked_add(PRICES_START))
        .filter(|_| entry < PRICE_ENTRIES)
        .ok_or_else(|| layout("Scope prices", format!("no entry {entry}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chains_end_at_the_first_index_past_the_price_list() {
        assert_eq!(
            links([416, u16::MAX, u16::MAX, u16::MAX]).collect::<Vec<_>>(),
            [416]
        );
        assert_eq!(links([3, 7, 512, 9]).collect::<Vec<_>>(), [3, 7]);
        assert_eq!(links([u16::MAX; 4]).count(), 0);
    }

    #[test]
    fn prices_round_trip_through_their_entry() {
        let mut data = vec![0; PRICES_ACCOUNT_LEN];
        let price = ScopePrice {
            value: 351_840_000,
            exp: 8,
            slot: 477_117_164,
            unix_timestamp: 1_796_332_298,
        };
        write_price(&mut data, 511, price).unwrap();
        assert_eq!(read_price(&data, 511).unwrap(), price);
        // Entry 511 is the last 56 bytes but 24 that Kamino does not read.
        assert_eq!(
            data[PRICES_ACCOUNT_LEN - PRICE_LEN..][..8],
            351_840_000_u64.to_le_bytes()
        );
        assert!(read_price(&data, 512).is_err());
    }
}
