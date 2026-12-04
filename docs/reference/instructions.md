# Instructions

_Generated from the program's source by `programs/ballast/tests/golden`. Do not edit: run `make vectors`._

What a client needs to call an instruction: its tag and its accounts.

Instruction data: the first byte names the instruction, the rest are its arguments.
Tags are stable: a tag is never reused or renumbered, even after its instruction is removed.
Owner instructions take tags from `0x00..=0x3F`, permissionless ones from `0x40..=0x7F`.

Each instruction lists its accounts as `AccountSpec`s, `ACCOUNTS` in its own module under
`instructions`, next to its arguments. Clients build the list from them, and the
references and vectors are generated from them. Host tests check that every instruction
refuses an account that breaks its entry.

Program: `Ba11ast1111111111111111111111111111111111111`.

| Tag | Instruction | Who may call it | Accounts | Bytes of arguments |
| --- | --- | --- | --- | --- |
| `0x00` | [`create_account`](#create_account) | the owner | 5 | 40 |
| `0x10` | [`update_settings`](#update_settings) | the owner | 4 | 38 |
| `0x40` | [`apply_settings`](#apply_settings) | anyone | 3 | 0 |

## `create_account`

Tag `0x00`.

`create_account`, owner only: create the owner's Ballast account number `index`.

The account is the program address of [`SEED`](accounts.md#constants), the owner and `index` with the canonical
bump, so an owner has one account per number and clients find it without an index. It
starts with the given settings in force, nothing pending and no venue open; each venue is
opened by its own instruction.

Anyone can send lamports to the address before the account exists, and the System
program's `CreateAccount` refuses an address that holds lamports. So a funded address is
created in three steps instead: top it up to the rent-exempt minimum, allocate its data,
assign it to this program. Sending lamports there cannot block an owner's account.

Emits [`SettingsChanged`](events.md#settingschanged) with [`SettingsChange::Created`](events.md#settingschange), the account's first event.

### Accounts

| # | Account | Signs | Writable | Address | What it is |
| --- | --- | --- | --- | --- | --- |
| 0 | `owner` | yes | yes |  | the owner, who pays the rent |
| 1 | `account` |  | yes |  | the new account, at the program address of the owner and its number |
| 2 | `system_program` |  |  | `11111111111111111111111111111111` | the System program |
| 3 | `event_authority` |  |  | `B4cBfcrD6f1MdU4PVRrHXZewnuUZEQrhzKqBhXSJMUpi` | the event authority, which signs the instruction's events |
| 4 | `program` |  |  | `Ba11ast1111111111111111111111111111111111111` | this program, which the instruction's events call |

### Arguments

`CreateAccountArgs`: 40 bytes after the tag.

| Offset | Size | Field | Type | What it is |
| --- | --- | --- | --- | --- |
| 1 | 2 | `index` | u16 | The account's number among the owner's accounts, a seed of its address. |
| 3 | 38 | `settings` | `SettingsData` | The settings in force from the start. |
| 3 | 1 | `settings.mode` | u8 | `Mode`: 0 off, 1 warn only, 2 protect. |
| 4 | 1 | `settings.deleverage_order` | u8 | `DeleverageOrder`: 0 trading first, 1 lending first. |
| 5 | 4 | `settings.trading_min` | u32 | Trading band minimum, in basis points of maintenance margin. |
| 9 | 4 | `settings.trading_target` | u32 | Trading band target, in basis points of maintenance margin. |
| 13 | 4 | `settings.trading_max` | u32 | Trading band maximum, in basis points of maintenance margin. |
| 17 | 4 | `settings.lending_target` | u32 | Lending band target, in basis points of the liquidation debt. |
| 21 | 4 | `settings.lending_trigger` | u32 | Lending band trigger, in basis points of the liquidation debt. |
| 25 | 4 | `settings.borrow_cap_ltv` | u32 | Borrow cap, as an LTV in basis points of collateral. |
| 29 | 4 | `settings.max_slippage` | u32 | Maximum slippage for automatic reductions and swaps, in basis points. |
| 33 | 8 | `settings.return_threshold` | i64 | Smallest excess worth returning from the trading venue, in micro-dollars. |

## `update_settings`

Tag `0x10`.

`update_settings`, owner only: change the autopilot settings.

A change toward safety applies at once. A change that increases risk in any respect, as
`Settings::is_risk_increase_to` decides, waits
[`SETTINGS_DELAY_SECONDS`](#constants) as pending settings; then anyone may apply it with
[`apply_settings`](#apply_settings) (invariant 7, `ballast-tech.md` section 2).

Each call replaces whatever was pending. The owner cancels a pending change by sending
the settings in force: that is no change, so it applies at once and clears the pending one.

Emits [`SettingsChanged`](events.md#settingschanged): [`SettingsChange::Applied`](events.md#settingschange) or [`SettingsChange::Scheduled`](events.md#settingschange).

### Accounts

| # | Account | Signs | Writable | Address | What it is |
| --- | --- | --- | --- | --- | --- |
| 0 | `owner` | yes |  |  | the owner |
| 1 | `account` |  | yes |  | the owner's Ballast account |
| 2 | `event_authority` |  |  | `B4cBfcrD6f1MdU4PVRrHXZewnuUZEQrhzKqBhXSJMUpi` | the event authority, which signs the instruction's events |
| 3 | `program` |  |  | `Ba11ast1111111111111111111111111111111111111` | this program, which the instruction's events call |

### Arguments

`SettingsData`: 38 bytes after the tag.

| Offset | Size | Field | Type | What it is |
| --- | --- | --- | --- | --- |
| 1 | 1 | `mode` | u8 | `Mode`: 0 off, 1 warn only, 2 protect. |
| 2 | 1 | `deleverage_order` | u8 | `DeleverageOrder`: 0 trading first, 1 lending first. |
| 3 | 4 | `trading_min` | u32 | Trading band minimum, in basis points of maintenance margin. |
| 7 | 4 | `trading_target` | u32 | Trading band target, in basis points of maintenance margin. |
| 11 | 4 | `trading_max` | u32 | Trading band maximum, in basis points of maintenance margin. |
| 15 | 4 | `lending_target` | u32 | Lending band target, in basis points of the liquidation debt. |
| 19 | 4 | `lending_trigger` | u32 | Lending band trigger, in basis points of the liquidation debt. |
| 23 | 4 | `borrow_cap_ltv` | u32 | Borrow cap, as an LTV in basis points of collateral. |
| 27 | 4 | `max_slippage` | u32 | Maximum slippage for automatic reductions and swaps, in basis points. |
| 31 | 8 | `return_threshold` | i64 | Smallest excess worth returning from the trading venue, in micro-dollars. |

## `apply_settings`

Tag `0x40`.

`apply_settings`, anyone: put pending settings in force once their delay has passed.

The instruction applies only settings the owner signed with [`update_settings`](#update_settings),
and only after [`SETTINGS_DELAY_SECONDS`](#constants). Anyone may call it, so a
risk-increasing change the owner asked for does not depend on our keeper.

Emits [`SettingsChanged`](events.md#settingschanged) with [`SettingsChange::AppliedAfterDelay`](events.md#settingschange).

### Accounts

| # | Account | Signs | Writable | Address | What it is |
| --- | --- | --- | --- | --- | --- |
| 0 | `account` |  | yes |  | a Ballast account with pending settings |
| 1 | `event_authority` |  |  | `B4cBfcrD6f1MdU4PVRrHXZewnuUZEQrhzKqBhXSJMUpi` | the event authority, which signs the instruction's events |
| 2 | `program` |  |  | `Ba11ast1111111111111111111111111111111111111` | this program, which the instruction's events call |

### Arguments

None: the data is the tag alone.

## Constants

| Name | Value | What it is |
| --- | --- | --- |
| `SETTINGS_DELAY_SECONDS` | 3600 | How long a risk-increasing settings change waits before it can be applied: one hour. A change toward safety applies at once (invariant 7, `ballast-tech.md` section 2). The delay means a mistaken or malicious "turn protection off" cannot take effect unnoticed in the middle of a crash (`ballast.md` section 3.3). |
