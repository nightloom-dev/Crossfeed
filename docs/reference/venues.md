# Venues

_Generated from the program's source by `programs/ballast/tests/golden`. Do not edit: run `make vectors`._

Phoenix's data the program reads at offsets of its own: the withdraw queue, where it finds the trader's waiting withdrawal; the perp asset map, where it finds a market's oracle prices; and the return data of Hawkeye's views, which give it the trader's margin. A client that reads the same bytes at the same offsets sees what the program sees. The program's tests check each offset against Phoenix's own crates, `phoenix-rise-accounts` and `phoenix-rise-ix` 0.15.0.

Kamino's obligation and its debt reserve are read in place too, for the autopilot's decision, in klend's own layout as `klend-interface` publishes it. The last section gives the order a decision reads both venues in, and the vectors of that read.

## Phoenix's withdraw queue

Phoenix's withdraw queue, read for the trader's requests (ADR 0009).

Phoenix pays a withdrawal at once only while its budget covers it and nothing waits before
it; otherwise it queues the request, and its permissionless crank pays it later
(`docs/research/phoenix.md` 3.3). A trader has at most one request: a new one replaces it.
The autopilot reads the queue to count the trader's request as paid before Phoenix pays it,
to refuse a new withdrawal while one waits, and to see when one has left the queue.

The account (`phoenix-rise-accounts` 0.15.0, `withdraw_queue.rs`; the tests check every
offset against its views):
- a header of 120 bytes: the discriminant at 0, then a sequence number, the budget, the
  total queued, the immediate withdrawal's fee at 64 and the enqueueing fee at 72;
- the deque's head and tail, node indices as `u32` at 120 and 124;
- the node allocator: the number of requests in the queue, a `u64` at 128;
- 2,048 nodes of 104 bytes from 144. A node's index counts from one, zero being none: node
  `i` is at `144 + 104 × (i − 1)`. A node holds the previous and the next node's index, as
  `u32` at 0 and 4, then the request: the trader account at 8, the amount in quote lots at
  72, and its state at 98.

The queue is the deque: from its head, as many nodes as the allocator counts, each naming
the next. Nodes outside it are free, whatever they hold. The walk reads at most 2,048
nodes, Phoenix's capacity, and refuses a link outside the account rather than loop.

The queue is the account `3c3NTwpg7yW91FxijkHBXwVH1xUifun3Z8TC5eW5Si3K`, owned by Eternal, `EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih`, and 213136 bytes long. Its integers are little-endian and unsigned.

### Constants

| Name | Value | What it is |
| --- | --- | --- |
| `QUEUE_DISCRIMINANT` | `7d 3b 5e 6c ab 10 2b e4` | Phoenix's discriminant of the withdraw queue, its first eight bytes. |
| `QUEUE_CAPACITY` | 2048 | How many requests the queue holds at most. |
| `QUEUE_LEN` | 213136 | The size of the account. |
| `NODE_LEN` | 104 | The size of a node. |
| `TERMINAL_STATES` | 4 to 7 | The state of a request Phoenix has finished with: paid (`Processed`), `Rejected`, `Dropped` or `Canceled`. Every other state is active, a state this program does not know included: until Phoenix's code says otherwise, a request it still holds may yet be paid. |

### Offsets in the account

| Offset | Size | Constant | What it is |
| --- | --- | --- | --- |
| 0 | 8 | `QUEUE_DISCRIMINANT` | Phoenix's discriminant of the withdraw queue, its first eight bytes. |
| 64 | 8 | `WITHDRAWAL_FEE` | Where the header keeps the fee of an immediate withdrawal, in quote lots. |
| 72 | 8 | `ENQUEUEING_FEE` | Where it keeps the fee the crank takes from the trader's collateral when it pays a queued request, in quote lots. |
| 120 | 4 | `HEAD` | Where the deque keeps its head's node index. |
| 128 | 8 | `SIZE` | Where the allocator keeps the number of requests in the queue. |
| 144 | 212992 | `NODES_AT` | Where the nodes start. |

### Offsets in a node

From the node's first byte.

| Offset | Size | Constant | What it is |
| --- | --- | --- | --- |
| 4 | 4 | `NODE_NEXT` | Where a node keeps the next node's index. |
| 8 | 32 | `NODE_TRADER` | Where a node's request keeps its trader account. |
| 72 | 8 | `NODE_AMOUNT` | Where it keeps its amount, in quote lots. |
| 98 | 1 | `NODE_STATE` | Where it keeps its state. |

## Phoenix's perp asset map

Phoenix's perp asset map, read for a market's oracle prices (ADR 0009, amendment of
2026-12-05).

A reduction limits each order by the market's index price: the median of the prices
Phoenix's oracles last wrote for its asset (`index_price`). Phoenix keeps
them in its perp asset map. Only Eternal writes the account, and only its oracle
authority's updates write the prices: no trade moves them. Hawkeye's `ViewBbo` reports the
same median, for about 300,000 compute units a market, and a reduction of three markets
ran out of a transaction's 1.4 million on the fork. Reading the map costs a few thousand.

The account (`phoenix-rise-accounts` 0.15.0, `perp_asset_map`; the tests check every
offset against its views):
- a header of 48 bytes: the discriminant at 0, then a sequence number, the number of
  assets, and how many of the map's entries are in use, a `u32` at 32;
- 1,024 entries of 1,584 bytes from 48, of which the first as many as are in use count. An
  entry is the asset's symbol, 16 bytes, then its metadata. From the entry's start:
  - the oracles' last prices, five from 48: each the slot it was written in, then the
    price in ticks, both `u64`; a price of zero was never written;
  - the oracles' stale threshold, in slots, a `u64` at 136;
  - each oracle's divergence score, a byte at 656 and every 40 bytes after;
  - how many fresh prices Phoenix needs, a byte at 826;
  - the market's order book at 920, and its asset id: a `u16` at 960, and its upper half
    at 964;
  - whether the entry is a tombstone, a byte at 1,466, not zero for one;
  - its variant, its last byte: zero for a perp market, the only one read here.

The map holds every market of Phoenix, 116 entries on the snapshot of 2026-12-03. A
market's entry is found by its order book and asset id, which the venue's configuration
pins: the scan reads 32 bytes of each entry before it.

The map is the account `2nHGAaEw3D5dd4hVueaUNoygkQFmoeKqRQWnSPqSMFUC`, owned by Eternal, `EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih`, and 1622064 bytes long. Its integers are little-endian and unsigned.

### Constants

| Name | Value | What it is |
| --- | --- | --- |
| `ASSET_MAP_DISCRIMINANT` | `8e 36 73 df 7c ef 6c 26` | Phoenix's discriminant of the perp asset map, its first eight bytes. |
| `ASSET_MAP_CAPACITY` | 1024 | How many entries the map has room for. |
| `ENTRY_LEN` | 1584 | The size of an entry. |
| `ASSET_MAP_LEN` | 1622064 | The size of the account. |
| `MAX_ORACLES` | 5 | How many oracles a market has at most. |
| `ORACLE_PRICE_LEN` | 16 | The size of an oracle's last price: the slot it was written in, then the price in ticks. |
| `ORACLE_DATA_LEN` | 40 | The size of an oracle's data: its address, its divergence score and padding. |
| `PERP` | 0 | The variant of a perp market's entry. |
| `INDEX_PRICE_MAX_AGE_SLOTS` | 50 | How old an oracle's price may be to count for the index, in slots: the stale threshold Phoenix's oracles had on the snapshot of 2026-12-03, which Hawkeye's `ViewMargin` also applies to a trader with a position (about 20 seconds; `docs/research/phoenix.md` 4.3). Phoenix's own threshold applies where it is lower. |

### Offsets in the account

| Offset | Size | Constant | What it is |
| --- | --- | --- | --- |
| 0 | 8 | `ASSET_MAP_DISCRIMINANT` | Phoenix's discriminant of the perp asset map, its first eight bytes. |
| 32 | 4 | `ENTRIES_USED` | Where the header keeps how many entries are in use, a `u32`. |
| 48 | 1622016 | `ENTRIES_AT` | Where the entries begin, after the header: `ASSET_MAP_CAPACITY` of `ENTRY_LEN` bytes, the first of them in use, as many as the header counts (`ENTRIES_USED`). |

### Offsets in an entry

From the entry's first byte.

| Offset | Size | Constant | What it is |
| --- | --- | --- | --- |
| 48 | 80 | `ORACLE_PRICES_AT` | Where an entry keeps its oracles' last prices: `MAX_ORACLES` of `ORACLE_PRICE_LEN` bytes, in Phoenix's order of its oracles. |
| 136 | 8 | `STALE_THRESHOLD` | Where an entry keeps its oracles' stale threshold, in slots. |
| 656 | 1 | `DIVERGENCE_SCORES_AT` | Where an entry keeps the first oracle's divergence score; the others' follow every `ORACLE_DATA_LEN` bytes. |
| 826 | 1 | `QUORUM_AT` | Where an entry keeps how many fresh prices Phoenix needs. |
| 920 | 32 | `ORDERBOOK` | Where an entry keeps its market's order book. |
| 960 | 2 | `ASSET_ID_LOWER` | Where an entry keeps the lower half of its asset id. |
| 964 | 2 | `ASSET_ID_UPPER` | Where an entry keeps the upper half of its asset id. |
| 1466 | 1 | `TOMBSTONE_AT` | Where an entry keeps whether it is a tombstone: not zero for one. |
| 1583 | 1 | `VARIANT_AT` | Where an entry keeps its variant: `PERP` for a perp market's. |

### A reduction's limits

The orders of a reduction (ADR 0009): `reduce_trading` closes the fraction the rule gives of
every position, with one reduce-only order on each pinned market that holds one.

An order's limit is Phoenix's index price worsened by the settings' maximum slippage. The
index is the median of the prices Phoenix's oracles last wrote for the asset, which only
Phoenix's oracle authority updates: no trade earlier in a bundle moves it, while the mark
price takes the median with the book. The program reads the oracles' prices from Phoenix's
perp asset map (`asset_map`) and forms the median as Hawkeye's `ViewBbo` does
(`index_price`), except that it refuses where too few prices are fresh.

The arithmetic rounds the way the rule needs. The size rounds up, so that at least the
fraction closes, and never past the position. A sell's limit rounds up and a buy's down, so
that no fill is further from the index than the slippage allows.

A market's index price in `slot`, in ticks, from its oracles' last prices: the median of
those that count, as Hawkeye's `ViewBbo` forms it (checked against the view on the fork,
`fork/tests/program_index.rs`). A price counts if it is not zero, its oracle is not scored
divergent, and it is at most [`INDEX_PRICE_MAX_AGE_SLOTS`](#constants-1) old in `slot`, and no older than
Phoenix's stale threshold. Of an even number of prices, the median is the mean of the
middle two, rounded down. Hawkeye reads the slot from the same clock as the program, so a
price written after `slot` does not occur; it would count.

Phoenix forms the index of at least its quorum of fresh prices. Where fewer are fresh,
Hawkeye's view takes the median of every price written, stale ones included; this program
refuses.

## Hawkeye's views

A trader account's health, read from Hawkeye's views.

Hawkeye's `ViewMargin` returns the trader's whole margin, and `ViewMarginForAsset` its
position in one asset, as return data: a little-endian
`#[repr(C)]` record that opens with a magic number naming the view and a version. The
program reads version 1, the layout of `phoenix-rise-ix` 0.15.0, at offsets of its own, and
refuses anything else: return data another program set, another view's, another version's,
another length, a flag the view does not define, and the view of another asset than the one
asked for.

Units: Hawkeye reports money in quote lots. A quote lot is the smallest unit of
Phoenix's collateral token, which Ember mints one for one for the smallest unit of
USDC: one micro-dollar, the unit of `Usd`. Every conversion goes through `usd`,
which rounds in the stated direction; at today's scale of one micro-dollar per quote
lot it is exact, and the tests pin the scale.

Hawkeye is `RiSeVw3ZjNfsaXPRb4mgaqYaEEt41pNNJoDvVh7pgQj`. The program calls the views of the trader, `ViewMargin` and `ViewMarginForAsset`, with these accounts, all read-only, and reads the return data right after each call; return data another program set is refused.

| # | Account | Address | What it is |
| --- | --- | --- | --- |
| 0 | `eternal` | `EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih` | Phoenix's exchange program, Eternal |
| 1 | `global_config` | `2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ` | Phoenix's global configuration |
| 2 | `global_trader_index` | `HCrPXLByGqRh2szQi3gj7oRdRVBNi1gccAyn4CQCT3HK` | Phoenix's index of trader accounts |
| 3 | `active_trader_buffer` | `2U32rSzzrQS3eVmGHsnbw5kcqKF3wQXpHGd3hMq5YJok` | Phoenix's buffer of active traders |
| 4 | `perp_asset_map` | `2nHGAaEw3D5dd4hVueaUNoygkQFmoeKqRQWnSPqSMFUC` | Phoenix's map of its perp assets |
| 5 | `trader_account` |  | the account's Phoenix trader account, the one the venue pinned |

| View | Data |
| --- | --- |
| `ViewMargin` | `b2 0a 7c ad ec d2 75 06`: the discriminant, 8 bytes |
| `ViewMarginForAsset` | `20 12 af fe a1 ed 4d 9b`: the discriminant, then the asset id as a `u32`, then 4 zero bytes; 16 bytes |

### Constants

| Name | Value | What it is |
| --- | --- | --- |
| `RETURN_VERSION` | 1 | The version of Hawkeye's return data the program reads. |
| `MARGIN_MAGIC` | `3f 25 ff 3d 9d 5b 5f 95` | The magic number of `ViewMargin`'s return data, its first eight bytes. |
| `MARGIN_RETURN_LEN` | 112 | The length of `ViewMargin`'s return data, version 1. |
| `ASSET_MAGIC` | `b9 1d 5e 28 f8 ff 58 db` | The magic number of `ViewMarginForAsset`'s return data, its first eight bytes. |
| `ASSET_RETURN_LEN` | 128 | The length of `ViewMarginForAsset`'s return data, version 1. |

### `ViewMargin`

`ViewMargin`'s return data, version 1: Phoenix's `ViewMarginReturn`, 112 bytes.

| Offset | Size | Field | Type | What it is |
| --- | --- | --- | --- | --- |
| 0 | 8 | `magic` | u64 | `MARGIN_MAGIC`: the data is `ViewMargin`'s. |
| 8 | 2 | `version` | u16 | The layout's version: `RETURN_VERSION`. |
| 10 | 2 | `position_count` | u16 | Markets the trader has a position or resting orders in: Phoenix keeps a position entry for each, and a market with orders only counts (checked on the fork). |
| 12 | 1 | `risk_state` | u8 | 0 effective collateral at or above the initial margin, 1 below it, 2 at or below zero, 3 no collateral and no positions. |
| 13 | 1 | `risk_tier` | u8 | 0 safe, 1 at risk, 2 cancellable, 3 liquidatable, 4 backstop-liquidatable, 5 high risk. |
| 14 | 1 | `is_liquidatable` | u8 | 1 below maintenance margin, where anyone may liquidate; 0 otherwise. |
| 15 | 1 | `padding` | u8 | Unused. |
| 16 | 8 | `collateral` | i64 | Deposits less withdrawals, plus realized profit, less losses, fees and funding. |
| 24 | 8 | `effective_collateral` | i64 | What Phoenix compares with the margins: collateral, plus unrealized profit and loss with gains discounted, plus unsettled funding. |
| 32 | 8 | `free_collateral` | i64 | Effective collateral above the initial margin. |
| 40 | 8 | `withdrawable` | u64 | What Phoenix lets the trader withdraw now. |
| 48 | 8 | `initial` | u64 | The margin needed to open positions. |
| 56 | 8 | `maintenance` | u64 | The margin below which Phoenix liquidates. |
| 64 | 8 | `cancel` | u64 | The margin below which Phoenix cancels the trader's orders. |
| 72 | 8 | `backstop` | u64 | The margin below which another trader may take the positions over. |
| 80 | 8 | `high_risk` | u64 | The margin below which the account is high risk. |
| 88 | 8 | `unrealized_pnl` | i64 | Unrealized profit and loss at the mark price. |
| 96 | 8 | `discounted_unrealized_pnl` | i64 | Unrealized profit and loss with gains discounted. |
| 104 | 8 | `unsettled_funding` | i64 | Funding owed (negative) or due (positive), not yet settled into collateral. |

### `ViewMarginForAsset`

`ViewMarginForAsset`'s return data, version 1: Phoenix's `ViewAssetReturn`, 128 bytes.

| Offset | Size | Field | Type | What it is |
| --- | --- | --- | --- | --- |
| 0 | 8 | `magic` | u64 | `ASSET_MAGIC`: the data is `ViewMarginForAsset`'s. |
| 8 | 4 | `asset_id` | u32 | The asset. |
| 12 | 2 | `version` | u16 | The layout's version: `RETURN_VERSION`. |
| 14 | 1 | `has_position_or_orders` | u8 | 1 if the trader has a position or resting orders in the asset; 0 otherwise. |
| 15 | 1 | `padding` | u8 | Unused. |
| 16 | 1 | `risk_state` | u8 | As [`Margin::risk_state`](#viewmargin), for the asset. |
| 17 | 1 | `risk_tier` | u8 | As [`Margin::risk_tier`](#viewmargin), for the asset. |
| 18 | 6 | `padding1` | bytes | Unused. |
| 24 | 8 | `base_lots` | i64 | The position in base lots: positive long, negative short. |
| 32 | 8 | `virtual_quote_lots` | i64 | The position's quote side in quote lots, of the opposite sign. |
| 40 | 8 | `mark_price_ticks` | u64 | The asset's mark price in ticks. |
| 48 | 8 | `entry_price` | u64 | The position's entry price, in quote lots per base lot. |
| 56 | 8 | `position_value` | i64 | The position at the mark price: base lots × mark price × tick size, signed as the position. |
| 64 | 8 | `unrealized_pnl` | i64 | As [`Margin::unrealized_pnl`](#viewmargin), for the asset. |
| 72 | 8 | `discounted_unrealized_pnl` | i64 | As [`Margin::discounted_unrealized_pnl`](#viewmargin), for the asset. |
| 80 | 8 | `unsettled_funding` | i64 | As [`Margin::unsettled_funding`](#viewmargin), for the asset. |
| 88 | 8 | `initial` | u64 | As [`Margin::initial`](#viewmargin), for the asset. |
| 96 | 8 | `maintenance` | u64 | As [`Margin::maintenance`](#viewmargin), for the asset. |
| 104 | 8 | `cancel` | u64 | As [`Margin::cancel`](#viewmargin), for the asset. |
| 112 | 8 | `backstop` | u64 | As [`Margin::backstop`](#viewmargin), for the asset. |
| 120 | 8 | `high_risk` | u64 | As [`Margin::high_risk`](#viewmargin), for the asset. |

### The trading health

The trader's health in the form the decision rule takes, from its margin and its
positions in the pinned markets.

- equity: the effective collateral, rounded down. Phoenix liquidates when it falls below
  the maintenance margin, so the trading ratio is the one Phoenix acts on;
- maintenance and initial margin: rounded up;
- notional: the sum of the positions' values at the mark price, each taken positive,
  rounded up;
- withdrawable: rounded down.

The margins and equity are the whole account's. The notional counts the positions of
`assets`, the views of the markets the configuration pins, each asset once. They must
cover every market the account has a position or orders in: as many of them must report
one as the margin's [`Margin::position_count`](#viewmargin). Only the Ballast account signs the
account's orders, and it orders only in pinned markets, so this holds unless Phoenix put
a position elsewhere; the health then refuses to leave it out. With no position and no
order, no view is needed.

## Kamino's obligation and reserve

The lending health an autopilot decision reads (ADR 0009, "Health for a decision, in USDC").

Everything here is arithmetic on numbers klend's refresh left in the obligation and its
debt reserve, so that the SDK can take the same steps and predict the program's decision
([`decision_health`](#decision_health)):

1. **Prices liquidators cannot act on read as no position.** Unless the obligation and the
   debt reserve both passed the price checks klend's liquidation requires, the lending venue
   reads as [`no_position`](#no_position): zero everywhere. Nobody can liquidate on such prices, and the
   rule then protects the trading venue alone.
2. **The unit is a base unit of the debt reserve's token, USDC.** A dollar value is divided
   by the [`Weight`](#weight) of one unit as debt: the reserve's price times the borrow factor klend
   applies to the obligation ([`borrow_factor_sf`](#borrow_factor_sf)). Collateral and both limits are rounded
   down, the debt up ([`in_units`](#in_units)). Phoenix counts a quote lot as a micro-dollar, and a
   quote lot is a base unit of USDC: both venues' health is then in one unit, which `Usd`
   carries, and every amount the rule returns is a token amount.
3. **The room to borrow is what klend would lend now** ([`with_room`](#with_room)): the obligation's
   room under the band in force less one unit, which the read after the borrow may round
   up, within the reserve's room ([`ReserveRoom::max_debt`](#reserveroom)), less the origination fee
   ([`OriginationFee::receivable`](#originationfee)). The allowed debt becomes the debt
   plus the most a borrow could receive, so the rule never tops up by more. Unless both
   passed every price check, as klend requires to lend, there is no room; nor while klend
   refuses to lend for a flag of the market, the reserve or the obligation
   (`Market::lends`, `Reserve::lends`, `Obligation::may_borrow`): the rule then
   reduces on the trading venue instead of topping up.

Every product is computed in `u128`. Where one would not fit, a value is refused
([`BallastError::MathOverflow`](errors.md)) and a room is zero: neither happens with numbers a reserve
could hold, and neither can make the rule borrow more.

### The fields the decision reads

The obligation's and its debt reserve's fields, as klend's refresh leaves them in the slot: at their offsets from the account's first byte, klend's discriminator of 8 bytes included, in the layout of `klend-interface` at the revision `programs/ballast/Cargo.toml` pins. The debt reserve is the one the venue's configuration names ([`KaminoConfig`](accounts.md#kaminoconfig)). Integers are little-endian. klend's `_sf` values are fixed point with 60 fraction bits.

| Account | Offset | Size | Field | Type | What it is |
| --- | --- | --- | --- | --- | --- |
| obligation, debt reserve | 16 | 8 | `last_update.slot` | u64 | The slot of the last refresh (`u64`, little-endian). |
| obligation, debt reserve | 24 | 1 | `last_update.stale` | u8 | 1 once an operation changed the account after its refresh. |
| obligation, debt reserve | 25 | 1 | `last_update.price_status` | u8 | The [`PriceChecks`](#pricechecks) of the last refresh. |
| obligation | 1192 | 16 | `deposited_value_sf` | u128 | What the deposits are worth (`deposited_value_sf`). |
| obligation | 2208 | 16 | `borrow_factor_adjusted_debt_value_sf` | u128 | What the debt is worth, each borrow weighted by its reserve's borrow factor (`borrow_factor_adjusted_debt_value_sf`): the value klend holds against both limits. |
| obligation | 2240 | 16 | `allowed_borrow_value_sf` | u128 | The debt value up to which the obligation may borrow: each deposit's value times its loan-to-value ratio, within the market's cap (`allowed_borrow_value_sf`). |
| obligation | 2256 | 16 | `unhealthy_borrow_value_sf` | u128 | The debt value from which anyone may liquidate the obligation: each deposit's value times its liquidation threshold (`unhealthy_borrow_value_sf`). |
| obligation | 2285 | 1 | `elevation_group` | u8 | Whether the obligation is in an elevation group: klend then weighs its debt with a borrow factor of one (`elevation_group`, zero for none). |
| debt reserve | 224 | 8 | `liquidity.total_available_amount` | u64 | The liquidity in the reserve's vault (`liquidity.total_available_amount`). |
| debt reserve | 232 | 16 | `liquidity.borrowed_amount_sf` | u128 | What the reserve has lent, interest included, times 2^60 (`liquidity.borrowed_amount_sf`). |
| debt reserve | 248 | 16 | `liquidity.market_price_sf` | u128 | The token's price in dollars times 2^60, as of the last refresh (`liquidity.market_price_sf`). |
| debt reserve | 272 | 8 | `liquidity.mint_decimals` | u64 | The decimals of the token the reserve lends (`liquidity.mint_decimals`). |
| debt reserve | 344, 360, 376 | 16, 16, 16 | `liquidity.accumulated_protocol_fees_sf`, `liquidity.accumulated_referrer_fees_sf`, `liquidity.pending_referrer_fees_sf` | u128 | The fees the reserve keeps out of its liquidity, times 2^60: the protocol's, the referrers' and the referrers' pending (`liquidity.accumulated_protocol_fees_sf`, `accumulated_referrer_fees_sf`, `pending_referrer_fees_sf`). |
| debt reserve | 2592 | 8 | `collateral.mint_total_supply` | u64 | The reserve's collateral tokens in circulation (`collateral.mint_total_supply`). |
| debt reserve | 4896 | 8 | `config.fees.origination_fee_sf` | u64 | klend's origination fee: what a borrow owes on top of what it receives, as a rate times 2^60 (`config.fees.origination_fee_sf`). The autopilot's borrows name no referrer, so the fee is the protocol's whole. |
| debt reserve | 5008 | 8 | `config.borrow_factor_pct` | u64 | The borrow factor in percent: how much a debt to the reserve weighs against an obligation's limits outside an elevation group (`config.borrow_factor_pct`). |
| debt reserve | 5024 | 8 | `config.borrow_limit` | u64 | The most the reserve lends (`config.borrow_limit`). |
| debt reserve | 5448 | 8 | `config.debt_withdrawal_cap.config_capacity` | i64 | The most that may be borrowed in an interval (`config_capacity`). |
| debt reserve | 5456 | 8 | `config.debt_withdrawal_cap.current_total` | i64 | What the current interval has taken (`current_total`). |
| debt reserve | 5464 | 8 | `config.debt_withdrawal_cap.last_interval_start_timestamp` | u64 | When the current interval started, in Unix seconds (`last_interval_start_timestamp`). |
| debt reserve | 5472 | 8 | `config.debt_withdrawal_cap.config_interval_length_seconds` | u64 | The interval's length (`config_interval_length_seconds`). |
| debt reserve | 5501 | 1 | `config.utilization_limit_block_borrowing_above_pct` | u8 | The utilization, in percent, from which the reserve refuses to lend; zero for none (`config.utilization_limit_block_borrowing_above_pct`). |
| debt reserve | 5504, 6704 | 8, 8 | `config.borrow_limit_outside_elevation_group`, `borrowed_amount_outside_elevation_group` | u64 | For an obligation outside elevation groups: the most the reserve lends outside them, and what it has lent there (`config.borrow_limit_outside_elevation_group`, `borrowed_amount_outside_elevation_group`). `None` in an elevation group, whose own limits the decision does not read. |
| debt reserve | 6968 | 8 | `withdraw_queue.queued_collateral_amount` | u64 | The collateral tokens waiting in the reserve's withdrawal queue (`withdraw_queue.queued_collateral_amount`). |

#### `PriceChecks`

The checks a price passed at a refresh: klend's `PriceStatusFlags`.

A reserve records the checks its own price passed; an obligation records the checks every
price it depends on passed. klend requires `ALL` to borrow and to withdraw
collateral while in debt, `LIQUIDATION` to liquidate, and none to
deposit or repay (`docs/research/kamino-jupiter.md`, section 3).

| Check | Bits | What it is |
| --- | --- | --- |
| `LOADED` | 1 (`0b000001`) | The oracle's price was read. |
| `AGE` | 2 (`0b000010`) | The price is no older than the reserve allows. |
| `TWAP` | 4 (`0b000100`) | The price is close enough to its TWAP. |
| `TWAP_AGE` | 8 (`0b001000`) | The TWAP is no older than the reserve allows. |
| `HEURISTIC` | 16 (`0b010000`) | The price is within the reserve's sanity bounds. |
| `USAGE_ALLOWED` | 32 (`0b100000`) | The reserve's configuration allows the price to be used. |
| `ALL` | 63 (`0b111111`) | Every check: what klend requires to borrow. |
| `LIQUIDATION` | 35 (`0b100011`) | What klend requires to liquidate: the price was read, is recent and may be used. |

### The arithmetic

#### `decision_health`

The obligation's health for a decision, in base units of the debt reserve's token, from the
obligation and its debt reserve as klend's refresh left them in `now.slot` (ADR 0009,
steps 2 to 5).

- Unless both passed [`PriceChecks::LIQUIDATION`](#pricechecks), or the reserve's price weighs nothing,
  the lending venue reads as [`no_position`](#no_position).
- Otherwise the obligation's values are converted ([`in_units`](#in_units)) and given the room to
  borrow ([`with_room`](#with_room)) on the reserve's room at `now.unix_timestamp`: none unless both
  passed [`PriceChecks::ALL`](#pricechecks) and `market`, the reserve and the obligation let klend lend.

Errors:

- [`KaminoError::ObligationStale`](errors.md#kamino-0xba1104xx) if either was not refreshed in `now.slot`, or was
  marked stale since;
- [`BallastError::MathOverflow`](errors.md) if the reserve's price times the borrow factor reaches 256
  dollars a token, or a value exceeds what `Usd` holds.

#### `no_position`

The health of an obligation with no position: zero everywhere. An obligation klend has
closed reads so, and one whose prices liquidators cannot act on.

Errors:

None: zero is not negative.

#### `borrow_factor_sf`

klend's borrow factor for an obligation, times 2^60 (`Reserve::borrow_factor_f`): one in an
elevation group; otherwise the reserve's factor in percent, never below one, with its
fraction cut to 60 bits as klend's `Fraction::from_percent` cuts it.

#### `Weight`

What a base unit of the debt token weighs as debt against an obligation's limits: the
reserve's price times the borrow factor.

The weight of a whole token is the product of two 60-bit fixed-point numbers, kept rounded
both ways: a value converted to units is rounded down by the heavier one and up by the
lighter one, so the result brackets the exact quotient.

**`Weight::new`**: The weight of a token priced at `price_sf` dollars a whole token, times 2^60, with
`borrow_factor_sf` ([`borrow_factor_sf`](#borrow_factor_sf)) and `mint_decimals`. `None` if the weight
rounds down to zero: nothing can be valued against such a price.

Errors:

[`BallastError::MathOverflow`](errors.md) if the price times the borrow factor reaches 256 dollars
a token, or the decimals 39.

**`Weight::units`**: `value_sf`, dollars times 2^60, in base units of the token, rounded as asked.

Errors:

[`BallastError::MathOverflow`](errors.md) if the result exceeds what `Usd` holds.

#### `in_units`

An obligation's values in base units of the debt token, each rounded against the account:
collateral and both limits down, the debt up.

Errors:

[`BallastError::MathOverflow`](errors.md) if a value exceeds what `Usd` holds.

#### `with_room`

`health` with the room to borrow klend would really lend: the allowed debt becomes the debt
plus the most a borrow could receive with its debt, fee included, within both the band in
force (`LendingHealth::borrow_capacity`) less one unit, and `max_debt`, the reserve's room.
It never rises above the obligation's own allowed debt. A `max_debt` of zero leaves no room.

The unit is for the read after the borrow, which the top-up checks against the band. klend
truncates the values it records, and the program reads the debt rounded up by the lighter
weight ([`in_units`](#in_units)), short of the true one by less than one part in its own size, about
2^60 for USDC. A borrow of N units therefore reads as N and under N such parts: under one
unit for any borrow below about a trillion USDC, which the rounding up makes one.

Errors:

None for a health `LendingHealth::new` accepted: the allowed debt stays between zero and
the obligation's own.

#### `ReserveRoom`

What limits a new borrow from the debt reserve, beyond the obligation's own limits: numbers
read from klend's `Reserve` (`Reserve::room`).

**`ReserveRoom::max_debt`**: The largest debt, in base units, fee included, a borrow could add at `unix_timestamp`:
the least of
- the borrow limit less what is lent;
- the liquidity, less what the withdrawal queue claims;
- what keeps the utilization below its limit;
- outside elevation groups, that limit less what is lent outside them;
- what the debt withdrawal cap leaves in its interval.

**`ReserveRoom::below_borrow_limit`**: The borrow limit less what is lent, rounded up to a unit (`remaining_borrow_capacity`,
against which klend compares the borrow and its fee).

**`ReserveRoom::free_liquidity`**: The liquidity a borrow may take (`freely_available_liquidity_amount`): what is in the
vault less what the queued collateral is worth.

**`ReserveRoom::queued_liquidity`**: What the queued collateral is worth in liquidity (`queued_liquidity_amount`), rounded up
where klend rounds it down: at the reserve's exchange rate, the liquidity over the
collateral supply, both rounded up; one for one while either is zero, as klend's initial
rate. `None` if a product does not fit.

**`ReserveRoom::total_supply_sf`**: What the reserve's liquidity amounts to, times 2^60: what is in the vault and what is
lent, less the fees kept out of it (`ReserveLiquidity::total_supply`). `None` if it is
negative or beyond a `u128`.

**`ReserveRoom::below_utilization_limit`**: What keeps the utilization below its limit (`check_below_reserve_utilization_limit`):
klend refuses a borrow that brings what is lent to the limit's share of the liquidity, or
above. Here what is lent is rounded up and the liquidity down, and the room is cut by a
unit more, or by one for each 2^60 units of liquidity, so that klend's 60-bit division
cannot round a refused borrow into an accepted one. No limit at zero percent, but no
room at all without liquidity, where klend's division fails.

**`ReserveRoom::below_outside_limit`**: Outside elevation groups, that limit less what is lent outside them
(`update_elevation_group_debt_trackers_on_borrow`).

#### `WithdrawalCap`

klend's cap on what may be borrowed from a reserve per interval (`WithdrawalCaps`): at most
`capacity` in each `interval_seconds` from `interval_start`, of which `current_total` is
taken, repayments counting back. No cap while the interval is zero, though klend still
counts each borrow in an i64.

**`WithdrawalCap::room`**: What may still be borrowed at `unix_timestamp` (`remaining_withdrawal_caps_amount`, the
interval starting afresh once it has elapsed), at most what klend's counter can add:
an i64, cap or none. Zero where klend refuses any borrow: a negative capacity, or a time
before the interval's start or before 1970.

#### `OriginationFee`

klend's origination fee: what a borrow owes on top of what it receives, as a rate times
2^60 (`config.fees.origination_fee_sf`). The autopilot's borrows name no referrer, so the
fee is the protocol's whole.

**`OriginationFee::debt_of`**: The debt klend records for a borrow that receives `amount`: the amount and its fee
(`Reserve::calculate_borrow_exact`). The fee is the amount times the rate, at least one
unit, rounded to the nearest unit, half up.

`None` where klend refuses the borrow: nothing received, a fee that is not below the
amount (`BorrowTooSmall`), or a debt beyond a `u64`.

**`OriginationFee::receivable`**: The most a borrow can receive with its debt, fee included, at most `max_debt`: the
largest amount klend accepts whose `debt_of` fits, or zero if none does.

The debt grows by at least one unit with each unit received, and stays within half a
unit of the amount times one plus the rate once the fee exceeds its minimum. The largest
amount is then within one of `max_debt / (1 + rate)`, so three candidates are tried,
from the highest.

## A decision's read

Every remedy takes the same decision before it acts (ADR 0009), and a client repeats it to know which remedy the rule calls for, and with what amount or fraction. Once the remedy's accounts and the composition guard are checked, and the mode in force is `Protect`, the program reads:
1. the lending venue: an obligation klend has closed reads as no position, with nothing refreshed; otherwise both reserves and the obligation are refreshed in the slot, and [`decision_health`](#decision_health) reads the obligation and its debt reserve under the lending band in force, and the lending market's flags;
2. Phoenix's withdraw queue, for the trader's active requests ([the queue](#phoenixs-withdraw-queue));
3. Hawkeye's [`ViewMargin`](#viewmargin), then, if it counts a position, [`ViewMarginForAsset`](#viewmarginforasset) of each pinned market, in the configuration's order: [the trading health](#the-trading-health), with the queued requests and the enqueueing fee of each counted as paid;
4. the rule, `decide()` of `@ballast/math`, on both venues' health with the settings in force.

`programs/ballast/vectors/decisions.json` holds cases of this read, each run through the program's own code on the host, with Hawkeye's return data in place of its calls: a client that reads as the program reads matches every one. Beside the Ballast account and its Phoenix trader account, the same in every case, a case gives:
- `case`: what it shows, with its numbers;
- `now`: the slot and the Unix time the program reads in;
- `settings`: the settings in force, as the other vectors give them;
- `markets`: the asset ids of the markets the configuration pins, in its order;
- `lendingMarket`: the lending market's data;
- `obligation` and `debtReserve`: their data as klend's refresh leaves it in the slot, `null` for an obligation klend has closed;
- `queue`: Phoenix's withdraw queue;
- `views`: Hawkeye's return data, in the order the program reads it.

Off-chain, the data comes from a simulation: of klend's refresh instructions, which returns the accounts as the refresh leaves them, and of Hawkeye's views, which returns their data. Account data is its length and its runs of 8-byte words that are not all zero, each an offset and the run's bytes in hex: every other byte is zero. Integers of 64 bits are decimal strings.

Then either what the program reads:
- `health`: Both venues' health as an autopilot decision reads it (ADR 0009): in base units of USDC, the unit the rule ran in, not the micro-dollars of the owner's events. Lending reads as all zero where liquidators could not act on its prices, and its allowed debt is no more than the venue would really lend.
- `positions`: The account's position in each market the trading venue pins, in the market's base lots, in the order of the venue's configuration: positive long, negative short, zero for none and for a place without a market.
- `queued`: What the trading venue holds in its queue of withdrawals for the account, whoever asked: requested and not paid yet (ADR 0009).
  - `requests`: How many requests: a venue that allows one per account has at most one.
  - `amount`: What they ask for together, in base units of USDC.
- `action`: The rule's action, as `@ballast/math`'s vectors give it.

Or `error`: the name of the [error](errors.md) the program returns.
