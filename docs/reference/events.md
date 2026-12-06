# Events

_Generated from the program's source by `programs/ballast/tests/golden`. Do not edit: run `make vectors`._

Events: what each instruction did, recorded as a call from this program to itself
(ADR 0005).

An instruction emits its event as its last step: a CPI to this program whose data is
[`TAG`](#constants) and then the event, signed by [`AUTHORITY`](#constants). Only this program can sign as
[`AUTHORITY`](#constants), and only in a call it makes itself, so an inner instruction to this program
signed by it was written by this program. Readers find events among a transaction's inner
instructions, which are never cut short. Logs are, silently, so events are not logged.

The format is Anchor's, so tools that read Anchor events from an IDL can read these: the
tag is Anchor's `EVENT_IX_TAG` in little-endian order, and each event begins with the first
eight bytes of sha256("event:&lt;Name>"). The fields follow packed and little-endian, which is
how Borsh lays out fixed-size fields.

Every event begins with a `Header`. A new field goes at the end of an event and raises
its `Event::VERSION`; any other change makes a new event under a new name. Values of the
enumerations in events are only ever appended.

## Constants

| Name | Value | What it is |
| --- | --- | --- |
| `TAG` | `e4 45 a5 2e 51 cb 9a 1d` | The first bytes of an event's CPI data: sha256("anchor:event")[..8] sent little-endian, as Anchor sends its `EVENT_IX_TAG`. No instruction tag is `0xE4`. |
| `AUTHORITY` | `9XKqnyUEVwH6nXGFKPutzo7HcEuY98PMzhCApirKwoKh` | The event authority: the program address that signs every event. Nothing creates it. |
| `AUTHORITY_SEED` | `"__event_authority"` | The seed of [`AUTHORITY`](#constants). |
| `AUTHORITY_BUMP` | 255 | The bump of [`AUTHORITY`](#constants), the canonical one under `ID`. It changes with the program's address; a test checks it. |

## `SettingsChanged`

An account's settings changed, or will once their delay has passed.

- **Discriminator:** `f9 cf a3 02 75 6f 1d d6`, the first eight bytes of sha256("event:SettingsChanged").
- **Version:** 1.
- **Size:** 120 bytes with the tag.

| Offset | Size | Field | Type | What it is |
| --- | --- | --- | --- | --- |
| 0 | 8 | `tag` | bytes | [`TAG`](#constants). |
| 8 | 65 | `header` | `Header` | The header. |
| 8 | 8 | `header.discriminator` | bytes | `Event::DISCRIMINATOR` of the event. |
| 16 | 1 | `header.version` | u8 | `Event::VERSION` of the event. |
| 17 | 32 | `header.account` | pubkey | The Ballast account the event is about. |
| 49 | 8 | `header.seq` | u64 | The account's events so far, this one included: 1 for its first. There are no gaps, so a reader knows when it has missed one. |
| 57 | 8 | `header.slot` | u64 | The slot of the instruction. |
| 65 | 8 | `header.unix_timestamp` | i64 | The Unix time the instruction's rules used. |
| 73 | 1 | `change` | u8 | [`SettingsChange`](#settingschange). |
| 74 | 8 | `effective_at` | i64 | From when the settings may be in force: the event's own time for [`SettingsChange::Created`](#settingschange) and [`SettingsChange::Applied`](#settingschange), the end of the delay for [`SettingsChange::Scheduled`](#settingschange) and [`SettingsChange::AppliedAfterDelay`](#settingschange). |
| 82 | 38 | `settings` | `SettingsData` | The settings, as the account stores them. |
| 82 | 1 | `settings.mode` | u8 | `Mode`: 0 off, 1 warn only, 2 protect. |
| 83 | 1 | `settings.deleverage_order` | u8 | `DeleverageOrder`: 0 trading first, 1 lending first. |
| 84 | 4 | `settings.trading_min` | u32 | Trading band minimum, in basis points of maintenance margin. |
| 88 | 4 | `settings.trading_target` | u32 | Trading band target, in basis points of maintenance margin. |
| 92 | 4 | `settings.trading_max` | u32 | Trading band maximum, in basis points of maintenance margin. |
| 96 | 4 | `settings.lending_target` | u32 | Lending band target, in basis points of the liquidation debt. |
| 100 | 4 | `settings.lending_trigger` | u32 | Lending band trigger, in basis points of the liquidation debt. |
| 104 | 4 | `settings.borrow_cap_ltv` | u32 | Borrow cap, as an LTV in basis points of collateral. |
| 108 | 4 | `settings.max_slippage` | u32 | Maximum slippage for automatic reductions and swaps, in basis points. |
| 112 | 8 | `settings.return_threshold` | i64 | Smallest excess worth returning from the trading venue, in micro-dollars. |

### `SettingsChange`

How an account's settings changed. The values are stable: new ones are appended, and none
is reused.

| Value | Name | What it means |
| --- | --- | --- |
| 1 | `Created` | The account was created with these settings. |
| 2 | `Applied` | The owner sent settings that do not increase risk. They are in force at once, and any pending change is cleared. |
| 3 | `Scheduled` | The owner sent riskier settings. They wait for the delay. |
| 4 | `AppliedAfterDelay` | Pending settings were put in force after their delay. |

## `VenueOpened`

A venue was opened in the account's slot for its role, or its account was created again.

- **Discriminator:** `86 1d 6b 5f 3c fe 09 c8`, the first eight bytes of sha256("event:VenueOpened").
- **Version:** 1.
- **Size:** 75 bytes with the tag.

| Offset | Size | Field | Type | What it is |
| --- | --- | --- | --- | --- |
| 0 | 8 | `tag` | bytes | [`TAG`](#constants). |
| 8 | 65 | `header` | `Header` | The header. |
| 8 | 8 | `header.discriminator` | bytes | `Event::DISCRIMINATOR` of the event. |
| 16 | 1 | `header.version` | u8 | `Event::VERSION` of the event. |
| 17 | 32 | `header.account` | pubkey | The Ballast account the event is about. |
| 49 | 8 | `header.seq` | u64 | The account's events so far, this one included: 1 for its first. There are no gaps, so a reader knows when it has missed one. |
| 57 | 8 | `header.slot` | u64 | The slot of the instruction. |
| 65 | 8 | `header.unix_timestamp` | i64 | The Unix time the instruction's rules used. |
| 73 | 1 | `venue` | u8 | [`VenueKind`](accounts.md#venuekind). |
| 74 | 1 | `reopened` | u8 | 1 if the venue was open already and this created its account again: Kamino's obligation, after klend closed it. 0 when the venue is opened. |

### `VenueKind`

The venues the program has adapters for. Values are stored in accounts and never reused.

| Value | Name | What it means |
| --- | --- | --- |
| 1 | `Kamino` | Kamino Lend: collateral and debt in one obligation. |
| 2 | `Phoenix` | Phoenix perpetuals: margin and positions in one trader account. |

## `FundsMoved`

Funds moved between the account and a venue, or from the account to its owner.

- **Discriminator:** `2d d5 8e 1b e9 4c d2 08`, the first eight bytes of sha256("event:FundsMoved").
- **Version:** 1.
- **Size:** 188 bytes with the tag.

| Offset | Size | Field | Type | What it is |
| --- | --- | --- | --- | --- |
| 0 | 8 | `tag` | bytes | [`TAG`](#constants). |
| 8 | 65 | `header` | `Header` | The header. |
| 8 | 8 | `header.discriminator` | bytes | `Event::DISCRIMINATOR` of the event. |
| 16 | 1 | `header.version` | u8 | `Event::VERSION` of the event. |
| 17 | 32 | `header.account` | pubkey | The Ballast account the event is about. |
| 49 | 8 | `header.seq` | u64 | The account's events so far, this one included: 1 for its first. There are no gaps, so a reader knows when it has missed one. |
| 57 | 8 | `header.slot` | u64 | The slot of the instruction. |
| 65 | 8 | `header.unix_timestamp` | i64 | The Unix time the instruction's rules used. |
| 73 | 1 | `operation` | u8 | [`FundsOperation`](#fundsoperation). |
| 74 | 32 | `mint` | pubkey | The mint of the tokens that moved: for [`FundsOperation::CloseTokenAccount`](#fundsoperation), the closed account's; for [`FundsOperation::WithdrawLamports`](#fundsoperation), all zero. |
| 106 | 8 | `amount` | u64 | What moved, in base units of `mint`, as the account's balance changed. Lamports for [`FundsOperation::CloseTokenAccount`](#fundsoperation) and [`FundsOperation::WithdrawLamports`](#fundsoperation); for a queued withdrawal, the amount requested. |
| 114 | 1 | `queued` | u8 | 1 if the venue queued the withdrawal: nothing has moved yet, and a permissionless crank pays it later. 0 otherwise. |
| 115 | 73 | `health` | `Health` | The health the instruction read for its check. |
| 115 | 1 | `health.kind` | u8 | [`HealthKind`](#healthkind): which of the two fields holds the health. The other is zero, and both are for [`HealthKind::None`](#healthkind). |
| 116 | 32 | `health.lending` | `LendingHealthData` | The lending venue's health in micro-dollars, for [`HealthKind::Lending`](#healthkind). |
| 116 | 8 | `health.lending.collateral` | i64 | The collateral's value. |
| 124 | 8 | `health.lending.debt` | i64 | The debt's value, adjusted by the venue's borrow factor. |
| 132 | 8 | `health.lending.allowed_debt` | i64 | The debt the venue lets the account borrow up to. |
| 140 | 8 | `health.lending.liquidation_debt` | i64 | The debt at which the venue liquidates. |
| 148 | 40 | `health.trading` | `TradingHealthData` | The trading venue's health in micro-dollars, for [`HealthKind::Trading`](#healthkind). |
| 148 | 8 | `health.trading.equity` | i64 | The account's equity, which the venue weighs against its margin requirements. |
| 156 | 8 | `health.trading.maintenance` | i64 | The maintenance margin: below it, the venue liquidates. |
| 164 | 8 | `health.trading.initial` | i64 | The initial margin: what opening positions requires. |
| 172 | 8 | `health.trading.notional` | i64 | The positions' value at the mark price, each taken positive. |
| 180 | 8 | `health.trading.withdrawable` | i64 | What the venue lets the account withdraw now. |

### `FundsOperation`

What moved funds. The values are stable: new ones are appended, and none is reused.

| Value | Name | What it means |
| --- | --- | --- |
| 1 | `DepositCollateral` | The account's collateral token went to the lending venue. |
| 2 | `WithdrawCollateral` | Collateral came back from the lending venue. |
| 3 | `Borrow` | The lending venue lent the account its debt token. |
| 4 | `Repay` | The account paid debt back. |
| 5 | `DepositMargin` | The account's USDC went to the trading venue as margin. |
| 6 | `WithdrawMargin` | Margin came back from the trading venue, or was requested back. |
| 7 | `ClaimMargin` | A queued margin withdrawal, paid since, was turned back into USDC. |
| 8 | `WithdrawTokens` | Tokens went from the account to the owner's wallet. |
| 9 | `CloseTokenAccount` | A token account of the account was closed, its rent sent to the owner. |
| 10 | `WithdrawLamports` | Lamports above the account's rent went to the owner. |

### `HealthKind`

Which health an event carries. The values are stable: new ones are appended, and none is
reused.

| Value | Name | What it means |
| --- | --- | --- |
| 0 | `None` | No health: the instruction only takes risk away, or leaves nothing at the venue to be at risk. |
| 1 | `Lending` | The lending venue's, read after the action for the lending envelope. |
| 2 | `Trading` | The trading venue's, read after the action for the trading envelope. |

## `OrderSent`

An order was sent to the trading venue, or the account's orders on a market cancelled.

- **Discriminator:** `45 91 3e f3 d0 88 5a f0`, the first eight bytes of sha256("event:OrderSent").
- **Version:** 1.
- **Size:** 168 bytes with the tag.

| Offset | Size | Field | Type | What it is |
| --- | --- | --- | --- | --- |
| 0 | 8 | `tag` | bytes | [`TAG`](#constants). |
| 8 | 65 | `header` | `Header` | The header. |
| 8 | 8 | `header.discriminator` | bytes | `Event::DISCRIMINATOR` of the event. |
| 16 | 1 | `header.version` | u8 | `Event::VERSION` of the event. |
| 17 | 32 | `header.account` | pubkey | The Ballast account the event is about. |
| 49 | 8 | `header.seq` | u64 | The account's events so far, this one included: 1 for its first. There are no gaps, so a reader knows when it has missed one. |
| 57 | 8 | `header.slot` | u64 | The slot of the instruction. |
| 65 | 8 | `header.unix_timestamp` | i64 | The Unix time the instruction's rules used. |
| 73 | 1 | `action` | u8 | [`OrderAction`](#orderaction). |
| 74 | 4 | `asset_id` | u32 | The market's asset, as the trading venue numbers it. |
| 78 | 1 | `side` | u8 | [`OrderSide`](#orderside): 0 buy, 1 sell; 0 for a cancellation. |
| 79 | 8 | `base_lots` | u64 | The order's size in the market's base lots; 0 for a cancellation. |
| 87 | 8 | `price_limit` | u64 | The worst price the order may fill at, in the market's ticks; 0 for a cancellation. |
| 95 | 73 | `health` | `Health` | The health the instruction read for its check after an order that may add to a position; none after a reduce-only order or a cancellation. |
| 95 | 1 | `health.kind` | u8 | [`HealthKind`](#healthkind): which of the two fields holds the health. The other is zero, and both are for [`HealthKind::None`](#healthkind). |
| 96 | 32 | `health.lending` | `LendingHealthData` | The lending venue's health in micro-dollars, for [`HealthKind::Lending`](#healthkind). |
| 96 | 8 | `health.lending.collateral` | i64 | The collateral's value. |
| 104 | 8 | `health.lending.debt` | i64 | The debt's value, adjusted by the venue's borrow factor. |
| 112 | 8 | `health.lending.allowed_debt` | i64 | The debt the venue lets the account borrow up to. |
| 120 | 8 | `health.lending.liquidation_debt` | i64 | The debt at which the venue liquidates. |
| 128 | 40 | `health.trading` | `TradingHealthData` | The trading venue's health in micro-dollars, for [`HealthKind::Trading`](#healthkind). |
| 128 | 8 | `health.trading.equity` | i64 | The account's equity, which the venue weighs against its margin requirements. |
| 136 | 8 | `health.trading.maintenance` | i64 | The maintenance margin: below it, the venue liquidates. |
| 144 | 8 | `health.trading.initial` | i64 | The initial margin: what opening positions requires. |
| 152 | 8 | `health.trading.notional` | i64 | The positions' value at the mark price, each taken positive. |
| 160 | 8 | `health.trading.withdrawable` | i64 | What the venue lets the account withdraw now. |

### `OrderAction`

What an order instruction did. The values are stable: new ones are appended, and none is
reused.

| Value | Name | What it means |
| --- | --- | --- |
| 1 | `Placed` | An order was sent. |
| 2 | `Reduced` | A reduce-only order was sent. |
| 3 | `Cancelled` | The account's resting orders on the market were cancelled. |

### `OrderSide`

The side of an order: the byte an order's arguments and an [`OrderSent`](#ordersent)
event hold. The values are stable.

| Value | Name | What it means |
| --- | --- | --- |
| 0 | `Buy` | Buy: a long, or less of a short. |
| 1 | `Sell` | Sell: a short, or less of a long. |

## `Protected`

The autopilot ran a remedy on the account (ADR 0009). With the settings in force, `before`
gives `decide()` the action that ran.

- **Discriminator:** `b4 54 31 14 d4 c9 cf 5a`, the first eight bytes of sha256("event:Protected").
- **Version:** 1.
- **Size:** 263 bytes with the tag.

| Offset | Size | Field | Type | What it is |
| --- | --- | --- | --- | --- |
| 0 | 8 | `tag` | bytes | [`TAG`](#constants). |
| 8 | 65 | `header` | `Header` | The header. |
| 8 | 8 | `header.discriminator` | bytes | `Event::DISCRIMINATOR` of the event. |
| 16 | 1 | `header.version` | u8 | `Event::VERSION` of the event. |
| 17 | 32 | `header.account` | pubkey | The Ballast account the event is about. |
| 49 | 8 | `header.seq` | u64 | The account's events so far, this one included: 1 for its first. There are no gaps, so a reader knows when it has missed one. |
| 57 | 8 | `header.slot` | u64 | The slot of the instruction. |
| 65 | 8 | `header.unix_timestamp` | i64 | The Unix time the instruction's rules used. |
| 73 | 1 | `remedy` | u8 | The tag of the remedy's instruction, from `top_up_trading` to `reduce_trading`. |
| 74 | 32 | `caller` | pubkey | Who called the remedy: anyone may. |
| 106 | 8 | `amount` | u64 | The amount in base units of USDC: deposited for a top-up, repaid for a withdrawal the trading venue paid at once, requested for one it queued; zero for a reduction. |
| 114 | 4 | `fraction_bps` | u32 | The share of each position a reduction closed, in basis points; zero for the others. |
| 118 | 1 | `queued` | u8 | 1 if the trading venue queued the withdrawal: nothing is repaid yet, and `finish_withdrawal` repays once the venue pays. 0 otherwise. |
| 119 | 72 | `before` | `DecisionHealth` | Both venues' health as the decision read it, in base units of USDC. |
| 119 | 32 | `before.lending` | `LendingHealthData` | The lending venue's. |
| 119 | 8 | `before.lending.collateral` | i64 | The collateral's value. |
| 127 | 8 | `before.lending.debt` | i64 | The debt's value, adjusted by the venue's borrow factor. |
| 135 | 8 | `before.lending.allowed_debt` | i64 | The debt the venue lets the account borrow up to. |
| 143 | 8 | `before.lending.liquidation_debt` | i64 | The debt at which the venue liquidates. |
| 151 | 40 | `before.trading` | `TradingHealthData` | The trading venue's, the withdrawals in its queue counted as paid. |
| 151 | 8 | `before.trading.equity` | i64 | The account's equity, which the venue weighs against its margin requirements. |
| 159 | 8 | `before.trading.maintenance` | i64 | The maintenance margin: below it, the venue liquidates. |
| 167 | 8 | `before.trading.initial` | i64 | The initial margin: what opening positions requires. |
| 175 | 8 | `before.trading.notional` | i64 | The positions' value at the mark price, each taken positive. |
| 183 | 8 | `before.trading.withdrawable` | i64 | What the venue lets the account withdraw now. |
| 191 | 72 | `after` | `DecisionHealth` | Both venues' health after the action, read the same way, in base units of USDC. A venue the action did not touch is not read again: its health after is its health before. |
| 191 | 32 | `after.lending` | `LendingHealthData` | The lending venue's. |
| 191 | 8 | `after.lending.collateral` | i64 | The collateral's value. |
| 199 | 8 | `after.lending.debt` | i64 | The debt's value, adjusted by the venue's borrow factor. |
| 207 | 8 | `after.lending.allowed_debt` | i64 | The debt the venue lets the account borrow up to. |
| 215 | 8 | `after.lending.liquidation_debt` | i64 | The debt at which the venue liquidates. |
| 223 | 40 | `after.trading` | `TradingHealthData` | The trading venue's, the withdrawals in its queue counted as paid. |
| 223 | 8 | `after.trading.equity` | i64 | The account's equity, which the venue weighs against its margin requirements. |
| 231 | 8 | `after.trading.maintenance` | i64 | The maintenance margin: below it, the venue liquidates. |
| 239 | 8 | `after.trading.initial` | i64 | The initial margin: what opening positions requires. |
| 247 | 8 | `after.trading.notional` | i64 | The positions' value at the mark price, each taken positive. |
| 255 | 8 | `after.trading.withdrawable` | i64 | What the venue lets the account withdraw now. |

## `WithdrawalFinished`

`finish_withdrawal` cleared the autopilot's withdrawal (ADR 0009): its payout found and
repaid, or not found within the window.

- **Discriminator:** `1f 99 36 28 76 3b 51 39`, the first eight bytes of sha256("event:WithdrawalFinished").
- **Version:** 1.
- **Size:** 130 bytes with the tag.

| Offset | Size | Field | Type | What it is |
| --- | --- | --- | --- | --- |
| 0 | 8 | `tag` | bytes | [`TAG`](#constants). |
| 8 | 65 | `header` | `Header` | The header. |
| 8 | 8 | `header.discriminator` | bytes | `Event::DISCRIMINATOR` of the event. |
| 16 | 1 | `header.version` | u8 | `Event::VERSION` of the event. |
| 17 | 32 | `header.account` | pubkey | The Ballast account the event is about. |
| 49 | 8 | `header.seq` | u64 | The account's events so far, this one included: 1 for its first. There are no gaps, so a reader knows when it has missed one. |
| 57 | 8 | `header.slot` | u64 | The slot of the instruction. |
| 65 | 8 | `header.unix_timestamp` | i64 | The Unix time the instruction's rules used. |
| 73 | 32 | `caller` | pubkey | Who called `finish_withdrawal`: anyone may. |
| 105 | 1 | `remedy` | u8 | The tag of the remedy that asked for the withdrawal. |
| 106 | 8 | `requested` | u64 | The amount the remedy asked for, in base units of USDC. |
| 114 | 8 | `unwrapped` | u64 | What was turned back into USDC: the amount requested, or zero when the window passed without the payout. |
| 122 | 8 | `repaid` | u64 | What repaid lending debt: no more than the debt, and zero on an obligation closed or without debt. The rest stays in the account. |

## `WithdrawalUnpaid`

`finish_withdrawal` first missed the payout of the autopilot's withdrawal (ADR 0009): the
token account named did not hold it. Phoenix may have dropped the request, or paid it
into another account; the record may be cleared without it from `clearable_from`.

- **Discriminator:** `1f a5 90 1f 35 0b 21 1c`, the first eight bytes of sha256("event:WithdrawalUnpaid").
- **Version:** 1.
- **Size:** 122 bytes with the tag.

| Offset | Size | Field | Type | What it is |
| --- | --- | --- | --- | --- |
| 0 | 8 | `tag` | bytes | [`TAG`](#constants). |
| 8 | 65 | `header` | `Header` | The header. |
| 8 | 8 | `header.discriminator` | bytes | `Event::DISCRIMINATOR` of the event. |
| 16 | 1 | `header.version` | u8 | `Event::VERSION` of the event. |
| 17 | 32 | `header.account` | pubkey | The Ballast account the event is about. |
| 49 | 8 | `header.seq` | u64 | The account's events so far, this one included: 1 for its first. There are no gaps, so a reader knows when it has missed one. |
| 57 | 8 | `header.slot` | u64 | The slot of the instruction. |
| 65 | 8 | `header.unix_timestamp` | i64 | The Unix time the instruction's rules used. |
| 73 | 32 | `caller` | pubkey | Who called `finish_withdrawal`: anyone may. |
| 105 | 1 | `remedy` | u8 | The tag of the remedy that asked for the withdrawal. |
| 106 | 8 | `requested` | u64 | The amount the remedy asked for, in base units of USDC. |
| 114 | 8 | `clearable_from` | u64 | The slot from which `finish_withdrawal` may clear the record without the payout. |
