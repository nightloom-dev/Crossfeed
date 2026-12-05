//! The Phoenix venue as the program's instructions receive it on the host: a trader account
//! Phoenix registered for the Ballast account, three markets with made-up addresses and
//! Phoenix's layouts built by `phoenix-rise-accounts`, the exchange's accounts at their real
//! addresses, the account's token accounts, and what Hawkeye's views return, built with
//! `phoenix-rise-ix`'s own types: a trader's margin, its position in an asset.
//!
//! Phoenix's perp asset map, where a reduction reads the markets' oracle prices, is built at
//! the offsets `venues::phoenix::asset_map` reads, which its tests check against
//! `phoenix-rise-accounts` ([`asset_map`]). Elsewhere the program reads nothing of the map,
//! and a stand-in at its address serves.
//!
//! Off-chain a CPI does nothing, so Phoenix changes nothing here: a withdrawal reads as queued,
//! and a test queues what each view would have returned ([`super::TestEnv::will_return`]).

use ballast_program::instruction::AccountSpec;
use ballast_program::state::BallastAccount;
use ballast_program::venues::phoenix::address::{
    ACTIVE_TRADER_BUFFER, EMBER, EMBER_STATE, EMBER_VAULT, ETERNAL, GLOBAL_CONFIG,
    GLOBAL_TRADER_INDEX, GLOBAL_VAULT, HAWKEYE, LOG_AUTHORITY, MAX_POSITIONS, PERP_ASSET_MAP,
    PHOENIX_USDC_MINT, SPL_TOKEN, SPLINE_SEED, TRADER_PDA_INDEX, TRADER_SUBACCOUNT, USDC_MINT,
    WITHDRAW_QUEUE,
};
use ballast_program::venues::phoenix::asset_map::{
    ASSET_ID_LOWER, ASSET_ID_UPPER, ASSET_MAP_DISCRIMINANT, ASSET_MAP_LEN, DIVERGENCE_SCORES_AT,
    ENTRIES_AT, ENTRIES_USED, ENTRY_LEN, MAX_ORACLES, ORACLE_DATA_LEN, ORACLE_PRICE_LEN,
    ORACLE_PRICES_AT, ORDERBOOK, OraclePrice, Oracles, QUORUM_AT, STALE_THRESHOLD,
};
use ballast_program::venues::phoenix::{MAX_MARKETS, PhoenixConfig, PhoenixMarket};
use bytemuck::Zeroable;
use phoenix_rise_accounts::PhoenixAccount;
use phoenix_rise_accounts::orderbook::OrderbookHeader;
use phoenix_rise_accounts::trader::TraderHeader;
use phoenix_rise_ix::hawkeye::{HAWKEYE_RETURN_VERSION, ViewAssetReturn, ViewMarginReturn};
use phoenix_rise_ix::sha2_const;
use pinocchio::pubkey::Pubkey;
use solana_address::Address;

use super::fixtures::{ACCOUNT, program};
use super::{Account, TestEnv};

/// The Ballast account's trader account.
pub const TRADER: Pubkey = [0x70; 32];

/// A market of the fixtures.
#[derive(Clone, Copy, Debug)]
pub struct Market {
    pub orderbook: Pubkey,
    /// Phoenix's id of the market's asset.
    pub asset_id: u32,
}

/// The markets, in the order an instruction pins them: SOL, BTC and ETH, with Phoenix's ids of
/// their assets.
pub const MARKETS: [Market; MAX_MARKETS] = [
    Market {
        orderbook: [0x81; 32],
        asset_id: 0,
    },
    Market {
        orderbook: [0x83; 32],
        asset_id: 1,
    },
    Market {
        orderbook: [0x85; 32],
        asset_id: 2,
    },
];

impl Market {
    /// The market's splines: Phoenix's address of `[SPLINE_SEED, order book]`, as the Solana
    /// SDK finds it.
    pub fn splines(&self) -> Pubkey {
        let (address, _) = Address::find_program_address(
            &[SPLINE_SEED, &self.orderbook],
            &Address::new_from_array(ETERNAL),
        );
        address.to_bytes()
    }

    /// The market as a configuration pins it.
    pub fn pinned(&self) -> PhoenixMarket {
        PhoenixMarket::new(self.orderbook, self.splines(), self.asset_id)
    }

    /// The market's order book, as Phoenix writes its header.
    pub fn orderbook_account(&self) -> Account {
        let mut header = OrderbookHeader::zeroed();
        header.discriminant = u64::from_le_bytes(PhoenixAccount::Orderbook.discriminant());
        header.asset_id = self.asset_id;
        Account::owned(
            self.orderbook,
            ETERNAL,
            bytemuck::bytes_of(&header).to_vec(),
        )
    }

    /// The market's splines.
    pub fn splines_account(&self) -> Account {
        Account::owned(self.splines(), ETERNAL, vec![0; 64])
    }
}

/// A trader account's data as Phoenix registers it for `authority`, with room for
/// `max_positions`; `edit` then changes the header.
pub fn trader_data_with(
    authority: &Pubkey,
    max_positions: u32,
    edit: impl FnOnce(&mut TraderHeader),
) -> Vec<u8> {
    let mut header = TraderHeader::zeroed();
    header.discriminant = u64::from_le_bytes(PhoenixAccount::Trader.discriminant());
    header.key = TRADER;
    header.authority = *authority;
    header.max_positions = max_positions;
    header.trader_pda_index = TRADER_PDA_INDEX;
    header.trader_subaccount_index = TRADER_SUBACCOUNT;
    edit(&mut header);
    let mut data = bytemuck::bytes_of(&header).to_vec();
    // The positions follow the header; the program reads none of them.
    data.resize(1_520, 0);
    data
}

/// The fixtures' Ballast account's trader account, as Phoenix registers it.
pub fn trader_account() -> Account {
    trader_account_of(&ACCOUNT)
}

/// The trader account Phoenix registers for the Ballast account at `ballast`.
pub fn trader_account_of(ballast: &Pubkey) -> Account {
    Account::owned(
        TRADER,
        ETERNAL,
        trader_data_with(ballast, u32::try_from(MAX_POSITIONS).unwrap(), |_| {}),
    )
}

/// The accounts of `accounts::Open`, in its order, pinning the first `markets` of [`MARKETS`];
/// the places of the others hold this program's address.
pub fn open(markets: usize) -> Vec<Account> {
    let mut accounts = vec![trader_account()];
    for (at, market) in MARKETS.iter().enumerate() {
        if at < markets {
            accounts.extend([market.orderbook_account(), market.splines_account()]);
        } else {
            accounts.extend([program(), program()]);
        }
    }
    accounts
}

/// The configuration [`open`] pins with `markets` markets.
pub fn config(markets: usize) -> PhoenixConfig {
    let pinned: Vec<PhoenixMarket> = MARKETS[..markets].iter().map(Market::pinned).collect();
    PhoenixConfig::new(TRADER, &pinned).unwrap()
}

/// `state` with Phoenix opened on the three markets.
pub fn opened(mut state: BallastAccount) -> BallastAccount {
    state.open_venue(&config(MAX_MARKETS)).unwrap();
    state
}

/// The account's USDC token account.
pub const USDC_ACCOUNT: Pubkey = [0x71; 32];
/// The account's token account of Phoenix's wrapped USDC.
pub const PHOENIX_USDC_ACCOUNT: Pubkey = [0x72; 32];
/// What the account holds of USDC in the fixtures, in base units: $1,000.
pub const USDC_HELD: u64 = 1_000_000_000;
/// What it holds of Phoenix's wrapped USDC: $25, paid since a queued withdrawal.
pub const PHOENIX_USDC_HELD: u64 = 25_000_000;

/// The accounts of an operation that lists `specs`, as the fixtures hold them for their
/// Ballast account: the account each entry names, writable where the entry says. An order or
/// a cancellation goes to `market`.
pub fn accounts(specs: &[AccountSpec], market: &Market) -> Vec<Account> {
    accounts_of(&ACCOUNT, specs, market)
}

/// As [`accounts`], for the Ballast account at `ballast`: the token accounts and the trader
/// account are its own.
pub fn accounts_of(ballast: &Pubkey, specs: &[AccountSpec], market: &Market) -> Vec<Account> {
    specs
        .iter()
        .map(|spec| {
            let account = named(spec.name, ballast, market);
            if spec.writable {
                account.writable()
            } else {
                account.read_only()
            }
        })
        .collect()
}

/// The fixtures' account of the name a Phoenix group gives it, for the Ballast account at
/// `ballast`. The order book and splines of `market` for an order on one market; those of
/// the market at their place in [`MARKETS`] for an order on every market (`orderbook_0`, ...).
fn named(name: &str, ballast: &Pubkey, market: &Market) -> Account {
    let exchange = |key| Account::owned(key, ETERNAL, vec![0; 64]);
    match name {
        "ember" => Account::program(EMBER),
        "ember_state" => Account::owned(EMBER_STATE, EMBER, vec![0; 64]),
        "usdc_mint" => Account::mint(USDC_MINT),
        "phoenix_usdc_mint" => Account::mint(PHOENIX_USDC_MINT),
        "usdc_account" => Account::token(USDC_ACCOUNT, USDC_MINT, *ballast, USDC_HELD),
        "phoenix_usdc_account" => Account::token(
            PHOENIX_USDC_ACCOUNT,
            PHOENIX_USDC_MINT,
            *ballast,
            PHOENIX_USDC_HELD,
        ),
        "ember_vault" => Account::token(EMBER_VAULT, USDC_MINT, EMBER_STATE, u64::MAX / 2),
        "token_program" => Account::program(SPL_TOKEN),
        "eternal" => Account::program(ETERNAL),
        "log_authority" => Account::nothing(LOG_AUTHORITY),
        "global_config" => exchange(GLOBAL_CONFIG),
        "perp_asset_map" => exchange(PERP_ASSET_MAP),
        "global_trader_index" => exchange(GLOBAL_TRADER_INDEX),
        "active_trader_buffer" => exchange(ACTIVE_TRADER_BUFFER),
        "withdraw_queue" => exchange(WITHDRAW_QUEUE),
        "global_vault" => {
            Account::token(GLOBAL_VAULT, PHOENIX_USDC_MINT, GLOBAL_CONFIG, u64::MAX / 2)
        }
        "trader_account" => trader_account_of(ballast),
        "orderbook" => market.orderbook_account(),
        "splines" => market.splines_account(),
        "hawkeye" => Account::program(HAWKEYE),
        _ => match name.split_once('_') {
            Some(("orderbook", at)) => MARKETS[at.parse::<usize>().unwrap()].orderbook_account(),
            Some(("splines", at)) => MARKETS[at.parse::<usize>().unwrap()].splines_account(),
            _ => unreachable!("no Phoenix fixture named {name}"),
        },
    }
}

/// A trader's margin as Hawkeye's `ViewMargin` would return it, in dollars: `equity` of
/// effective collateral against a maintenance margin of `maintenance` and twice that of
/// initial margin, with `positions` positions; everything above the initial margin
/// withdrawable.
pub fn margin(equity: i64, maintenance: u64, positions: u16) -> ViewMarginReturn {
    let micros = |dollars: i64| dollars * 1_000_000;
    let maintenance = micros(i64::try_from(maintenance).unwrap());
    let initial = 2 * maintenance;
    let free = micros(equity) - initial;
    ViewMarginReturn {
        magic: sha2_const(b"return:phoenix_hawkeye_margin"),
        version: HAWKEYE_RETURN_VERSION,
        position_count: positions,
        collateral_quote_lots: micros(equity),
        effective_collateral_quote_lots: micros(equity),
        free_collateral_quote_lots: free,
        withdrawable_collateral_quote_lots: u64::try_from(free.max(0)).unwrap(),
        initial_margin_quote_lots: u64::try_from(initial).unwrap(),
        maintenance_margin_quote_lots: u64::try_from(maintenance).unwrap(),
        ..ViewMarginReturn::default()
    }
}

/// A position in `market`'s asset as Hawkeye's `ViewMarginForAsset` would return it: a long
/// worth `value` dollars at the mark, or no position if `value` is zero.
pub fn position(market: &Market, value: i64) -> ViewAssetReturn {
    ViewAssetReturn {
        magic: sha2_const(b"return:phoenix_hawkeye_asset"),
        asset_id: market.asset_id,
        version: HAWKEYE_RETURN_VERSION,
        has_position_or_orders: u8::from(value != 0),
        base_lots: value.signum(),
        position_value_quote_lots: value * 1_000_000,
        ..ViewAssetReturn::default()
    }
}

/// A position in `market`'s asset as Hawkeye's `ViewMarginForAsset` would return it: `base_lots`
/// lots, long if positive and short if negative, worth `value` dollars at the mark, of the
/// same sign.
pub fn holding(market: &Market, base_lots: i64, value: i64) -> ViewAssetReturn {
    ViewAssetReturn {
        base_lots,
        ..position(market, value)
    }
}

/// Phoenix's stale threshold of its oracles' prices, in slots, on the snapshot of 2026-12-03.
pub const STALE_THRESHOLD_SLOTS: u64 = 50;

/// A market's oracle prices as Phoenix's perp asset map keeps them when each of its oracles
/// wrote `index` ticks in `slot`: none divergent, Phoenix's stale threshold, and a quorum of
/// one, as on mainnet.
pub fn oracles(index: u64, slot: u64) -> Oracles {
    let price = OraclePrice {
        slot,
        ticks: index,
        divergent: false,
    };
    Oracles {
        prices: [price; MAX_ORACLES],
        stale_threshold: STALE_THRESHOLD_SLOTS,
        quorum: 1,
    }
}

/// A market of Phoenix's outside the fixtures': the first entry of [`asset_map`], as Phoenix's
/// map lists every market it has.
const ANOTHER_MARKET: Market = Market {
    orderbook: [0x8F; 32],
    asset_id: 7,
};

/// Phoenix's perp asset map with an entry for each of `entries`, a perp market and its oracle
/// prices, in order, after an entry of another market.
pub fn asset_map(entries: &[(&Market, Oracles)]) -> Account {
    let mut data = vec![0; ASSET_MAP_LEN];
    data[..8].copy_from_slice(&ASSET_MAP_DISCRIMINANT);
    let another = (&ANOTHER_MARKET, oracles(1, 1));
    let all: Vec<(&Market, Oracles)> = std::iter::once(another)
        .chain(entries.iter().copied())
        .collect();
    let used = u32::try_from(all.len()).unwrap();
    data[ENTRIES_USED].copy_from_slice(&used.to_le_bytes());
    let (entries, _) = data[ENTRIES_AT..].as_chunks_mut::<ENTRY_LEN>();
    for (entry, (market, oracles)) in entries.iter_mut().zip(&all) {
        write_entry(entry, market, oracles);
    }
    Account::owned(PERP_ASSET_MAP, ETERNAL, data)
}

/// Writes `entry`, an entry's bytes, all zero: `market`'s with `oracles`. Zero is a perp
/// market's variant, and an entry that is not a tombstone.
fn write_entry(entry: &mut [u8], market: &Market, oracles: &Oracles) {
    for (oracle, price) in oracles.prices.iter().enumerate() {
        let at = ORACLE_PRICES_AT + oracle * ORACLE_PRICE_LEN;
        entry[at..at + 8].copy_from_slice(&price.slot.to_le_bytes());
        entry[at + 8..at + 16].copy_from_slice(&price.ticks.to_le_bytes());
        entry[DIVERGENCE_SCORES_AT + oracle * ORACLE_DATA_LEN] = u8::from(price.divergent);
    }
    entry[STALE_THRESHOLD].copy_from_slice(&oracles.stale_threshold.to_le_bytes());
    entry[QUORUM_AT] = oracles.quorum;
    entry[ORDERBOOK].copy_from_slice(&market.orderbook);
    let [l0, l1, u0, u1] = market.asset_id.to_le_bytes();
    entry[ASSET_ID_LOWER].copy_from_slice(&[l0, l1]);
    entry[ASSET_ID_UPPER].copy_from_slice(&[u0, u1]);
}

/// What Hawkeye's views of the trader return, in the order the program reads them: `margin`,
/// then, if it counts positions, one view of each pinned market, in the configuration's
/// order. `positions` gives each market's position, in that order; the rest have none.
pub fn views(margin: &ViewMarginReturn, positions: &[ViewAssetReturn]) -> Vec<Vec<u8>> {
    let mut views = vec![bytemuck::bytes_of(margin).to_vec()];
    if margin.position_count > 0 {
        for (at, market) in MARKETS.iter().enumerate() {
            let view = positions.get(at).copied().unwrap_or(position(market, 0));
            views.push(bytemuck::bytes_of(&view).to_vec());
        }
    }
    views
}

/// Queues `views` on `env` as Hawkeye's return data, for the program to read in order.
pub fn will_view(env: &TestEnv, views: &[Vec<u8>]) {
    for view in views {
        env.will_return(HAWKEYE, view.clone());
    }
}
