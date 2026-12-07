# Accounts

_Generated from the program's source by `programs/ballast/tests/golden`. Do not edit: run `make vectors`._

The program's own accounts and the stored forms of its data.

Layouts are `#[repr(C)]` structs of byte arrays, read in place with `bytemuck`: no
alignment, no padding, no copies (ADR 0004). Each layout has a test that pins its offsets,
because clients and the indexer decode the same bytes.

## `BallastAccount`

The state of one Ballast account, read in place from the account's data.

The account's address is a PDA of this program from [`SEED`](#constants), `owner` and `index`. The
same PDA owns the venue positions and the token accounts, and signs every CPI.

Owned by this program, `HAxZYrQ5WtbvsoooEEYGDKY7q9oYLgmHpNnNcEkExXJp`, and 1024 bytes long.

### Constants

| Name | Value | What it is |
| --- | --- | --- |
| `SEED` | `"account"` | First seed of an account's address. The full seeds are `[SEED, owner, index]`, the index as two little-endian bytes. They never change (invariant 9, `docs/security/audit-package.md` section 4): the Phoenix trader account is bound to this address for good. |
| `DISCRIMINATOR` | `"BLST_ACC"`: `42 4c 53 54 5f 41 43 43` | First bytes of every Ballast account. Other account types get other discriminators. |
| `VERSION` | 1 | Layout version this program reads and writes. |

### Layout

| Offset | Size | Field | Type | What it is |
| --- | --- | --- | --- | --- |
| 0 | 8 | `discriminator` | bytes | [`DISCRIMINATOR`](#constants). |
| 8 | 1 | `version` | u8 | [`VERSION`](#constants). |
| 9 | 1 | `bump` | u8 | Bump of the account's address. |
| 10 | 2 | `index` | u16 | Index among the owner's accounts, a seed of the address. |
| 12 | 4 | `reserved_header` | bytes | Zero. Room for flags. |
| 16 | 32 | `owner` | pubkey | The owner: the only signer of owner instructions and the only destination of withdrawals (invariant 2). |
| 48 | 38 | `settings` | `SettingsData` | The settings in force. |
| 48 | 1 | `settings.mode` | u8 | `Mode`: 0 off, 1 warn only, 2 protect. |
| 49 | 1 | `settings.deleverage_order` | u8 | `DeleverageOrder`: 0 trading first, 1 lending first. |
| 50 | 4 | `settings.trading_min` | u32 | Trading band minimum, in basis points of maintenance margin. |
| 54 | 4 | `settings.trading_target` | u32 | Trading band target, in basis points of maintenance margin. |
| 58 | 4 | `settings.trading_max` | u32 | Trading band maximum, in basis points of maintenance margin. |
| 62 | 4 | `settings.lending_target` | u32 | Lending band target, in basis points of the liquidation debt. |
| 66 | 4 | `settings.lending_trigger` | u32 | Lending band trigger, in basis points of the liquidation debt. |
| 70 | 4 | `settings.borrow_cap_ltv` | u32 | Borrow cap, as an LTV in basis points of collateral. |
| 74 | 4 | `settings.max_slippage` | u32 | Maximum slippage for automatic reductions and swaps, in basis points. |
| 78 | 8 | `settings.return_threshold` | i64 | Smallest excess worth returning from the trading venue, in micro-dollars. |
| 86 | 47 | `pending` | `PendingSettings` | A risk-increasing change waiting for its delay. |
| 86 | 1 | `pending.scheduled` | u8 | 1 if `settings` wait to be applied, 0 if nothing is pending. |
| 87 | 8 | `pending.effective_at` | i64 | Unix time from which `settings` may be applied. |
| 95 | 38 | `pending.settings` | `SettingsData` | The settings that will apply. |
| 95 | 1 | `pending.settings.mode` | u8 | `Mode`: 0 off, 1 warn only, 2 protect. |
| 96 | 1 | `pending.settings.deleverage_order` | u8 | `DeleverageOrder`: 0 trading first, 1 lending first. |
| 97 | 4 | `pending.settings.trading_min` | u32 | Trading band minimum, in basis points of maintenance margin. |
| 101 | 4 | `pending.settings.trading_target` | u32 | Trading band target, in basis points of maintenance margin. |
| 105 | 4 | `pending.settings.trading_max` | u32 | Trading band maximum, in basis points of maintenance margin. |
| 109 | 4 | `pending.settings.lending_target` | u32 | Lending band target, in basis points of the liquidation debt. |
| 113 | 4 | `pending.settings.lending_trigger` | u32 | Lending band trigger, in basis points of the liquidation debt. |
| 117 | 4 | `pending.settings.borrow_cap_ltv` | u32 | Borrow cap, as an LTV in basis points of collateral. |
| 121 | 4 | `pending.settings.max_slippage` | u32 | Maximum slippage for automatic reductions and swaps, in basis points. |
| 125 | 8 | `pending.settings.return_threshold` | i64 | Smallest excess worth returning from the trading venue, in micro-dollars. |
| 133 | 264 | `lending` | `VenueSlot` | The lending venue. |
| 133 | 1 | `lending.kind` | u8 | [`VenueKind`](#venuekind), or 0 while the slot is empty. |
| 134 | 1 | `lending.config_version` | u8 | `VenueConfig::VERSION` of the configuration in `config`. |
| 135 | 6 | `lending.reserved` | bytes | Zero. Room for flags. |
| 141 | 256 | `lending.config` | bytes | The venue's configuration, laid out by its adapter. |
| 397 | 264 | `trading` | `VenueSlot` | The trading venue. |
| 397 | 1 | `trading.kind` | u8 | [`VenueKind`](#venuekind), or 0 while the slot is empty. |
| 398 | 1 | `trading.config_version` | u8 | `VenueConfig::VERSION` of the configuration in `config`. |
| 399 | 6 | `trading.reserved` | bytes | Zero. Room for flags. |
| 405 | 256 | `trading.config` | bytes | The venue's configuration, laid out by its adapter. |
| 661 | 8 | `event_count` | u64 | Events emitted about the account so far: the `seq` of the last one (ADR 0005). |
| 669 | 32 | `withdrawal` | `PendingWithdrawal` | The margin withdrawal the autopilot asked for and has not finished (ADR 0009). |
| 669 | 8 | `withdrawal.amount` | u64 | The amount asked for, in the base units of the trading venue's collateral (USDC's). |
| 677 | 8 | `withdrawal.slot` | u64 | The slot the remedy asked in. |
| 685 | 8 | `withdrawal.unpaid_since` | u64 | The slot `finish_withdrawal` first missed the payout in; zero while it has not. |
| 693 | 1 | `withdrawal.remedy` | u8 | The tag of the remedy that asked: `repay_lending` or `return_excess`. |
| 694 | 7 | `withdrawal.reserved` | bytes | Zero. Room for later fields. |
| 701 | 323 | `reserved` | bytes | Zero. Room for later fields: a field taken from here must read all-zero as its default, since accounts created before it hold zeros there. |


### `VenueKind`

The venues the program has adapters for. Values are stored in accounts and never reused.

| Value | Name | What it means |
| --- | --- | --- |
| 1 | `Kamino` | Kamino Lend: collateral and debt in one obligation. |
| 2 | `Phoenix` | Phoenix perpetuals: margin and positions in one trader account. |

## Venue configurations

Venue slots: which venue the account uses for lending and for trading, and the addresses
pinned for it when it was opened.

The core of the program does not know a venue's accounts. A slot holds the venue's kind
and a block of configuration bytes that only that venue's adapter lays out and reads
(ADR 0006). The addresses in it are pinned by the owner's signature when the venue is
opened and never change afterwards (invariant 6, `docs/security/audit-package.md`
section 4).

### `KaminoConfig`

What the account pins when the Kamino venue is opened.

Pinned, because an operation compares the accounts it is given with them and they never
change (invariant 6, `docs/security/audit-package.md` section 4):
- the lending market;
- the obligation, owned by the Ballast account's PDA;
- the reserve the collateral goes to, and the reserve the debt comes from.

Read instead of pinned, and why:
- **A reserve's vaults, mints and token program** are read from the reserve, which is
  pinned. klend never changes them, so pinning them would add only bytes, and the JLP
  market's reserves keep vaults other than the PDAs `klend-interface` derives
  (`docs/research/kamino-jupiter.md`, section 7), so they cannot be derived either.
- **A reserve's farm and the obligation's account in it** can change: the market's owner may
  point a reserve at a new farm (klend's `UpdateFarmCollateral` and `UpdateFarmDebt` modes).
  A pinned farm would then stop every operation, the owner's exit included, for good. The
  farm state is compared with the reserve's farm at each operation, and klend checks that
  the obligation's farm account belongs to the obligation and to that farm.
- **The lending market authority** is derived by klend from the market in every instruction
  that takes it, with the bump the market records. It holds nothing of Ballast's and is never
  signed for by Ballast.
- **The user metadata** is taken only when the obligation is created; klend derives it from
  the owner.
- **The oracles** of a reserve are checked by klend against the reserve's configuration at
  each refresh, and the market's owner may change them.

The Kamino venue's configuration in the account's lending slot.

Venue `Kamino` (kind 1), layout version 1, in the `lending` slot. Offsets are from the account's first byte; the slot's `config` begins at 141.

| Offset | Size | Field | Type | What it is |
| --- | --- | --- | --- | --- |
| 141 | 32 | `lending_market` | pubkey | The lending market of the obligation and of both reserves. |
| 173 | 32 | `obligation` | pubkey | The obligation, owned by the Ballast account's PDA: klend's default obligation of the PDA in `lending_market` (tag 0, id 0). |
| 205 | 32 | `collateral_reserve` | pubkey | The reserve the collateral is deposited to (JLP). |
| 237 | 32 | `debt_reserve` | pubkey | The reserve the debt is borrowed from (USDC). |
| 269 | 128 | `reserved` | bytes | Zero. Room for later fields. |

### `PhoenixConfig`

`PhoenixConfig`: what a Ballast account pins for Phoenix when its owner opens the venue.

What is the same for every Ballast account (the programs and the exchange's shared
accounts) is a program constant (`address`). What differs between accounts is
stored here, written once with the owner's signature and never changed (invariant 6):

- the trader account. It is Eternal's program address of `["trader", Ballast account,
  [0, 0]]`, but deriving it costs a syscall on every call, while comparing a stored
  address costs nothing; the venue is opened only after Phoenix has created it for the
  Ballast account, so the stored address is Phoenix's own;
- the markets the account may trade. Each Phoenix market has its own order book and
  splines account, Phoenix lists and delists markets without a Ballast upgrade, and the
  owner picks the markets that hedge the account's collateral.

What a Ballast account pins for Phoenix, laid out in its trading slot.

Venue `Phoenix` (kind 2), layout version 1, in the `trading` slot. Offsets are from the account's first byte; the slot's `config` begins at 405.

| Offset | Size | Field | Type | What it is |
| --- | --- | --- | --- | --- |
| 405 | 32 | `trader_account` | pubkey | The account's Phoenix trader account, whose authority is the Ballast account. |
| 437 | 204 | `markets` | `PhoenixMarket` × 3 | The markets the account may trade, in the order the owner gave them, then entries of zero. |
| 437 | 68 | `markets[0]` | `PhoenixMarket` | A Phoenix perp market: the accounts an order on it names, and the asset Phoenix keeps the position in. |
| 437 | 32 | `markets[0].orderbook` | pubkey | The market's order book. |
| 469 | 32 | `markets[0].splines` | pubkey | The market's splines: Eternal's program address of `["spline", orderbook]`. |
| 501 | 4 | `markets[0].asset_id` | u32 | Phoenix's id of the market's asset, which positions and per-asset views name (SOL 0, BTC 1 and ETH 2 on mainnet). |
| 505 | 68 | `markets[1]` | `PhoenixMarket` | A Phoenix perp market: the accounts an order on it names, and the asset Phoenix keeps the position in. |
| 505 | 32 | `markets[1].orderbook` | pubkey | The market's order book. |
| 537 | 32 | `markets[1].splines` | pubkey | The market's splines: Eternal's program address of `["spline", orderbook]`. |
| 569 | 4 | `markets[1].asset_id` | u32 | Phoenix's id of the market's asset, which positions and per-asset views name (SOL 0, BTC 1 and ETH 2 on mainnet). |
| 573 | 68 | `markets[2]` | `PhoenixMarket` | A Phoenix perp market: the accounts an order on it names, and the asset Phoenix keeps the position in. |
| 573 | 32 | `markets[2].orderbook` | pubkey | The market's order book. |
| 605 | 32 | `markets[2].splines` | pubkey | The market's splines: Eternal's program address of `["spline", orderbook]`. |
| 637 | 4 | `markets[2].asset_id` | u32 | Phoenix's id of the market's asset, which positions and per-asset views name (SOL 0, BTC 1 and ETH 2 on mainnet). |
| 641 | 20 | `reserved` | bytes | Zero. Room for later fields. |
