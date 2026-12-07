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

Program: `HAxZYrQ5WtbvsoooEEYGDKY7q9oYLgmHpNnNcEkExXJp`.

| Tag | Instruction | Who may call it | Accounts | Bytes of arguments |
| --- | --- | --- | --- | --- |
| `0x00` | [`create_account`](#create_account) | the owner | 5 | 40 |
| `0x01` | [`open_kamino`](#open_kamino) | the owner | 20 | 0 |
| `0x02` | [`open_phoenix`](#open_phoenix) | the owner | 11 | 0 |
| `0x10` | [`update_settings`](#update_settings) | the owner | 4 | 38 |
| `0x20` | [`deposit_collateral`](#deposit_collateral) | the owner | 28 | 8 |
| `0x21` | [`withdraw_collateral`](#withdraw_collateral) | the owner | 28 | 8 |
| `0x22` | [`borrow`](#borrow) | the owner | 27 | 8 |
| `0x23` | [`repay`](#repay) | the owner | 27 | 8 |
| `0x28` | [`deposit_margin`](#deposit_margin) | the owner | 19 | 8 |
| `0x29` | [`withdraw_margin`](#withdraw_margin) | the owner | 22 | 8 |
| `0x2a` | [`claim_margin`](#claim_margin) | the owner | 12 | 0 |
| `0x2b` | [`place_order`](#place_order) | the owner | 14 | 17 |
| `0x2c` | [`reduce_position`](#reduce_position) | the owner | 13 | 17 |
| `0x2d` | [`cancel_orders`](#cancel_orders) | the owner | 13 | 0 |
| `0x30` | [`withdraw_tokens`](#withdraw_tokens) | the owner | 7 | 8 |
| `0x31` | [`close_token_account`](#close_token_account) | the owner | 6 | 0 |
| `0x32` | [`withdraw_lamports`](#withdraw_lamports) | the owner | 4 | 0 |
| `0x40` | [`apply_settings`](#apply_settings) | anyone | 3 | 0 |
| `0x41` | [`top_up_trading`](#top_up_trading) | anyone | 42 | 0 |
| `0x42` | [`repay_lending`](#repay_lending) | anyone | 42 | 0 |
| `0x43` | [`return_excess`](#return_excess) | anyone | 42 | 0 |
| `0x44` | [`reduce_trading`](#reduce_trading) | anyone | 35 | 0 |
| `0x45` | [`finish_withdrawal`](#finish_withdrawal) | anyone | 33 | 0 |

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
| 3 | `event_authority` |  |  | `9XKqnyUEVwH6nXGFKPutzo7HcEuY98PMzhCApirKwoKh` | the event authority, which signs the instruction's events |
| 4 | `program` |  |  | `HAxZYrQ5WtbvsoooEEYGDKY7q9oYLgmHpNnNcEkExXJp` | this program, which the instruction's events call |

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

## `open_kamino`

Tag `0x01`.

`open_kamino`, owner only: open the lending venue on Kamino, or open it again after klend
closed its obligation (ADR 0008).

- With the lending slot empty, klend creates the Ballast account's user metadata, its
  obligation in the JLP market and the obligation's accounts in both reserves' farms, the
  account's PDA signing and the owner paying the rent. The account then pins the venue
  ([`KaminoConfig`](accounts.md#kaminoconfig)): its addresses never change afterwards (invariant 6).
- With Kamino in the slot and its obligation closed by klend, which a withdrawal of
  everything does, klend creates the obligation again at the pinned address, and nothing
  else: the user metadata and the farm accounts outlive it.
- Otherwise the venue is open: [`BallastError::VenueAlreadyOpen`](errors.md).

Emits [`VenueOpened`](events.md#venueopened).

### Accounts

| # | Account | Signs | Writable | Address | What it is |
| --- | --- | --- | --- | --- | --- |
| 0 | `owner` | yes | yes |  | the owner, who pays the rent of what the instruction creates or receives what it sends |
| 1 | `account` |  | yes |  | the owner's Ballast account |
| 2 | `klend` |  |  | `KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD` | Kamino Lend |
| 3 | `token_program` |  |  | `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA` | SPL Token |
| 4 | `farms` |  |  | `FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr` | Kamino Farms |
| 5 | `instructions_sysvar` |  |  | `Sysvar1nstructions1111111111111111111111111` | the instructions sysvar |
| 6 | `lending_market` |  |  | `DxXdAyU3kCjnyggvHmY5nAwg5cRbbmdyX3npfDMjjMek` | Kamino's JLP market |
| 7 | `lending_market_authority` |  |  |  | the lending market's authority, which klend derives from the market |
| 8 | `collateral_reserve` |  | yes | `DdTmCCjv7zHRD1hJv3E8bpnSEQBzdKkzB1j9ApXX5QoP` | the JLP market's JLP reserve |
| 9 | `collateral_reserve_farm` |  | yes |  | the collateral reserve's collateral farm; the klend program, read-only, if it has none |
| 10 | `collateral_obligation_farm` |  | yes |  | the obligation's account in that farm, which Kamino Farms creates at the address it derives; the klend program, read-only, if the reserve has no collateral farm |
| 11 | `debt_reserve` |  | yes | `Ga4rZytCpq1unD4DbEJ5bkHeUz9g3oh9AAFEi6vSauXp` | the JLP market's USDC reserve |
| 12 | `debt_reserve_farm` |  | yes |  | the debt reserve's debt farm; the klend program, read-only, if it has none |
| 13 | `debt_obligation_farm` |  | yes |  | the obligation's account in that farm, which Kamino Farms creates at the address it derives; the klend program, read-only, if the reserve has no debt farm |
| 14 | `obligation` |  | yes |  | the account's obligation, which klend creates at the address it derives |
| 15 | `user_metadata` |  | yes |  | the account's user metadata, which klend creates at the address it derives |
| 16 | `rent_sysvar` |  |  | `SysvarRent111111111111111111111111111111111` | the rent sysvar |
| 17 | `system_program` |  |  | `11111111111111111111111111111111` | the System Program |
| 18 | `event_authority` |  |  | `9XKqnyUEVwH6nXGFKPutzo7HcEuY98PMzhCApirKwoKh` | the event authority, which signs the instruction's events |
| 19 | `program` |  |  | `HAxZYrQ5WtbvsoooEEYGDKY7q9oYLgmHpNnNcEkExXJp` | this program, which the instruction's events call |

### Arguments

None: the data is the tag alone.

## `open_phoenix`

Tag `0x02`.

`open_phoenix`, owner only: pin the trading venue on Phoenix (ADR 0008).

Ballast does not register the trader account: Phoenix registers and activates it, with its
onboarder's co-signature, in its own instructions. This instruction pins a trader account
that exists and is the Ballast account's, and one to three of Phoenix's markets, each with
its asset read from its order book (`Open::config`). An
unused market is passed as this program's address, for both of its accounts.

The venue opens once: its addresses never change afterwards (invariant 6). With the trading
slot taken: [`BallastError::VenueAlreadyOpen`](errors.md).

Emits [`VenueOpened`](events.md#venueopened).

### Accounts

| # | Account | Signs | Writable | Address | What it is |
| --- | --- | --- | --- | --- | --- |
| 0 | `owner` | yes |  |  | the owner |
| 1 | `account` |  | yes |  | the owner's Ballast account |
| 2 | `trader_account` |  |  |  | the account's Phoenix trader account, which Phoenix registered for it |
| 3 | `orderbook_0` |  |  |  | the order book of the first market to pin |
| 4 | `splines_0` |  |  |  | the first market's splines |
| 5 | `orderbook_1` |  |  |  | the order book of the second market to pin; this program's address if none |
| 6 | `splines_1` |  |  |  | the second market's splines; this program's address if none |
| 7 | `orderbook_2` |  |  |  | the order book of the third market to pin; this program's address if none |
| 8 | `splines_2` |  |  |  | the third market's splines; this program's address if none |
| 9 | `event_authority` |  |  | `9XKqnyUEVwH6nXGFKPutzo7HcEuY98PMzhCApirKwoKh` | the event authority, which signs the instruction's events |
| 10 | `program` |  |  | `HAxZYrQ5WtbvsoooEEYGDKY7q9oYLgmHpNnNcEkExXJp` | this program, which the instruction's events call |

### Arguments

None: the data is the tag alone.

## `update_settings`

Tag `0x10`.

`update_settings`, owner only: change the autopilot settings.

A change toward safety applies at once. A change that increases risk in any respect, as
`Settings::is_risk_increase_to` decides, waits
[`SETTINGS_DELAY_SECONDS`](#constants) as pending settings; then anyone may apply it with
[`apply_settings`](#apply_settings) (invariant 7, `docs/security/audit-package.md` section 4).

Each call replaces whatever was pending. The owner cancels a pending change by sending
the settings in force: that is no change, so it applies at once and clears the pending one.

Emits [`SettingsChanged`](events.md#settingschanged): [`SettingsChange::Applied`](events.md#settingschange) or [`SettingsChange::Scheduled`](events.md#settingschange).

### Accounts

| # | Account | Signs | Writable | Address | What it is |
| --- | --- | --- | --- | --- | --- |
| 0 | `owner` | yes |  |  | the owner |
| 1 | `account` |  | yes |  | the owner's Ballast account |
| 2 | `event_authority` |  |  | `9XKqnyUEVwH6nXGFKPutzo7HcEuY98PMzhCApirKwoKh` | the event authority, which signs the instruction's events |
| 3 | `program` |  |  | `HAxZYrQ5WtbvsoooEEYGDKY7q9oYLgmHpNnNcEkExXJp` | this program, which the instruction's events call |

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

## `deposit_collateral`

Tag `0x20`.

`deposit_collateral`, owner only: move `amount` of the collateral token (JLP) from the
account's token account to the lending venue, as collateral (ADR 0008).

On Kamino: both reserves and the obligation are refreshed, then klend takes the tokens from
the account's token account, the PDA signing. A deposit only takes risk away, so nothing is
checked after it, whatever the account's health.

Emits [`FundsMoved`](events.md#fundsmoved) with
[`FundsOperation::DepositCollateral`](events.md#fundsoperation): the collateral token's mint and what
left the account's token account. No health.

### Accounts

| # | Account | Signs | Writable | Address | What it is |
| --- | --- | --- | --- | --- | --- |
| 0 | `owner` | yes |  |  | the owner |
| 1 | `account` |  | yes |  | the owner's Ballast account |
| 2 | `klend` |  |  | `KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD` | Kamino Lend |
| 3 | `token_program` |  |  | `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA` | SPL Token |
| 4 | `farms` |  |  | `FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr` | Kamino Farms |
| 5 | `instructions_sysvar` |  |  | `Sysvar1nstructions1111111111111111111111111` | the instructions sysvar |
| 6 | `lending_market` |  |  |  | the lending market the venue pinned |
| 7 | `obligation` |  | yes |  | the account's obligation, the one the venue pinned |
| 8 | `collateral_reserve` |  | yes |  | the collateral reserve the venue pinned |
| 9 | `collateral_pyth` |  |  |  | the collateral reserve's Pyth price, or the klend program if it has none |
| 10 | `collateral_switchboard_price` |  |  |  | the collateral reserve's Switchboard price, or the klend program if it has none |
| 11 | `collateral_switchboard_twap` |  |  |  | the collateral reserve's Switchboard TWAP, or the klend program if it has none |
| 12 | `collateral_scope_prices` |  |  |  | the collateral reserve's Scope prices, or the klend program if it has none |
| 13 | `debt_reserve` |  | yes |  | the debt reserve the venue pinned |
| 14 | `debt_pyth` |  |  |  | the debt reserve's Pyth price, or the klend program if it has none |
| 15 | `debt_switchboard_price` |  |  |  | the debt reserve's Switchboard price, or the klend program if it has none |
| 16 | `debt_switchboard_twap` |  |  |  | the debt reserve's Switchboard TWAP, or the klend program if it has none |
| 17 | `debt_scope_prices` |  |  |  | the debt reserve's Scope prices, or the klend program if it has none |
| 18 | `lending_market_authority` |  |  |  | the lending market's authority, which klend derives from the market |
| 19 | `collateral_liquidity_mint` |  |  |  | the collateral reserve's token (JLP), the mint it records |
| 20 | `collateral_liquidity_vault` |  | yes |  | the collateral reserve's vault of its token |
| 21 | `collateral_reserve_collateral_mint` |  | yes |  | the mint of the collateral reserve's receipts, which klend mints for a deposit |
| 22 | `collateral_reserve_collateral_vault` |  | yes |  | the collateral reserve's vault of its receipts |
| 23 | `collateral_token_account` |  | yes |  | the account's token account of the collateral token |
| 24 | `collateral_obligation_farm` |  | yes |  | the obligation's account in the collateral reserve's farm, which klend checks; the klend program, read-only, if the reserve has no collateral farm |
| 25 | `collateral_reserve_farm` |  | yes |  | the collateral reserve's collateral farm; the klend program, read-only, if it has none |
| 26 | `event_authority` |  |  | `9XKqnyUEVwH6nXGFKPutzo7HcEuY98PMzhCApirKwoKh` | the event authority, which signs the instruction's events |
| 27 | `program` |  |  | `HAxZYrQ5WtbvsoooEEYGDKY7q9oYLgmHpNnNcEkExXJp` | this program, which the instruction's events call |

### Arguments

`AmountArgs`: 8 bytes after the tag.

| Offset | Size | Field | Type | What it is |
| --- | --- | --- | --- | --- |
| 1 | 8 | `amount` | u64 | The amount, in base units of the token the instruction names. `u64::MAX` is all of it, where the instruction says so. Never zero. |

## `withdraw_collateral`

Tag `0x21`.

`withdraw_collateral`, owner only: move collateral from the lending venue back to the
account's token account (ADR 0008).

The amount is in the reserve's collateral units, as klend counts deposits: the client
converts from the token at the reserve's rate. `u64::MAX` withdraws everything; klend then
closes the obligation if it has no debt, and [`open_kamino`](#open_kamino) opens the
venue again.

On Kamino: both reserves and the obligation are refreshed, klend redeems the collateral to
the account's token account, the PDA signing, and the collateral reserve and the obligation
are refreshed again. A withdrawal can add risk, so the lending envelope is checked on the
obligation as it is then: the debt within the borrow cap and not above the trigger. With
debt, the obligation is read only with prices that passed every check, as klend requires;
without debt, the envelope holds at any price, so none is required. A closed obligation
holds nothing at risk and passes.

Emits [`FundsMoved`](events.md#fundsmoved) with
[`FundsOperation::WithdrawCollateral`](events.md#fundsoperation): the collateral token's mint, what
reached the account's token account, and the lending health read for the check; no health
if klend closed the obligation.

### Accounts

| # | Account | Signs | Writable | Address | What it is |
| --- | --- | --- | --- | --- | --- |
| 0 | `owner` | yes |  |  | the owner |
| 1 | `account` |  | yes |  | the owner's Ballast account |
| 2 | `klend` |  |  | `KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD` | Kamino Lend |
| 3 | `token_program` |  |  | `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA` | SPL Token |
| 4 | `farms` |  |  | `FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr` | Kamino Farms |
| 5 | `instructions_sysvar` |  |  | `Sysvar1nstructions1111111111111111111111111` | the instructions sysvar |
| 6 | `lending_market` |  |  |  | the lending market the venue pinned |
| 7 | `obligation` |  | yes |  | the account's obligation, the one the venue pinned |
| 8 | `collateral_reserve` |  | yes |  | the collateral reserve the venue pinned |
| 9 | `collateral_pyth` |  |  |  | the collateral reserve's Pyth price, or the klend program if it has none |
| 10 | `collateral_switchboard_price` |  |  |  | the collateral reserve's Switchboard price, or the klend program if it has none |
| 11 | `collateral_switchboard_twap` |  |  |  | the collateral reserve's Switchboard TWAP, or the klend program if it has none |
| 12 | `collateral_scope_prices` |  |  |  | the collateral reserve's Scope prices, or the klend program if it has none |
| 13 | `debt_reserve` |  | yes |  | the debt reserve the venue pinned |
| 14 | `debt_pyth` |  |  |  | the debt reserve's Pyth price, or the klend program if it has none |
| 15 | `debt_switchboard_price` |  |  |  | the debt reserve's Switchboard price, or the klend program if it has none |
| 16 | `debt_switchboard_twap` |  |  |  | the debt reserve's Switchboard TWAP, or the klend program if it has none |
| 17 | `debt_scope_prices` |  |  |  | the debt reserve's Scope prices, or the klend program if it has none |
| 18 | `lending_market_authority` |  |  |  | the lending market's authority, which klend derives from the market |
| 19 | `collateral_liquidity_mint` |  |  |  | the collateral reserve's token (JLP), the mint it records |
| 20 | `collateral_liquidity_vault` |  | yes |  | the collateral reserve's vault of its token |
| 21 | `collateral_reserve_collateral_mint` |  | yes |  | the mint of the collateral reserve's receipts, which klend mints for a deposit |
| 22 | `collateral_reserve_collateral_vault` |  | yes |  | the collateral reserve's vault of its receipts |
| 23 | `collateral_token_account` |  | yes |  | the account's token account of the collateral token |
| 24 | `collateral_obligation_farm` |  | yes |  | the obligation's account in the collateral reserve's farm, which klend checks; the klend program, read-only, if the reserve has no collateral farm |
| 25 | `collateral_reserve_farm` |  | yes |  | the collateral reserve's collateral farm; the klend program, read-only, if it has none |
| 26 | `event_authority` |  |  | `9XKqnyUEVwH6nXGFKPutzo7HcEuY98PMzhCApirKwoKh` | the event authority, which signs the instruction's events |
| 27 | `program` |  |  | `HAxZYrQ5WtbvsoooEEYGDKY7q9oYLgmHpNnNcEkExXJp` | this program, which the instruction's events call |

### Arguments

`AmountArgs`: 8 bytes after the tag.

| Offset | Size | Field | Type | What it is |
| --- | --- | --- | --- | --- |
| 1 | 8 | `amount` | u64 | The amount, in base units of the token the instruction names. `u64::MAX` is all of it, where the instruction says so. Never zero. |

## `borrow`

Tag `0x22`.

`borrow`, owner only: borrow `amount` of the debt token (USDC) from the lending venue into
the account's token account (ADR 0008).

On Kamino: both reserves and the obligation are refreshed, klend lends to the account's
token account, the PDA signing, and the debt reserve and the obligation are refreshed
again. A borrow adds risk, so the lending envelope is checked on the obligation as it is
then, with prices that passed every check: the debt within the borrow cap and not above the
trigger. klend refuses a borrow beyond its own limit as well; the tighter of the two binds.

Emits [`FundsMoved`](events.md#fundsmoved) with [`FundsOperation::Borrow`](events.md#fundsoperation): the debt
token's mint, what reached the account's token account, and the lending health read for the
check.

### Accounts

| # | Account | Signs | Writable | Address | What it is |
| --- | --- | --- | --- | --- | --- |
| 0 | `owner` | yes |  |  | the owner |
| 1 | `account` |  | yes |  | the owner's Ballast account |
| 2 | `klend` |  |  | `KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD` | Kamino Lend |
| 3 | `token_program` |  |  | `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA` | SPL Token |
| 4 | `farms` |  |  | `FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr` | Kamino Farms |
| 5 | `instructions_sysvar` |  |  | `Sysvar1nstructions1111111111111111111111111` | the instructions sysvar |
| 6 | `lending_market` |  |  |  | the lending market the venue pinned |
| 7 | `obligation` |  | yes |  | the account's obligation, the one the venue pinned |
| 8 | `collateral_reserve` |  | yes |  | the collateral reserve the venue pinned |
| 9 | `collateral_pyth` |  |  |  | the collateral reserve's Pyth price, or the klend program if it has none |
| 10 | `collateral_switchboard_price` |  |  |  | the collateral reserve's Switchboard price, or the klend program if it has none |
| 11 | `collateral_switchboard_twap` |  |  |  | the collateral reserve's Switchboard TWAP, or the klend program if it has none |
| 12 | `collateral_scope_prices` |  |  |  | the collateral reserve's Scope prices, or the klend program if it has none |
| 13 | `debt_reserve` |  | yes |  | the debt reserve the venue pinned |
| 14 | `debt_pyth` |  |  |  | the debt reserve's Pyth price, or the klend program if it has none |
| 15 | `debt_switchboard_price` |  |  |  | the debt reserve's Switchboard price, or the klend program if it has none |
| 16 | `debt_switchboard_twap` |  |  |  | the debt reserve's Switchboard TWAP, or the klend program if it has none |
| 17 | `debt_scope_prices` |  |  |  | the debt reserve's Scope prices, or the klend program if it has none |
| 18 | `lending_market_authority` |  |  |  | the lending market's authority, which klend derives from the market |
| 19 | `debt_liquidity_mint` |  |  |  | the debt reserve's token (USDC), the mint it records |
| 20 | `debt_liquidity_vault` |  | yes |  | the debt reserve's vault of its token |
| 21 | `debt_fee_vault` |  | yes |  | the debt reserve's fee vault, which a borrow pays its fee to |
| 22 | `debt_token_account` |  | yes |  | the account's token account of the debt token |
| 23 | `debt_obligation_farm` |  | yes |  | the obligation's account in the debt reserve's farm, which klend checks; the klend program, read-only, if the reserve has no debt farm |
| 24 | `debt_reserve_farm` |  | yes |  | the debt reserve's debt farm; the klend program, read-only, if it has none |
| 25 | `event_authority` |  |  | `9XKqnyUEVwH6nXGFKPutzo7HcEuY98PMzhCApirKwoKh` | the event authority, which signs the instruction's events |
| 26 | `program` |  |  | `HAxZYrQ5WtbvsoooEEYGDKY7q9oYLgmHpNnNcEkExXJp` | this program, which the instruction's events call |

### Arguments

`AmountArgs`: 8 bytes after the tag.

| Offset | Size | Field | Type | What it is |
| --- | --- | --- | --- | --- |
| 1 | 8 | `amount` | u64 | The amount, in base units of the token the instruction names. `u64::MAX` is all of it, where the instruction says so. Never zero. |

## `repay`

Tag `0x23`.

`repay`, owner only: pay `amount` of the debt back to the lending venue from the account's
token account of the debt token (ADR 0008). `u64::MAX` repays all of it.

On Kamino: both reserves and the obligation are refreshed, then klend takes the tokens from
the account's token account, the PDA signing. A repayment only takes risk away, so nothing
is checked after it, whatever the account's health, and klend checks no price for it: an
owner can repay through an oracle outage.

Emits [`FundsMoved`](events.md#fundsmoved) with [`FundsOperation::Repay`](events.md#fundsoperation): the debt
token's mint and what left the account's token account. No health.

### Accounts

| # | Account | Signs | Writable | Address | What it is |
| --- | --- | --- | --- | --- | --- |
| 0 | `owner` | yes |  |  | the owner |
| 1 | `account` |  | yes |  | the owner's Ballast account |
| 2 | `klend` |  |  | `KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD` | Kamino Lend |
| 3 | `token_program` |  |  | `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA` | SPL Token |
| 4 | `farms` |  |  | `FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr` | Kamino Farms |
| 5 | `instructions_sysvar` |  |  | `Sysvar1nstructions1111111111111111111111111` | the instructions sysvar |
| 6 | `lending_market` |  |  |  | the lending market the venue pinned |
| 7 | `obligation` |  | yes |  | the account's obligation, the one the venue pinned |
| 8 | `collateral_reserve` |  | yes |  | the collateral reserve the venue pinned |
| 9 | `collateral_pyth` |  |  |  | the collateral reserve's Pyth price, or the klend program if it has none |
| 10 | `collateral_switchboard_price` |  |  |  | the collateral reserve's Switchboard price, or the klend program if it has none |
| 11 | `collateral_switchboard_twap` |  |  |  | the collateral reserve's Switchboard TWAP, or the klend program if it has none |
| 12 | `collateral_scope_prices` |  |  |  | the collateral reserve's Scope prices, or the klend program if it has none |
| 13 | `debt_reserve` |  | yes |  | the debt reserve the venue pinned |
| 14 | `debt_pyth` |  |  |  | the debt reserve's Pyth price, or the klend program if it has none |
| 15 | `debt_switchboard_price` |  |  |  | the debt reserve's Switchboard price, or the klend program if it has none |
| 16 | `debt_switchboard_twap` |  |  |  | the debt reserve's Switchboard TWAP, or the klend program if it has none |
| 17 | `debt_scope_prices` |  |  |  | the debt reserve's Scope prices, or the klend program if it has none |
| 18 | `lending_market_authority` |  |  |  | the lending market's authority, which klend derives from the market |
| 19 | `debt_liquidity_mint` |  |  |  | the debt reserve's token (USDC), the mint it records |
| 20 | `debt_liquidity_vault` |  | yes |  | the debt reserve's vault of its token |
| 21 | `debt_fee_vault` |  | yes |  | the debt reserve's fee vault, which a borrow pays its fee to |
| 22 | `debt_token_account` |  | yes |  | the account's token account of the debt token |
| 23 | `debt_obligation_farm` |  | yes |  | the obligation's account in the debt reserve's farm, which klend checks; the klend program, read-only, if the reserve has no debt farm |
| 24 | `debt_reserve_farm` |  | yes |  | the debt reserve's debt farm; the klend program, read-only, if it has none |
| 25 | `event_authority` |  |  | `9XKqnyUEVwH6nXGFKPutzo7HcEuY98PMzhCApirKwoKh` | the event authority, which signs the instruction's events |
| 26 | `program` |  |  | `HAxZYrQ5WtbvsoooEEYGDKY7q9oYLgmHpNnNcEkExXJp` | this program, which the instruction's events call |

### Arguments

`AmountArgs`: 8 bytes after the tag.

| Offset | Size | Field | Type | What it is |
| --- | --- | --- | --- | --- |
| 1 | 8 | `amount` | u64 | The amount, in base units of the token the instruction names. `u64::MAX` is all of it, where the instruction says so. Never zero. |

## `deposit_margin`

Tag `0x28`.

`deposit_margin`, owner only: move `amount` of the account's USDC to the trading venue, as
margin (ADR 0008).

On Phoenix: Ember wraps the USDC into Phoenix's collateral token, one for one, and Phoenix
takes it into the trader account, the PDA signing both. A deposit only takes risk away, so
nothing is checked after it, whatever the account's health.

Emits [`FundsMoved`](events.md#fundsmoved) with [`FundsOperation::DepositMargin`](events.md#fundsoperation):
the USDC mint and what left the account's USDC token account. No health.

### Accounts

| # | Account | Signs | Writable | Address | What it is |
| --- | --- | --- | --- | --- | --- |
| 0 | `owner` | yes |  |  | the owner |
| 1 | `account` |  | yes |  | the owner's Ballast account |
| 2 | `ember` |  |  | `EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy` | Phoenix's program that wraps USDC, Ember |
| 3 | `ember_state` |  |  | `6ur7v6AXNpnHeEb6xuk7PyezvZ1i5GrgYyWZkNCpzbRz` | Ember's state |
| 4 | `usdc_mint` |  |  | `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` | the USDC mint |
| 5 | `phoenix_usdc_mint` |  | yes | `PhUsd11YkbjSaWjFncfAAmatntsjx3MgDR9B6g1ks3A` | the mint of Phoenix's wrapped USDC |
| 6 | `usdc_account` |  | yes |  | the account's USDC token account |
| 7 | `phoenix_usdc_account` |  | yes |  | the account's token account of Phoenix's wrapped USDC |
| 8 | `ember_vault` |  | yes | `FKcEb4TdPDTRuMnQDpSEPQBcrm15S73xiUD6Qf8ZLUkq` | Ember's vault of the USDC it wraps |
| 9 | `token_program` |  |  | `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA` | SPL Token |
| 10 | `eternal` |  |  | `EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih` | Phoenix's exchange program, Eternal |
| 11 | `log_authority` |  |  | `GdxfTLSsdSY37G6fZoYtdGDSfgFnbT2EmRpuePZxWShS` | Eternal's log authority |
| 12 | `global_config` |  | yes | `2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ` | Phoenix's global configuration |
| 13 | `trader_account` |  | yes |  | the account's Phoenix trader account, the one the venue pinned |
| 14 | `global_vault` |  | yes | `csZXgw2G58hbiWc9ndxaxrQVYVvqdXgQzYLuznEzHJu` | Phoenix's vault of its traders' collateral |
| 15 | `global_trader_index` |  | yes | `HCrPXLByGqRh2szQi3gj7oRdRVBNi1gccAyn4CQCT3HK` | Phoenix's index of trader accounts |
| 16 | `active_trader_buffer` |  | yes | `2U32rSzzrQS3eVmGHsnbw5kcqKF3wQXpHGd3hMq5YJok` | Phoenix's buffer of active traders |
| 17 | `event_authority` |  |  | `9XKqnyUEVwH6nXGFKPutzo7HcEuY98PMzhCApirKwoKh` | the event authority, which signs the instruction's events |
| 18 | `program` |  |  | `HAxZYrQ5WtbvsoooEEYGDKY7q9oYLgmHpNnNcEkExXJp` | this program, which the instruction's events call |

### Arguments

`AmountArgs`: 8 bytes after the tag.

| Offset | Size | Field | Type | What it is |
| --- | --- | --- | --- | --- |
| 1 | 8 | `amount` | u64 | The amount, in base units of the token the instruction names. `u64::MAX` is all of it, where the instruction says so. Never zero. |

## `withdraw_margin`

Tag `0x29`.

`withdraw_margin`, owner only: move `amount` of margin from the trading venue back to the
account's USDC (ADR 0008).

On Phoenix: Phoenix pays at once when its withdrawal budget covers the amount and its queue
is empty, and Ember then unwraps the payout into the account's USDC, the PDA signing both.
Otherwise Phoenix queues the request and pays nothing: a permissionless
`ConsumeWithdrawQueue`, which the client sends to Phoenix directly, pays it later, and
[`claim_margin`](#claim_margin) turns the payout into USDC. A new request replaces a
pending one. A withdrawal Phoenix paid nothing for is refused unless its queue then holds
the trader's one request for the amount (`WithdrawalNotQueued`), as the autopilot's is:
Phoenix refuses one it cannot take, a full queue's or one above its budget's maximum, and the
program does not rely on that. Phoenix refuses more than the trader may withdraw now, whatever its budget, so
the amount is never "all" as `u64::MAX` is for klend: the client asks for what Hawkeye
reports withdrawable.

While the autopilot's own withdrawal is pending (ADR 0009), this one is refused
(`WithdrawalPending`): Phoenix would replace the autopilot's request with it, and the
autopilot would lose track of a payout it owes to the lending debt. The owner's own pending
requests are the owner's to replace.

A withdrawal can add risk, so the trading envelope is checked on the trader's health as
Hawkeye then reports it: equity over maintenance margin not below the band's minimum. A
queued withdrawal counts as paid, because Phoenix keeps the collateral until the payout; the
fee the queue takes when it pays is not counted.

Emits [`FundsMoved`](events.md#fundsmoved) with
[`FundsOperation::WithdrawMargin`](events.md#fundsoperation): the USDC mint; what reached the
account's USDC token account, or, if Phoenix queued the request, the amount requested;
whether it queued; and the trading health read for the check.

### Accounts

| # | Account | Signs | Writable | Address | What it is |
| --- | --- | --- | --- | --- | --- |
| 0 | `owner` | yes |  |  | the owner |
| 1 | `account` |  | yes |  | the owner's Ballast account |
| 2 | `eternal` |  |  | `EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih` | Phoenix's exchange program, Eternal |
| 3 | `log_authority` |  |  | `GdxfTLSsdSY37G6fZoYtdGDSfgFnbT2EmRpuePZxWShS` | Eternal's log authority |
| 4 | `global_config` |  | yes | `2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ` | Phoenix's global configuration |
| 5 | `trader_account` |  | yes |  | the account's Phoenix trader account, the one the venue pinned |
| 6 | `perp_asset_map` |  | yes | `2nHGAaEw3D5dd4hVueaUNoygkQFmoeKqRQWnSPqSMFUC` | Phoenix's map of its perp assets |
| 7 | `global_vault` |  | yes | `csZXgw2G58hbiWc9ndxaxrQVYVvqdXgQzYLuznEzHJu` | Phoenix's vault of its traders' collateral |
| 8 | `phoenix_usdc_account` |  | yes |  | the account's token account of Phoenix's wrapped USDC |
| 9 | `token_program` |  |  | `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA` | SPL Token |
| 10 | `global_trader_index` |  | yes | `HCrPXLByGqRh2szQi3gj7oRdRVBNi1gccAyn4CQCT3HK` | Phoenix's index of trader accounts |
| 11 | `active_trader_buffer` |  | yes | `2U32rSzzrQS3eVmGHsnbw5kcqKF3wQXpHGd3hMq5YJok` | Phoenix's buffer of active traders |
| 12 | `withdraw_queue` |  | yes | `3c3NTwpg7yW91FxijkHBXwVH1xUifun3Z8TC5eW5Si3K` | Phoenix's queue of withdrawals |
| 13 | `ember` |  |  | `EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy` | Phoenix's program that wraps USDC, Ember |
| 14 | `ember_state` |  |  | `6ur7v6AXNpnHeEb6xuk7PyezvZ1i5GrgYyWZkNCpzbRz` | Ember's state |
| 15 | `usdc_mint` |  |  | `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` | the USDC mint |
| 16 | `phoenix_usdc_mint` |  | yes | `PhUsd11YkbjSaWjFncfAAmatntsjx3MgDR9B6g1ks3A` | the mint of Phoenix's wrapped USDC |
| 17 | `usdc_account` |  | yes |  | the account's USDC token account |
| 18 | `ember_vault` |  | yes | `FKcEb4TdPDTRuMnQDpSEPQBcrm15S73xiUD6Qf8ZLUkq` | Ember's vault of the USDC it wraps |
| 19 | `hawkeye` |  |  | `RiSeVw3ZjNfsaXPRb4mgaqYaEEt41pNNJoDvVh7pgQj` | Phoenix's program that reports margin, Hawkeye |
| 20 | `event_authority` |  |  | `9XKqnyUEVwH6nXGFKPutzo7HcEuY98PMzhCApirKwoKh` | the event authority, which signs the instruction's events |
| 21 | `program` |  |  | `HAxZYrQ5WtbvsoooEEYGDKY7q9oYLgmHpNnNcEkExXJp` | this program, which the instruction's events call |

### Arguments

`AmountArgs`: 8 bytes after the tag.

| Offset | Size | Field | Type | What it is |
| --- | --- | --- | --- | --- |
| 1 | 8 | `amount` | u64 | The amount, in base units of the token the instruction names. `u64::MAX` is all of it, where the instruction says so. Never zero. |

## `claim_margin`

Tag `0x2a`.

`claim_margin`, owner only: turn what the trading venue paid since a queued withdrawal into
the account's USDC (ADR 0008).

On Phoenix: the crank pays a queued withdrawal in Phoenix's collateral token, into the
account's token account of it. Ember unwraps all the account holds of it into USDC, one for
one, the PDA signing. A claim changes nothing at the venue, so nothing is checked after it.
With none of Phoenix's collateral token in the account:
[`BallastError::ZeroAmount`](errors.md).

Emits [`FundsMoved`](events.md#fundsmoved) with [`FundsOperation::ClaimMargin`](events.md#fundsoperation): the
USDC mint and what reached the account's USDC token account. No health.

### Accounts

| # | Account | Signs | Writable | Address | What it is |
| --- | --- | --- | --- | --- | --- |
| 0 | `owner` | yes |  |  | the owner |
| 1 | `account` |  | yes |  | the owner's Ballast account |
| 2 | `ember` |  |  | `EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy` | Phoenix's program that wraps USDC, Ember |
| 3 | `ember_state` |  |  | `6ur7v6AXNpnHeEb6xuk7PyezvZ1i5GrgYyWZkNCpzbRz` | Ember's state |
| 4 | `usdc_mint` |  |  | `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` | the USDC mint |
| 5 | `phoenix_usdc_mint` |  | yes | `PhUsd11YkbjSaWjFncfAAmatntsjx3MgDR9B6g1ks3A` | the mint of Phoenix's wrapped USDC |
| 6 | `usdc_account` |  | yes |  | the account's USDC token account |
| 7 | `phoenix_usdc_account` |  | yes |  | the account's token account of Phoenix's wrapped USDC |
| 8 | `ember_vault` |  | yes | `FKcEb4TdPDTRuMnQDpSEPQBcrm15S73xiUD6Qf8ZLUkq` | Ember's vault of the USDC it wraps |
| 9 | `token_program` |  |  | `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA` | SPL Token |
| 10 | `event_authority` |  |  | `9XKqnyUEVwH6nXGFKPutzo7HcEuY98PMzhCApirKwoKh` | the event authority, which signs the instruction's events |
| 11 | `program` |  |  | `HAxZYrQ5WtbvsoooEEYGDKY7q9oYLgmHpNnNcEkExXJp` | this program, which the instruction's events call |

### Arguments

None: the data is the tag alone.

## `place_order`

Tag `0x2b`.

`place_order`, owner only: an order on one market of the trading venue that may open a
position or add to one (ADR 0008).

The order is immediate or cancel: up to its size on its side, filled at prices no worse than
its price limit, the rest cancelled. It has no minimum fill, so a thin book fills what it can
and the instruction succeeds, even when nothing fills. The program has no instruction for
resting limit orders.

On Phoenix: a market order on a market the venue pinned, signed by the PDA; a resting order
of the account that it would match is cancelled. Phoenix refuses an order its initial
margin does not cover. An order can add risk, so the trading envelope is checked after it on
the trader's health as Hawkeye reports it: equity over maintenance margin not below the
band's minimum. A withdrawal that an earlier instruction left queued is not counted: until
Phoenix pays it, Hawkeye reports its collateral as the account's.

Emits [`OrderSent`](events.md#ordersent) with [`OrderAction::Placed`](events.md#orderaction): the
market's asset, the order's side, size and price limit, and the trading health read for the
check.

### Accounts

| # | Account | Signs | Writable | Address | What it is |
| --- | --- | --- | --- | --- | --- |
| 0 | `owner` | yes |  |  | the owner |
| 1 | `account` |  | yes |  | the owner's Ballast account |
| 2 | `eternal` |  |  | `EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih` | Phoenix's exchange program, Eternal |
| 3 | `log_authority` |  |  | `GdxfTLSsdSY37G6fZoYtdGDSfgFnbT2EmRpuePZxWShS` | Eternal's log authority |
| 4 | `global_config` |  | yes | `2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ` | Phoenix's global configuration |
| 5 | `trader_account` |  | yes |  | the account's Phoenix trader account, the one the venue pinned |
| 6 | `perp_asset_map` |  | yes | `2nHGAaEw3D5dd4hVueaUNoygkQFmoeKqRQWnSPqSMFUC` | Phoenix's map of its perp assets |
| 7 | `global_trader_index` |  | yes | `HCrPXLByGqRh2szQi3gj7oRdRVBNi1gccAyn4CQCT3HK` | Phoenix's index of trader accounts |
| 8 | `active_trader_buffer` |  | yes | `2U32rSzzrQS3eVmGHsnbw5kcqKF3wQXpHGd3hMq5YJok` | Phoenix's buffer of active traders |
| 9 | `orderbook` |  | yes |  | the order book of a market the venue pinned |
| 10 | `splines` |  | yes |  | that market's splines |
| 11 | `hawkeye` |  |  | `RiSeVw3ZjNfsaXPRb4mgaqYaEEt41pNNJoDvVh7pgQj` | Phoenix's program that reports margin, Hawkeye |
| 12 | `event_authority` |  |  | `9XKqnyUEVwH6nXGFKPutzo7HcEuY98PMzhCApirKwoKh` | the event authority, which signs the instruction's events |
| 13 | `program` |  |  | `HAxZYrQ5WtbvsoooEEYGDKY7q9oYLgmHpNnNcEkExXJp` | this program, which the instruction's events call |

### Arguments

`OrderArgs`: 17 bytes after the tag.

| Offset | Size | Field | Type | What it is |
| --- | --- | --- | --- | --- |
| 1 | 1 | `side` | u8 | [`OrderSide`](events.md#orderside): 0 buy, 1 sell. |
| 2 | 8 | `base_lots` | u64 | The size, in the market's base lots. Never zero. |
| 10 | 8 | `price_limit` | u64 | The worst price the order may fill at, in the market's ticks: the highest for a buy, the lowest for a sell. Never zero. |

## `reduce_position`

Tag `0x2c`.

`reduce_position`, owner only: a reduce-only order on one market of the trading venue
(ADR 0008).

As [`place_order`](#place_order), immediate or cancel with a price limit, but
reduce-only: the venue refuses it if it would add to the position or open one. Send the
side that reduces it: a sell for a long, a buy for a short. A reduction only takes risk
away, so nothing is checked after it, whatever the account's health.

On Phoenix: a reduce-only market order on a market the venue pinned, signed by the PDA.

Emits [`OrderSent`](events.md#ordersent) with [`OrderAction::Reduced`](events.md#orderaction): the
market's asset and the order's side, size and price limit. No health.

### Accounts

| # | Account | Signs | Writable | Address | What it is |
| --- | --- | --- | --- | --- | --- |
| 0 | `owner` | yes |  |  | the owner |
| 1 | `account` |  | yes |  | the owner's Ballast account |
| 2 | `eternal` |  |  | `EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih` | Phoenix's exchange program, Eternal |
| 3 | `log_authority` |  |  | `GdxfTLSsdSY37G6fZoYtdGDSfgFnbT2EmRpuePZxWShS` | Eternal's log authority |
| 4 | `global_config` |  | yes | `2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ` | Phoenix's global configuration |
| 5 | `trader_account` |  | yes |  | the account's Phoenix trader account, the one the venue pinned |
| 6 | `perp_asset_map` |  | yes | `2nHGAaEw3D5dd4hVueaUNoygkQFmoeKqRQWnSPqSMFUC` | Phoenix's map of its perp assets |
| 7 | `global_trader_index` |  | yes | `HCrPXLByGqRh2szQi3gj7oRdRVBNi1gccAyn4CQCT3HK` | Phoenix's index of trader accounts |
| 8 | `active_trader_buffer` |  | yes | `2U32rSzzrQS3eVmGHsnbw5kcqKF3wQXpHGd3hMq5YJok` | Phoenix's buffer of active traders |
| 9 | `orderbook` |  | yes |  | the order book of a market the venue pinned |
| 10 | `splines` |  | yes |  | that market's splines |
| 11 | `event_authority` |  |  | `9XKqnyUEVwH6nXGFKPutzo7HcEuY98PMzhCApirKwoKh` | the event authority, which signs the instruction's events |
| 12 | `program` |  |  | `HAxZYrQ5WtbvsoooEEYGDKY7q9oYLgmHpNnNcEkExXJp` | this program, which the instruction's events call |

### Arguments

`OrderArgs`: 17 bytes after the tag.

| Offset | Size | Field | Type | What it is |
| --- | --- | --- | --- | --- |
| 1 | 1 | `side` | u8 | [`OrderSide`](events.md#orderside): 0 buy, 1 sell. |
| 2 | 8 | `base_lots` | u64 | The size, in the market's base lots. Never zero. |
| 10 | 8 | `price_limit` | u64 | The worst price the order may fill at, in the market's ticks: the highest for a buy, the lowest for a sell. Never zero. |

## `cancel_orders`

Tag `0x2d`.

`cancel_orders`, owner only: cancel the account's resting orders on one market of the
trading venue (ADR 0008).

On Phoenix: `CancelAll` on a market the venue pinned, signed by the PDA. A cancellation
only takes risk away, so nothing is checked after it.

Emits [`OrderSent`](events.md#ordersent) with [`OrderAction::Cancelled`](events.md#orderaction): the
market's asset; no side, size or price limit. No health.

### Accounts

| # | Account | Signs | Writable | Address | What it is |
| --- | --- | --- | --- | --- | --- |
| 0 | `owner` | yes |  |  | the owner |
| 1 | `account` |  | yes |  | the owner's Ballast account |
| 2 | `eternal` |  |  | `EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih` | Phoenix's exchange program, Eternal |
| 3 | `log_authority` |  |  | `GdxfTLSsdSY37G6fZoYtdGDSfgFnbT2EmRpuePZxWShS` | Eternal's log authority |
| 4 | `global_config` |  | yes | `2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ` | Phoenix's global configuration |
| 5 | `trader_account` |  | yes |  | the account's Phoenix trader account, the one the venue pinned |
| 6 | `perp_asset_map` |  | yes | `2nHGAaEw3D5dd4hVueaUNoygkQFmoeKqRQWnSPqSMFUC` | Phoenix's map of its perp assets |
| 7 | `global_trader_index` |  | yes | `HCrPXLByGqRh2szQi3gj7oRdRVBNi1gccAyn4CQCT3HK` | Phoenix's index of trader accounts |
| 8 | `active_trader_buffer` |  | yes | `2U32rSzzrQS3eVmGHsnbw5kcqKF3wQXpHGd3hMq5YJok` | Phoenix's buffer of active traders |
| 9 | `orderbook` |  | yes |  | the order book of a market the venue pinned |
| 10 | `splines` |  | yes |  | that market's splines |
| 11 | `event_authority` |  |  | `9XKqnyUEVwH6nXGFKPutzo7HcEuY98PMzhCApirKwoKh` | the event authority, which signs the instruction's events |
| 12 | `program` |  |  | `HAxZYrQ5WtbvsoooEEYGDKY7q9oYLgmHpNnNcEkExXJp` | this program, which the instruction's events call |

### Arguments

None: the data is the tag alone.

## `withdraw_tokens`

Tag `0x30`.

`withdraw_tokens`, owner only: send `amount` of a token from one of the account's token
accounts to the owner's token account of the same mint (ADR 0008). `u64::MAX` sends all of
it.

With `withdraw_lamports` and the rent `close_token_account` returns, the only way value
leaves the account, and the owner is its only destination (invariant 2): the destination
must be an SPL Token account the owner owns, of the source's mint. The source may be any of
the account's token accounts, of any mint: tokens anyone sends to them become the
account's. SPL Token moves them, the PDA signing. Tokens in the account's own token
accounts are at no venue, so nothing is checked after.

Emits [`FundsMoved`](events.md#fundsmoved) with [`FundsOperation::WithdrawTokens`](events.md#fundsoperation):
the source's mint and what left the source. No health.

### Accounts

| # | Account | Signs | Writable | Address | What it is |
| --- | --- | --- | --- | --- | --- |
| 0 | `owner` | yes |  |  | the owner |
| 1 | `account` |  | yes |  | the owner's Ballast account |
| 2 | `source` |  | yes |  | a token account of the Ballast account, of any mint |
| 3 | `destination` |  | yes |  | a token account of the owner, of the source's mint |
| 4 | `token_program` |  |  | `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA` | SPL Token |
| 5 | `event_authority` |  |  | `9XKqnyUEVwH6nXGFKPutzo7HcEuY98PMzhCApirKwoKh` | the event authority, which signs the instruction's events |
| 6 | `program` |  |  | `HAxZYrQ5WtbvsoooEEYGDKY7q9oYLgmHpNnNcEkExXJp` | this program, which the instruction's events call |

### Arguments

`AmountArgs`: 8 bytes after the tag.

| Offset | Size | Field | Type | What it is |
| --- | --- | --- | --- | --- |
| 1 | 8 | `amount` | u64 | The amount, in base units of the token the instruction names. `u64::MAX` is all of it, where the instruction says so. Never zero. |

## `close_token_account`

Tag `0x31`.

`close_token_account`, owner only: close one of the account's token accounts and send its
lamports, its rent, to the owner (ADR 0008).

SPL Token closes it, the PDA signing, and refuses an account that still holds tokens: the
owner withdraws them first ([`withdraw_tokens`](#withdraw_tokens)). An account of wrapped SOL is the
exception SPL Token makes: it closes holding its balance, and all its lamports, the wrapped
SOL among them, go to the owner. SPL Token also refuses an account whose close authority
someone set before giving the account to the Ballast account: only they may close it, once
empty, and its rent was theirs. Anyone may create the account again later at its associated
address, which is still the account's. Until someone does, a venue cannot pay into it: a
withdrawal waiting in Phoenix's queue, paid into the account's account of Phoenix's wrapped
USDC, waits for it too.

Emits [`FundsMoved`](events.md#fundsmoved) with
[`FundsOperation::CloseTokenAccount`](events.md#fundsoperation): the closed account's mint and the
lamports that left it. No health.

### Accounts

| # | Account | Signs | Writable | Address | What it is |
| --- | --- | --- | --- | --- | --- |
| 0 | `owner` | yes | yes |  | the owner, who pays the rent of what the instruction creates or receives what it sends |
| 1 | `account` |  | yes |  | the owner's Ballast account |
| 2 | `token_account` |  | yes |  | a token account of the Ballast account, holding no tokens |
| 3 | `token_program` |  |  | `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA` | SPL Token |
| 4 | `event_authority` |  |  | `9XKqnyUEVwH6nXGFKPutzo7HcEuY98PMzhCApirKwoKh` | the event authority, which signs the instruction's events |
| 5 | `program` |  |  | `HAxZYrQ5WtbvsoooEEYGDKY7q9oYLgmHpNnNcEkExXJp` | this program, which the instruction's events call |

### Arguments

None: the data is the tag alone.

## `withdraw_lamports`

Tag `0x32`.

`withdraw_lamports`, owner only: send the account's lamports above its rent-exempt minimum
to the owner (ADR 0008).

They come from rent other accounts return to the account, as klend's does when it closes
the obligation after a withdrawal of everything, and from anyone who sends some. The
account keeps exactly its rent-exempt minimum, and stays open. The program owns it, so it
moves the lamports itself, with no call.

Emits [`FundsMoved`](events.md#fundsmoved) with
[`FundsOperation::WithdrawLamports`](events.md#fundsoperation): no mint, all zero, and the lamports
sent. No health.

### Accounts

| # | Account | Signs | Writable | Address | What it is |
| --- | --- | --- | --- | --- | --- |
| 0 | `owner` | yes | yes |  | the owner, who pays the rent of what the instruction creates or receives what it sends |
| 1 | `account` |  | yes |  | the owner's Ballast account |
| 2 | `event_authority` |  |  | `9XKqnyUEVwH6nXGFKPutzo7HcEuY98PMzhCApirKwoKh` | the event authority, which signs the instruction's events |
| 3 | `program` |  |  | `HAxZYrQ5WtbvsoooEEYGDKY7q9oYLgmHpNnNcEkExXJp` | this program, which the instruction's events call |

### Arguments

None: the data is the tag alone.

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
| 1 | `event_authority` |  |  | `9XKqnyUEVwH6nXGFKPutzo7HcEuY98PMzhCApirKwoKh` | the event authority, which signs the instruction's events |
| 2 | `program` |  |  | `HAxZYrQ5WtbvsoooEEYGDKY7q9oYLgmHpNnNcEkExXJp` | this program, which the instruction's events call |

### Arguments

None: the data is the tag alone.

## `top_up_trading`

Tag `0x41`.

`top_up_trading`, anyone, when the autopilot's rule says so: borrow on the lending venue and
deposit it as trading margin (ADR 0009).

The rule is the precondition, run on what the instruction reads (`autopilot`): the
instruction refuses unless its action is `TopUpTrading`, and takes the amount from it. It
runs while a withdrawal is pending: a deposit frees nothing to leave the trading venue.

It then:
1. borrows the amount of USDC into the account's USDC token account, or the least above it
   the lending venue lends (`Session::borrow`), and reads the lending venue's
   health after it, as the decision read it: the lending envelope must hold
   (`lending`);
2. deposits what it asked as trading margin, out of the same token account: what the
   deposit took must be what the borrow paid in ([`BallastError::UnexpectedBalance`](errors.md)), so
   nothing of the owner's own moves;
3. reads the trading venue's health again, as the decision read it: equity over
   maintenance margin must have risen ([`BallastError::NotHealthier`](errors.md)).

On-chain the transaction holds more accounts than fit in it by address: a keeper sends it
with an address lookup table.

Emits [`Protected`](events.md#protected): the amount deposited.

### Accounts

| # | Account | Signs | Writable | Address | What it is |
| --- | --- | --- | --- | --- | --- |
| 0 | `caller` | yes |  |  | whoever sends the instruction: anyone, a keeper |
| 1 | `account` |  | yes |  | the Ballast account the autopilot protects |
| 2 | `klend` |  |  | `KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD` | Kamino Lend |
| 3 | `token_program` |  |  | `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA` | SPL Token |
| 4 | `farms` |  |  | `FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr` | Kamino Farms |
| 5 | `instructions_sysvar` |  |  | `Sysvar1nstructions1111111111111111111111111` | the instructions sysvar |
| 6 | `lending_market` |  |  |  | the lending market the venue pinned |
| 7 | `obligation` |  | yes |  | the account's obligation, the one the venue pinned |
| 8 | `collateral_reserve` |  | yes |  | the collateral reserve the venue pinned |
| 9 | `collateral_pyth` |  |  |  | the collateral reserve's Pyth price, or the klend program if it has none |
| 10 | `collateral_switchboard_price` |  |  |  | the collateral reserve's Switchboard price, or the klend program if it has none |
| 11 | `collateral_switchboard_twap` |  |  |  | the collateral reserve's Switchboard TWAP, or the klend program if it has none |
| 12 | `collateral_scope_prices` |  |  |  | the collateral reserve's Scope prices, or the klend program if it has none |
| 13 | `debt_reserve` |  | yes |  | the debt reserve the venue pinned |
| 14 | `debt_pyth` |  |  |  | the debt reserve's Pyth price, or the klend program if it has none |
| 15 | `debt_switchboard_price` |  |  |  | the debt reserve's Switchboard price, or the klend program if it has none |
| 16 | `debt_switchboard_twap` |  |  |  | the debt reserve's Switchboard TWAP, or the klend program if it has none |
| 17 | `debt_scope_prices` |  |  |  | the debt reserve's Scope prices, or the klend program if it has none |
| 18 | `lending_market_authority` |  |  |  | the lending market's authority, which klend derives from the market |
| 19 | `usdc_mint` |  |  | `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` | the USDC mint |
| 20 | `debt_liquidity_vault` |  | yes |  | the debt reserve's vault of its token |
| 21 | `debt_fee_vault` |  | yes |  | the debt reserve's fee vault, which a borrow pays its fee to |
| 22 | `usdc_account` |  | yes |  | the account's associated token account of USDC, one for both venues |
| 23 | `debt_obligation_farm` |  | yes |  | the obligation's account in the debt reserve's farm, which klend checks; the klend program, read-only, if the reserve has no debt farm |
| 24 | `debt_reserve_farm` |  | yes |  | the debt reserve's debt farm; the klend program, read-only, if it has none |
| 25 | `hawkeye` |  |  | `RiSeVw3ZjNfsaXPRb4mgaqYaEEt41pNNJoDvVh7pgQj` | Phoenix's program that reports margin, Hawkeye |
| 26 | `eternal` |  |  | `EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih` | Phoenix's exchange program, Eternal |
| 27 | `global_config` |  | yes | `2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ` | Phoenix's global configuration |
| 28 | `global_trader_index` |  | yes | `HCrPXLByGqRh2szQi3gj7oRdRVBNi1gccAyn4CQCT3HK` | Phoenix's index of trader accounts |
| 29 | `active_trader_buffer` |  | yes | `2U32rSzzrQS3eVmGHsnbw5kcqKF3wQXpHGd3hMq5YJok` | Phoenix's buffer of active traders |
| 30 | `perp_asset_map` |  |  | `2nHGAaEw3D5dd4hVueaUNoygkQFmoeKqRQWnSPqSMFUC` | Phoenix's map of its perp assets |
| 31 | `trader_account` |  | yes |  | the account's Phoenix trader account, the one the venue pinned |
| 32 | `withdraw_queue` |  |  | `3c3NTwpg7yW91FxijkHBXwVH1xUifun3Z8TC5eW5Si3K` | Phoenix's queue of withdrawals |
| 33 | `ember` |  |  | `EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy` | Phoenix's program that wraps USDC, Ember |
| 34 | `ember_state` |  |  | `6ur7v6AXNpnHeEb6xuk7PyezvZ1i5GrgYyWZkNCpzbRz` | Ember's state |
| 35 | `phoenix_usdc_mint` |  | yes | `PhUsd11YkbjSaWjFncfAAmatntsjx3MgDR9B6g1ks3A` | the mint of Phoenix's wrapped USDC |
| 36 | `phoenix_usdc_account` |  | yes |  | the account's associated token account of Phoenix's wrapped USDC |
| 37 | `ember_vault` |  | yes | `FKcEb4TdPDTRuMnQDpSEPQBcrm15S73xiUD6Qf8ZLUkq` | Ember's vault of the USDC it wraps |
| 38 | `log_authority` |  |  | `GdxfTLSsdSY37G6fZoYtdGDSfgFnbT2EmRpuePZxWShS` | Eternal's log authority |
| 39 | `global_vault` |  | yes | `csZXgw2G58hbiWc9ndxaxrQVYVvqdXgQzYLuznEzHJu` | Phoenix's vault of its traders' collateral |
| 40 | `event_authority` |  |  | `9XKqnyUEVwH6nXGFKPutzo7HcEuY98PMzhCApirKwoKh` | the event authority, which signs the instruction's events |
| 41 | `program` |  |  | `HAxZYrQ5WtbvsoooEEYGDKY7q9oYLgmHpNnNcEkExXJp` | this program, which the instruction's events call |

### Arguments

None: the data is the tag alone.

## `repay_lending`

Tag `0x42`.

`repay_lending`, anyone, when the autopilot's rule says so: withdraw free trading margin and
repay lending debt with it (ADR 0009).

The rule is the precondition, run on what the instruction reads (`autopilot`): the
instruction refuses unless its action is `RepayLending`, and takes the amount from it: what
brings the lending venue back to its target, up to the margin free above the trading
venue's target. It refuses while a withdrawal is pending.

It then runs the steps it shares with `return_excess` (`repayment`):
1. withdraws the amount from the trading venue;
2. reads the trading venue's health again, a queued request counted as paid: the trading
   envelope must hold;
3. if the trading venue paid at once, repays the debt with the USDC that reached the
   account: the lending venue's debt over liquidation debt must have fallen;
4. if it queued the request, records it: `finish_withdrawal` repays once the venue pays.

On-chain the transaction holds more accounts than fit in it by address: a keeper sends it
with an address lookup table.

Emits [`Protected`](events.md#protected): the amount repaid, or the amount requested if the
trading venue queued the withdrawal.

### Accounts

| # | Account | Signs | Writable | Address | What it is |
| --- | --- | --- | --- | --- | --- |
| 0 | `caller` | yes |  |  | whoever sends the instruction: anyone, a keeper |
| 1 | `account` |  | yes |  | the Ballast account the autopilot protects |
| 2 | `klend` |  |  | `KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD` | Kamino Lend |
| 3 | `token_program` |  |  | `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA` | SPL Token |
| 4 | `farms` |  |  | `FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr` | Kamino Farms |
| 5 | `instructions_sysvar` |  |  | `Sysvar1nstructions1111111111111111111111111` | the instructions sysvar |
| 6 | `lending_market` |  |  |  | the lending market the venue pinned |
| 7 | `obligation` |  | yes |  | the account's obligation, the one the venue pinned |
| 8 | `collateral_reserve` |  | yes |  | the collateral reserve the venue pinned |
| 9 | `collateral_pyth` |  |  |  | the collateral reserve's Pyth price, or the klend program if it has none |
| 10 | `collateral_switchboard_price` |  |  |  | the collateral reserve's Switchboard price, or the klend program if it has none |
| 11 | `collateral_switchboard_twap` |  |  |  | the collateral reserve's Switchboard TWAP, or the klend program if it has none |
| 12 | `collateral_scope_prices` |  |  |  | the collateral reserve's Scope prices, or the klend program if it has none |
| 13 | `debt_reserve` |  | yes |  | the debt reserve the venue pinned |
| 14 | `debt_pyth` |  |  |  | the debt reserve's Pyth price, or the klend program if it has none |
| 15 | `debt_switchboard_price` |  |  |  | the debt reserve's Switchboard price, or the klend program if it has none |
| 16 | `debt_switchboard_twap` |  |  |  | the debt reserve's Switchboard TWAP, or the klend program if it has none |
| 17 | `debt_scope_prices` |  |  |  | the debt reserve's Scope prices, or the klend program if it has none |
| 18 | `lending_market_authority` |  |  |  | the lending market's authority, which klend derives from the market |
| 19 | `usdc_mint` |  |  | `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` | the USDC mint |
| 20 | `debt_liquidity_vault` |  | yes |  | the debt reserve's vault of its token |
| 21 | `debt_fee_vault` |  | yes |  | the debt reserve's fee vault, which a borrow pays its fee to |
| 22 | `usdc_account` |  | yes |  | the account's associated token account of USDC, one for both venues |
| 23 | `debt_obligation_farm` |  | yes |  | the obligation's account in the debt reserve's farm, which klend checks; the klend program, read-only, if the reserve has no debt farm |
| 24 | `debt_reserve_farm` |  | yes |  | the debt reserve's debt farm; the klend program, read-only, if it has none |
| 25 | `hawkeye` |  |  | `RiSeVw3ZjNfsaXPRb4mgaqYaEEt41pNNJoDvVh7pgQj` | Phoenix's program that reports margin, Hawkeye |
| 26 | `eternal` |  |  | `EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih` | Phoenix's exchange program, Eternal |
| 27 | `global_config` |  | yes | `2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ` | Phoenix's global configuration |
| 28 | `global_trader_index` |  | yes | `HCrPXLByGqRh2szQi3gj7oRdRVBNi1gccAyn4CQCT3HK` | Phoenix's index of trader accounts |
| 29 | `active_trader_buffer` |  | yes | `2U32rSzzrQS3eVmGHsnbw5kcqKF3wQXpHGd3hMq5YJok` | Phoenix's buffer of active traders |
| 30 | `perp_asset_map` |  | yes | `2nHGAaEw3D5dd4hVueaUNoygkQFmoeKqRQWnSPqSMFUC` | Phoenix's map of its perp assets |
| 31 | `trader_account` |  | yes |  | the account's Phoenix trader account, the one the venue pinned |
| 32 | `withdraw_queue` |  | yes | `3c3NTwpg7yW91FxijkHBXwVH1xUifun3Z8TC5eW5Si3K` | Phoenix's queue of withdrawals |
| 33 | `log_authority` |  |  | `GdxfTLSsdSY37G6fZoYtdGDSfgFnbT2EmRpuePZxWShS` | Eternal's log authority |
| 34 | `global_vault` |  | yes | `csZXgw2G58hbiWc9ndxaxrQVYVvqdXgQzYLuznEzHJu` | Phoenix's vault of its traders' collateral |
| 35 | `phoenix_usdc_account` |  | yes |  | the account's associated token account of Phoenix's wrapped USDC |
| 36 | `ember` |  |  | `EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy` | Phoenix's program that wraps USDC, Ember |
| 37 | `ember_state` |  |  | `6ur7v6AXNpnHeEb6xuk7PyezvZ1i5GrgYyWZkNCpzbRz` | Ember's state |
| 38 | `phoenix_usdc_mint` |  | yes | `PhUsd11YkbjSaWjFncfAAmatntsjx3MgDR9B6g1ks3A` | the mint of Phoenix's wrapped USDC |
| 39 | `ember_vault` |  | yes | `FKcEb4TdPDTRuMnQDpSEPQBcrm15S73xiUD6Qf8ZLUkq` | Ember's vault of the USDC it wraps |
| 40 | `event_authority` |  |  | `9XKqnyUEVwH6nXGFKPutzo7HcEuY98PMzhCApirKwoKh` | the event authority, which signs the instruction's events |
| 41 | `program` |  |  | `HAxZYrQ5WtbvsoooEEYGDKY7q9oYLgmHpNnNcEkExXJp` | this program, which the instruction's events call |

### Arguments

None: the data is the tag alone.

## `return_excess`

Tag `0x43`.

`return_excess`, anyone, when the autopilot's rule says so: withdraw trading margin above the
band's maximum and repay lending debt with it (ADR 0009).

The rule is the precondition, run on what the instruction reads (`autopilot`): the
instruction refuses unless its action is `ReturnExcess`, and takes the amount from it: the
margin free above the trading venue's target, up to the debt, once it reaches the settings'
return threshold. It refuses while a withdrawal is pending.

It only repays (ADR 0009): USDC counts for nothing as collateral in the lending venue's market,
and the rule returns at most the debt. It runs the steps it shares with `repay_lending`
(`repayment`):
1. withdraws the amount from the trading venue;
2. reads the trading venue's health again, a queued request counted as paid: the trading
   envelope must hold;
3. if the trading venue paid at once, repays the debt with the USDC that reached the
   account: the lending venue's debt over liquidation debt must have fallen;
4. if it queued the request, records it: `finish_withdrawal` repays once the venue pays.

On-chain the transaction holds more accounts than fit in it by address: a keeper sends it
with an address lookup table.

Emits [`Protected`](events.md#protected): the amount repaid, or the amount requested if the
trading venue queued the withdrawal.

### Accounts

| # | Account | Signs | Writable | Address | What it is |
| --- | --- | --- | --- | --- | --- |
| 0 | `caller` | yes |  |  | whoever sends the instruction: anyone, a keeper |
| 1 | `account` |  | yes |  | the Ballast account the autopilot protects |
| 2 | `klend` |  |  | `KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD` | Kamino Lend |
| 3 | `token_program` |  |  | `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA` | SPL Token |
| 4 | `farms` |  |  | `FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr` | Kamino Farms |
| 5 | `instructions_sysvar` |  |  | `Sysvar1nstructions1111111111111111111111111` | the instructions sysvar |
| 6 | `lending_market` |  |  |  | the lending market the venue pinned |
| 7 | `obligation` |  | yes |  | the account's obligation, the one the venue pinned |
| 8 | `collateral_reserve` |  | yes |  | the collateral reserve the venue pinned |
| 9 | `collateral_pyth` |  |  |  | the collateral reserve's Pyth price, or the klend program if it has none |
| 10 | `collateral_switchboard_price` |  |  |  | the collateral reserve's Switchboard price, or the klend program if it has none |
| 11 | `collateral_switchboard_twap` |  |  |  | the collateral reserve's Switchboard TWAP, or the klend program if it has none |
| 12 | `collateral_scope_prices` |  |  |  | the collateral reserve's Scope prices, or the klend program if it has none |
| 13 | `debt_reserve` |  | yes |  | the debt reserve the venue pinned |
| 14 | `debt_pyth` |  |  |  | the debt reserve's Pyth price, or the klend program if it has none |
| 15 | `debt_switchboard_price` |  |  |  | the debt reserve's Switchboard price, or the klend program if it has none |
| 16 | `debt_switchboard_twap` |  |  |  | the debt reserve's Switchboard TWAP, or the klend program if it has none |
| 17 | `debt_scope_prices` |  |  |  | the debt reserve's Scope prices, or the klend program if it has none |
| 18 | `lending_market_authority` |  |  |  | the lending market's authority, which klend derives from the market |
| 19 | `usdc_mint` |  |  | `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` | the USDC mint |
| 20 | `debt_liquidity_vault` |  | yes |  | the debt reserve's vault of its token |
| 21 | `debt_fee_vault` |  | yes |  | the debt reserve's fee vault, which a borrow pays its fee to |
| 22 | `usdc_account` |  | yes |  | the account's associated token account of USDC, one for both venues |
| 23 | `debt_obligation_farm` |  | yes |  | the obligation's account in the debt reserve's farm, which klend checks; the klend program, read-only, if the reserve has no debt farm |
| 24 | `debt_reserve_farm` |  | yes |  | the debt reserve's debt farm; the klend program, read-only, if it has none |
| 25 | `hawkeye` |  |  | `RiSeVw3ZjNfsaXPRb4mgaqYaEEt41pNNJoDvVh7pgQj` | Phoenix's program that reports margin, Hawkeye |
| 26 | `eternal` |  |  | `EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih` | Phoenix's exchange program, Eternal |
| 27 | `global_config` |  | yes | `2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ` | Phoenix's global configuration |
| 28 | `global_trader_index` |  | yes | `HCrPXLByGqRh2szQi3gj7oRdRVBNi1gccAyn4CQCT3HK` | Phoenix's index of trader accounts |
| 29 | `active_trader_buffer` |  | yes | `2U32rSzzrQS3eVmGHsnbw5kcqKF3wQXpHGd3hMq5YJok` | Phoenix's buffer of active traders |
| 30 | `perp_asset_map` |  | yes | `2nHGAaEw3D5dd4hVueaUNoygkQFmoeKqRQWnSPqSMFUC` | Phoenix's map of its perp assets |
| 31 | `trader_account` |  | yes |  | the account's Phoenix trader account, the one the venue pinned |
| 32 | `withdraw_queue` |  | yes | `3c3NTwpg7yW91FxijkHBXwVH1xUifun3Z8TC5eW5Si3K` | Phoenix's queue of withdrawals |
| 33 | `log_authority` |  |  | `GdxfTLSsdSY37G6fZoYtdGDSfgFnbT2EmRpuePZxWShS` | Eternal's log authority |
| 34 | `global_vault` |  | yes | `csZXgw2G58hbiWc9ndxaxrQVYVvqdXgQzYLuznEzHJu` | Phoenix's vault of its traders' collateral |
| 35 | `phoenix_usdc_account` |  | yes |  | the account's associated token account of Phoenix's wrapped USDC |
| 36 | `ember` |  |  | `EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy` | Phoenix's program that wraps USDC, Ember |
| 37 | `ember_state` |  |  | `6ur7v6AXNpnHeEb6xuk7PyezvZ1i5GrgYyWZkNCpzbRz` | Ember's state |
| 38 | `phoenix_usdc_mint` |  | yes | `PhUsd11YkbjSaWjFncfAAmatntsjx3MgDR9B6g1ks3A` | the mint of Phoenix's wrapped USDC |
| 39 | `ember_vault` |  | yes | `FKcEb4TdPDTRuMnQDpSEPQBcrm15S73xiUD6Qf8ZLUkq` | Ember's vault of the USDC it wraps |
| 40 | `event_authority` |  |  | `9XKqnyUEVwH6nXGFKPutzo7HcEuY98PMzhCApirKwoKh` | the event authority, which signs the instruction's events |
| 41 | `program` |  |  | `HAxZYrQ5WtbvsoooEEYGDKY7q9oYLgmHpNnNcEkExXJp` | this program, which the instruction's events call |

### Arguments

None: the data is the tag alone.

## `reduce_trading`

Tag `0x44`.

`reduce_trading`, anyone, when the autopilot's rule says so: close a share of every position
on the trading venue with reduce-only orders (ADR 0009).

The rule is the precondition, run on what the instruction reads (`autopilot`): the
instruction refuses unless its action is `ReduceTrading`, and takes the fraction from it.
While a withdrawal is pending it refuses, unless the trading venue is below its minimum:
above it, the rule reduces the hedge only to free margin for lending, and that margin
cannot leave the venue before the pending request is paid.

It then:
1. sends, on each pinned market with a position, a reduce-only order for the fraction of
   the position the decision read, rounded up, limited by the venue's index price worsened
   by the settings' maximum slippage (`Session::reduce`). The
   index price must be fresh, and every limit is set before the first order is sent;
2. reads the trading venue again, as the decision read it: no position may be larger than
   before or on the other side ([`BallastError::PositionGrew`](errors.md)), and equity over
   maintenance margin must have risen ([`BallastError::NotHealthier`](errors.md)). A book that fills
   nothing within the limits leaves the health as it was, and the instruction fails.

It takes every pinned market's order book and splines, in the configuration's order, so
that a caller cannot choose which hedge to cut.

On-chain the transaction holds more accounts than fit in it by address: a keeper sends it
with an address lookup table.

Emits [`OrderSent`](events.md#ordersent), reduced, for each order it sent, then
[`Protected`](events.md#protected): the fraction, and no amount.

### Accounts

| # | Account | Signs | Writable | Address | What it is |
| --- | --- | --- | --- | --- | --- |
| 0 | `caller` | yes |  |  | whoever sends the instruction: anyone, a keeper |
| 1 | `account` |  | yes |  | the Ballast account the autopilot protects |
| 2 | `klend` |  |  | `KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD` | Kamino Lend |
| 3 | `token_program` |  |  | `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA` | SPL Token |
| 4 | `farms` |  |  | `FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr` | Kamino Farms |
| 5 | `instructions_sysvar` |  |  | `Sysvar1nstructions1111111111111111111111111` | the instructions sysvar |
| 6 | `lending_market` |  |  |  | the lending market the venue pinned |
| 7 | `obligation` |  | yes |  | the account's obligation, the one the venue pinned |
| 8 | `collateral_reserve` |  | yes |  | the collateral reserve the venue pinned |
| 9 | `collateral_pyth` |  |  |  | the collateral reserve's Pyth price, or the klend program if it has none |
| 10 | `collateral_switchboard_price` |  |  |  | the collateral reserve's Switchboard price, or the klend program if it has none |
| 11 | `collateral_switchboard_twap` |  |  |  | the collateral reserve's Switchboard TWAP, or the klend program if it has none |
| 12 | `collateral_scope_prices` |  |  |  | the collateral reserve's Scope prices, or the klend program if it has none |
| 13 | `debt_reserve` |  | yes |  | the debt reserve the venue pinned |
| 14 | `debt_pyth` |  |  |  | the debt reserve's Pyth price, or the klend program if it has none |
| 15 | `debt_switchboard_price` |  |  |  | the debt reserve's Switchboard price, or the klend program if it has none |
| 16 | `debt_switchboard_twap` |  |  |  | the debt reserve's Switchboard TWAP, or the klend program if it has none |
| 17 | `debt_scope_prices` |  |  |  | the debt reserve's Scope prices, or the klend program if it has none |
| 18 | `hawkeye` |  |  | `RiSeVw3ZjNfsaXPRb4mgaqYaEEt41pNNJoDvVh7pgQj` | Phoenix's program that reports margin, Hawkeye |
| 19 | `eternal` |  |  | `EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih` | Phoenix's exchange program, Eternal |
| 20 | `global_config` |  | yes | `2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ` | Phoenix's global configuration |
| 21 | `global_trader_index` |  | yes | `HCrPXLByGqRh2szQi3gj7oRdRVBNi1gccAyn4CQCT3HK` | Phoenix's index of trader accounts |
| 22 | `active_trader_buffer` |  | yes | `2U32rSzzrQS3eVmGHsnbw5kcqKF3wQXpHGd3hMq5YJok` | Phoenix's buffer of active traders |
| 23 | `perp_asset_map` |  | yes | `2nHGAaEw3D5dd4hVueaUNoygkQFmoeKqRQWnSPqSMFUC` | Phoenix's map of its perp assets |
| 24 | `trader_account` |  | yes |  | the account's Phoenix trader account, the one the venue pinned |
| 25 | `withdraw_queue` |  |  | `3c3NTwpg7yW91FxijkHBXwVH1xUifun3Z8TC5eW5Si3K` | Phoenix's queue of withdrawals |
| 26 | `log_authority` |  |  | `GdxfTLSsdSY37G6fZoYtdGDSfgFnbT2EmRpuePZxWShS` | Eternal's log authority |
| 27 | `orderbook_0` |  | yes |  | the order book of the first market the venue pinned |
| 28 | `splines_0` |  | yes |  | the first market's splines |
| 29 | `orderbook_1` |  | yes |  | the order book of the second market the venue pinned; if none, this program's address, read-only |
| 30 | `splines_1` |  | yes |  | the second market's splines; if none, this program's address, read-only |
| 31 | `orderbook_2` |  | yes |  | the order book of the third market the venue pinned; if none, this program's address, read-only |
| 32 | `splines_2` |  | yes |  | the third market's splines; if none, this program's address, read-only |
| 33 | `event_authority` |  |  | `9XKqnyUEVwH6nXGFKPutzo7HcEuY98PMzhCApirKwoKh` | the event authority, which signs the instruction's events |
| 34 | `program` |  |  | `HAxZYrQ5WtbvsoooEEYGDKY7q9oYLgmHpNnNcEkExXJp` | this program, which the instruction's events call |

### Arguments

None: the data is the tag alone.

## `finish_withdrawal`

Tag `0x45`.

`finish_withdrawal`, anyone, in every mode: the second step of a withdrawal a remedy asked
for and the trading venue queued (ADR 0009). It repays lending debt with what the venue
paid, or clears the record of a payout that never came.

It runs in every mode, since it completes a decision taken under `Protect`, and in the
transactions the remedies run in: the composition guard applies to it (`guard`).
The guard also lets Lighthouse's instructions, which wallets add to check what they sign,
run beside it and beside no remedy: an owner may finish from a wallet.
It checks every account first: the caller, the account, the event accounts, the account's
USDC token account, its associated one (`Frame`), and the venues' accounts. It then:
1. refuses unless the account records a withdrawal of the autopilot's
   ([`BallastError::NoPendingWithdrawal`](errors.md));
2. refuses while the trading venue's queue holds a request of the trader's
   ([`BallastError::WithdrawalNotPaid`](errors.md)): the crank has not paid it yet;
3. reads the payout account, which the caller names among the account's token accounts of
   Phoenix's wrapped USDC: whoever runs the crank chooses where Phoenix pays;
4. if it holds at least the amount requested, the venue paid: it turns that amount into
   the account's USDC, repays lending debt with what reached it, and clears the record. It
   repays nothing if the lending venue closed the obligation or the account owes nothing,
   and at most the debt: the rest stays in the account. Where what reached it would leave
   less debt than the lending venue lets a repayment leave, it repays the whole debt if the
   account holds it, or leaves that floor (`Repayment::repay_if_owed`);
5. if not, and the payout was not missed before, it notes the slot: the venue may have
   dropped the request, or paid it into another account;
6. if not, and it was missed at least [`PAYOUT_WINDOW_SLOTS`](#constants) slots ago, it clears the
   record without repaying; otherwise it refuses ([`BallastError::PayoutNotFound`](errors.md)).

The window lets a keeper find a payout the crank sent to another account before anyone can
clear the record, and a dropped request costs lending protection at most the window.
Repaying only takes risk away, so nothing is checked after, as after the owner's `repay`.

Emits [`WithdrawalFinished`](events.md#withdrawalfinished) when it clears the record, and
[`WithdrawalUnpaid`](events.md#withdrawalunpaid) when it first misses the payout.

### Accounts

| # | Account | Signs | Writable | Address | What it is |
| --- | --- | --- | --- | --- | --- |
| 0 | `caller` | yes |  |  | whoever sends the instruction: anyone, a keeper |
| 1 | `account` |  | yes |  | the Ballast account the autopilot protects |
| 2 | `klend` |  |  | `KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD` | Kamino Lend |
| 3 | `token_program` |  |  | `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA` | SPL Token |
| 4 | `farms` |  |  | `FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr` | Kamino Farms |
| 5 | `instructions_sysvar` |  |  | `Sysvar1nstructions1111111111111111111111111` | the instructions sysvar |
| 6 | `lending_market` |  |  |  | the lending market the venue pinned |
| 7 | `obligation` |  | yes |  | the account's obligation, the one the venue pinned |
| 8 | `collateral_reserve` |  | yes |  | the collateral reserve the venue pinned |
| 9 | `collateral_pyth` |  |  |  | the collateral reserve's Pyth price, or the klend program if it has none |
| 10 | `collateral_switchboard_price` |  |  |  | the collateral reserve's Switchboard price, or the klend program if it has none |
| 11 | `collateral_switchboard_twap` |  |  |  | the collateral reserve's Switchboard TWAP, or the klend program if it has none |
| 12 | `collateral_scope_prices` |  |  |  | the collateral reserve's Scope prices, or the klend program if it has none |
| 13 | `debt_reserve` |  | yes |  | the debt reserve the venue pinned |
| 14 | `debt_pyth` |  |  |  | the debt reserve's Pyth price, or the klend program if it has none |
| 15 | `debt_switchboard_price` |  |  |  | the debt reserve's Switchboard price, or the klend program if it has none |
| 16 | `debt_switchboard_twap` |  |  |  | the debt reserve's Switchboard TWAP, or the klend program if it has none |
| 17 | `debt_scope_prices` |  |  |  | the debt reserve's Scope prices, or the klend program if it has none |
| 18 | `lending_market_authority` |  |  |  | the lending market's authority, which klend derives from the market |
| 19 | `usdc_mint` |  |  | `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` | the USDC mint |
| 20 | `debt_liquidity_vault` |  | yes |  | the debt reserve's vault of its token |
| 21 | `debt_fee_vault` |  | yes |  | the debt reserve's fee vault, which a borrow pays its fee to |
| 22 | `usdc_account` |  | yes |  | the account's associated token account of USDC, one for both venues |
| 23 | `debt_obligation_farm` |  | yes |  | the obligation's account in the debt reserve's farm, which klend checks; the klend program, read-only, if the reserve has no debt farm |
| 24 | `debt_reserve_farm` |  | yes |  | the debt reserve's debt farm; the klend program, read-only, if it has none |
| 25 | `ember` |  |  | `EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy` | Phoenix's program that wraps USDC, Ember |
| 26 | `ember_state` |  |  | `6ur7v6AXNpnHeEb6xuk7PyezvZ1i5GrgYyWZkNCpzbRz` | Ember's state |
| 27 | `phoenix_usdc_mint` |  | yes | `PhUsd11YkbjSaWjFncfAAmatntsjx3MgDR9B6g1ks3A` | the mint of Phoenix's wrapped USDC |
| 28 | `payout_account` |  | yes |  | the account's token account of Phoenix's wrapped USDC that holds the payout: any the account owns, named by the caller |
| 29 | `ember_vault` |  | yes | `FKcEb4TdPDTRuMnQDpSEPQBcrm15S73xiUD6Qf8ZLUkq` | Ember's vault of the USDC it wraps |
| 30 | `withdraw_queue` |  |  | `3c3NTwpg7yW91FxijkHBXwVH1xUifun3Z8TC5eW5Si3K` | Phoenix's queue of withdrawals |
| 31 | `event_authority` |  |  | `9XKqnyUEVwH6nXGFKPutzo7HcEuY98PMzhCApirKwoKh` | the event authority, which signs the instruction's events |
| 32 | `program` |  |  | `HAxZYrQ5WtbvsoooEEYGDKY7q9oYLgmHpNnNcEkExXJp` | this program, which the instruction's events call |

### Arguments

None: the data is the tag alone.

## Constants

| Name | Value | What it is |
| --- | --- | --- |
| `SETTINGS_DELAY_SECONDS` | 3600 | How long a risk-increasing settings change waits before it can be applied: one hour. A change toward safety applies at once (invariant 7, `docs/security/audit-package.md` section 4). The delay means a mistaken or malicious "turn protection off" cannot take effect unnoticed in the middle of a crash. |
| `PAYOUT_WINDOW_SLOTS` | 150 | How many slots after `finish_withdrawal` first misses the payout it may clear the record without it: about a minute. |
