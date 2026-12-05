//! Phoenix's perp asset map, read for a market's oracle prices (ADR 0009, amendment of
//! 2026-12-05).
//!
//! A reduction limits each order by the market's index price: the median of the prices
//! Phoenix's oracles last wrote for its asset ([`super::reduce::index_price`]). Phoenix keeps
//! them in its perp asset map. Only Eternal writes the account, and only its oracle
//! authority's updates write the prices: no trade moves them. Hawkeye's `ViewBbo` reports the
//! same median, for about 300,000 compute units a market, and a reduction of three markets
//! ran out of a transaction's 1.4 million on the fork. Reading the map costs a few thousand.
//!
//! The account (`phoenix-rise-accounts` 0.15.0, `perp_asset_map`; the tests check every
//! offset against its views):
//! - a header of 48 bytes: the discriminant at 0, then a sequence number, the number of
//!   assets, and how many of the map's entries are in use, a `u32` at 32;
//! - 1,024 entries of 1,584 bytes from 48, of which the first as many as are in use count. An
//!   entry is the asset's symbol, 16 bytes, then its metadata. From the entry's start:
//!   - the oracles' last prices, five from 48: each the slot it was written in, then the
//!     price in ticks, both `u64`; a price of zero was never written;
//!   - the oracles' stale threshold, in slots, a `u64` at 136;
//!   - each oracle's divergence score, a byte at 656 and every 40 bytes after;
//!   - how many fresh prices Phoenix needs, a byte at 826;
//!   - the market's order book at 920, and its asset id: a `u16` at 960, and its upper half
//!     at 964;
//!   - whether the entry is a tombstone, a byte at 1,466, not zero for one;
//!   - its variant, its last byte: zero for a perp market, the only one read here.
//!
//! The map holds every market of Phoenix, 116 entries on the snapshot of 2026-12-03. A
//! market's entry is found by its order book and asset id, which the venue's configuration
//! pins: the scan reads 32 bytes of each entry before it.

use core::ops::Range;

use phoenix_rise_ix::sha2_const;
use pinocchio::pubkey::Pubkey;

use super::error::PhoenixError;

/// Phoenix's discriminant of the perp asset map, its first eight bytes.
pub const ASSET_MAP_DISCRIMINANT: [u8; 8] = sha2_const(b"account:perp_asset_map").to_le_bytes();
/// How many entries the map has room for.
pub const ASSET_MAP_CAPACITY: u32 = 1024;
/// Where the entries begin, after the header: [`ASSET_MAP_CAPACITY`] of [`ENTRY_LEN`] bytes, the
/// first of them in use, as many as the header counts ([`ENTRIES_USED`]).
pub const ENTRIES_AT: usize = 48;
/// The size of an entry.
pub const ENTRY_LEN: usize = 1584;
/// The size of the account.
pub const ASSET_MAP_LEN: usize = ENTRIES_AT + ENTRY_LEN * ASSET_MAP_CAPACITY as usize;

/// Where the header keeps how many entries are in use, a `u32`.
pub const ENTRIES_USED: Range<usize> = 32..36;

/// How many oracles a market has at most.
pub const MAX_ORACLES: usize = 5;
/// Where an entry keeps its oracles' last prices: [`MAX_ORACLES`] of [`ORACLE_PRICE_LEN`]
/// bytes, in Phoenix's order of its oracles.
pub const ORACLE_PRICES_AT: usize = 48;
/// The size of an oracle's last price: the slot it was written in, then the price in ticks.
pub const ORACLE_PRICE_LEN: usize = 16;
/// Where an entry keeps its oracles' stale threshold, in slots.
pub const STALE_THRESHOLD: Range<usize> = 136..144;
/// Where an entry keeps the first oracle's divergence score; the others' follow every
/// [`ORACLE_DATA_LEN`] bytes.
pub const DIVERGENCE_SCORES_AT: usize = 656;
/// The size of an oracle's data: its address, its divergence score and padding.
pub const ORACLE_DATA_LEN: usize = 40;
/// Where an entry keeps how many fresh prices Phoenix needs.
pub const QUORUM_AT: usize = 826;
/// Where an entry keeps its market's order book.
pub const ORDERBOOK: Range<usize> = 920..952;
/// Where an entry keeps the lower half of its asset id.
pub const ASSET_ID_LOWER: Range<usize> = 960..962;
/// Where an entry keeps the upper half of its asset id.
pub const ASSET_ID_UPPER: Range<usize> = 964..966;
/// Where an entry keeps whether it is a tombstone: not zero for one.
pub const TOMBSTONE_AT: usize = 1466;
/// Where an entry keeps its variant: [`PERP`] for a perp market's.
pub const VARIANT_AT: usize = ENTRY_LEN - 1;
/// The variant of a perp market's entry.
pub const PERP: u8 = 0;

/// What one of a market's oracles last wrote.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct OraclePrice {
    /// The slot it was written in.
    pub slot: u64,
    /// The price, in the market's ticks; zero if the oracle never wrote one.
    pub ticks: u64,
    /// Whether Phoenix scores the oracle as divergent: its divergence score is not zero.
    pub divergent: bool,
}

/// A market's oracle prices, as Phoenix's perp asset map keeps them.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Oracles {
    /// What each of the market's oracles last wrote, in Phoenix's order.
    pub prices: [OraclePrice; MAX_ORACLES],
    /// How old a price may be to be fresh, in slots, by Phoenix's rule.
    pub stale_threshold: u64,
    /// How many fresh prices Phoenix needs to form the index.
    pub quorum: u8,
}

/// Phoenix's perp asset map, checked for its size, its discriminant and the entries in use.
#[derive(Clone, Copy, Debug)]
pub struct AssetMap<'a> {
    /// The entries in use, from the first.
    entries: &'a [[u8; ENTRY_LEN]],
}

impl<'a> AssetMap<'a> {
    /// Reads the perp asset map from its data.
    ///
    /// # Errors
    /// [`PhoenixError::WrongExchangeAccount`] unless the data is the map's size, starts with
    /// its discriminant, and has no more entries in use than room for them.
    pub fn new(data: &'a [u8]) -> Result<Self, PhoenixError> {
        if data.len() != ASSET_MAP_LEN || data.get(..8) != Some(&ASSET_MAP_DISCRIMINANT[..]) {
            return Err(PhoenixError::WrongExchangeAccount);
        }
        let entries = data
            .get(ENTRIES_USED)
            .and_then(|bytes| <[u8; 4]>::try_from(bytes).ok())
            .map(u32::from_le_bytes)
            .filter(|used| *used <= ASSET_MAP_CAPACITY)
            .and_then(|used| usize::try_from(used).ok())
            .and_then(|used| used.checked_mul(ENTRY_LEN))
            .and_then(|len| len.checked_add(ENTRIES_AT))
            .and_then(|end| data.get(ENTRIES_AT..end))
            .ok_or(PhoenixError::WrongExchangeAccount)?;
        // Whole entries: the length is a multiple of an entry's.
        let (entries, _) = entries.as_chunks();
        Ok(Self { entries })
    }

    /// The oracle prices of the perp market whose order book is `orderbook` and whose asset
    /// is `asset_id`, from its entry: one in use, not a tombstone, a perp market's. `None` if
    /// no entry is the market's.
    ///
    /// # Errors
    /// [`PhoenixError::WrongExchangeAccount`] never, for data [`Self::new`] accepted.
    pub fn oracles(
        &self,
        orderbook: &Pubkey,
        asset_id: u32,
    ) -> Result<Option<Oracles>, PhoenixError> {
        self.entries
            .iter()
            .find(|entry| is_market(entry, orderbook, asset_id))
            .map(read_oracles)
            .transpose()
    }
}

/// Whether `entry` is the perp market of `orderbook` and `asset_id`, and not a tombstone.
fn is_market(entry: &[u8; ENTRY_LEN], orderbook: &Pubkey, asset_id: u32) -> bool {
    entry.get(ORDERBOOK) == Some(&orderbook[..])
        && entry.get(VARIANT_AT) == Some(&PERP)
        && entry.get(TOMBSTONE_AT) == Some(&0)
        && asset_id_of(entry) == Some(asset_id)
}

/// The asset id of `entry`: its two halves, lower first.
fn asset_id_of(entry: &[u8; ENTRY_LEN]) -> Option<u32> {
    let [l0, l1] = entry.get(ASSET_ID_LOWER)?.try_into().ok()?;
    let [u0, u1] = entry.get(ASSET_ID_UPPER)?.try_into().ok()?;
    Some(u32::from_le_bytes([l0, l1, u0, u1]))
}

/// The oracle prices `entry` keeps.
fn read_oracles(entry: &[u8; ENTRY_LEN]) -> Result<Oracles, PhoenixError> {
    let mut oracles = Oracles {
        stale_threshold: u64_at(entry, STALE_THRESHOLD.start)?,
        quorum: byte_at(entry, QUORUM_AT)?,
        ..Oracles::default()
    };
    for (oracle, price) in (0..MAX_ORACLES).zip(&mut oracles.prices) {
        let at = oracle
            .checked_mul(ORACLE_PRICE_LEN)
            .and_then(|offset| offset.checked_add(ORACLE_PRICES_AT))
            .ok_or(PhoenixError::WrongExchangeAccount)?;
        let score_at = oracle
            .checked_mul(ORACLE_DATA_LEN)
            .and_then(|offset| offset.checked_add(DIVERGENCE_SCORES_AT))
            .ok_or(PhoenixError::WrongExchangeAccount)?;
        *price = OraclePrice {
            slot: u64_at(entry, at)?,
            ticks: u64_at(
                entry,
                at.checked_add(8)
                    .ok_or(PhoenixError::WrongExchangeAccount)?,
            )?,
            divergent: byte_at(entry, score_at)? != 0,
        };
    }
    Ok(oracles)
}

/// The little-endian `u64` at `at` in `data`.
fn u64_at(data: &[u8], at: usize) -> Result<u64, PhoenixError> {
    data.get(at..)
        .and_then(<[u8]>::first_chunk::<8>)
        .map(|bytes| u64::from_le_bytes(*bytes))
        .ok_or(PhoenixError::WrongExchangeAccount)
}

/// The byte at `at` in `data`.
fn byte_at(data: &[u8], at: usize) -> Result<u8, PhoenixError> {
    data.get(at)
        .copied()
        .ok_or(PhoenixError::WrongExchangeAccount)
}

/// Perp asset maps as Phoenix writes them, for the tests here. The integration tests and the
/// fork write theirs at the constants above, which the tests here check against
/// `phoenix-rise-accounts`.
#[cfg(test)]
mod test_map {
    use super::*;

    /// A market's entry: its symbol, order book, asset id and oracles.
    #[derive(Clone, Copy, Debug)]
    pub(crate) struct Entry {
        pub(crate) symbol: &'static str,
        pub(crate) orderbook: Pubkey,
        pub(crate) asset_id: u32,
        pub(crate) oracles: Oracles,
        pub(crate) tombstone: bool,
        pub(crate) variant: u8,
    }

    impl Entry {
        /// A perp market's entry in use.
        pub(crate) fn perp(
            symbol: &'static str,
            orderbook: Pubkey,
            asset_id: u32,
            oracles: Oracles,
        ) -> Self {
            Self {
                symbol,
                orderbook,
                asset_id,
                oracles,
                tombstone: false,
                variant: PERP,
            }
        }
    }

    /// A map whose entries in use are `entries`, in order.
    pub(crate) fn with(entries: &[Entry]) -> Vec<u8> {
        let mut data = vec![0; ASSET_MAP_LEN];
        data[..8].copy_from_slice(&ASSET_MAP_DISCRIMINANT);
        let used = u32::try_from(entries.len()).unwrap();
        data[ENTRIES_USED].copy_from_slice(&used.to_le_bytes());
        for (index, entry) in entries.iter().enumerate() {
            let start = ENTRIES_AT.strict_add(index.strict_mul(ENTRY_LEN));
            write(&mut data[start..start.strict_add(ENTRY_LEN)], entry);
        }
        data
    }

    /// Writes `entry` into `bytes`, an entry's.
    pub(crate) fn write(bytes: &mut [u8], entry: &Entry) {
        bytes[..entry.symbol.len()].copy_from_slice(entry.symbol.as_bytes());
        for (oracle, price) in entry.oracles.prices.iter().enumerate() {
            let at = ORACLE_PRICES_AT.strict_add(oracle.strict_mul(ORACLE_PRICE_LEN));
            bytes[at..at.strict_add(8)].copy_from_slice(&price.slot.to_le_bytes());
            bytes[at.strict_add(8)..at.strict_add(16)].copy_from_slice(&price.ticks.to_le_bytes());
            let score_at = DIVERGENCE_SCORES_AT.strict_add(oracle.strict_mul(ORACLE_DATA_LEN));
            bytes[score_at] = u8::from(price.divergent);
        }
        bytes[STALE_THRESHOLD].copy_from_slice(&entry.oracles.stale_threshold.to_le_bytes());
        bytes[QUORUM_AT] = entry.oracles.quorum;
        bytes[ORDERBOOK].copy_from_slice(&entry.orderbook);
        let [l0, l1, u0, u1] = entry.asset_id.to_le_bytes();
        bytes[ASSET_ID_LOWER].copy_from_slice(&[l0, l1]);
        bytes[ASSET_ID_UPPER].copy_from_slice(&[u0, u1]);
        bytes[TOMBSTONE_AT] = u8::from(entry.tombstone);
        bytes[VARIANT_AT] = entry.variant;
    }
}

#[cfg(test)]
#[allow(
    clippy::arithmetic_side_effects,
    reason = "offsets of Phoenix's types and test values far inside their types"
)]
mod tests {
    use core::mem::{offset_of, size_of};

    use phoenix_rise_accounts::discriminants::PhoenixAccount;
    use phoenix_rise_accounts::perp_asset_map::{
        MarkPrice, OracleData, PerpAssetMap, PriceComponent, SpotPriceComponent, TicksAtSlot,
    };
    use proptest::prelude::*;

    use super::test_map::{self, Entry};
    use super::*;

    const SOL: Pubkey = [11; 32];
    const ETH: Pubkey = [22; 32];
    const BTC: Pubkey = [33; 32];

    /// Oracles that differ in every field, so that a misplaced offset reads another's.
    fn oracles(seed: u64) -> Oracles {
        let mut oracles = Oracles {
            stale_threshold: 50 + seed,
            quorum: u8::try_from(seed % 5).unwrap(),
            ..Oracles::default()
        };
        for (oracle, price) in (0_u64..).zip(&mut oracles.prices) {
            *price = OraclePrice {
                slot: 477_144_285 - 7 * oracle - seed,
                ticks: 7_019 + 11 * oracle + seed,
                divergent: (oracle + seed).is_multiple_of(3),
            };
        }
        oracles
    }

    /// The entries `phoenix-rise-accounts` reads from `data`: its iterator's, which skips
    /// tombstones and spot collateral, with what this program reads of each.
    fn phoenix_reads(data: &[u8]) -> Vec<(String, Pubkey, u32, Oracles)> {
        let map = PerpAssetMap::try_from_account_bytes(data).expect("Phoenix reads the map");
        map.iter()
            .map(|entry| {
                let entry = entry.expect("Phoenix reads the entry");
                let mark = &entry.metadata.oracle_price().mark_price;
                let params = entry.metadata.static_market_params();
                let mut oracles = Oracles {
                    stale_threshold: mark.spot_price_component.stale_threshold,
                    quorum: mark.min_oracle_responses,
                    ..Oracles::default()
                };
                let spot = &mark.spot_price_component.last_exchange_spot_price;
                for ((price, spot), data) in
                    oracles.prices.iter_mut().zip(spot).zip(&mark.oracle_data)
                {
                    *price = OraclePrice {
                        slot: spot.slot,
                        ticks: u64::from(spot.ticks),
                        divergent: data.divergence_score != 0,
                    };
                }
                (
                    entry.symbol.as_str().to_owned(),
                    params.market_account,
                    params.asset_id(),
                    oracles,
                )
            })
            .collect()
    }

    #[test]
    fn the_layout_is_phoenixs() {
        assert_eq!(
            ASSET_MAP_DISCRIMINANT,
            PhoenixAccount::PerpAssetMap.discriminant()
        );
        assert_eq!(ASSET_MAP_LEN, 1_622_064);
        // The offsets Phoenix's own types give, past the entry's symbol and the price
        // component's sequence number.
        let mark_at = 16 + offset_of!(PriceComponent, mark_price);
        let spot_at = mark_at + offset_of!(MarkPrice, spot_price_component);
        assert_eq!(
            ORACLE_PRICES_AT,
            spot_at + offset_of!(SpotPriceComponent, last_exchange_spot_price)
        );
        assert_eq!(ORACLE_PRICE_LEN, size_of::<TicksAtSlot>());
        assert_eq!(offset_of!(TicksAtSlot, slot), 0);
        assert_eq!(offset_of!(TicksAtSlot, ticks), 8);
        assert_eq!(
            STALE_THRESHOLD.start,
            spot_at + offset_of!(SpotPriceComponent, stale_threshold)
        );
        assert_eq!(
            DIVERGENCE_SCORES_AT,
            mark_at + offset_of!(MarkPrice, oracle_data) + offset_of!(OracleData, divergence_score)
        );
        assert_eq!(ORACLE_DATA_LEN, size_of::<OracleData>());
        assert_eq!(
            QUORUM_AT,
            mark_at + offset_of!(MarkPrice, min_oracle_responses)
        );

        // The rest is private to Phoenix's types: its views read back what the map holds.
        let entries = [
            Entry::perp("SOL", SOL, 0, oracles(1)),
            Entry::perp("BTC", BTC, 1, oracles(2)),
            Entry {
                tombstone: true,
                ..Entry::perp("OLD", [44; 32], 3, oracles(3))
            },
            Entry {
                variant: 1,
                ..Entry::perp("USDT", [55; 32], 0xFFFE_0001, oracles(4))
            },
            Entry::perp("ETH", ETH, 0x0002_0002, oracles(5)),
        ];
        let data = test_map::with(&entries);
        assert_eq!(
            phoenix_reads(&data),
            [
                ("SOL".to_owned(), SOL, 0, oracles(1)),
                ("BTC".to_owned(), BTC, 1, oracles(2)),
                ("ETH".to_owned(), ETH, 0x0002_0002, oracles(5)),
            ]
        );
        let map = AssetMap::new(&data).unwrap();
        assert_eq!(map.oracles(&SOL, 0), Ok(Some(oracles(1))));
        assert_eq!(map.oracles(&BTC, 1), Ok(Some(oracles(2))));
        assert_eq!(map.oracles(&ETH, 0x0002_0002), Ok(Some(oracles(5))));
    }

    #[test]
    fn a_market_is_its_order_book_and_asset_in_a_perp_entry_in_use() {
        let mut entries = vec![
            Entry::perp("SOL", SOL, 0, oracles(1)),
            Entry {
                tombstone: true,
                ..Entry::perp("ETH", ETH, 2, oracles(2))
            },
            Entry {
                variant: 1,
                ..Entry::perp("BTC", BTC, 1, oracles(3))
            },
        ];
        let data = test_map::with(&entries);
        let map = AssetMap::new(&data).unwrap();
        assert_eq!(map.oracles(&SOL, 0), Ok(Some(oracles(1))));
        // Another asset at the order book, or the order book of another market.
        assert_eq!(map.oracles(&SOL, 2), Ok(None));
        assert_eq!(map.oracles(&[0; 32], 0), Ok(None));
        // A tombstone, and spot collateral.
        assert_eq!(map.oracles(&ETH, 2), Ok(None));
        assert_eq!(map.oracles(&BTC, 1), Ok(None));

        // An entry past those in use is not read, whatever it holds.
        entries.push(Entry::perp("JUP", [66; 32], 9, oracles(4)));
        let mut data = test_map::with(&entries);
        data[ENTRIES_USED].copy_from_slice(&3_u32.to_le_bytes());
        let map = AssetMap::new(&data).unwrap();
        assert_eq!(map.oracles(&[66; 32], 9), Ok(None));
        // The first of two entries of a market counts, as Phoenix's never has two.
        let twice = test_map::with(&[
            Entry::perp("SOL", SOL, 0, oracles(1)),
            Entry::perp("SOL", SOL, 0, oracles(2)),
        ]);
        assert_eq!(
            AssetMap::new(&twice).unwrap().oracles(&SOL, 0),
            Ok(Some(oracles(1)))
        );
    }

    #[test]
    fn a_map_that_does_not_read_as_phoenixs_is_refused() {
        let data = test_map::with(&[Entry::perp("SOL", SOL, 0, oracles(1))]);
        let refused = Err(PhoenixError::WrongExchangeAccount);
        assert_eq!(AssetMap::new(&data[..ASSET_MAP_LEN - 1]).map(drop), refused);
        let mut long = data.clone();
        long.push(0);
        assert_eq!(AssetMap::new(&long).map(drop), refused);
        assert_eq!(AssetMap::new(&[]).map(drop), refused);
        let mut other = data.clone();
        other[0] ^= 1;
        assert_eq!(AssetMap::new(&other).map(drop), refused);
        // More entries in use than room for them; all of them is the map's full.
        let mut full = data.clone();
        full[ENTRIES_USED].copy_from_slice(&ASSET_MAP_CAPACITY.to_le_bytes());
        assert!(AssetMap::new(&full).is_ok());
        let mut over = data;
        over[ENTRIES_USED].copy_from_slice(&(ASSET_MAP_CAPACITY + 1).to_le_bytes());
        assert_eq!(AssetMap::new(&over).map(drop), refused);
        over[ENTRIES_USED].copy_from_slice(&u32::MAX.to_le_bytes());
        assert_eq!(AssetMap::new(&over).map(drop), refused);
    }

    proptest! {
        #![proptest_config(ProptestConfig::with_cases(64))]

        /// Whatever an entry holds, this program reads what Phoenix's views read.
        #[test]
        fn an_entry_reads_as_phoenix_reads_it(
            prices in proptest::array::uniform5((any::<u64>(), any::<u64>(), any::<u8>())),
            stale_threshold in any::<u64>(),
            quorum in any::<u8>(),
            asset_id in any::<u32>(),
            orderbook in any::<[u8; 32]>(),
        ) {
            let mut oracles = Oracles { stale_threshold, quorum, ..Oracles::default() };
            for (price, (slot, ticks, score)) in oracles.prices.iter_mut().zip(prices) {
                *price = OraclePrice { slot, ticks, divergent: score != 0 };
            }
            let mut data = test_map::with(&[Entry::perp("SOL", orderbook, asset_id, oracles)]);
            // Any score but zero is divergent: the map holds the score itself.
            for (oracle, (_, _, score)) in prices.iter().enumerate() {
                data[ENTRIES_AT + DIVERGENCE_SCORES_AT + oracle * ORACLE_DATA_LEN] = *score;
            }
            let read = AssetMap::new(&data).unwrap().oracles(&orderbook, asset_id);
            prop_assert_eq!(read, Ok(Some(oracles)));
            prop_assert_eq!(
                phoenix_reads(&data),
                vec![("SOL".to_owned(), orderbook, asset_id, oracles)]
            );
        }
    }
}
