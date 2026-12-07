# Phoenix perps (Phoenix Eternal): CPI integration research

Date: 2026-12-03. Question: can a Ballast PDA own a Phoenix perps trader account and use it through CPI (deposit and withdraw collateral, place and cancel orders, read margin on-chain)?

Tags: **V** = verified in a primary source (docs page, SDK source, Phoenix's on-chain IDL, on-chain account or transaction). **F** = exercised on a mainnet fork: Phoenix's deployed programs and accounts run in LiteSVM (`fork/`, snapshot at slot 477,144,285; tests in `fork/tests/phoenix_trading.rs`). **I** = inferred from sources, not confirmed directly. **U** = unknown.

Source notation (everything read on 2026-12-03):

- `D:<page>:<lines>`: `https://docs.phoenix.trade/<page>.md`, line numbers in the Markdown version.
- `C:<crate>:<file>:<lines>`: crates.io `phoenix-rise-<crate>` 0.15.0 (published 2026-12-02, MIT). The docs link the same files at `github.com/Ellipsis-Labs/rise-public/rust/<crate>/…`.
- `N:<file>`: npm `@ellipsis-labs/rise` 0.12.1 (MIT).
- `IDL:<program>`: Phoenix's canonical IDL stored on-chain by the Program Metadata program `ProgM6JCCvbYkfKqJYHePx4xxSUSqJp7rh8Lyv7nk7S` (see 1.3).
- `API:<path>`: public GET on `https://perp-api.phoenix.trade`.
- `RPC@<slot>`: read-only JSON-RPC on `https://api.mainnet-beta.solana.com`.

Method limits: in the first pass, downloaded packages were read as text only, never built or run. Later the same day, `phoenix-rise-ix` 0.15 was built into the fork harness, and the facts tagged **F** were exercised on the fork. Nothing was sent to mainnet and no POST requests were made.

## Summary and blockers

Key answers:

1. Phoenix perps is **Phoenix Eternal** by Ellipsis Labs. The programs are:
   - Exchange: `EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih`.
   - Read-only views: **Hawkeye** `RiSeVw3ZjNfsaXPRb4mgaqYaEEt41pNNJoDvVh7pgQj`.
   - USDC wrapper: **Ember** `EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy`.
   - Builder codes: **Flight** `F1ightu9cujFYo34k9CabifLrJT8qzfDVM2Q7BqhJn2W`.

   There is no separate oracle program. Prices live in the exchange's `PerpAssetMap` account and are pushed there by a Phoenix oracle authority. **V**
2. The program source is not public (**I**). The IDLs are public on-chain (**V**). The SDK, "Rise", is public under MIT, and `phoenix-rise-ix` with the `cpi` feature is a Pinocchio CPI crate (**V**).
3. **A PDA can be the trader authority.** `RegisterTrader` takes the authority as a non-signer, and Phoenix's no-referral onboarding API explicitly accepts off-curve PDAs. **V** (docs; we have not run it)
4. **Activation is gated.** A newly registered account has the frozen flags (orders that reduce risk only, no deposit), so it cannot trade until it is activated (**F**). Activation needs one of two signatures (**V**):
   - A Phoenix onboarder key co-signs `SetTraderCapabilitiesDelegated`, through Phoenix's HTTP API (an off-chain step).
   - A Flight builder's onboarding key signs Flight `OnboardTrader`. Each builder has a limited number of onboardings.
5. **Signing:** deposit, withdraw and every order instruction need the authority, or the position authority, as a signer. Ballast signs with `invoke_signed`. Typed CPI wrappers exist for register, deposit, withdraw, market and limit orders, cancels and Hawkeye `ViewMargin`. **V**
6. **Withdrawal** completes in the same transaction (`WithdrawFunds`, then Ember `Withdraw`) when the global budget covers it and the queue is empty. Otherwise the USDC request joins a FIFO queue and a permissionless `ConsumeWithdrawQueue` crank pays it later. `WithdrawToTargetLeverage` only moves collateral from an isolated subaccount to its cross parent. **V**
   - On the fork, an immediate withdrawal was free. A queued one paid the 0.50 USDC enqueueing fee when the crank paid it out. A new request replaced the pending one. **F**
7. **Margin** can be read on-chain from Hawkeye `ViewMargin` CPI return data. `ViewMarginReturn` v1 includes effective, free and withdrawable collateral, initial, maintenance and backstop margin, and `is_liquidatable`. **V**
8. **Trader account:**
   - Size and rent at 128 positions: 5,360 bytes. A sampled live account holds 0.0382 SOL of rent (**V**). At today's lower rent a new one needs 0.0279 SOL (**F**).
   - Can be closed once it is empty (`CloseTraderAccount`). **V**
   - The authority cannot be changed: no instruction does it. **I**
   - One trading delegate, `position_authority`, which can trade but not withdraw. **V**
9. **Upgrades:**
   - Every Phoenix program is upgradeable except Punchcard.
   - Eternal's upgrade authority is a Squads v4 vault (3 of 9 signers, no time lock). The same key is the exchange's root authority.
   - Eternal has had 88 upgrades since 2025-09-26. Since March 2026 the pace is about one a week. The last was on 2026-12-02. **V**

Blockers and risks (details in section 8):

| # | Issue | Status | Effect on Ballast |
|---|---|---|---|
| B1 | Each trader account must be activated: Phoenix's API co-signs, or a Flight builder onboarding key signs. The exchange reports `gated: true`, and only `pda_index = 0` can be activated. | V | Opening the trading venue cannot be fully on-chain: our backend or Phoenix's API sits in account creation, and `open_phoenix` only pins a trader account that Phoenix registers and activates in its own instructions. PDA onboarding on mainnet is still untested. |
| B2 | Phoenix controls capabilities: the risk authority can freeze an account (no deposit or withdraw) or make it reduce-only. Deposits can be paused. | V | Protection moves can fail at any time, so they must fail safely. |
| B3 | A withdrawal is not guaranteed to complete in the same transaction (budget or queue). A queued request succeeds silently, and a new request replaces it. | V, F | `repay_lending`, `return_excess` and close-all need a two-step path. The second step is the permissionless crank, which our keeper can run, then `finish_withdrawal`. |
| B4 | Resolved. Perp liquidation is open to any wallet, unlike ADL and spot liquidation. | V, F | The crash test liquidates the plain Phoenix account as a third party, as on mainnet. Third-party liquidators can act as soon as a trader drops below maintenance margin. |
| B5 | Upgrades are frequent (about weekly) and go through a multisig with no time lock. Hawkeye has its own upgrade authority. The SDK changes fast (0.15.0 published 2026-12-02). | V | Pin SDK versions. Run CPI tests daily against fresh mainnet binaries. Check Hawkeye's return version. |
| B6 | Compute: one ETH market order consumed 375,636 CU on mainnet. On the fork, market orders took 135–165k CU. The cost depends on how much of the book an order crosses. | V (1 sample), F | On the fork's numbers a composite transaction (Kamino refresh, borrow, Phoenix deposit, order) fits the 1.4M CU limit. Account count and transaction size are the tighter limits: use ALTs, and keep a split path. |
| B7 | No typed CPI wrapper for `DelegateTrader`, Flight proxy, `CloseTraderAccount` or permission accounts. | V | These must be built by hand from the IDL, which adds test surface. |
| B8 | Phoenix is "not available in the U.S. or sanctioned jurisdictions". How the onboarding API enforces this for a PDA is unknown. | V / U | Product and region gating. |

Not a blocker: no CPI restriction was found in the docs or in the 241 program errors, and the docs describe CPI into Eternal, Ember, Flight and Hawkeye. **V** (search found nothing)

Assumptions this research corrects:

- "The trader account cannot be closed" is wrong. `CloseTraderAccount` closes an empty, inactive account and returns its rent. The authority still cannot change, so the PDA seeds must still never change.
- "Phoenix is upgraded about 10 times a month" is outdated. There were 24 upgrades in October 2025, the month after the first deploy (2025-09-23). Since 2026-03-01 there have been 35, about 3.9 a month, with a median gap of 7 days.
- "Not US, CA, UK": the docs only name the U.S. and sanctioned jurisdictions (`D:index:35`). Canada and the UK are not mentioned in the docs we read.
- `WithdrawToTargetLeverage` is not a withdrawal to the wallet (see 3.3).

## 1. Programs

### 1.1 Program IDs (mainnet)

All of these are executable accounts of BPF Loader Upgradeable (`RPC@477,096,979`). Upgrade authority and last deploy slot are from programdata headers (`RPC@477,097,038`). Dates marked `~` are interpolated between timestamped slots.

| Program | ID | Role | Upgrade authority | Last deploy |
|---|---|---|---|---|
| Eternal | `EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih` | Exchange: traders, collateral, orders, risk, liquidations, oracle prices | `GPgADQrhzGoUgLqxsZMKvSpwcLaJFVTq6gEixKhmcwpm` (Squads v4 vault) | 2026-12-02 20:42 UTC (slot 476,706,611) |
| Hawkeye | `RiSeVw3ZjNfsaXPRb4mgaqYaEEt41pNNJoDvVh7pgQj` | Read-only views that set return data: ViewMargin, ViewMarginForAsset, ViewLiquidationPrice, ViewBbo, ViewFunding, ViewOrderQuote | `GhcyhaiSvr6Sd9FDp5Bpe4LT4ny4WqZfwZEvnFxAgMgE` (off-curve, owner unknown) | ~2026-11-07 (slot 466,314,629) |
| Ember | `EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy` | USDC to Phoenix USDC 1:1 (Init, Deposit, Withdraw) | `GPgADQ…` | ~2026-01-21 (slot 395,020,704) |
| Flight | `F1ightu9cujFYo34k9CabifLrJT8qzfDVM2Q7BqhJn2W` | Builder codes: RegisterBuilder, ProxyInstruction, OnboardTrader, … | `GPgADQ…` | ~2026-12-02 (slot 476,744,910) |
| Flicker | `FLickryJ5sBSyBRj7sSzMnsP93jvPxEqNKjvG49q9CEU` | TWAP orders | `GPgADQ…` | ~2026-11-21 (slot 471,966,393) |
| Flame | `FLameGi7e6q6oDf4osFqQFtFJureWKKpnMFU4JmiRDvF` | Undocumented. Instructions: Init, NameSuccessor, ClaimSuccessor, UpdateGlobalState, SetCrankDelegation, ClaimFee, DepositToPhoenix, WithdrawToken | `GPgADQ…` | ~2026-07-08 (slot 431,677,006) |
| Punchcard | `pcWKVSdcdDUKabPz4pVfaQ2jMod1kWv3LqeQivjKXiF` | Undocumented (Create, Claim) | none (immutable) | ~2026-02-19 (slot 401,203,864) |
| Eternal beta | `phDEVv4w6BcfkLrLNeXr8HhhgQxnxziVGXpGPcaadMf` | Beta deployment of Eternal, on mainnet | `Ghcyhai…` | ~2026-12-02 (slot 476,662,572) |

Where each ID is defined:

- Eternal and Eternal beta: `C:ix:src/constants.rs:15-20`; Eternal also in `C:api:src/trader_key.rs:7-8`.
- Ember: `C:ix:src/constants.rs:141-142`.
- Hawkeye: `C:ix:src/hawkeye.rs:16-17` and `D:sdk/on-chain-programs:457`.
- Flight: `C:ix:src/flight/constants.rs:6-7`.
- Flicker: `C:ix:src/twap.rs:13`.
- Punchcard: `C:ix:src/diagnostics/mod.rs:248`.
- Flame instruction names: `N:src/generated/programMetadata.ts`.

**Oracle and price programs:** none. The SDK program catalog lists exactly seven programs: Eternal, Ember, Flight, Flame, Flicker, Hawkeye and Punchcard (`N:src/generated/programMetadata.ts`).
- Prices are written by Eternal's own `UpdateOraclePricesWithOrdering`. Its signer is the "root oracle or delegated user", with a permission account (`IDL:Eternal`). **V**
- The upstream feeds behind those prices: **U**.

### 1.2 Exchange accounts and authorities

Source: `API:/v1/view/exchange/keys`, matching the on-chain GlobalConfig (`RPC@477,098,085`).

| Account | Address | Size |
|---|---|---|
| GlobalConfig | `2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ` | 2,560 B |
| PerpAssetMap | `2nHGAaEw3D5dd4hVueaUNoygkQFmoeKqRQWnSPqSMFUC` | 1,622,064 B |
| GlobalTraderIndex (GTI) header | `HCrPXLByGqRh2szQi3gj7oRdRVBNi1gccAyn4CQCT3HK` | |
| ActiveTraderBuffer (ATB) header | `2U32rSzzrQS3eVmGHsnbw5kcqKF3wQXpHGd3hMq5YJok` | |
| WithdrawQueue | `3c3NTwpg7yW91FxijkHBXwVH1xUifun3Z8TC5eW5Si3K` | 213,136 B |
| Global vault | `csZXgw2G58hbiWc9ndxaxrQVYVvqdXgQzYLuznEzHJu` | |
| Phoenix USDC mint | `PhUsd11YkbjSaWjFncfAAmatntsjx3MgDR9B6g1ks3A` | |
| Log authority | `GdxfTLSsdSY37G6fZoYtdGDSfgFnbT2EmRpuePZxWShS` (`C:ix:src/constants.rs:23-24`) | |

Authorities stored in GlobalConfig:

- Root: `GPgADQ…`, the Squads vault.
- Risk, market and oracle (one key): `8wTcJdg4Xw3wnvmBu7Sokn3c2UnnHUhuB5g9sfeCMidR`, off-curve.
- ADL: `pDCif8ciTpF9KNUnLWq78i8cRpb9LVbNJqBUwefi4TC`.
- Cancel: `DKkunAPfdJAf7vuQrh6gvY5tF9JMXFJKev7CGtUffdkp`.
- Backstop: `GF1sYSqqt2v7sKojPejdGrm4rWZBKCFpP4sFznu4yMF1`.
- ADL, cancel and backstop are on-curve, so they are plain keys, not PDAs.
- The reserved authority and all pending authorities are unset.

Exchange status: `{"active":true,"runningState":"active","gated":true,"withdrawalsAvailable":true}` (`API:/v1/view/exchange/status`). **V**

### 1.3 Source code and IDL

**Program source: not public. I**
- crates.io has only SDK crates (`phoenix-rise-*`), no program crate.
- An SDK test comment points to an internal `phoenix-eternal-types` path (`C:ix:src/discriminants.rs`).
- The LiteSVM README describes running "without internal Phoenix repository dependencies".
- The API's OpenAPI spec is licensed "Proprietary".
- Whether the binaries match a verifiable build: **U**.

**IDL: public on-chain. V**
- Canonical Program Metadata accounts hold zlib-compressed JSON, Anchor-compatible and generated with Codama. Address = PDA(`[program_id, "idl" zero-padded to 16 bytes]`, `ProgM6…`).

  | Program | IDL account |
  |---|---|
  | Eternal | `H6r3zQwpMdsuSgoCFm39WjP6F9sMNyxwe3F3F9PhbqkQ` |
  | Hawkeye | `HqDyYPam4CQkUhvVaMtENFXkpQM6k96cv9zX5gZDVNeS` |
  | Flight | `32DPKvVAXdFnZU1P21yZW6dAUxpaUr5tre7GyfRqWw98` |
  | Ember | `HBWQuFtcu9nKpsZ85QH9LQsWdg3MfHExTvd2tzH8N2JY` |
  | Flicker | `F2oGEpJr7a1PCP3FBKcZtprrqDe6xW3zmwGy4sjF3UmE` |

  Read at `RPC@477,100,400`–`477,101,075`.
- Eternal's IDL is version 0.2.0, with 125 instructions, 241 errors and 76 events.
- It was last written on 2026-11-10 17:28 UTC. Eternal has been upgraded 3 times since then, so the IDL can lag the program.
- All instruction discriminators it shares with the SDK catalog match. Three names differ in each direction, all recent admin, spot or transfer variants. **V**
- There is no `anchor:idl` account for these programs (`RPC@477,099,088`).
- Encoding: an 8-byte discriminator, `sha256("global:<snake_case_name>")[..8]` (`C:ix:src/discriminants.rs:28`). This is Anchor-style even though the program is native Rust ("maintained from the native Rust program surface", `IDL:Eternal` docs).

### 1.4 SDKs

Rust, on crates.io:
- All crates are version 0.15.0, MIT, repo `github.com/Ellipsis-Labs/rise-public`.
- `phoenix-rise`: facade.
- `phoenix-rise-ix`: instruction builders, plus the `cpi` feature.
- `phoenix-rise-accounts`: zero-copy account views.
- `phoenix-rise-math`, `phoenix-rise-types`.
- `phoenix-rise-core`: off-chain account and transaction helpers.
- `phoenix-rise-api`: HTTP, WebSocket and auth clients.
- `phoenix-rise-events`, `phoenix-rise-litesvm-test`, `phoenix-rise-cli`.

TypeScript: `@ellipsis-labs/rise` 0.12.1 (MIT).

Other notes:
- The docs' dependency snippet still says `phoenix-rise = "0.3"` (`D:sdk/on-chain-programs:46-65`), which is stale.
- `cosmic-phoenix-eternal-types` 0.1.4 on crates.io is a third-party crate (repo `github.com/cosmic-markets/cinder`, "Vendored read-only account types for Phoenix Eternal perpetuals"), not part of Rise (**V**, crates.io metadata). Do not use it.

### 1.5 CPI interface crate

**Dependency:** `phoenix-rise-ix = { version = "0.15.0", default-features = false, features = ["cpi"] }`. This gives the module `cpi`: typed Pinocchio wrappers (optional dependency pinocchio 0.9.3) with `invoke` and `invoke_signed(…, signer_seeds, scratch)` (`C:ix:src/cpi.rs`). The docs say you can CPI into Phoenix, Ember, Flight or Hawkeye, and point to an example program, `rise-public/programs/example-program` (`D:sdk/on-chain-programs:9-10`). **V**

**Typed wrappers** (line in `C:ix:src/cpi.rs`):
- Trader lifecycle: `RegisterTrader` 730, `SetTraderCapabilitiesDelegated` 804, `SyncParentToChild` 1496, `UpdateTraderState` 1543.
- Orders: `PlaceMarketOrder` 918, `PlaceLimitOrder` 1032, `PlaceMarketOrderDelegated` 1082, `PlaceMultiLimitOrder` 2215.
- Cancels: `CancelAll` 2059, `CancelUpTo` 2110, `CancelOrdersById` 2159.
- Collateral: `PhoenixDeposit` 1145, `PhoenixWithdraw` 1212, `TransferCollateral` 1319, `TransferCollateralChildToParent` 1380, `AcceptEscrowRequest` 1436.
- Stop-loss and conditional orders: 1601–1997.
- Other programs: `ember::EmberDeposit` 2921, `ember::EmberWithdraw` 3000, `hawkeye::ViewMargin` 3123.

**Not wrapped**, so they must be built by hand from the IDL:
- `DelegateTrader`, `WithdrawToTargetLeverage`, `CloseTraderAccount`.
- `CreatePermission` and `SetPermission`.
- `ConsumeWithdrawQueue`.
- All Flight instructions.
- The other Hawkeye views. The docs say these views "can be mirrored on-chain with the same account metas and discriminators" (`D:sdk/on-chain-programs:487-492`).

The program is written on Pinocchio (ADR 0004), which fits.

### 1.6 Relation to the old Phoenix spot CLOB (v1)

v1 is program `PhoeNiXZ8ByJGLkxNfZRnkUfjvmuYqLR89jjFHGqdXY` (crate `phoenix-v1` 0.2.4, `src/lib.rs:57`). Its source is published under Business Source License 1.1 at `github.com/Ellipsis-Labs/phoenix-v1`, with a verifiable build (README:20-26). Upgrade authority `8mv7G3fJq5a5ej7E14vgcSGeQKH79emjU9fVfuhyitEq`, last deployed at slot 231,433,470 (`RPC@477,097,038`).

What they share (**V**):
- The same vendor.
- The log-authority self-CPI pattern for events.
- The order packet design: `PostOnly`, `Limit` and `ImmediateOrCancel`, and `SelfTradeBehavior` {`Abort`, `CancelProvide`, `DecrementTake`}. In v1 these are at `src/state/order_schema/order_packet.rs:21-97` and `src/state/enums.rs:26-30`; in Eternal's SDK at `C:ix:src/order_packet.rs:110-140` and `C:ix:src/types.rs`.
- Sokoban-style orderbook layouts (comment in `C:accounts:src/orderbook/sokoban.rs`).

What differs (**V**):
- Program ID.
- Instruction encoding: v1 uses a one-byte Shank tag; Eternal uses 8-byte sha256 discriminators.
- Account model: v1 has per-market seats and token vaults; Eternal has trader PDAs, a global vault, `PerpAssetMap` and GTI/ATB.
- Source availability.
- The Rise crates do not depend on v1 or mention it.

Conclusion: nothing from v1 is reusable for Eternal, whether SDK, IDL or CPI code. **I**

## 2. Trader account

### 2.1 Address and layout

**Address:** PDA(`["trader", authority, [pda_index, subaccount_index]]`, Eternal) (`C:api:src/trader_key.rs:26-32`; `IDL:Eternal` RegisterTrader). We re-derived a live mainnet trader account from these seeds and got an exact match (bump 252). **V**

**Index meanings:**
- `subaccount_index` 0 is the cross account; 1–100 are isolated accounts (`C:ix:src/register_trader.rs:77-78,251-252`; `D:phoenix/faq/faq:27-31`).
- `pda_index` selects a "portfolio". With gating on, only `pda_index = 0` can be activated (`D:sdk/accounts:15`). **V**

**Header (224 bytes,** `C:accounts:src/trader/mod.rs:114-131`): `authority`, `position_authority`, `trader_state` {`quote_lot_collateral`, capability `flags`, fee multipliers}, `max_positions`, `trader_preference_bits`, PDA and subaccount index, `funding_key`, `last_deposit_slot`, `conditional_order_bits`. After the header comes a position map: 16 bytes plus 40 bytes per position (`mod.rs:37-38`). **V**

**Hot and cold traders:** a "hot" trader's live state is in the GTI/ATB arenas; a "cold" trader's is in its own account (`C:accounts:README.md`). **V** So reading raw trader bytes can be stale; read margin through Hawkeye instead (4.2). **I**

### 2.2 Creating and activating

Activation takes two on-chain steps:

1. **`RegisterTrader(maxPositions u32, traderPreferenceBits u32, traderPdaIndex u8, traderSubaccountIndex u8)`** (`IDL:Eternal`; `C:ix:src/register_trader.rs:281-288`). **V**
   - Accounts: Eternal, log authority, GlobalConfig, `payer` (signer, writable), `traderWallet` (read-only, **not a signer**), `traderAccount` (writable), System.
   - Registration always sets `DisablePositionAuthoritySwap` (`register_trader.rs:72`).
2. **`SetTraderCapabilitiesDelegated(toggles)`** (`IDL:Eternal`; `C:ix:src/onboard_trader_delegated.rs:199-205`). **V**
   - Signed by an "authority with trader onboarding delegation", together with its permission account. The permission bit is `TRADER_ONBOARDING_PERMISSION = 1 << 4` (`C:accounts:src/permission.rs:19-20`).
   - Its argument is a list of enable/disable toggles over: place limit order, place market order, risk-increasing trade, risk-reducing trade, deposit and withdraw (`IDL:Eternal` type `TraderCapabilityToggleTarget`).

Three routes get step 2 signed:

| Route | Who signs step 2 | Works for a PDA authority? | Source |
|---|---|---|---|
| Referral: `POST /v1/referral/activate-tx` | Phoenix referral onboarder | No: needs an authenticated session and the authority's signature | `D:sdk/register:17,20` |
| No referral: `POST /v1/exchange/build-register-ixs`, sign locally, `POST /v1/exchange/send-register-ixs` | Phoenix onboarder. The API validates, co-signs, simulates to check the onboarder pays no lamports, and sends through Phoenix's RPC. | **Yes.** "Can register off-curve authorities such as PDAs"; `traderAuthority` "is not required to be a signer". PDA index and subaccount must be 0; `max_positions` is 32–128 (default 128); the fee payer must not be the onboarder. | `D:sdk/register:18,20,24,175,177`; `D:api/exchange/submit-register-trader-transaction` |
| Flight `OnboardTrader` | The builder's onboarding key plus the fee payer. "The trader's wallet does not sign." Each use consumes one of the builder's onboardings (a default allowance; more on request through Phoenix's Discord). | Yes (**I**: the trader wallet is read-only in the account list) | `D:builder-codes:72,78-92`; `C:ix:src/flight/onboard_trader.rs:250-267` |

**Legacy routes:** `/v1/invite/activate` and `/v1/referral/activate` are deprecated (`D:sdk/register:11`).

**On the fork. F**
- `RegisterTrader` from the SDK works with a wallet that does not sign; the fork's payer pays.
- A newly registered account has flags `0b000110`: limit and market orders only, which is the frozen state (2.8). A deposit fails with 16385 `TraderCapabilityDenied`.
- Activation sets the cold flags `0b111110`, the same as on the sampled live account. The fork writes these flags into the account, because it cannot sign as Phoenix's onboarder, so the activation instructions themselves were not run.

**Gating, whitelist and geofence:**
- The exchange reports `gated: true` (`API:/v1/view/exchange/status`).
- The docs say "Phoenix is not available in the U.S. or sanctioned jurisdictions" (`D:index:35`).
- An allowlist endpoint exists: `GET /v1/invite/check/{wallet}` "checks whether a wallet address is whitelisted" (`D:api/invite/check-wallet-invite-status`).
- Whether the no-referral API applies allowlist, IP or other checks to a PDA request: **U**. We did not call it.

**Implication for Ballast (I):**
- Ballast can CPI `RegisterTrader` itself, since a typed wrapper exists.
- Activation needs a signature our program cannot produce: either a backend call to Phoenix's API for each new account, or a Flight builder onboarding key held by our backend.
- So "create the account with one user signature" needs a server co-sign step, or two transactions.

### 2.3 PDA as the trading authority

- `traderWallet` is a signer in deposit, withdraw, `DelegateTrader` and every order instruction (`IDL:Eternal`). The docs' example program checks `trader.is_signer()` (`D:sdk/on-chain-programs:208`). Ballast signs with `invoke_signed`, which the CPI wrappers support. **V**
- We found no check that the authority must be on-curve or System-owned, and the docs explicitly allow PDA authorities. A PDA trading on mainnet has not been tested by us. **I**
- The `RegisterTrader` payer must be a signer the System Program can debit, which means an account with no data. Ballast's data-holding account PDA cannot pay; use the user's wallet or a data-less PDA. **I** (System Program rule)

### 2.4 Closing

- **`CloseTraderAccount`**: "Closes an empty, inactive trader account and returns its rent" (`IDL:Eternal`). **V**
  - Accounts: `authority` (signer), `maybePermissionAccount` ("permission account or direct-authority placeholder"), `traderWallet`, `traderAccount` (writable), `recipient` (writable), System.
  - Error 16396 `TraderAccountNotEmpty`: "Trader must be cold with no collateral, positions, splines, or pending withdrawal" (`N:src/generated/programMetadata.ts`).
  - There is no SDK builder or CPI wrapper for it. **V**
- So the authority (the Ballast PDA, via CPI) can close an empty account. This is untested.

### 2.5 Changing the authority

None of Eternal's 125 instructions changes a trader account's `authority`, which is also a PDA seed. **V**: we checked the IDL instruction list. `ClaimAuthority`, `NameSuccessor` and `UpdateAuthorities` concern exchange-level authorities: GlobalConfig has `pending_authorities`. The trader account is therefore bound to the PDA permanently. **I**

### 2.6 Delegation

**`DelegateTrader`** (no arguments) sets the account's position authority. **V**
- The current authority signs, and the new `position_authority` is not a signer (`IDL:Eternal`; `D:sdk/accounts:110`).
- There is one position authority per account. `SyncParentToChild` copies it to isolated child accounts (`D:sdk/accounts:140`).

**What a position authority can do. V**
- Can: place and cancel orders, and manage stop-loss and conditional orders.
- Cannot: `WithdrawFunds`, `DepositFunds`, `DelegateTrader`, or move collateral out to a wallet (`D:phoenix/collateral-and-accounts/accounts:25-27`).
- Orders still use the original authority's trader PDA and are signed by the position authority (`D:sdk/accounts:144,201`).

**Secondary delegates** use permission accounts, PDA(`["permission", authority, user]`) (`C:accounts:src/pda.rs:47-60`).
- They are created with `CreatePermission` (the payer signs) and configured with `SetPermission(permission u64, expiresAtTimestamp?, allowedSignerActions?)`, signed by the granting authority (`IDL:Eternal`).
- `PlaceMarketOrderDelegated` accepts "a secondary/delegated wallet authorized by `permission_account`" (`C:ix:src/market_order.rs:96-110`).
- Which permission bit allows trading: **U**. Only the onboarding bit is published.

**For Ballast:**
- The user's wallet set as `position_authority` could trade the PDA's account directly, including risk-increasing trades, but could not withdraw.
- Whether phoenix.trade or Solflare can sign as a position authority on an account owned by another key: **U**.

### 2.7 Rent

- **Measured:** a live account with `max_positions` 128 is 5,360 bytes holding 38,196,480 lamports (0.0382 SOL). This is the trader account in tx `2fkZibhPhPWCWKwEGhMkrJVy3PwXJYNsegqu4r92YuTGcgatPnf9Z7ari8qiRmhZt2yEr8MgnaXBgQYNhmDgeEGP` (`RPC@477,098,304`). **V**
- **Formula:** size = 224 + 16 + 40 × `max_positions` (`C:accounts:src/trader/mod.rs:37-38,114-131`). For 32 positions that is 1,520 B and 11,470,080 lamports (0.0115 SOL), using rent = (size + 128) × 6,960. **I** (computed)
- **Rent today is lower.** Mainnet's rent sysvar at slot 477,144,285 is 5,080 lamports per byte-year with an exemption threshold of 1 year, so rent = (size + 128) × 5,080. The sampled account was funded at the older rate. **F**
  - 128 positions: registering cost the payer 27,884,040 lamports on the fork, which is 27,879,040 of rent (0.0279 SOL) plus the 5,000-lamport signature fee.
  - 32 positions: 8,371,840 lamports (0.0084 SOL), computed.
- **Extra rent:** conditional-order and stop-loss accounts each need their own rent (`D:sdk/orders:160,224`).
- `CloseTraderAccount` returns the rent to `recipient`.

### 2.8 Capability flags: Phoenix's control over the account

**Flags. V**
- HOT `1<<0`, CAN_PLACE_LIMIT `1<<1`, CAN_PLACE_MARKET `1<<2`, CAN_RISK_INCREASE `1<<3`, CAN_DEPOSIT `1<<4`, CAN_WITHDRAW `1<<5` (`C:accounts:src/trader/capabilities.rs:13-23`).
- Account states:
  - Cold: every flag except HOT.
  - Reduce-only: no CAN_RISK_INCREASE.
  - Frozen: reduce-only, and also no deposit or withdraw.
- The sampled live account has flags `0b111110`, which is cold and fully enabled.

**Who can change them. V**
- `SetTraderCapability` is signed by the risk authority.
- `SetTraderCapOverride` is signed by the risk authority or a trader-management delegate (`IDL:Eternal`).
- Queued withdrawals can be dropped with reason `CapabilityRevoked` (`C:accounts:src/withdraw_queue.rs`).
- So Phoenix can freeze an account's deposits and withdrawals, or make it reduce-only, at any time.

**What each state allows, on the fork. F** (The fork writes the flags, as Phoenix's risk authority would.)

| State | Deposit, withdraw | Order that adds risk | Order that reduces risk |
|---|---|---|---|
| Frozen | 16385 `TraderCapabilityDenied` | 24580 `OrderReduceOnlyViolation` | Fills |
| Reduce-only | Allowed | 24580 `OrderReduceOnlyViolation` | Fills |

So a frozen account can still close its positions, but its collateral stays locked until Phoenix lifts the freeze.

**A request queued before a freeze. F** (2026-12-05, Ballast's SBF build on the fork, `fork/tests/deployed/capabilities.rs`.)
- The crank checks the trader's capabilities when it pays. For a frozen trader it logs "Trader cannot withdraw: capability revoked or frozen" and drops the request with `CapabilityRevoked`, taking no fee; the collateral stays.
- A reduce-only trader's request is paid, less the enqueueing fee.
- `CancelAll` runs in both states.

**The exchange as a whole. V, F**
- `GlobalConfig` holds the exchange's status flags and the cluster restart its authority last acknowledged. The exchange is active only if the flags `(1<<7)|(1<<0)` are set, the maintenance flag `1<<2` is clear, and the acknowledged restart is 0 or the cluster's last one (`LastRestartSlot` sysvar) (`C:accounts:src/global_config.rs`, `is_exchange_active`). **V**
- At the snapshot of 2026-12-03 the status was `0b10000011` and the acknowledged restart 246,464,040, the cluster's last. **F**
- Halted either way, Eternal refuses deposits, withdrawals and orders, reducing ones too, with 8193 `ExchangeStateDisallowsAction`, logging "Global configuration must be active". Cancellations run, and Hawkeye's views still answer. Once the authority clears maintenance or acknowledges the restart, everything runs as before (`fork/tests/phoenix_trading.rs` `a_halted_exchange_refuses_deposits_withdrawals_and_orders`; through Ballast's SBF build, `fork/tests/deployed/outages.rs`). **F**
- The withdraw queue's crank runs while the exchange is halted, but drops each request it reaches, logging "Dropped withdrawal request: ExchangeInactive", with no fee; the collateral stays on Phoenix, whole. A request queued before a halt is lost as one queued before a freeze is (`fork/tests/phoenix_trading.rs` `a_halted_exchange_drops_the_withdraw_queue`). **F**
- So deposits pause in two ways: for one trader by its CAN_DEPOSIT flag, for every trader by a halt. The crate shows no flag that pauses deposits alone. **I**

## 3. Collateral

### 3.1 Accepted assets

Source: `API:/v1/collateral/assets` at slot 477,094,079.

| Asset | Mint | Margin discount | Limits |
|---|---|---|---|
| USDC (held as Phoenix USDC) | `PhUsd11…` via Ember | none (quote asset) | |
| SOL (native) | none | 2,000 bps | 1,000 SOL per trader; 50,000 SOL across the exchange |
| cbBTC | `cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij` | 2,000 bps | not recorded here |
| wETH | `7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs` | 2,500 bps | not recorded here |
| wHYPE | `98sMhvDwXj1RQi5c5Mndm3vPe9cBqPrbLaufMXFNMh5g` | 3,500 bps | not recorded here |

PnL, funding and fees settle in USDC (`D:phoenix/collateral-and-accounts/collateral:9`). The effective-collateral formula is in the same page at lines 41-47. **V**

### 3.2 Deposit (USDC)

1. **Ember `Deposit`** wraps USDC 1:1 into Phoenix USDC in the owner's associated token account (`D:…/collateral:23-37`; `C:ix:src/cpi.rs:2921`).
2. **Eternal `DepositFunds(amount u64)`** (`IDL:Eternal`; typed `PhoenixDeposit`, `cpi.rs:1145`).
   - Accounts: `traderWallet` (signer), `traderTokenAccount`, `traderAccount`, `globalVault`, GTI, ATB (all writable).
   - An optional permission account is passed when a delegated authority signs (`C:ix:src/deposit_funds.rs:41`).

The SDK puts "create token account, Ember wrap, deposit" in one transaction (`D:sdk/collateral:21-25`). Deposit requires the CAN_DEPOSIT flag. **V**

Fees and limits:
- No deposit fee appears in the docs. **V** (none found)
- The deposit cooldown is currently 0 slots: GlobalConfig `deposit_cooldown_period_in_slots = 0` (`RPC@477,098,085`).
- "Phoenix can limit or pause deposits as risk conditions change" (`D:…/collateral:15`). The sentence is in the spot-collateral context.

**On the fork. F**
- Ember wraps and unwraps 1:1, with no fee.
- No fee on a deposit: collateral grows by the amount deposited.
- CU: Ember wrap 10,227; `DepositFunds` 11,426; both in one transaction 21,653; Ember unwrap 11,809.

### 3.3 Withdrawal (USDC)

**Instructions. V**
- **Eternal `WithdrawFunds(amount u64, in quote lots)`** (`IDL:Eternal`; `C:ix:src/withdraw_funds.rs:239-271`; typed `PhoenixWithdraw`, `cpi.rs:1212`).
  - `traderWallet` signs.
  - Writable: `traderAccount`, `perpAssetMap`, `globalVault`, `destinationTokenAccount`, GTI, ATB, `withdrawQueue`.
- **Ember `Withdraw(Option<u64>)`** then unwraps to USDC (`C:ix:src/ember_withdraw.rs`; typed `cpi.rs:3000`).
- The SDK builds five instructions intended for one transaction: create the Phoenix-token ATA, approve Ember to spend Phoenix tokens, create the USDC ATA, withdraw, unwrap (`D:sdk/collateral:27-33,74`). With a PDA owner, the PDA must also sign the approve via `invoke_signed`. **I**

**Rules** (`D:…/collateral:61-77`). **V**
- Margin and health checks apply.
- An exchange-wide withdrawal budget applies.
- "USDC withdrawals can enter the queue when the budget is insufficient or earlier requests are pending."
- The queue is FIFO, and each request is "processed in full or dropped".
- Immediate withdrawals and queued withdrawals have separate fees.
- SOL and cbBTC withdrawals must clear immediately or they fail.

**Live values.** From the WithdrawQueue header at `RPC@477,098,085`, decoded with the layout in `C:accounts:src/withdraw_queue.rs:128-170`. They match the docs table (`D:…/collateral:96-105`). **V**
- Maximum budget: 2,000,000 USDC; remaining about 1,999,928 USDC.
- Replenishment: 450 USDC per slot.
- Immediate withdrawal fee: 0.50 USDC. Enqueueing fee: 0.50 USDC.
- The queue is empty (0 queued). Capacity is 2,048 requests.

**Related instructions and errors:**
- `WithdrawFundsWithFee` "withdraws quote collateral with the configured withdrawal fee" (`IDL:Eternal`). It has no SDK builder. **V**
- Error 37136 `WithdrawWouldQueue` exists. Which instruction raises it: **U**.
- A trader can have only one pending request (37122 `WithdrawPendingRequestExists`).
- A deposit cooldown can block withdrawals (37123 `WithdrawDepositCooldownActive`).

**Queue processing:**
- `ConsumeWithdrawQueue` has no signer among its accounts (`perpAssetMap`, `globalVault`, GTI, ATB, `withdrawQueue`, `traderWallet`, `destinationTokenAccount`, `traderAccount`), so it is a permissionless crank. **V** (IDL)
- Who runs it in practice, and how long payouts take under load: **U**.
- The payout lands as Phoenix USDC in the trader wallet's token account, so Ballast needs a later instruction to unwrap it through Ember. **I**

**Same-transaction withdrawal:**
- It works when the queue is empty and the budget covers the amount, which is the case today. **V** (docs plus live state)
- It is not guaranteed: under stress the request queues (B3). **U** how often.

**On the fork. F** The tests drive the budget by writing the queue header's throttle (remaining budget and its last update slot).
- **Immediate:** `WithdrawFunds` pays the whole amount to the wallet's Phoenix-USDC account, and collateral drops by exactly the amount. Neither recorded fee was charged.
- **Queued:** with too little budget, `WithdrawFunds` succeeds, pays nothing, and records a request. The collateral stays in the account until the payout.
- **One request per trader:** a second `WithdrawFunds` replaces the pending request with its own amount; it did not fail with `WithdrawPendingRequestExists`. Whether the request keeps its place in the queue: **U** (the fork's queue held one request).
- **Crank:** `ConsumeWithdrawQueue` succeeds and pays nothing while the budget is short. Once the budget covers the amount plus the enqueueing fee, it pays the amount and takes the fee from collateral.
- **The crank checks margin again.** Before it pays, it checks what the trader may withdraw now, as for a withdrawal of the trader's own. If the request exceeds that, it drops the whole request, logging "Dropped withdrawal request: InsufficientMargin" and "Available to withdraw: …", with no fee; the collateral stays. It never pays part of a request. On the fork, a SOL short whose return of 3,197.76 USDC waited: paid after SOL rose 10% and 12%, dropped after 15% with 3,037.34 USDC available (`fork/tests/deployed/withdrawals.rs`). **F**
- **The queue pays in order.** The crank pays only the request at the head. Naming a trader whose request is behind another, it succeeds, logs "Withdraw request key does not match trader account key" and pays nothing, even with budget for both. Once anyone cranks the head, the next is at the head. So a request waits until whoever cranks the ones ahead (`fork/tests/deployed/exit.rs` `a_request_ahead_holds_the_margin_until_it_is_cranked`). **F**
- **A run's bound.** Phoenix's global vault held 23,671,768 USDC on the snapshot of 2026-12-03. At 2,000,000 USDC at once and 450 a slot, a queue holding all of it drains in 48,160 slots, 5.3 hours, if each request is cranked in turn (`a_run_on_phoenix_drains_its_vault_inside_the_shortest_time_lock`). **F**
- **A full queue takes nothing.** With 2,048 requests queued, Phoenix refuses a withdrawal whole, its budget full or not: it logs "Withdrawal request rejected: QueueFull" and fails with 37125 `WithdrawQueueFull`, so nothing is paid, queued or charged (`fork/tests/deployed/full_queue.rs` `a_full_queue_refuses_every_withdrawal_whole`). A request above the budget's maximum of 2,000,000 USDC, which the crank could never pay, fails the same way with 37124 `WithdrawRequestTooLarge`, its queue empty (`a_request_above_phoenixs_budget_is_refused_whole`). **F**
- **Phoenix walks its queue to queue a request.** Queueing one behind 2,047 others costs Eternal about 62,800 compute units, against 17,800 with none ahead: about 22 a request it passes (`every_remedy_behind_a_full_queue_stays_within_its_ceiling`). **F**
- **Fees:** a probe set the two fees to different values: the immediate path charged neither, and the queued path charged the enqueueing fee only. The withdrawal fee is probably what `WithdrawFundsWithFee` charges. **I**
- **CU** for a trader with 3 positions: immediate withdrawal 32,324 (about 21k with no positions); queued request 18,734; crank paying nothing 17,712; crank paying 32,449. The Ember unwrap adds about 12k (3.2).

**`WithdrawToTargetLeverage(targetLeverageBps u64)`** "transfers collateral above the target leverage from an isolated child trader account to its cross-margin parent" (`IDL:Eternal`; `C:ix:src/transfer_collateral.rs:264-460`). It is **not** a withdrawal to the wallet. **V**

**For Ballast (I):**
- `repay_lending`, `return_excess` and close-all should first try a same-transaction withdrawal.
- Treat a queued request as a pending state: the trader's `WithdrawRequest` is in the queue account. Finish it in a follow-up step: run the crank, which anyone may do, then unwrap through Ember. Do not resend the withdrawal, since a new request replaces the pending one. (**F** for the facts.)
- Fees: a queued withdrawal costs the enqueueing fee (0.50 USDC today). An immediate one was free on the fork, though the docs list a 0.50 USDC fee for it. Read both fees from the queue header rather than assuming either.

### 3.4 Moving collateral between subaccounts

Use `TransferCollateral` and `TransferCollateralChildToParent`, both with typed CPI. A position authority may sign some of these transfers with a permission account (`C:ix:src/transfer_collateral.rs`). **V**

## 4. Margin and health

### 4.1 How requirements are computed

Formulas are in `D:phoenix/margin-and-risk/margin-math`:
- Lines 15-114: the formulas.
- Lines 256-263: each threshold equals initial margin × a factor.
- Lines 269-274: the tier sequence.
- Lines 282-298: the liquidation price.

Live ETH-PERP parameters (`API:/v1/view/exchange`). **V**
- Tier-1 maximum leverage: 25×.
- Factors on initial margin: cancel 7,000 bps, maintenance 5,000, backstop 2,000, high-risk 1,000.
- uPnL factor for withdrawals: 7,000 bps.
- Funding interval: 3,600 s.

### 4.2 Reading margin on-chain (Hawkeye `ViewMargin`)

**Call shape. V**
- Accounts, all read-only: Eternal program, GlobalConfig, the GTI group, the ATB group, `PerpAssetMap`, trader (`IDL:Hawkeye`; `C:ix:src/cpi.rs:3123`).
- Data: the 8-byte discriminator only.

**Return value:** `ViewMarginReturn` (`C:ix:src/hawkeye.rs:46-66`), amounts in quote lots. **V**
- Header: magic, `version = 1`, `position_count`.
- Risk: `risk_state`, `risk_tier`, `is_liquidatable`.
- Collateral: collateral, effective, free, withdrawable.
- Margin: initial, maintenance, cancel, backstop, high-risk.
- PnL and funding: unrealized PnL, discounted unrealized PnL, unsettled funding.

**Decoding rules. V**
- `invoke_and_decode` checks that the return data came from Hawkeye (`cpi.rs`).
- Return data "is overwritten by the next CPI that sets it" (`D:sdk/on-chain-programs:511-513`), so copy it before the next Phoenix or Hawkeye call.

**Other views:** ViewMarginForAsset, ViewLiquidationPrice, ViewBbo, ViewFunding and ViewOrderQuote can also be called by CPI, but have no typed wrapper (`D:sdk/on-chain-programs:487-500`). **V**

**Caveats:**
- Hawkeye has its own upgrade authority (`Ghcyhai…`), so its layout can change independently of Eternal. Check magic and version. **V**
- **CU of `ViewMargin`** grows with the trader's positions: 7,865 with none, 25,483 with three, 519,539 for a live trader with 91. **F**
- **Stale prices:** for a trader with a position, `ViewMargin` fails with 12289 `OracleMarkPriceUnavailable` once the market's oracle prices are more than 50 slots old (about 20 s). See 4.3. **F**
- GTI and ATB are "variable-length account groups" (`IDL:Hawkeye` docs). Today a market order passes only the two header accounts (see the sample tx).
- If Phoenix adds arenas (`InitializeArena`), every account list grows, and Ballast's account pinning must allow for it. **I**

### 4.3 Where prices live, and staleness

**Account:** `PerpAssetMap` `2nHGAa…`, 1,622,064 B: 1,024 assets × 1,584 B plus a header (`C:accounts:src/perp_asset_map/mod.rs`).

**Per-asset `MarkPrice`** (`C:accounts:src/perp_asset_map/price.rs`). **V**
- Spot, perp and book components, each with its own `stale_threshold`.
- Up to 5 oracle feeds (`MAX_ORACLES`) and `min_oracle_responses`.
- A divergence radius and hard-stale multipliers.
- `risk_action_price_validity_rules` and `mark_price_last_validated_slot`.

**Mark price** is the median of the adjusted oracle price, the book price (bid, ask, last) and an external perp price (`D:phoenix/margin-and-risk/mark-price:11-15`). **V**

**Updates:** through `UpdateOraclePricesWithOrdering` ("monotonic timestamp ordering"), signed by the root oracle authority or a delegated user with a permission account (`IDL:Eternal`). **V**

**Staleness. V**
- Eternal checks staleness per risk action:
  - 12289 `OracleMarkPriceUnavailable`: "…unavailable or stale for <risk_action> (last updated at slot …)".
  - 12305 `OracleQuorumUnavailable`.
  - Source: `N:src/generated/programMetadata.ts`.
- `ViewBbo` returns `mark_price_last_updated_slot` and `index_price_last_updated_slot` (`C:ix:src/hawkeye.rs:114-124`), so Ballast can check freshness on-chain.
  - Ballast does not call it. On the fork it cost 297,000 to 311,000 compute units a market, and a reduction of three markets ran out of a transaction's 1.4 million. The program reads the oracles' last prices from the perp asset map and forms the index as the view does: the median of the prices written, from oracles not scored divergent, within the stale threshold, the mean of the middle two rounded down. Where fewer than the quorum are fresh, the view falls back to every price written; the program refuses (ADR 0009, amendment of 2026-12-05; `fork/tests/program_index.rs`). **F**
- Mainnet updates a market's price state about every slot, as its slot stamps in a snapshot show. The oracles' threshold is 50 slots, and `ViewMargin` applies it (4.2). **F**
- Per action, on the fork with a mark price 51 slots old (2026-12-05; `fork/tests/phoenix_trading.rs`, `fork/tests/deployed/outages.rs`). **F**
  - Refused with 12289: `ViewMargin` (its rule is the one for `WithdrawQuoteCollateral`), a withdrawal, and a liquidation ("for Liquidation"). A liquidation 40 slots old still runs. Nearer 50 it depends on the snapshot: on 2026-12-06's the margin view refused at 49 slots and answered at 48, on 2026-12-05's it answered at 50. So while a trader's margin cannot be read, it cannot be liquidated either.
  - Taken: a deposit, an order that reduces risk, a cancellation.
  - An order that adds risk is taken under penalties for a soft-stale oracle: Eternal logs "ORACLE STALENESS: Punishment applied to uPnL" and "Inflation applied to margin". On a trader near its limits it refused one with 20482 `MarginInvalidStateChange`, in an exploration not pinned by a test.

**Unknown:** which external sources feed the oracles, and how often they update. **U**

## 5. Orders, builder codes, fees

**Instructions with typed CPI** (`D:sdk/on-chain-programs:669-676`). **V**
- Placing: `PlaceMarketOrder`, `PlaceLimitOrder`, `PlaceMultiLimitOrder`, `PlaceMarketOrderDelegated`.
- Cancelling: `CancelAll`, `CancelUpTo`, `CancelOrdersById`, `CancelAllPlusConditional`.
- Stop-loss and conditional orders.

**Order packets** (`C:ix:src/order_packet.rs:110-140`; `C:ix:src/market_order.rs:399`). **V**
- `PostOnly`: `slide`, `last_valid_slot`, `order_flags`, `cancel_existing`.
- `Limit`: `self_trade_behavior`, `match_limit`, ….
- `ImmediateOrCancel`: optional price, size in base or quote units, minimum fill, ….
- A market order is an IOC. A fill-or-kill is an IOC with a minimum fill (`D:phoenix/matching-engine/order-types:15-19`).

**Flags. V**
- Reduce-only: `OrderFlags::ReduceOnly = 128` (`C:ix:src/types.rs:12-16`).
- Self-trade behavior: `Abort`, `CancelProvide` (the builders' default) or `DecrementTake` (`D:…/order-types:78`).

**Market order accounts** (`IDL:Eternal`; `cpi.rs:918`): Eternal, log authority, GlobalConfig, `traderWallet` (signer), `traderAccount`, `PerpAssetMap`, GTI, ATB, orderbook, spline collection.

**Live example** (tx `2fkZib…`, slot 477,098,150). **V**
- 10 accounts, no address lookup table.
- Eternal consumed **375,636 CU** (log: "consumed 375636 of 1399850 compute units"); the whole transaction used 376,086.
- Eternal makes self-CPIs to log events, which adds one level to the call stack.

**On the fork. F** Market orders by a trader holding up to 3 positions, each sent with a 1.4M CU limit:

| Market | Order | CU |
|---|---|---|
| ETH | 3,000 lots (3 ETH, about $4.9k) | 135–139k |
| SOL | 50 lots (0.5 SOL) | 138–139k |
| BTC | 10 lots (0.001 BTC) | about 164k |

**Market makers' quotes and a crossed book.**
- Orders match against the book's resting orders and against the market makers' splines. Each market has a `SplineCollection` account at the PDA `["spline", orderbook]` of Eternal (`C:accounts:src/pda.rs:68-70`). It holds one ladder per market maker: a mid price, and on each side regions of size at tick offsets from it. A region quotes while its lifespan plus the slot of the ladder's last update is at least the current slot, and while it is not filled (`C:accounts:src/spline_collection.rs:169`). **V**
- On the snapshot, the main SOL ladder's regions live 24 to 60 slots, so they lapse within half a minute unless the market maker updates the ladder. The fork keeps each ladder as old beside the mark price as it was when it restamps prices, and moves it with the price (`fork/src/phoenix/splines.rs`). **F**
- A fast move leaves the book crossed: market makers move their ladders, and orders resting at the old prices stay. Phoenix uncrosses the book at the start of the next taker's order, all of it, whatever the order's `match_limit`, and the order pays for the work. On the snapshot after a 15% rise, 29 SOL asks and 14 BTC asks were crossed. **F**

  | Market | Order on the crossed book | Same order after the uncross crank |
  |---|---|---|
  | SOL (29 crossed asks) | 490k CU | 138k CU |
  | BTC (14 crossed asks) | 349k CU | 164k CU |
  | ETH (no crossed ask) | 139k CU | 139k CU |

  The same SOL buy with a `match_limit` of 1, 5 or 20 still used 490k CU and left nothing crossed. **F**
- **`UncrossCrank`** is a maintenance instruction that any wallet may send (`C:ix:src/uncross_crank.rs:137`). **V**
  - Accounts: Eternal, the log authority, GlobalConfig and PerpAssetMap (both writable), GTI, ATB, the orderbook and the spline collection.
  - Data: `match_limit`, which defaults to 100 in the SDK (`C:ix:src/uncross_crank.rs:10`).
  - On the fork, one crank matched SOL's 29 crossed asks in 459k CU, about 12k a match, and left the book uncrossed. A second crank found nothing and used 109k (`fork/tests/phoenix_trading.rs` `a_taker_pays_to_uncross_a_crossed_book_unless_the_crank_did`). **F**
  - A crank on a book with nothing crossed still costs about 100k CU: 104,758 on SOL, 103,437 on ETH, 130,706 on BTC. With a limit of 32, it used about 455k on SOL and 319k on BTC on a longer rally (`fork/tests/deployed/autopilot.rs` `a_reduction_out_of_compute_lands_after_one_crank_per_market`). **F**
  - Who sends it on mainnet, and how soon after a move: **U**.
- How a transaction that runs out of compute fails depends on where the meter runs dry. At a limit of 900k, `reduce_trading` on crossed books failed with `ProgramFailedToComplete` and the runtime's line "…failed: exceeded CUs meter at BPF instruction"; at 1.25M, with `ComputationalBudgetExceeded`, its logs cut at "Log truncated" before that line. A program's panic also fails with `ProgramFailedToComplete`. The keeper and the close-all CLI read all three as a want of compute and crank the books (ADR 0012 and ADR 0013, Refinements). **F**
- What an order costs depends on the state of the book, not only on the order itself. The 376k mainnet sample probably uncrossed part of the book or crossed more of it. **I** A Ballast transaction must set its CU limit from the order it sends, not from these numbers. **I** What a crossed book does to `reduce_trading`, which sends three orders in one transaction: threat model T-87. **F**

**Limits:**
- A cross account holds up to 128 positions, with 64 bids and 64 asks per market (`D:phoenix/collateral-and-accounts/accounts:49-53`). **V**
- Limit orders need a "hot" slot in the ActiveTraderBuffer, and error 8197 `ExchangeActiveTraderCapacityReached` exists. **V** How often that capacity binds in practice: **U**.

**Additional fee suffix:**
- Order instructions accept an optional trailing `AdditionalFeeConfig`: u8 tenths of a basis point, 0–25.5 bps, charged on fills on top of the base fee (`IDL:Eternal` docs). **V**
- Who receives that fee: **U**.

**Flight builder codes.** **V**
- `ProxyInstruction` or `ProxyInstructionWithFeeOverride` wraps a supported Eternal order instruction (`IDL:Flight`; `C:ix:src/flight/proxy_instruction.rs:22-54,168-213`).
  - Leading accounts: Flight global state, Eternal, builder authority, builder trader account (writable), builder state, trader wallet.
  - Then the inner Eternal accounts, verbatim: "the inner Phoenix instruction carries the signer metadata".
  - Plus a two-account tail when a position authority signs.
- Flight rejects an additional-fee suffix supplied by the caller (`IDL:Flight` docs).
- Builders register with `RegisterBuilder`, signed by the builder authority, or through the dashboard at flight.phoenix.trade. An admin can toggle a builder with `UpdateBuilderStatus` (`IDL:Flight`; `D:builder-codes:16,56`).
- The builder fee is in bps, added on top of the base fee and paid by the trader (`D:builder-codes:18,33-52`):
  - Market orders and the crossing part of limit orders: paid directly, in the same transaction.
  - Resting fills and conditional orders: paid T+1 as a pending payment that must be claimed.
- "Flight support in Rise is currently in beta" (`D:builder-codes:98`).
- **For a PDA (I, untested):**
  - Ballast → Flight → Eternal, with the PDA signing the inner instruction via `invoke_signed`, should work, because signer privilege carries through nested CPI.
  - Call depth would be Ballast 1, Flight 2, Eternal 3, Eternal log 4, within the limit of 5.
  - There is no typed wrapper for it.

**Fees. V**
- Taker 3.5 bps, maker 0.5 bps; FX markets charge 1/10 of that (`D:phoenix/matching-engine/fees:13-16,29-32`).
- Live ETH: `takerFee 0.00035`, `makerFee 0.00005` (`API:/v1/view/exchange`).
- Per-trader fee multipliers exist in `trader_state`.
- Liquidation fee: 0 bps globally in GlobalConfig, and markets can override it (`RPC@477,098,085`; `C:events:src/market_events/liquidation.rs`).

**What a fill costs, on the fork. F** A trader's position keeps the quote lots its trades moved at the position's entry price (`virtual_quote_lot_position`). Closing part of it moves that share of them, and settles the difference from the fill price, the realized profit or loss, into the collateral together with the taker fee. So what a reduction paid, fee included, is what left the position's quote lots and the collateral together. A reduce-only market buy of 11,135 base lots of SOL, after a 15% rally on the fork's book, paid 8 bps over the mark, fee included, under a limit 49 bps over the index (`fork/tests/deployed/fills.rs`).

## 6. Liquidations

**Tier sequence:** cancel → maintenance (liquidation through market orders) → backstop (positions transferred to a liquidator) → high-risk (ADL) (`D:…/margin-math:269-274`; `D:phoenix/margin-and-risk/liquidations:15-22,50-74`). Spot collateral is converted automatically when projected USDC debt exceeds 50% of the discounted value of eligible spot collateral (`D:…/liquidations:26-46`). **V**

| Tier | Instruction | Signer (`IDL:Eternal` unless noted) | Permissionless? |
|---|---|---|---|
| Cancel | `ForceCancelRiskIncreasing` | "must be the risk authority while the exchange is in maintenance" | **I**: probably any signer outside maintenance; **U** |
| Cancel (admin) | `ForceCancelAll` | "Authority authorized to force cancel orders" | No (**V**) |
| Maintenance | `LiquidateViaMarketOrder(assetMint, liquidationSize, liquidationPrice, fillOrKill)` | `liquidatorWallet`: "Liquidator authority executing the liquidation" | **Yes (F).** A wallet with no Phoenix account liquidated a trader below maintenance margin. A trader above it is refused with 28929 `LiquidationPositionNotLiquidatable` |
| Backstop | `LiquidationTransfer(transferRequests, executeAllTransfers)` | `liquidator` ("Authority of the liquidator who receives transferred positions") plus its trader account, which must still meet initial margin afterwards (error 28939 `LiquidationLiquidatorUnhealthyAfterTransfer`) | **Yes (F).** Any activated trader with margin to spare took over the position of a trader below backstop margin. Between maintenance and backstop margin it is refused (28929). So the docs' "backstop account" that "absorbs the position" can be anyone's |
| ADL | `CloseMatchedPositions` | "Configured ADL authority, or a signer holding a risk-rooted adl-execution permission" | No (**V**) |
| Spot | `LiquidateSpot` | "risk authority or … delegated liquidation permission" (`C:ix:src/spot.rs:1726-1728`) | No (**V**) |

**Who triggers liquidations:** perp liquidation is open to third parties (**F**, table above). The authorities in GlobalConfig (risk, cancel, backstop, ADL) sign the other tiers. Who liquidates on mainnet in practice, and how fast: **U**.

**On the fork. F**
- Phoenix reports a trader's tier in `ViewMarginReturn.risk_tier` (`RiskTier` in `phoenix-rise-math`): 0 safe, 1 at risk, 2 cancellable, 3 liquidatable (below maintenance margin), 4 backstop-liquidatable (below backstop margin), 5 high risk.
- At the snapshot's ETH parameters, a 10× short reached tier 3 within an 8% rise of ETH, tier 4 at about +9.5%, and its equity went below zero at about +10%.
- `LiquidateViaMarketOrder` of 6,092 lots (about $10k): 136,908 CU. It reduced the position and lowered the tier.
- `LiquidationTransfer`: 33,443 CU. The position moved at the mark price, and the liquidator was also credited a few basis points of the notional as collateral (4 and 9 bps in two runs).
- Transferring all of an underwater trader's position (equity below zero) was refused with 28932 `LiquidationLiquidateeHealthDecreased`, logged as "Underwater -> Underwater". Whether a partial transfer is allowed there, or only ADL: **U**.

**Reproducing liquidations on a local fork:**
- **Mainnet binaries in LiteSVM are supported.** **V**
  - `phoenix-rise-litesvm-test` downloads the deployed programs when `PHOENIX_MAINNET_BPF_PROGRAMS=1`, using mainnet-beta RPC by default.
  - It bootstraps a fresh exchange with fixture authorities: `Rebirth`, an oracle permission, then `updateOraclePrices`.
  - Sources: `C:litesvm-test:src/programs.rs:6,38,46,54`; `test-fixtures/default-localnet.json`; `D:sdk/litesvm-testing:9,23-28,66-73`.
  - The fixtures contain no liquidation scenario.
- **Cloning mainnet state works, and is what `fork/` does.** **F**
  - The restart interlock (**V**): GlobalConfig `acknowledged_restart_slot` = 246,464,040, which equals the mainnet `LastRestartSlot` sysvar (`RPC@477,098,085`). The exchange counts as inactive when the two differ (`C:accounts:src/global_config.rs:18-41`). The snapshot carries mainnet's sysvar, so the interlock holds on the fork without `AcknowledgeRestart`.
  - Prices move by writing `PerpAssetMap` (4.3), as Phoenix's oracle authority would.
  - Perp liquidations need no Phoenix authority. Only ADL or spot liquidation would need the fork to patch GlobalConfig's authorities (byte offsets 40–296).
- **Conclusion:** the crash test liquidates the plain Phoenix account as a third party would on mainnet. **F**

## 7. Upgrades

**All 8 programs are upgradeable** (owned by BPF Loader Upgradeable). Every one except Punchcard has an upgrade authority (`RPC@477,097,038`). **V**

**Eternal's upgrade authority. V**
- It is `GPgADQ…`, vault 0 of Squads v4 multisig `Eq2cke33VYoMpunvbMdeCi44PLX7RLzttgFibvvUjvpc` (`RPC@477,099,412`; we re-derived the vault PDA).
  - Threshold 3 of 9 members, 7 of whom can vote.
  - Time lock 0 s.
  - No config authority.
- The latest upgrade went through Squads `VaultTransactionExecute`, with a Lighthouse clock assertion (tx `hBhELSupZVkAa9xS1kJ8hwk7RLwEGJr1N3Eyq8AZVA9PoYaGhDUntW1mksJrwvJdzK74VfqJKR4667KKhgSgdc1`).
- The same key is the GlobalConfig root authority, and it also upgrades Ember, Flight, Flicker and Flame.
- Hawkeye and Eternal beta use `Ghcyhai…`, an off-curve PDA whose owning program we did not identify.

**Upgrade history.** 229 transactions touched the programdata account `B5ayDaz9HegiNZqYeBtcFqfZBVSGwjB2CJgHshoSfMQg`, and we fetched them all. **V**
- Deployed 2025-09-23 (tx `4a7kg9hWYSq6Hi34HXPWFXDJBV38o8eRBkAoQgbRKRTMfCj5MSrCo6F3xxK2xuTqS2hBG5EUfCuF5GJYzurN2F37`).
- 88 upgrades between 2025-09-26 and 2026-12-02:
  - 53 signed directly by key `8fGW86sH2sSbH3bqsFnyCa2paBY3Fu5HxLcdJGi89KL7`.
  - The upgrade authority moved to the Squads vault on 2026-03-04 (tx `3uhN85ZJcBmd8kBcf639Eakc4ZVepn2No55PoW66MYZuQ4yRdPeMNDwDbyfLhmRe5wzUPP4W8FbHC5TrNPvd3ce7`).
  - 35 went through Squads after that.
- Upgrades per month:

  | Month | Upgrades |
  |---|---|
  | 2025-09 | 2 |
  | 2025-10 | 24 |
  | 2025-11 | 7 |
  | 2025-12 | 5 |
  | 2026-01 | 5 |
  | 2026-02 | 10 |
  | 2026-03 | 4 |
  | 2026-04 | 4 |
  | 2026-05 | 7 |
  | 2026-06 | 3 |
  | 2026-07 | 4 |
  | 2026-08 | 2 |
  | 2026-09 | 3 |
  | 2026-10 | 4 |
  | 2026-11 | 3 |
  | 2026-12 (to date) | 1 |

- Median gap since March 2026: 7.1 days.
- The other transactions on the programdata are ExtendProgram calls, Program Metadata (IDL) writes, and third-party programs that read it.

**SDK release pace. V**
- 0.15.0 was published 2026-12-02, the same day as the last upgrade. The npm package was also updated that day.
- The docs still show version 0.3.

**Implication. I**
- Expect an Eternal upgrade about once a week, with no on-chain delay.
- The on-chain IDL can lag the program.

## 8. What blocks a PDA-owned trader account or CPI use

1. **Activation (B1).** Each Ballast account needs an activation co-signed by Phoenix's API or by our own Flight builder onboarding key. **V**
   - The docs say a PDA authority is accepted. **V**
   - It is untested by us: the first mainnet onboarding with a PDA authority is the test.
   - Only one cross account per authority can be activated (`pda_index = 0`), so a second Phoenix account means a second Ballast PDA. **I**
2. **Phoenix-side control (B2).** The risk authority can freeze, set reduce-only or revoke withdrawals, and deposits can be paused. Ballast's protection instructions must treat every Phoenix CPI failure as "do nothing". **V**
3. **Withdrawals (B3).** A withdrawal is same-transaction only when there is budget and the queue is empty. A queued request is paid by a permissionless crank into the PDA's Phoenix USDC token account and still needs an Ember unwrap. **V** A queued request succeeds without paying, a new one replaces it, and only the queued path was charged a fee (the 0.50 USDC enqueueing fee). **F**
4. **No typed CPI (B7)** for `DelegateTrader`, Flight `ProxyInstruction`, `CloseTraderAccount`, `ConsumeWithdrawQueue` and permission accounts. Build them from the on-chain IDL; discriminators are in the SDK catalog. **V** The fork builds `ConsumeWithdrawQueue`, `LiquidateViaMarketOrder` and `LiquidationTransfer` this way, and its unit tests pin their discriminators to the IDL's (`fork/src/phoenix/instructions.rs`). **F**
5. **Upgrade pace and Hawkeye coupling (B5).** Eternal changes about weekly. Hawkeye has a separate upgrade authority, and `ViewMarginReturn` is versioned. Tests must run daily against fresh mainnet binaries. **V**
6. **Compute (B6).** One mainnet market order used about 376k CU (**V**). On the fork, orders took 135–165k, a deposit with the Ember wrap about 22k, and `ViewMargin` 8–25k for up to three positions (**F**). With Kamino's refresh and borrow (about 117k), a full Ballast instruction fits the 1.4M CU limit; account count and transaction size are the tighter limits (**I**). The exception is a crossed book, where each order also pays to uncross it: a reduction of three markets used 1.29M after a 15% rally, and ran out of compute after a longer one, unless the uncross crank ran first (§5; threat model T-87). **F**
7. **Account-list drift.** The GTI/ATB arena lists can grow, so Ballast's pinned account checks must accept the exchange's current arena set. **I**
8. **Rent payer.** `RegisterTrader` needs a data-less signer as payer, not Ballast's data account. **I**
9. **Liquidations (B4).** Resolved: any wallet can liquidate a trader below maintenance margin, and any trader with margin to spare can take over a position below backstop margin. The fork reproduces both without Phoenix's authorities. **F**
10. **Geo (B8).** Phoenix is not available in the U.S. or sanctioned jurisdictions. Enforcement for PDA onboarding: **U**.

## Unknowns

- Whether `send-register-ixs` applies allowlist, IP, geo or rate-limit checks to PDA authorities, and whether Phoenix will co-sign for many Ballast PDAs.
- Whether a PDA-authority trader can actually deposit, trade and withdraw on mainnet. The docs say yes; we have not tested it.
- Whether `ForceCancelRiskIncreasing` is open to third parties outside maintenance. Perp liquidations are (6).
- Who liquidates on mainnet in practice, and how fast after a trader drops below maintenance margin.
- Who sends `UncrossCrank` on mainnet, and how long a book stays crossed after a fast move (5).
- Which instruction raises `WithdrawWouldQueue`; whether `WithdrawFundsWithFee` is what charges the immediate withdrawal fee; whether a replaced request keeps its place in the queue; and how long the queue takes to pay out under stress, including who runs the crank.
- The upstream oracle sources and update cadence for `PerpAssetMap`. The per-market stale thresholds are on-chain but we did not decode them.
- Which permission bits grant trading to secondary delegates.
- Who receives the `AdditionalFeeConfig` fee.
- Whether phoenix.trade or Solflare support a user acting as `position_authority` on a PDA-owned account.
- Who owns `GhcyhaiSvr6Sd9FDp5Bpe4LT4ny4WqZfwZEvnFxAgMgE`, the Hawkeye upgrade authority.
- Whether the Ballast → Flight → Eternal CPI chain works in practice (it should fit within the depth limit).
- Program source and verifiable-build status for Eternal and Hawkeye.

## Appendix: on-chain evidence used

| Item | Value |
|---|---|
| Programdata accounts | Eternal `B5ayDaz9HegiNZqYeBtcFqfZBVSGwjB2CJgHshoSfMQg`; Hawkeye `Gv1WgG864CQqF5vedJVbpnhpRpRbTW1A7SyARzSw9B4Y`; Ember `FMQDVS8VXVWiDDpLce8XBC7UyUqye4x6nFABARvoKkjS`; Flight `Do1Vzg6jQ8fGBA32n9NZ4XEjPz4F9H5TLyZUJZyhPk9Y` |
| Latest Eternal upgrade | slot 476,706,611, tx `hBhELSup…dc1` (via Squads) |
| Authority moved to Squads | slot 404,236,396, tx `3uhN85ZJ…ce7`, log "New authority Some(GPgADQ…)" |
| Sample market order (CU, accounts, trader rent) | slot 477,098,150, tx `2fkZibhP…eGP` |
| GlobalConfig and WithdrawQueue reads | slot 477,098,085 |
| Eternal IDL | `H6r3zQwpMdsuSgoCFm39WjP6F9sMNyxwe3F3F9PhbqkQ`, read at slot 477,100,400 |
| Fork snapshot for the **F** facts | slot 477,144,285 (`make fork-snapshot`; the manifest records every file's hash) |
| RPC methods used | `getMultipleAccounts`, `getAccountInfo`, `getSignaturesForAddress`, `getTransaction` (read-only) |
