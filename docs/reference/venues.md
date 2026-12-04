# Venues

_Generated from the program's source by `programs/ballast/tests/golden`. Do not edit: run `make vectors`._

Phoenix's data the program reads at offsets of its own: the withdraw queue, where it finds the trader's waiting withdrawal, and the return data of Hawkeye's views, which give it the trader's margin. A client that reads the same bytes at the same offsets sees what the program sees. The program's tests check each offset against Phoenix's own crates, `phoenix-rise-accounts` and `phoenix-rise-ix` 0.15.0.

Kamino's obligation and reserve are read in place too, in klend's own layout as `klend-interface` publishes it.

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

## Hawkeye's views

A trader account's health, read from Hawkeye's views.

Hawkeye's `ViewMargin` returns the trader's whole margin, and `ViewMarginForAsset` its
position in one asset, as return data: a little-endian `#[repr(C)]` record that opens
with a magic number naming the view and a version. The program reads version 1, the
layout of `phoenix-rise-ix` 0.15.0, at offsets of its own, and refuses anything else:
return data another program set, another view's, another version's, another length, a flag
other than 0 or 1, and the view of another asset than the one asked for.

Units: Hawkeye reports money in quote lots. A quote lot is the smallest unit of
Phoenix's collateral token, which Ember mints one for one for the smallest unit of
USDC: one micro-dollar, the unit of `Usd`. Every conversion goes through `usd`,
which rounds in the stated direction; at today's scale of one micro-dollar per quote
lot it is exact, and the tests pin the scale.

Hawkeye is `RiSeVw3ZjNfsaXPRb4mgaqYaEEt41pNNJoDvVh7pgQj`. The program calls both views with these accounts, all read-only, and reads the return data right after each call; return data another program set is refused.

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
