# Kamino Lend and Jupiter Perps (JLP): integration facts for Ballast

Research note, 2026-12-03. It answers eleven questions on integrating Ballast with Kamino Lend and Jupiter's JLP, from calls by CPI and health reads to tests on a fork; §0.1 answers each in brief. The research was read-only: no transactions were sent, and no downloaded code was built or run.

**Legend**
- **Verified**: read in source at a pinned commit, in official docs, or in a mainnet account at the stated slot.
- **Inferred**: follows from verified facts, but not exercised at runtime.
- **Unknown**: not established. All unknowns are collected in §0.3.

**Citation prefixes.** Append the path and `#Lx-Ly` to the prefix.

| Prefix | Expands to | Notes |
|---|---|---|
| `KL:` | `https://github.com/Kamino-Finance/klend/blob/686913ee421e0c5f3dc44c4c8344461ee0e4fb89/programs/klend/src/` | tag `release/v1.28.0`, the deployed build |
| `KI:` | `https://github.com/Kamino-Finance/klend/blob/686913ee421e0c5f3dc44c4c8344461ee0e4fb89/libs/klend-interface/` | klend-interface 0.11.0 |
| `KR:` | `https://github.com/Kamino-Finance/klend/blob/686913ee421e0c5f3dc44c4c8344461ee0e4fb89/` | repo root |
| `SC:` | `https://github.com/Kamino-Finance/scope/blob/a09283d8dd94a96947e4eaef2903b3fad4c3bc26/` | HEAD 2026-11-05; deployed commit not checked |
| `KF:` | `https://github.com/Kamino-Finance/kfarms/blob/bfa186034ba8ecd36e7faf27cae6b38ee24d0bc4/` | HEAD 2026-08-27; deployed commit not checked |
| `JF:` | `https://github.com/julianfssen/jupiter-perps-anchor-idl-parsing/blob/630cfd72cad499f45453a53383d7ac6d3e09e022/` | the examples repo that Jupiter's Perps docs link to |
| `GLAM:` | files in npm `@glamsystems/glam-sdk@1.4.0` | |
| `acct:` | mainnet account read with `getAccountInfo` on `https://api.mainnet-beta.solana.com` | slot given per section |

Docs are cited as URL + line of the `.md` source:
- Kamino: `https://docs.kamino.com/build/developers/<page>.md`
- Jupiter: `https://developers.jup.ag/docs/perps/<page>.md`

---

## 0. Summary and blockers

### 0.1 Key answers

| # | Answer | Status |
|---|---|---|
| 1 | Kamino Lend is `KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD`. It is deployed from klend `release/v1.28.0` (`686913e`), verified by OtterSec. HEAD 1.28.1 is **not** deployed. Use `klend-interface` 0.11.0 as a git dependency pinned to `686913e` (crates.io stops at 0.6.0). The crate has no anchor-lang, but its builders return `solana_instruction` 2.x types. | Verified. Pinocchio fit Inferred |
| 2 | Sequence: `init_user_metadata` → `init_obligation{tag:0,id:0}` (seed1 = seed2 = `11111111111111111111111111111111`) → `init_obligation_farms_for_reserve` for JLP (mode 0) and USDC (mode 1). The Ballast PDA is the owner and signs via `invoke_signed`. Rent is ≈ 0.0342 SOL. GLAM ships the same CPI flow in production. | Verified. Flow Inferred |
| 3 | Use the **v2** instructions. v1 rejects CPI from non-whitelisted programs. v2 does no instruction introspection; it only requires that reserves and the obligation were refreshed in the current slot with the needed price flags. Refresh handlers have no signer or CPI checks, so Ballast can refresh by CPI. | Code Verified. Runtime Inferred |
| 4 | Flash borrow and repay are rejected under **any** CPI. They are top-level only, in the same transaction, with exactly one matching repay. | Verified |
| 5 | The JLP reserve has a collateral farm; the USDC reserve has collateral and debt farms. Every v2 op on them must pass the farm accounts, or it fails with `FarmAccountsMissing`. | Verified |
| 6 | Health comes from the Obligation `*_sf` fields (U68F60, divide by 2^60). Liquidatable iff `borrow_factor_adjusted_debt_value ≥ unhealthy_borrow_value`. Trust the values only if `last_update.slot == now`, `stale == 0` and `price_status == 63`. | Verified |
| 7 | JLP market `DxXdAy…`: 7 reserves, no elevation groups. JLP LTV 84 / LT 85. USDC borrow limit 45M, ≈ 91% utilized, 1.58M available. JLP price = Scope entry 416 (MostRecentOf over 4 JLP sources), TWAP = entry 501. | Verified (slot ≈ 477095862) |
| 8 | `liquidate_obligation_and_redeem_reserve_collateral_v2`: any signer, no CPI check, 25 accounts plus the deposit reserves. A fork script can call it after refreshes in the same transaction. | Code Verified. Fork run Inferred |
| 9 | On a fork, overwrite the `DatedPrice` entries in the Scope `OraclePrices` accounts at byte `40 + 56·i`: JLP 416/501 and USDC 13/456. klend checks only the key, discriminator, age, TWAP divergence and heuristic bounds. | Code Verified. Recipe Inferred |
| 10 | Perps `PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu` is closed source; layouts come from the on-chain IDL. Delta per JLP = `[max(0, owned + debt − locked) + globalShortSizes / globalShortAveragePrices] / JLP supply`. This reproduces on-chain AUM within −0.07%. Snapshot: 0.023828 SOL, 0.000167 ETH and 0.0000062 BTC per JLP, ≈ 62% of the JLP price. | Layout Verified. Formula Inferred |
| 11 | `addLiquidity2` / `removeLiquidity2` take 14 named accounts plus 18 remaining. Jupiter's aggregator has route variants for them, so some CPI path exists. Whether an arbitrary program may CPI them is **Unknown**. | Accounts Verified. CPI Unknown |

### 0.2 Blockers and risks

- **B1. v2 via CPI, with refreshes via CPI, is not runtime-proven.**
  - The code path has no CPI guard (§3), and GLAM, a non-whitelisted program, documents its v2-by-CPI Kamino integration as production.
  - Nobody has executed the all-CPI variant here.
  - Fallback: top-level refresh instructions before the Ballast instruction (the GLAM pattern).
  - First task: a fork or LiteSVM test of the §3 sequence.
  - **Settled since:** the program's SBF build deposits, withdraws, borrows and repays on the fork with every call by CPI, the refreshes included (`fork/tests/deployed/lifecycle.rs`, `collateral_and_debt_move_through_kamino`).
- **B2. Flash loans cannot be called via CPI** (§4).
  - Flash-loan leverage loops and fast unwinds must be client-built transactions with top-level klend flash instructions around the Ballast instruction.
  - The flash-repay source needs a signer (user wallet), or an SPL delegate approval from a PDA-owned account.
- **B3. Borrow, and withdraw while indebted, need all six price flags.**
  - The flags fail if:
    - the JLP TWAP diverges > 10% from spot;
    - JLP is outside [2, 6] USD, or USDC outside [0.98, 1.01];
    - a Scope entry is older than its max age (JLP 250/300 s, USDC 180/240 s).
  - Deposit and repay still work in all of these cases. Liquidation still works when only the TWAP or heuristic checks fail, because it needs LOADED | AGE | USAGE. Withdraw needs only NONE once debt is zero.
  - So the crash-unwind path must be: get USDC (top-level flash loan or a buffer) → repay → withdraw.
- **B4. Repay fails if the transaction contains any top-level `jupr81YtYssSyPt8jbnGuiWon5f6x9TcDEFxYe3Bdzi` instruction** (Jupiter Lend vaults, as named by GLAM). Never bundle Jupiter Lend vault ops with a Kamino repay. Jupiter Perps is not affected.
- **B5. USDC liquidity is thin.** The USDC reserve is ≈ 91% utilized, with 1.58M USDC available at the snapshot. This caps borrow size and pushes the borrow rate up.
- **B6. Jupiter Perps is closed source.**
  - Layouts come from its on-chain IDL; the delta formula comes from Jupiter's example repo, checked against on-chain AUM.
  - Either can change with a program upgrade.
  - Mitigation: recompute AUM every run and alarm if it drifts from `pool.aumUsd` by more than ~0.1% (Inferred mitigation).
- **B7. klend upgrades without notice.**
  - 1.28.1 (HEAD, 2026-12-02) changes account optionality and refresh behaviour, and is pending deployment.
  - Pin the builders to `686913e` and run a daily mainnet-fork CPI smoke test.
- **B8. Transaction size and compute.**
  - deposit v2 (17 accounts) + borrow v2 (15 + remaining) + refreshes + farm accounts + Perps accounts will need Address Lookup Tables.
  - Compute units were not measured here. The program's instructions, with their Kamino calls, are measured on the fork in [`docs/reference/compute.md`](../reference/compute.md).

### 0.3 Unknowns

1. Runtime behaviour of v2 deposit/borrow/repay/withdraw via CPI, with refreshes also done via CPI (B1). Settled on the fork since.
2. Whether the devnet program runs the same build. The README lists the same program ID for devnet; devnet was not queried.
3. Jupiter Perps:
   - whether `addLiquidity2`/`removeLiquidity2` accept CPI from arbitrary programs;
   - which oracle (`dovesOracle` or `dovesAgOracle`) the named account `custodyDovesPriceAccount` expects;
   - the exact meaning of custody `oracle.maxPriceAgeSec = 5`;
   - who may sign `refreshAssetsUnderManagement` (it has a `keeper` signer).
4. Whether Jupiter publishes an official per-asset JLP exposure methodology (none found). The formula in §10 is reverse-engineered.
5. Whether vendoring copied code is covered by `klend-interface`'s license grant ("unmodified form, as a dependency"). Whether the crate builds for SBF next to Pinocchio no longer matters: the program encodes its own Kamino calls and uses the crate in tests only (ADR 0004).
6. The deployed commits of Scope (`HFn8GnPADiny6XqUoWE8uRPPxb29ikn4yTuPa9MF2fWJ`) and Farms (`FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr`). Their sources were read at HEAD.
7. When klend 1.28.1 will be deployed.
8. The USDC Scope `OracleMappings` account (`4zh6bmb77qX2CL7t5AJYCqa6YqFafbz3QJNeFvZjLowg`) was not decoded. The USDC entry semantics below come from the Scope repo config only.
9. Farm reward configuration (not decoded; it does not affect correctness).
10. Compute-unit cost of the CPI sequences.

---

## 1. Program ID, source, deployed commit, klend-interface

**Program (Verified)**
- **Program ID:** `KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD`. Mainnet and devnet per `KR:README.md#L9-L11`; `declare_id` at `KL:lib.rs#L30`. The staging build uses `SLendK7ySfcEzyaFqy93gDnD3RtrpXJcnRwb6zFHJSh` (`KL:lib.rs#L27`).
- **Upgradeable** (acct: programdata header, slot 477094177):
  - programdata `9uSbGW1y9H5Av6H5TKxQ1wnFApSq2t3oEpfF2YfjDQGA`;
  - upgrade authority `GzFgdRJXmawPhGeBsyRCDLx4jAKPsvbUqoqitzppkzkW`;
  - last deployed at slot 472935074 (2026-11-23 12:01:29 UTC).
- **Source:** `https://github.com/Kamino-Finance/klend` (Anchor 0.29).
- **Deployed build:** tag `release/v1.28.0`, commit `686913ee421e0c5f3dc44c4c8344461ee0e4fb89` ("Prepare release 1.28.0 (#94)", 2026-11-06). OtterSec reports it verified, with executable hash `445dd77620f446bbcedc412b7bfe447d85d7408bb625a5e65255f6b87fcac7fa` and commit `686913e`, checked 2026-11-23T12:10:51 (`https://verify.osec.io/status/KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD`).
- **HEAD is not deployed.** HEAD is `c3258aaab68c1820fb0e34cab33d0d5e09ebf118` (tag `release/v1.28.1`, 2026-12-02). Changes in `https://github.com/Kamino-Finance/klend/compare/686913ee421e0c5f3dc44c4c8344461ee0e4fb89...c3258aaab68c1820fb0e34cab33d0d5e09ebf118`:
  - refresh always re-reads prices;
  - the liquidation `withdraw_reserve_liquidity_fee_receiver` becomes `Option`;
  - heuristic exponent validation (`MAX_TEN_POW_EXPONENT = 36`);
  - `MAX_DELEVERAGING_BPS_PER_DAY` and `MAX_DEBT_TERM_SECONDS`;
  - a farms status check.
- **Stale on-chain IDL.** The Anchor IDL account `8qLKwp1fk8WyqmzarkuMeZEX3AzL4VDSmA2UZTKT2aCJ` holds `kamino_lending` **v1.27.0**. Do not generate code from it. The instructions used in this note have the same account order in 1.28.0.
- **License:** BUSL-1.1, Additional Use Grant "None", Change Date 2027-11-17, then GPL-2.0+ (`KR:LICENSE#L10-L19`).

**klend-interface (Verified)**
- **Versions.**
  - 0.11.0 at `686913e`, 0.12.0 at HEAD.
  - crates.io has only 0.1.0 (2026-04-15) and 0.6.0 (2026-06-03) (`https://crates.io/api/v1/crates/klend-interface/versions`); docs.rs shows 0.6.0 (`https://docs.rs/klend-interface`).
  - The README tells users to depend on git (`KI:README.md#L13`). Pin it as:
    ```toml
    klend-interface = { git = "https://github.com/Kamino-Finance/klend", rev = "686913ee421e0c5f3dc44c4c8344461ee0e4fb89" }
    ```
- **Dependencies** (`KI:Cargo.toml#L17-L26`):
  - solana-pubkey 2.1 (features borsh, curve25519, bytemuck);
  - solana-instruction 2.1;
  - bitflags 2.9.4, borsh 0.10.3, bytemuck 1, fixed 1;
  - sha2 0.10 (no default features), spl-discriminator 0.5;
  - optional solana-account 2.1.
  - **No anchor-lang.** Dev-dependency: litesvm 0.7.
- **Contents:**
  - low-level `instructions`, one builder per klend instruction, each returning `solana_instruction::Instruction`;
  - high-level `helpers` that prepend `refresh_reserve`/`refresh_obligation` (`ReserveInfo`, `ObligationContext`) (`KI:README.md#L25-L37`);
  - Pod state layouts (`KI:src/state/obligation.rs#L18-L37`);
  - `static` discriminators computed at compile time from `sha256("global:<name>")` (`KI:src/discriminators.rs#L14-L21`);
  - PDA helpers (`KI:src/pda.rs#L36-L151`).
- **Docs position.** Kamino's docs call the Rust crate a "Lightweight instruction builder for Rust clients, bots, and on-chain CPI" and list "Direct CPI from Solana programs" as a use case (`docs.kamino.com/build/developers/api-vs-sdk.md` L17, L30).
- **Official CPI example** (`KI:docs/cpi_deposit_and_borrow.rs`, not compiled). An Anchor program with a PDA that owns the obligation and signs with `invoke_signed`. It omits farm accounts and refreshes; per §3 and §5 it would fail as written on the JLP market (Inferred).
- **License:** BUSL-1.1 with this grant (Change Date 2029-04-15, then GPL-3.0+; `KI:LICENSE#L15-L22`):
  > "You may use the Licensed Work, in unmodified form, as a dependency in your own applications. You may not use the Licensed Work, in whole or in part, to deploy or operate a separate lending protocol."

**Pinocchio fit (Inferred, not compiled)**
- **Usable directly:** the layouts (bytemuck Pod), the discriminator constants and the PDA seeds.
- **Instruction builders** return owned `solana_instruction::Instruction`. A Pinocchio program would convert them to Pinocchio's `Instruction`/`AccountMeta`, or hand-encode them. Instruction data is the 8-byte discriminator plus Borsh args. Every v2 operation takes a single little-endian `u64` (Appendix B).
- **Not checked:** whether the 2.x solana crates, borsh 0.10 and fixed compile cleanly to SBF next to Pinocchio, and their size cost.

## 2. Creating an obligation owned by a Ballast PDA

**Sequence (each step's code Verified; the flow as a whole Inferred).** The Ballast PDA is the `owner` and signs every step with `invoke_signed`.

| Step | Instruction (args) | Seeds and checks | Source |
|---|---|---|---|
| 1 | `init_user_metadata(user_lookup_table: Pubkey)`; pass `Pubkey::default()` | PDA `["user_meta", owner]`; space 1024 + 8 | `KL:handlers/handler_init_user_metadata.rs#L8-L51`, `KL:utils/seeds.rs#L7` |
| 2 | `init_obligation(InitObligationArgs { tag: 0, id: 0 })` | PDA `[[tag], [id], owner, lending_market, seed1, seed2]`; space 3336 + 8. Tag 0 requires seed1 = seed2 = `Pubkey::default()`; pass the System Program account, whose key is `11111111111111111111111111111111`. Requires the owner's user-metadata PDA. | `KL:handlers/handler_init_obligation.rs#L39-L113`, `KL:state/obligation.rs#L759-L762`, `KI:docs/cpi_deposit_and_borrow.rs#L72-L77` |
| 3a | `init_obligation_farms_for_reserve(mode = 0)` on the JLP reserve | Farm user state PDA `["user", farm_state, obligation]` under the Farms program. `reserve_farm_state` must equal `reserve.get_farm(mode)`. Obsolete reserves are rejected. | `KL:handlers/handler_init_obligation_farms_for_reserve.rs#L11-L77`, `KI:src/pda.rs#L145-L151` |
| 3b | `init_obligation_farms_for_reserve(mode = 1)` on the USDC reserve | same | same |

**Signers and payers**
- `init_obligation`: `obligation_owner` must be a `Signer` (`KL:handlers/handler_init_obligation.rs#L42`). `fee_payer` is a separate mutable `Signer` that funds `create_account` (L45).
- `init_obligation_farms_for_reserve`: `owner` is only an `AccountInfo`, and `payer` is the signer (`KL:handlers/handler_init_obligation_farms_for_reserve.rs#L36-L77`). Anyone can pay. Verified.
- A Ballast-owned data PDA cannot be the System Program `from` account. The payer should be the user wallet, or a lamport-only, system-owned PDA that Ballast signs for (Inferred).

**Other tags.** Tags 1 and 3 take two mints; tag 2 takes one mint with seed1 == seed2 (`KL:handlers/handler_init_obligation.rs#L72-L113`). GLAM defaults to `{tag: 0, id: 0}` (`GLAM:index.cjs.js`, `getObligationPda`).

**JLP-market lending market authority.** `B9spsrMK6pJicYtukaZzDyzsUQLgc3jbx5gHVwdDxb6y` = PDA `["lma", market]`, bump 255 (derived; seed at `KL:utils/seeds.rs#L1`).

**Rent (Verified, RPC `getMinimumBalanceForRentExemption`, 2026-12-03)**

| Account | Size | Lamports |
|---|---|---|
| Obligation | 3344 B | 17,637,760 |
| User metadata | 1032 B | 5,892,800 |
| Farm user state (each, ×2) | 920 B | 5,323,840 |
| **Total** | | **34,178,240 ≈ 0.0342 SOL** |

**Token-account constraints that shape the Ballast design (Verified)**
- The deposit source must have `token::authority = owner` (`KL:handlers/handler_deposit_reserve_liquidity_and_obligation_collateral.rs#L214-L216`).
- The borrow destination must have `token::authority = owner` (`KL:handlers/handler_borrow_obligation_liquidity.rs#L212-L216`).
- The withdraw destination must have `token::authority = owner` (`KL:handlers/handler_withdraw_obligation_collateral_and_redeem_reserve_collateral.rs#L203-L205`).
- So the JLP and USDC accounts used with the obligation must be owned by the Ballast PDA.
- Repay has no `has_one = owner`. Any signer that controls the source account can repay the obligation's debt (`KL:handlers/handler_repay_obligation_liquidity.rs#L115-L158`).

**GLAM as a reference (Verified from the npm package and docs; transactions not inspected)**
- **Program.** GLAM's Kamino extension `G1NTkDEUR3pkEqGCKZtmtmVzCUEdYa86pezHkwYbLyde` (`GLAM:target/idl/ext_kamino.json`, v1.0.1) exposes:
  - `lending_init_user_metadata`, `lending_init_obligation`, `lending_init_obligation_farms_for_reserve`;
  - `lending_deposit_reserve_liquidity_and_obligation_collateral_v2`, `lending_borrow_obligation_liquidity_v2`, `lending_repay_obligation_liquidity_v2`;
  - `lending_withdraw_obligation_collateral_and_redeem_reserve_collateral_v2`, `lending_liquidate_…_v2`, `lending_request_elevation_group`.
- **Accounts.** Each instruction takes `cpi_program` = KLend and `glam_vault` = PDA `["vault", glam_state]` under `GLAMpaME8wdTEzxtiYEAa5yD8fZbxZiz2hNtV58RZiEz`.
- **SDK PDA helpers** (`GLAM:index.cjs.js`): obligation `[tag], [id], owner, market, default, default`; user metadata `["user_meta", owner]`; farm user state `["user", farm, obligation]`; market authority `["lma", market]`.
- **Refreshes.** The SDK emits klend refreshes as separate **top-level** instructions (`refreshReservesAndObligationIxs`, `GLAM:src/client/kamino/lending.d.ts#L19`).
- **Status.** GLAM is not in klend's CPI whitelist (`KL:utils/consts.rs#L227-L262`), is executable on mainnet (acct), and its docs list the Kamino integration as "Production" (`https://idl.glam.systems/instructions/kamino-integration/`). Since v1 would reject it, this is production evidence that v2 is CPI-callable by non-whitelisted programs (Inferred).

## 3. Refresh requirements, enforcement, and CPI

**v1 is CPI-gated (Verified)**
- The v1 handlers call `check_refresh_ixs!` (`KL:utils/macros.rs#L57-L94`). They are borrow, deposit*, withdraw*, repay, liquidate and socialize_loss. `check_refresh_ixs!` calls `check_refresh` (`KL:utils/refresh_ix_utils.rs#L49-L196`).
- `check_refresh` first rejects CPI, then requires specific refresh instructions at fixed top-level positions (L68–126; program ID check at L98, discriminators L101–111, account keys L114–122).
- The v1 entrypoints are `#[deprecated]` (for example `KL:lib.rs#L189`, `#L209`, `#L229`, `#L249`).

```rust
// KL:utils/refresh_ix_utils.rs#L62-L66
#[cfg(not(feature = "staging"))]
if ix_loader.is_forbidden_cpi_call()? {
    xmsg!("Instruction was called via CPI!");
    return err!(LendingError::CpiDisabled);
}
```

```rust
// KL:lending_market/ix_utils.rs#L53-L92 (blank lines removed)
fn is_forbidden_cpi_call(&self) -> Result<bool> {
    let current_index = self.load_current_index()? as usize;
    let current_ixn = self.load_instruction_at(current_index)?;
    if crate::ID != current_ixn.program_id {
        let whitelisted_account = CPI_WHITELISTED_ACCOUNTS
            .iter()
            .find(|account| account.program_id == current_ixn.program_id);
        match whitelisted_account {
            Some(whitelisted_account) => {
                if get_stack_height()
                    > (TRANSACTION_LEVEL_STACK_HEIGHT + whitelisted_account.whitelist_level)
                { Ok(true) } else { Ok(false) }
            }
            None => Ok(true),
        }
    } else if get_stack_height() > TRANSACTION_LEVEL_STACK_HEIGHT { Ok(true) } else { Ok(false) }
}
```

`CPI_WHITELISTED_ACCOUNTS` (`KL:utils/consts.rs#L227`) has 16 entries: FLEX_LEND, Squads v3/v4 prod/dev, Meteora dynamic pool, Carrot, Sandglass, Bestlend, KVault staging/mainnet, Divvy, Exponent integration/core, Agro, Agro staging. Ballast is not listed.

**v2 has no CPI or introspection check (Verified).** It runs the same business logic, then CPIs into Farms:

```rust
// KL:handlers/handler_borrow_obligation_liquidity.rs#L41-L59
pub fn process_v2<'info>(
    ctx: Context<'_, '_, '_, 'info, BorrowObligationLiquidityV2<'info>>,
    liquidity_amount: u64,
) -> Result<()> {
    borrow_obligation_liquidity_process_impl(
        &ctx.accounts.borrow_accounts,
        ctx.remaining_accounts,
        BorrowSize::exact_or_all_available(liquidity_amount),
    )?;
    refresh_farms!(
        ctx.accounts.borrow_accounts,
        [(ctx.accounts.borrow_accounts.borrow_reserve, ctx.accounts.farms_accounts, Debt,)],
    );
    Ok(())
}
```

Three refresh handlers have no `Signer` and no CPI or instruction-sysvar check:
- `refresh_reserve` (`KL:handlers/handler_refresh_reserve.rs#L11-L100`). No remaining accounts are allowed (`KL:utils/constraints.rs#L16-L26`).
- `refresh_obligation` (`KL:handlers/handler_refresh_obligation.rs#L9-L41`).
- `refresh_reserves_batch(skip_price_updates)` (`KL:handlers/handler_refresh_reserves_batch.rs#L26-L65`). All accounts are remaining accounts, six per reserve: reserve, market, pyth, switchboard price, switchboard twap, scope. Passing the klend program ID means "None" (L11–24).

The other CPI-related guards in v2 paths:
- repay's restricted-program constraint (below);
- flash loans (§4);
- `ownership_transfer_cpi_check` (`KL:lending_market/lending_checks.rs#L978-L986`), which Ballast does not need.

**What v2 enforces instead: freshness (Verified)**

```rust
// KL:state/last_update.rs#L120-L126   (STALE_AFTER_SLOTS_ELAPSED = 1, L10)
pub fn is_stale(&self, slot: Slot, min_price_status: PriceStatusFlags) -> Result<bool> {
    let is_price_status_ok = self.get_price_status().contains(min_price_status);
    Ok(self.stale != (false as u8)
        || self.slots_elapsed(slot)? >= STALE_AFTER_SLOTS_ELAPSED
        || !is_price_status_ok)
}
```

Price flags (`KL:state/last_update.rs#L25-L49`):

| Flag | Value |
|---|---|
| PRICE_LOADED | 1 |
| PRICE_AGE_CHECKED | 2 |
| TWAP_CHECKED | 4 |
| TWAP_AGE_CHECKED | 8 |
| HEURISTIC_CHECKED | 16 |
| PRICE_USAGE_ALLOWED | 32 |
| ALL_CHECKS | 63 |
| LIQUIDATION_CHECKS | 1 \| 2 \| 32 |
| NONE | 0 |

Requirements per operation. Lines are in `KL:lending_market/lending_operations.rs` unless noted.

| Operation | Reserve fresh with | Obligation fresh with | Marks stale | Lines |
|---|---|---|---|---|
| `refresh_obligation` | every deposit and borrow reserve refreshed this slot (NONE) | n/a | n/a | L3587-L3660 |
| deposit v2 (liquidity → cToken → collateral) | the handler refreshes the reserve itself (no price read) | NONE | reserve, obligation | handler L102, L119; L362-L373, L420-L422 |
| borrow v2 | ALL_CHECKS | ALL_CHECKS, with non-empty deposits and deposited value > 0 | reserve, obligation | L4053-L4099, L4547-L4571, L270, L314 |
| repay v2 | NONE | NONE | reserve, obligation | L4114-L4134, L824, L830 |
| withdraw v2 | NONE if the obligation has no borrows, else ALL_CHECKS | same | reserve, obligation | L452-L480, L574-L575 |
| liquidate v2 | LIQUIDATION_CHECKS (both reserves) | LIQUIDATION_CHECKS | n/a | L4573-L4628 |

**`refresh_obligation` remaining accounts** (`KL:utils/accounts.rs#L165-L202`), in this order:
1. the deposit reserves, in obligation order;
2. the borrow reserves;
3. one referrer token state per borrow, only if the obligation has a referrer.

They are loaded mutably, so pass them writable (Inferred from `get_mut`).

**Borrow remaining accounts:** the obligation's deposit reserves, writable (`KI:docs/cpi_deposit_and_borrow.rs#L140-L147`).

**Deposit-then-borrow fully by CPI inside one Ballast instruction (Inferred, untested)**
1. `refresh_reserve(JLP)` with `scope_prices = 3NJYftD5sjVfxSnUdZ1wVML8f3aC6mp1CXCL6L7TnU8C`, and `refresh_reserve(USDC)` with `scope_prices = 3t4JZcueEzTbVP6kLxXrL3VpWx45jDer4eqysweBchNH`. One `refresh_reserves_batch` call can do both. Pass Pyth and Switchboard as None, which is the klend program ID (`KI:docs/cpi_deposit_and_borrow.rs#L125-L130`).
2. `refresh_obligation`. A new obligation has no remaining accounts.
3. `deposit_reserve_liquidity_and_obligation_collateral_v2(jlp_amount)`. This marks the JLP reserve and the obligation stale.
4. `refresh_reserve(JLP)`, then `refresh_obligation` with remaining `[JLP]`, plus `[USDC]` once a borrow exists.
5. `borrow_obligation_liquidity_v2(usdc_amount)`. The USDC reserve is still fresh from step 1, because deposit does not touch it. This marks USDC and the obligation stale.
6. To read the final health: `refresh_reserve(USDC)`, `refresh_obligation`, then read the account.

The alternative is the GLAM pattern: steps 1–2 as top-level instructions, with one klend operation per Ballast instruction. Freshness means "same slot and not marked stale", so top-level refreshes satisfy it.

**Restricted program in repay (Verified)**
- `repay_obligation_liquidity(_v2)` carries the constraint `no_restricted_programs_within_tx` (`KL:handlers/handler_repay_obligation_liquidity.rs#L150-L154`).
- That constraint scans every top-level instruction (`KL:lending_market/ix_utils.rs#L94-L105`, `#L186-L190`) for `jupr81YtYssSyPt8jbnGuiWon5f6x9TcDEFxYe3Bdzi` (`KL:utils/consts.rs#L263-L264`).
- GLAM's bundle names that program `JUPITER_VAULTS_PROGRAM_ID` (`GLAM:` bundle constants).

**CPI depth (Inferred).** Ballast (1) → klend (2) → Farms or Token (3) fits within Solana's 5-level instruction stack. Not tested.

## 4. Flash loans via CPI: not possible (Verified)

```rust
// KL:lending_market/ix_utils.rs#L27-L51 (is_flash_forbidden_cpi_call; blank lines removed)
let current_index = self.load_current_index()? as usize;
let current_ixn = self.load_instruction_at(current_index)?;
if crate::ID != current_ixn.program_id {            // L43
    return Ok(true);
}
if get_stack_height() > TRANSACTION_LEVEL_STACK_HEIGHT {   // L47
    return Ok(true);
}
Ok(false)
```

- **No exception.** Both flash instructions call this check and fail with `FlashRepayCpi` (`KL:lending_market/flash_ixs.rs#L28-L31`) or `FlashBorrowCpi` (`#L92-L95`). There is no whitelist path, unlike `is_forbidden_cpi_call`.
- **Pairing rules.**
  - Flash borrow scans the following instructions: a second borrow gives `MultipleFlashBorrows`, and exactly one repay is required, with the same amount and identical account keys (`KL:lending_market/flash_ixs.rs#L86-L181`).
  - Repay's `borrow_instruction_index` must be ≤ its own index (`#L18-L74`).
  - Kamino docs: "The flash borrow and repay must be in the same transaction. You can insert any number of instructions between them." (`docs.kamino.com/build/developers/multiply/flash-loans.md` L262).
- **Freshness and fees.**
  - Flash borrow has no freshness requirement, but it marks the reserve stale (`KL:lending_market/lending_operations.rs#L2666-L2694`).
  - It is disabled only when `flash_loan_fee_sf == u64::MAX` (`#L2671-L2674`).
  - The JLP-market USDC reserve has `flash_loan_fee_sf = 11529215046068` = 1e-5 = 0.001%, so it is enabled (acct `Ga4rZytCpq1unD4DbEJ5bkHeUz9g3oh9AAFEi6vSauXp`, slot ≈ 477095862).
- **Accounts (12, on-chain IDL):** userTransferAuthority[s], lendingMarketAuthority, lendingMarket, reserve[w], reserveLiquidityMint, reserveSource/DestinationLiquidity[w], userDestination/SourceLiquidity[w], reserveLiquidityFeeReceiver[w], referrerTokenState?, referrerAccount?, sysvarInfo, tokenProgram.
- **Workaround (Inferred).** The client builds the transaction:

  `flash_borrow` (top-level) → Ballast instruction(s) that CPI v2 ops → `flash_repay` (top-level).

  - The flash-borrow destination is unconstrained (`KL:handlers/handler_flash_borrow_reserve_liquidity.rs#L99-L100`).
  - The flash repay transfers from `user_source_liquidity` with `user_transfer_authority` as signer (`#L106`, `#L136`). Either the wallet signs, or a PDA-owned account first approves the wallet as SPL delegate.
  - Because flash borrow marks the USDC reserve stale, refresh it before any later USDC operation in the same transaction.

## 5. Farms (Verified)

**Farms program and PDAs**
- Program `FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr` (`KF:programs/kfarms/src/lib.rs#L23`).
- An obligation's farm user state is the PDA `["user", farm_state, obligation]` (`KI:src/pda.rs#L145-L151`; `KF:programs/kfarms/src/handlers/handler_initialize_user.rs#L78-L83`). It is 920 bytes (`KF:programs/kfarms/src/utils/consts.rs#L15`).

**Enforcement in klend**
- After each v2 op, klend CPIs `refresh_obligation_farms_for_reserve` through `refresh_farms!` (`KL:utils/macros.rs#L96-L116`).
- If the reserve has a farm for that mode (Collateral = 0, Debt = 1; `KL:state/reserve.rs#L145-L148`) and the farm accounts are missing, the op fails with `FarmAccountsMissing` (`KL:utils/refresh_ix_utils.rs#L213-L243`, check at L224–230).
- The farm accounts are `Option`s (`KL:handlers/handler_refresh_obligation_farms_for_reserve.rs#L129-L136`).

**Extra instructions**
- `init_obligation_farms_for_reserve(mode)`, once per (obligation, farm) pair (§2).
- Optionally `refresh_obligation_farms_for_reserve(mode)`: a permissionless crank with 10 accounts and a `crank` signer (on-chain IDL).

**Extra accounts per v2 op:** `obligation_farm_user_state` (w), `reserve_farm_state` (w), `farms_program`. Liquidation v2 takes two pairs: collateral and debt.

**JLP-market farms** (acct, slot ≈ 477095862). Each farm account is owned by `FarmsPZp…`, is 8336 bytes, and has FarmState discriminator `c666d84a3f42a3be`.

| Reserve | Collateral farm (mode 0) | Debt farm (mode 1) |
|---|---|---|
| JLP | `Db5fLNHRbUfvQ71XK62APWGTbSTTKhDTAnknsYyZPLy4` | none |
| USDC | `EGDhupegCXLtonYDSY67c4dzw86S9eMxsntQ1yxWSoHv` | `B7nzBEuViVtaQN8iEhhtBY4gQSxBY38ms31DUWUx1bza` |
| USDG | `6F64ebgBStVJVrfBXFGhUz3FbxaXx7KzZqe2hRScDx5U` | `6c7ZLu9SfLSoyCGxa3egiFLHEYBMnHgc2Cz45z8XtDoK` |
| PYUSD | `6HureeaY2WxT5GNTDvK9zFrHsEMAMJXQ5q4Mm9nYapcP` | none |
| USDT, USD1, SOL | none | none |

For Ballast:
- JLP deposit and withdraw use the JLP collateral farm `Db5f…`.
- USDC borrow and repay use the USDC debt farm `B7nz…`.
- Both farm user states must be initialized (§2).

## 6. Obligation health fields (Verified)

Layout: `KI:src/state/obligation.rs#L18-L37` and `KL:state/obligation.rs`. Offsets below include the 8-byte discriminator; the account is 3336 + 8 bytes.

| Field | Offset | Type |
|---|---|---|
| tag | 8 | u64 |
| last_update.slot | 16 | u64 |
| last_update.stale | 24 | u8 |
| last_update.price_status | 25 | u8 |
| last_update.timestamp | 28 | u32 |
| lending_market | 32 | Pubkey |
| owner | 64 | Pubkey |
| deposits[8] (136 B each) | 96 | ObligationCollateral |
| lowest_reserve_deposit_liquidation_ltv | 1184 | u64 |
| deposited_value_sf | 1192 | u128 |
| borrows[5] (200 B each) | 1208 | ObligationLiquidity |
| borrow_factor_adjusted_debt_value_sf | 2208 | u128 |
| borrowed_assets_market_value_sf | 2224 | u128 |
| allowed_borrow_value_sf | 2240 | u128 |
| unhealthy_borrow_value_sf | 2256 | u128 |
| elevation_group | 2285 | u8 |
| has_debt | 2287 | u8 |
| referrer | 2288 | Pubkey |
| borrowing_disabled | 2320 | u8 |
| highest_borrow_factor_pct | 2328 | u64 |

**Sub-structures**
- ObligationCollateral: `deposit_reserve` +0, `deposited_amount` (cTokens) +32, `market_value_sf` +40.
- ObligationLiquidity: `borrow_reserve` +0, `cumulative_borrow_rate_bsf` +32, `borrowed_amount_sf` +88, `market_value_sf` +104, `borrow_factor_adjusted_market_value_sf` +120.

**Scaling.** `_sf` values are U68F60 fixed point: value = raw u128 / 2^60, in USD for value fields.

**Formulas** (`KL:lending_market/lending_operations.rs#L1680-L1702`, `#L1950-L1962`; `KL:state/obligation.rs#L249-L267`; `docs.kamino.com/build/developers/borrow/liquidations/liquidation-engine.md` L56, L96, L106, L114, L120, L128):
- `allowed_borrow_value = Σ deposit_value × LTV%`, capped at the market's `global_allowed_borrow_value`;
- `unhealthy_borrow_value = Σ deposit_value × liquidation_threshold%`;
- current LTV = `borrow_factor_adjusted_debt_value / deposited_value`;
- health limit = `unhealthy_borrow_value / deposited_value`;
- actual LTV = `borrowed_assets_market_value / deposited_value`.

**Liquidation condition.** Liquidatable iff LTV ≥ health limit, i.e. `borrow_factor_adjusted_debt_value ≥ unhealthy_borrow_value`, unless price-triggered liquidation is disabled on the market (`KL:state/liquidation_operations.rs#L231-L284`).

**For Ballast** (USDC borrow factor 100%, JLP LTV 84 / LT 85, no elevation group): LTV = USDC debt / JLP value. New borrows are allowed up to 84%; liquidation starts at 85%.

**Staleness.** Stored values are as of `last_update.slot`. Before trusting them, require `last_update.slot == Clock::slot`, `stale == 0` and `price_status == 63`. In practice, refresh the reserves and the obligation in the same instruction or transaction, which is the same rule klend applies to itself.

**Reserve offsets** (include the discriminator):

| Field | Offset |
|---|---|
| last_update | 16 |
| lending_market | 32 |
| farm_collateral | 64 |
| farm_debt | 96 |
| liquidity.mint | 128 |
| supply_vault | 160 |
| fee_vault | 192 |
| total_available_amount | 224 |
| borrowed_amount_sf | 232 |
| market_price_sf | 248 |
| market_price_last_updated_ts | 264 |
| collateral.mint | 2560 |
| collateral.supply_vault | 2600 |
| config.status | 4856 |
| loan_to_value_pct | 4872 |
| liquidation_threshold_pct | 4873 |
| borrow_factor_pct | 5008 |
| token_info | 5032 |
| max_age_price_seconds | 5096 |
| scope_configuration | 5112 |

**Sizes** (`KL:utils/consts.rs#L92-L97`): LendingMarket 4656, Reserve 8616, Obligation 3336, UserMetadata 1024, each plus 8.

## 7. JLP market snapshot (Verified)

Read via acct at slot ≈ 477095862, 2026-12-03 19:55 UTC. Decoded with the klend-interface layouts at `686913e`.

**Market `DxXdAyU3kCjnyggvHmY5nAwg5cRbbmdyX3npfDMjjMek`**
- **Identity:** owner program KLend; name "JLP Market"; version 1; `lending_market_owner` `24LjDBukaUSHgPowcF2wY1XscnhChcBUDETN2UhBZMMT`.
- **Elevation groups:** none configured.
- **Flags:** `borrow_disabled` 0, `emergency_mode` 0, `immutable` 0, `price_triggered_liquidation_disabled` 0, `permissioned_ops` 0, `permissioning_authority` `11111111111111111111111111111111`.
- **Liquidation parameters:**
  - close factor 10%;
  - insolvency LTV 95%, above which full liquidation applies;
  - max liquidatable debt per call $500,000;
  - full-liquidation threshold below $2 of debt.
  - Doc lines: `liquidation-engine.md` L137–147, L173.
- **Other:** `global_allowed_borrow_value` 200,000,000; `min_net_value_in_obligation` 0.01 USD; `min_initial_deposit_amount` 100,000; `price_refresh_trigger_to_max_age_pct` 0; `reserve_rewards_max_apr_bps` 0.

**Reserves** (amounts in tokens; `borrowed` from `borrowed_amount_sf`)

| Symbol | Reserve | Mint (token program) | Status | LTV/LT | BF | Deposit / borrow limit | Borrowed / available |
|---|---|---|---|---|---|---|---|
| JLP | `DdTmCCjv7zHRD1hJv3E8bpnSEQBzdKkzB1j9ApXX5QoP` | `27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4` (SPL Token) | Active | 84/85 | 300 | 20M / 0 | 0 / 9,068,274.12 |
| USDC | `Ga4rZytCpq1unD4DbEJ5bkHeUz9g3oh9AAFEi6vSauXp` | `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` (SPL Token) | Active | 0/0 | 100 | 50M / 45M | 16,165,886 / 1,578,505 (≈ 91% util.) |
| USDT | `2ov3CMqPBYG3jNBmmpXgK9KMW5GmU5GWZNGcwf7w3BC1` | `Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB` (SPL Token) | Active | 0/0 | 100 | 10M / 9M | 1,617,455 / 95,747 |
| USD1 | `6ekGhgbrVyL86SkFUjvoMyVNY4sFrfDbu6KCRhWkTUwS` | `USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB` (SPL Token) | Active | 0/0 | 100 | 0 / 0 | 2,240 / 0 |
| USDG | `8rM1AY8M4YP4xNVmxhKnEUnj5CRWrcbcHpcgMoDfgqVi` | `2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH` (Token-2022) | Active | 0/0 | 100 | 10M / 5M | 505,276 / 97,588 |
| PYUSD | `FswUCVjvfAuzHCgPDF95eLKscGsLHyJmD6hzkhq26CLe` | `2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo` (Token-2022) | Active | 0/0 | 100 | 20M / 15M | 1,087,014 / 48,517 |
| SOL | `DmaDuxw9NZMAZhsSrGnYSbd7rg6bvqqx3Y76MTkFubRY` | `So11111111111111111111111111111111111111112` (SPL Token) | Obsolete | 0/0 | 125 | 0 / 0 | ≈ 0 / 0.00086 |

JLP is the only collateral. Stablecoins are debt only (LTV 0). The USDG reserve's stored `last_update.price_status` was 0 at the snapshot.

The accounts below are the ones each reserve stores. They are not the PDAs that `klend-interface` 0.11's helpers derive (`ReservePdas::derive`), so instructions must take them from the reserve account (confirmed on the fork, `fork/src/kamino/lending.rs`).

**JLP reserve**
- **Accounts:** supply vault `CHcHknV6KujiUVqVsQfJrqUcsifgJmWBzhUWyYibt1ss`; fee vault `Cb9y9VPv2J4DPWK5LwjSx5rvRQh7khoreuG2c1N12hwy`; collateral mint `G6LBmbbApvCrTGjMsPsxW43AGmzvcXa7P8x9yvHbek1f`; collateral supply `7hWy6oHrmnG9Bq15BBC7GMphZSBvENGBLqE6A2DdjXRf`.
- **Liquidation:** bonus 100–1500 bps; bad-debt bonus 99 bps; protocol liquidation fee 50%.
- **Stored price:** 3.47848 at 19:54:52 UTC.
- **Oracle:** Scope feed `3NJYftD5sjVfxSnUdZ1wVML8f3aC6mp1CXCL6L7TnU8C`, price chain `[416]`, TWAP chain `[501]`.
- **Checks:** max age 250 s (price) / 300 s (TWAP); max TWAP divergence 1000 bps; heuristic [2, 6] (exp 0); no Pyth or Switchboard.

**USDC reserve**
- **Accounts:** supply vault `GENey8es3EgGiNTM8H8gzA3vf98haQF8LHiYFyErjgrv`; fee vault `rywFxeqHfCWL5iGq9cDxutwiiR2TabZgzv8aRM1Lceq`; collateral mint `32XLsweyeQwWgLKRVAzS72nxHGU1JmmNQQZ3C3q6fBjJ`; collateral supply `6WnymZBTAekuHf9DgsaDKJ397oEZ3qMApNMHg9qjqhgm`.
- **Liquidation:** bonus 100–1000 bps.
- **Oracle:** Scope feed `3t4JZcueEzTbVP6kLxXrL3VpWx45jDer4eqysweBchNH`, chain `[13]`, TWAP `[456]`.
- **Checks:** max age 180 / 240 s; TWAP divergence 300 bps; heuristic [0.98, 1.01].

**Scope entries behind JLP** (acct: OracleMappings `Chpu5ZgfWX5ZzVpUx9Xvv4WPM75Xd7zPJNDPsFnCpLpk`, slot 477097471; config `SC:configs/mainnet/3NJYftD5sjVfxSnUdZ1wVML8f3aC6mp1CXCL6L7TnU8C.json`)
- **416** "Most recent JLP/USD" = MostRecentOf `[124, 379, 494, 496]`, max divergence 500 bps, sources max age 7200 s (config L789).
- **124** JupiterLpFetch on pool `5BUwFW4nRbftYTDMbgxykoFWqWHPzahFSNAaaaJtVKsq`, TWAP 1 h (L454). It computes `pool.aum_usd / JLP supply` (`SC:programs/scope/src/oracles/jupiter_lp.rs#L14-L54`).
- **379** Chainlink JLP/USD, account `13mStBZwgCa2KVt7tVQWsNQxYKjuDTYK9V9rSenmAq3` (L734).
- **494** PythLazer JLP/USD, feed 459 (L923).
- **496** PythLazer JLP.RR/USD, feed 694 (L941).
- **501** PythLazerEMA of 496 (L978).
- No entry has the frozen flag (`SC:programs/scope-types/src/states/oracle_mappings.rs#L40`).
- Type ids: `SC:programs/scope-types/src/states/oracle_type.rs#L69-L161`.

**Scope entries behind USDC** (repo config `SC:configs/mainnet/3t4JZcueEzTbVP6kLxXrL3VpWx45jDer4eqysweBchNH.json` only; mapping not decoded)
- **13** CappedFloored: source 9, cap 12, floor 189 (L78).
- **9** MostRecentOf `[7, 8]`, 50 bps (L60). Entry 8 is PythLazer USDC (L50).
- **12** FixedPrice 1.0 (L73).
- **189** FixedPrice 0.97 (L1000).
- **456** PythLazerEMA of entry 8 (L2875).

## 8. Permissionless liquidation (code Verified; fork use Inferred)

**Instruction.** `liquidate_obligation_and_redeem_reserve_collateral_v2` (`KL:lib.rs#L365`; handler `KL:handlers/handler_liquidate_obligation_and_redeem_reserve_collateral.rs#L48-L77`), discriminator `a2a1238f1ebbb967`.

**Args:**
- `liquidity_amount: u64`;
- `min_acceptable_received_liquidity_amount: u64`;
- `max_allowed_ltv_override_percent: u64`. The override is honoured only in the staging build when the liquidator is the owner (`#L125-L135`), so pass 0.

**Permissions.** `liquidator` is any `Signer` (`#L276`). v2 has no CPI check; v1 adds `check_refresh_ixs!` (`#L32-L38`).

**Accounts (25)**
1. liquidator [s]
2. obligation [w]
3. lendingMarket
4. lendingMarketAuthority
5. repayReserve [w]
6. repayReserveLiquidityMint
7. repayReserveLiquiditySupply [w]
8. withdrawReserve [w]
9. withdrawReserveLiquidityMint
10. withdrawReserveCollateralMint [w]
11. withdrawReserveCollateralSupply [w]
12. withdrawReserveLiquiditySupply [w]
13. withdrawReserveLiquidityFeeReceiver [w] — the withdraw reserve's fee vault (`#L326-L329`); required in 1.28.0
14. userSourceLiquidity [w]
15. userDestinationCollateral [w]
16. userDestinationLiquidity [w]
17. collateralTokenProgram
18. repayLiquidityTokenProgram
19. withdrawLiquidityTokenProgram
20. instructionSysvarAccount
21. collateral obligationFarmUserState [w, optional]
22. collateral reserveFarmState [w, optional]
23. debt obligationFarmUserState [w, optional]
24. debt reserveFarmState [w, optional]
25. farmsProgram

Remaining accounts: the obligation's deposit reserves (`#L112-L121`, `#L167`).

**Preconditions**
- Both reserves and the obligation fresh this slot with LIQUIDATION_CHECKS; amount > 0; deposited value and bf-adjusted debt non-zero (`KL:lending_market/lending_operations.rs#L4573-L4628`).
- LTV ≥ health limit (§6).

**Fork script (Inferred).** One transaction, signed by any funded keypair, after setting prices per §9:
1. `refresh_reserve(JLP)`
2. `refresh_reserve(USDC)`
3. `refresh_obligation` (remaining: JLP, USDC)
4. `liquidate_..._v2(usdc_amount, 0, 0)`

Accounts for this market:
- repay reserve USDC; withdraw reserve JLP;
- fee receiver `Cb9y9VPv2J4DPWK5LwjSx5rvRQh7khoreuG2c1N12hwy`;
- JLP collateral farm `Db5f…` plus the obligation's user state;
- USDC debt farm `B7nz…` plus the obligation's user state.

The liquidator needs a USDC source account, a JLP-cToken (`G6LB…`) account and a JLP account.

**Template.** Kamino's own `klend-interface` integration tests load the klend `.so` into LiteSVM and inject oracle accounts with `set_account` (`KI:tests/integration/setup.rs#L55-L71`, `KI:tests/integration/pyth.rs#L7-L62`). That is a usable template.

## 9. Changing prices on a fork

**What klend checks (Verified)**
- **Account identity.** The `scope_prices` account key must equal `token_info.scope_configuration.price_feed` (`KL:state/token_info.rs#L176-L182`). The account is then read with a discriminator check only, with no owner check (`KL:utils/prices/scope.rs#L59-L73`).
- **Price chains** (`KL:utils/prices/scope.rs#L78-L155`):
  - the price is the product of the chain's entries;
  - `[0,0,0,0]` is invalid, and 65535 ends the chain;
  - multi-entry chains use the oldest timestamp.
  - JLP and USDC both use single-entry chains.
- **Validation sets flags instead of failing** (`KL:utils/prices/checks.rs#L15-L104`):
  - non-zero → LOADED;
  - age ≤ `max_age_price_seconds` → AGE_CHECKED (`#L106-L119`);
  - TWAP within `max_twap_divergence_bps`, and TWAP age within its max → the TWAP flags (`#L53-L87`, `#L121-L147`);
  - price inside the heuristic range → HEURISTIC_CHECKED (`#L149-L177`);
  - usage not blocked → USAGE_ALLOWED.
- **Re-reads.** `price_refresh_trigger_to_max_age_pct = 0` on this market, so every `refresh_reserve` re-reads Scope (`KL:lending_market/lending_operations.rs#L121-L136`). If no price is read and the saved price is too old, the status is cleared (`#L92-L94`).

**Scope layout (Verified)**
- `OraclePrices { oracle_mappings: Pubkey, prices: [DatedPrice; 512] }`, after the 8-byte discriminator (`SC:programs/scope-types/src/states/oracle_prices.rs#L7-L11`, `SC:programs/scope-types/src/lib.rs#L16-L18`).
- `DatedPrice { price: Price { value: u64, exp: u64 }, last_updated_slot: u64, unix_timestamp: u64, generic_data: [u8; 24] }` = 56 bytes (`SC:programs/scope-types/src/states/dated_price.rs#L9-L22`, `#L71-L78`).
- Entry `i` is at byte `40 + 56·i`, and price = value / 10^exp.

**Entries to overwrite.** Live values from acct at slot 477097422, 2026-12-03 20:00:54 UTC.

| Feed | Entry | Offset | Live value |
|---|---|---|---|
| `3NJY…` (JLP) | 416 (price) | 23336 | 3.468893680735933 (value 346889368073593312, exp 17), age 43 s |
| `3NJY…` | 501 (TWAP) | 28096 | 3.48560801 |
| `3NJY…` | 124 / 379 / 494 / 496 (sources) | 6984 / 21264 / 27704 / 27816 | 3.4688937 / 3.47006 / 3.47043 / 3.47295 |
| `3NJY…` | 0 (SOL/USD) | 40 | 66.31021221 |
| `3t4J…` (USDC) | 13 (price) | 768 | 0.99972867 |
| `3t4J…` | 456 (TWAP) | 25576 | 0.99978608 |

**Recipe (Inferred)**
1. Write entries 416 and 501 with the target JLP price. Set `unix_timestamp` to the fork clock and `last_updated_slot` to the fork slot.
2. Keep the TWAP within 10% of the price, and the price inside [2, 6], if borrow or withdraw must keep working. A liquidation only needs LOADED | AGE | USAGE, so a price outside these bounds still allows liquidation.
3. Write entries 13 and 456 (USDC) inside [0.98, 1.01], within 3% of each other.
4. Ages must stay ≤ 250/300 s (JLP) and ≤ 180/240 s (USDC) against the fork's `Clock`.
5. Do not try a Scope refresh on the fork. It must be a top-level instruction preceded only by ComputeBudget instructions (`RefreshInCPI` / `RefreshWithUnexpectedIxs`; `SC:programs/scope/src/handlers/handler_refresh_prices.rs#L209-L234`), and Pyth Lazer entries are pushed by the provider and cannot be cranked (`docs.kamino.com/build/developers/oracle/operations/refresh.md` L62). Writing the `DatedPrice` directly is simpler.

**Jupiter side**, if Ballast's hedge logic reads Perps prices on the fork:
- Overwrite the Doves `AgPriceFeed` accounts referenced by each custody's `dovesAgOracle`: `price: u64` at byte 168, `expo: i8` at 176, `timestamp: i64` at 177 (layout `JF:src/idl/doves-idl.ts#L157-L213`; offsets Verified by decoding live accounts).
  - SOL `FYq2BWQ1V5P1WFBqr3qB2Kb5yHVvSv7upzKodgQE5zXh`
  - ETH `AFZnHPzy4mvVCffrVwhewHbFc93uTHvDSFrVH7GtfXF1`
  - BTC `hUqAT1KQ7eW1i6Csp9CXYtpPfSAvi835V7wKi5fRfmC`
  - USDC `6Jp2xZUTWdDD2ZyUPRzeMdc6AFQ5K3pFgZxk2EijfjnM`
- Overwrite `Pool.aumUsd` (u128 at byte 212 of `5BUw…`, §10) if anything reads JLP NAV from the pool.

## 10. Jupiter Perps: program, layouts, JLP delta

**Program and PDAs (Verified)**
- **Program:** `PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu` (`JF:src/constants.ts#L14-L16`; `SC:programs/jup-perp-itf/src/lib.rs#L10`). Closed source. Jupiter's docs say the Perps docs are work in progress and point to the JF repo (`developers.jup.ag/docs/perps/index.md`; `custody-account.md` L19–21).
- **Perpetuals:** `H4ND9aYttUVLFmNypZqLjZ52FYiGvdEB45GmwNoKEjTj` = PDA `["perpetuals"]`, discriminator `1ca762bf68526cc4` (`SC:programs/jup-perp-itf/src/lib.rs#L12`).
- **Pool:** `5BUwFW4nRbftYTDMbgxykoFWqWHPzahFSNAaaaJtVKsq`. There is only one Pool (`pool-account.md` L17).
- **JLP mint:** `27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4` = PDA `["lp_token_mint", pool]` (`SC:programs/jup-perp-itf/src/utils.rs#L3-L6`).
- **Transfer authority:** `AVzP2GeRmqGphJsMxWoqjpUifPpCret7LqWhD8NWQK49` = PDA `["transfer_authority"]`. It is the JLP mint authority and the custody token-account authority (acct).
- **Event authority:** `37hJBDnntwqhGbK7L6M1bLyvccj4u55CCUiLPdYkiqBN` = PDA `["__event_authority"]` (`JF:src/constants.ts#L18-L20`).

**IDL source (Verified)**
- The on-chain Anchor IDL account is `38GK1i4cQPAxqrbfKX4RRMNfXpKRn5PgLFHVJeXm1C8Y`: `perpetuals` 0.1.0, 59 instructions. Its address is `create_with_seed(find_program_address([], program), "anchor:idl", program)`, and its data is zlib-compressed JSON.
- Account discriminators match Anchor's `sha256("account:<Name>")`: Pool `f19a6d0411b16dbc`, Custody `01b830515d833f91`.
- Field semantics are documented in `developers.jup.ag/docs/perps/custody-account.md`: L55 `owned`, L56 `locked`, L57 `guaranteedUsd` (= longs' size − collateral), L58–59 global short size and average price. Pool fields are in `pool-account.md`, L35 `aumUsd`.

**Custodies** (acct, slot 477098089, 2026-12-03 20:03:17 UTC; prices are Doves AgPriceFeed at slot 477098217)

| Asset | Custody | Mint (decimals) | dovesAgOracle | Price |
|---|---|---|---|---|
| SOL | `7xS2gz2bTp3fwCC7knJvUWTEU9Tycczu6VhJYKgi1wdz` | `So111…112` (9) | `FYq2BWQ1V5P1WFBqr3qB2Kb5yHVvSv7upzKodgQE5zXh` | 66.4167 |
| ETH | `AQCGyheWPLeo6Qp9WpYS9m3Qj479t7R636N9ey1rEjEn` | `7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs` (8) | `AFZnHPzy4mvVCffrVwhewHbFc93uTHvDSFrVH7GtfXF1` | 1569.2326 |
| BTC | `5Pv3gM9JrFFH883SWAhvJC9RPYmo8UNxuFtv5bMMALkm` | `3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh` (8) | `hUqAT1KQ7eW1i6Csp9CXYtpPfSAvi835V7wKi5fRfmC` | 51333.2675 |
| USDC | `G18jKKXQwBbrHeiK3C9MRXhkHsLHf7XgCSisykV46EZa` | `EPjF…Dt1v` (6) | `6Jp2xZUTWdDD2ZyUPRzeMdc6AFQ5K3pFgZxk2EijfjnM` | 0.99972 |
| USDT | `4vkNeXiYEUizLdrpdPS1eC2mccyM4NUPRtERrk6ZETkk` | `Es9v…wNYB` (6) | `Fgc93D641F8N2d1xLjQ4jmShuD3GE3BsCXA56KBQbF5u` | (owned = 1 raw unit) |
| JupUSD | `DdwY1ELc9rRK7xNL3hTXabSFBmVrTPpfsUZSv2Y3LL1U` | `JuprjznTrTSp2UFa3ZBUFgwdAmtZCq4MQCwysN55USD` (6) | `9DRrwc4hSMQouw3ptpHXtQXVNHoqwyqLaK6NWztWTDin` | 0.99973 |

The Doves program is `DoVEsk76QybCEHQGzkvYPWLQu9gzNoZZZt3TPiL597e` (`JF:src/constants.ts#L10-L12`). Custody offsets are in Appendix D.

**Delta formula (Inferred; mirrors `JF:src/examples/calculate-pool-aum.ts#L86-L177`)**
- Non-stable custody: `aum_i = guaranteedUsd + max(0, owned + debt − locked) · P ± shortPnl`, where:
  - `debt = ceil(max(debt_raw − borrowLendInterestsAccured, 0) / 1e9)` (L89–95);
  - `shortPnl = globalShortSizes · |avg − P| / avg`, subtracted when traders profit (avg > P) (L107–122).
- Stable custody: `aum_i = (owned + debt) · max(1, P)` (L57–66).
- Hence, per non-stable asset i, in tokens:

  `Δ_i = max(0, owned_i + debt_i − locked_i) + globalShortSizes_i / globalShortAveragePrices_i`

  Delta per JLP = `Δ_i / JLP_supply`, after scaling by decimals; shorts are in USD with 6 decimals.
- Longs contribute `owned − locked`, because `guaranteedUsd` does not depend on price. Shorts add `size / avgPrice`, because their PnL is the pool's mirror.

**Check against chain.**
- Reproduced AUM is $631,993,684, against `pool.aumUsd` $632,441,178: a −0.071% difference, with prices 33 s newer than `aumUsdUpdatedAt`.
- The SOL custody reports `totalStakedAmountLamports` = 3,533,348 SOL. The AUM match implies no separate staked-SOL term beyond `owned` (Inferred).

**Snapshot** (JLP supply 182,152,679.53; virtual price $3.4720)

| Asset | Δ per JLP | USD per JLP | Share of JLP price | Naive weight `owned·P/AUM` |
|---|---|---|---|---|
| SOL | 0.023827826 | $1.5826 | 45.58% | 49.62% |
| ETH | 0.000167238 | $0.2624 | 7.56% | 8.17% |
| BTC | 0.000006194 | $0.3180 | 9.16% | 11.12% |
| **Crypto total** | | **$2.1630** | **62.30%** | 68.91% |

**Inputs** (raw):
- SOL: owned 4724989738046864, locked 517112595297000, shorts 9219918878568 at avg 69623576.
- ETH: owned 3292384151172, locked 372797877897, shorts 2012153532914 at avg 1588187915.
- BTC: owned 137020507457, locked 29726681257, shorts 3121182176367 at avg 56340449378.
- USDC pool debt ≈ 97.99M USDC (`debt` 97987355300252027242546).

## 11. JLP add and remove liquidity

**Instructions (Verified, on-chain IDL)**
- **`addLiquidity2`**, discriminator `e4a24e1c46db7473`.
  - Args `AddLiquidity2Params { tokenAmountIn: u64, minLpAmountOut: u64, tokenAmountPreSwap: Option<u64> }`.
  - Accounts (14): owner[s], fundingAccount[w], lpTokenAccount[w], transferAuthority, perpetuals, pool[w], custody[w], custodyDovesPriceAccount, custodyPythnetPriceAccount, custodyTokenAccount[w], lpTokenMint[w], tokenProgram, eventAuthority, program.
- **`removeLiquidity2`**, discriminator `e6d7527ff165e392`.
  - Args `RemoveLiquidity2Params { lpAmountIn: u64, minAmountOut: u64 }`.
  - Accounts (14): the same, with `receivingAccount[w]` in place of `fundingAccount`.
- **Remaining accounts:** all pool custodies, then their `dovesAgOracle`s, then their Pythnet oracles, in `pool.custodies` order (`JF:src/examples/remaining-accounts.ts#L107-L143`). With 6 custodies that is 18, so 32 accounts per call. The example file lists only 5 custodies, because it predates JupUSD (Inferred).
- **Discriminators** are computed with Anchor's `sha256("global:add_liquidity2")` convention (the account discriminators follow it). They were not observed in a transaction.

**Quotes and keeper**
- `getAddLiquidityAmountAndFee2` / `getRemoveLiquidityAmountAndFee2` (6 accounts, args `{tokenAmountIn}` / `{lpAmountIn}`) return `AmountAndFee { amount, fee, feeBps }`.
- `refreshAssetsUnderManagement` takes a `keeper` signer.

**Pool parameters (acct):** `addRemoveLiquidityBps` 20, `taxBps` 100, `maxAumUsd` $1B, `maxLpTokenPriceChangeBps` 300. Every custody has `allowAddLiquidity` and `allowRemoveLiquidity` set to true.

**CPI**
- **Inferred:** the Jupiter v6 aggregator (`JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4`; IDL account `C88XWfp26heEmDkmfSzeXP7Fd7GQJ2j9dDTUsyiZbUTa`) has `Swap` variants `PerpsV2AddLiquidity` (52) and `PerpsV2RemoveLiquidity` (53). The aggregator therefore routes JLP mint/burn through Perps by CPI.
- **Unknown:** whether Perps restricts callers. It is closed source; a scan of ~80 recent JLP-mint transactions captured no add/remove CPI.
- **Ballast options:**
  - test a direct CPI on a fork;
  - swap via Jupiter v6, which may itself route to Perps;
  - keep JLP mint/burn as a top-level client instruction.

---

## Appendix A. Address book (all Verified)

| What | Address |
|---|---|
| Kamino Lend program | `KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD` |
| klend programdata / upgrade authority | `9uSbGW1y9H5Av6H5TKxQ1wnFApSq2t3oEpfF2YfjDQGA` / `GzFgdRJXmawPhGeBsyRCDLx4jAKPsvbUqoqitzppkzkW` |
| klend IDL account (v1.27.0, stale) | `8qLKwp1fk8WyqmzarkuMeZEX3AzL4VDSmA2UZTKT2aCJ` |
| JLP market / market authority | `DxXdAyU3kCjnyggvHmY5nAwg5cRbbmdyX3npfDMjjMek` / `B9spsrMK6pJicYtukaZzDyzsUQLgc3jbx5gHVwdDxb6y` |
| JLP reserve / USDC reserve | `DdTmCCjv7zHRD1hJv3E8bpnSEQBzdKkzB1j9ApXX5QoP` / `Ga4rZytCpq1unD4DbEJ5bkHeUz9g3oh9AAFEi6vSauXp` |
| Kamino Farms program | `FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr` |
| JLP collateral farm / USDC debt farm | `Db5fLNHRbUfvQ71XK62APWGTbSTTKhDTAnknsYyZPLy4` / `B7nzBEuViVtaQN8iEhhtBY4gQSxBY38ms31DUWUx1bza` |
| Scope program | `HFn8GnPADiny6XqUoWE8uRPPxb29ikn4yTuPa9MF2fWJ` (`SC:programs/scope-types/src/program_id.rs#L30`) |
| Scope prices JLP feed / mappings | `3NJYftD5sjVfxSnUdZ1wVML8f3aC6mp1CXCL6L7TnU8C` / `Chpu5ZgfWX5ZzVpUx9Xvv4WPM75Xd7zPJNDPsFnCpLpk` |
| Scope prices USDC feed / mappings | `3t4JZcueEzTbVP6kLxXrL3VpWx45jDer4eqysweBchNH` / `4zh6bmb77qX2CL7t5AJYCqa6YqFafbz3QJNeFvZjLowg` |
| Restricted in klend repay (Jupiter Lend vaults) | `jupr81YtYssSyPt8jbnGuiWon5f6x9TcDEFxYe3Bdzi` |
| GLAM ext_kamino / GLAM protocol | `G1NTkDEUR3pkEqGCKZtmtmVzCUEdYa86pezHkwYbLyde` / `GLAMpaME8wdTEzxtiYEAa5yD8fZbxZiz2hNtV58RZiEz` |
| Jupiter Perps program / IDL account | `PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu` / `38GK1i4cQPAxqrbfKX4RRMNfXpKRn5PgLFHVJeXm1C8Y` |
| Perpetuals / Pool / JLP mint | `H4ND9aYttUVLFmNypZqLjZ52FYiGvdEB45GmwNoKEjTj` / `5BUwFW4nRbftYTDMbgxykoFWqWHPzahFSNAaaaJtVKsq` / `27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4` |
| Perps transfer authority / event authority | `AVzP2GeRmqGphJsMxWoqjpUifPpCret7LqWhD8NWQK49` / `37hJBDnntwqhGbK7L6M1bLyvccj4u55CCUiLPdYkiqBN` |
| Doves program | `DoVEsk76QybCEHQGzkvYPWLQu9gzNoZZZt3TPiL597e` |
| Jupiter v6 / its IDL account | `JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4` / `C88XWfp26heEmDkmfSzeXP7Fd7GQJ2j9dDTUsyiZbUTa` |

## Appendix B. Discriminators

klend instructions use `sha256("global:<name>")[..8]`. They were checked against the names in the on-chain IDL and match `KI:src/discriminators.rs`.

| Instruction | Discriminator | Args (Borsh) |
|---|---|---|
| init_user_metadata | `75a9b045c5170fa2` | `user_lookup_table: Pubkey` |
| init_obligation | `fb0ae74c1b0b9f60` | `tag: u8, id: u8` |
| init_obligation_farms_for_reserve | `883f0fbad398a8a4` | `mode: u8` |
| refresh_reserve | `02da8aeb4fc91966` | none |
| refresh_reserves_batch | `906e1a67a2ccfc93` | `skip_price_updates: bool` |
| refresh_obligation | `218493e497c04859` | none |
| refresh_obligation_farms_for_reserve | `8c90fd150a4af803` | `mode: u8` |
| deposit_reserve_liquidity_and_obligation_collateral_v2 | `d8e0bf1bcc9766af` | `liquidity_amount: u64` |
| deposit_obligation_collateral_v2 | `8991975ea7710491` | `collateral_amount: u64` |
| borrow_obligation_liquidity_v2 | `a1808ff5abc7c206` | `liquidity_amount: u64` |
| repay_obligation_liquidity_v2 | `74aed54cb435d290` | `liquidity_amount: u64` |
| withdraw_obligation_collateral_and_redeem_reserve_collateral_v2 | `eb34779895c51407` | `collateral_amount: u64` |
| withdraw_obligation_collateral_v2 | `caf97572e7c02f8a` | `collateral_amount: u64` |
| liquidate_obligation_and_redeem_reserve_collateral_v2 | `a2a1238f1ebbb967` | `u64, u64, u64` |
| flash_borrow_reserve_liquidity | `87e734a70734d4c1` | `liquidity_amount: u64` |
| flash_repay_reserve_liquidity | `b97500cb60f5b4ba` | `liquidity_amount: u64, borrow_instruction_index: u8` |

Account discriminators:
- klend: LendingMarket `f6723262489d1c78`, Reserve `2bf2ccca1af73b7f`, Obligation `a8ce8d6a584caca7`, UserMetadata `9dd6dceb6287ab1c`.
- Farms: FarmState `c666d84a3f42a3be`.
- Perps: Perpetuals `1ca762bf68526cc4`, Pool `f19a6d0411b16dbc`, Custody `01b830515d833f91`.

Perps instructions (computed by the Anchor convention, not observed in a transaction):
- `add_liquidity2` `e4a24e1c46db7473`
- `remove_liquidity2` `e6d7527ff165e392`
- `get_add_liquidity_amount_and_fee2` `6d9d37a908510476`
- `get_remove_liquidity_amount_and_fee2` `b73b486edff3968e`
- `refresh_assets_under_management` `a200d737e10fb900`

## Appendix C. klend account orders (on-chain IDL v1.27.0; unchanged in 1.28.0 for these)

Flags: `w` writable, `s` signer, `?` optional. For an absent optional account, pass the klend program ID.

- **refreshReserve (6):** reserve[w], lendingMarket, pythOracle?, switchboardPriceOracle?, switchboardTwapOracle?, scopePrices?
- **refreshObligation (2):** lendingMarket, obligation[w]; then the remaining accounts listed in §3.
- **initUserMetadata (6):** owner[s], feePayer[ws], userMetadata[w], referrerUserMetadata?, rent, systemProgram.
- **initObligation (9):** obligationOwner[s], feePayer[ws], obligation[w], lendingMarket, seed1Account, seed2Account, ownerUserMetadata, rent, systemProgram.
- **initObligationFarmsForReserve (11):** payer[ws], owner, obligation[w], lendingMarketAuthority, reserve[w], reserveFarmState[w], obligationFarm[w], lendingMarket, farmsProgram, rent, systemProgram.
- **depositReserveLiquidityAndObligationCollateralV2 (17):** owner[ws], obligation[w], lendingMarket, lendingMarketAuthority, reserve[w], reserveLiquidityMint, reserveLiquiditySupply[w], reserveCollateralMint[w], reserveDestinationDepositCollateral[w], userSourceLiquidity[w], placeholderUserDestinationCollateral?, collateralTokenProgram, liquidityTokenProgram, instructionSysvarAccount, obligationFarmUserState[w?], reserveFarmState[w?], farmsProgram.
- **borrowObligationLiquidityV2 (15):** owner[s], obligation[w], lendingMarket, lendingMarketAuthority, borrowReserve[w], borrowReserveLiquidityMint, reserveSourceLiquidity[w], borrowReserveLiquidityFeeReceiver[w], userDestinationLiquidity[w], referrerTokenState[w?], tokenProgram, instructionSysvarAccount, obligationFarmUserState[w?], reserveFarmState[w?], farmsProgram; then the deposit reserves as remaining accounts.
- **repayObligationLiquidityV2 (13):** owner[s], obligation[w], lendingMarket, repayReserve[w], reserveLiquidityMint, reserveDestinationLiquidity[w], userSourceLiquidity[w], tokenProgram, instructionSysvarAccount, obligationFarmUserState[w?], reserveFarmState[w?], lendingMarketAuthority, farmsProgram.
- **withdrawObligationCollateralAndRedeemReserveCollateralV2 (17):** owner[ws], obligation[w], lendingMarket, lendingMarketAuthority, withdrawReserve[w], reserveLiquidityMint, reserveSourceCollateral[w], reserveCollateralMint[w], reserveLiquiditySupply[w], userDestinationLiquidity[w], placeholderUserDestinationCollateral?, collateralTokenProgram, liquidityTokenProgram, instructionSysvarAccount, obligationFarmUserState[w?], reserveFarmState[w?], farmsProgram; then the deposit reserves as remaining accounts.
- **liquidateObligationAndRedeemReserveCollateralV2 (25):** see §8.
- **flashBorrow / flashRepay (12):** see §4.

## Appendix D. Jupiter Perps byte offsets (with the 8-byte discriminator)

These come from the on-chain IDL, decoded against live accounts on 2026-12-03.

**Custody** (fixed layout; accounts are 2000 bytes, except JupUSD at 1128)

| Field | Offset | Type |
|---|---|---|
| pool | 8 | Pubkey |
| mint | 40 | Pubkey |
| tokenAccount | 72 | Pubkey |
| decimals | 104 | u8 |
| isStable | 105 | bool |
| oracle.oracleAccount | 106 | Pubkey |
| oracle.maxPriceAgeSec | 147 | u32 |
| assets.owned | 222 | u64 |
| assets.locked | 230 | u64 |
| assets.guaranteedUsd | 238 | u64 |
| assets.globalShortSizes | 246 | u64 |
| assets.globalShortAveragePrices | 254 | u64 |
| dovesOracle | 320 | Pubkey |
| dovesAgOracle | 384 | Pubkey |
| debt | 1004 | u128 |
| borrowLendInterestsAccured | 1020 | u128 |

**Pool** (Borsh, with variable-length fields)

| Field | Offset |
|---|---|
| name (string) | 8 |
| custodies (vec) | 16 |
| aumUsd | 212 |

`aumUsd` sits at 212 only because the name is "Pool" and there are 6 custodies. Decode the string and vec lengths instead of hard-coding the offset.

**Doves AgPriceFeed**

| Field | Offset | Type |
|---|---|---|
| price | 168 | u64 |
| expo | 176 | i8 |
| timestamp | 177 | i64 |
