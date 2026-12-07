# 0016. Model checking the math crate with Kani

- Status: accepted
- Date: 2026-12-05

## Context

Code should be model-checked (Kani or an equivalent) where it is feasible: no overflow, the key invariants. The place is `ballast-math`: pure integer code without I/O, which the program runs and the SDK runs as WebAssembly (ADR 0002), with outputs pinned by golden vectors both share. What checks it today:

- **Property tests** (`crates/ballast-math/tests/properties.rs`) check every action's promise against the model `simulate` on random realistic portfolios, and draw absurd values in `never_panics`; a million cases each in `make stress`. They sample: a panic is found only if the generators draw an input that reaches it.
- **The coverage gate** (`make coverage`) requires every region to run. `tests/extremes.rs` reaches every error on purpose and runs every function at the corners of its inputs, where the unchecked arithmetic is tightest.
- **The arithmetic says why it cannot overflow.** What an input can overflow is checked and returns `MathError::Overflow`; the rest uses `strict_*`, which panics on overflow, beside a comment that bounds it: products of an amount and a fraction below 2^95, a condition's need below 2^96, margins below 2^110. The comments are arguments, not proofs.

Facts that decide the tool:

- **The code must stay as it is.** Its outputs are pinned by the vectors the SDK shares, so a tool that verifies the crate unchanged, without annotations, fits; one that needs it restated or annotated throughout does not.
- **The arithmetic is nonlinear and wide.** Amounts are `i64` micro-dollars, fractions `u32` basis points, their products and quotients `i128`, and some divisors are computed (a gain, a slope, the collateral).
- **The tool is at hand.** Kani 0.68.0 (CBMC 6.11.0, its own `nightly-2026-08-21`) runs on Linux x86-64, where CI and the development container run; that container is shared and has 4 CPUs.

## Decision

- **Kani 0.68.0, harnesses inside the crate.** `crates/ballast-math/src/proofs.rs` is a module compiled only under `cfg(kani)`, which Kani sets; the workspace declares the cfg in `unexpected_cfgs`. Builds, tests, clippy and the coverage gate never see it, and the crate gains no dependency. The harnesses can reach `pub(crate)` items (`Usd::times`, `div_round`, `Divisor`) without widening the crate's interface.
- **Every input where the solver can.** A harness takes every value of its inputs' types (`kani::any()`): every amount, every fraction up to `u32::MAX`, every setting, valid or not. Kani checks every arithmetic operation for overflow, every `strict_*`, `unreachable!` and `panic!` for reachability, and the harness's own assertions.
- **Small values where it cannot.** CBMC turns 128-bit multiplication and division into circuits. It proves bounds and the absence of panics through them in seconds to minutes, but relating a quotient to its dividend exactly grows exponentially with the dividend's width: with the divisor 10 000, a 16-bit dividend takes 0.1 s, a 32-bit one 12 s, a signed 32-bit or a 64-bit one over a minute; with a computed 8-bit divisor even a 16-bit dividend takes over four minutes. So the properties that rest on exact rounding (a repayment is the least that clears the ratio, a deposit the least that reaches it) take 16-bit amounts and fractions, and the division itself small dividends. Small values reach every branch, sign and remainder; what large values add is overflow, which the harnesses over every input rule out.
- **`decide` through contracts.** `decide` as a whole does not finish in three minutes. Its harnesses replace the three reductions it calls (`reduction_to_ratio`, `reduction_to_free`, `max_free`) by stubs (`#[kani::stub]`, behind `-Z stubbing`) that answer anything the function's contract allows, for any input: a share from 0 to 100% or none; for `max_free`, a share and any amount, or `Overflow`. A proof through a stub holds for the real function as long as it keeps its contract. Harnesses prove that the first two do; `max_free` has none (below).
- **The rule's questions through their answers.** `decide_acts_only_on_danger` checks the action against the state it answers: whether the trading venue is below its minimum, the lending venue above its trigger, the trading venue above its maximum. Asking these again in the harness puts two copies of the same 128-bit products in one formula, which took over five minutes even on 16-bit values. Instead stubs let each question answer anything and record the answer, and the harness checks the action against the answers. The real questions answer something, so the proof holds for them.
- **One group of facts per harness.** Facts that take a minute or two apart can take several times as long together: the bounds on `decide`'s three transfers took 376 s as one harness; a top-up's sign and its limit, run side by side, 272 s together against 84 s and 104 s apart. So each harness of `decide` checks one group, and each rounding of `mul_bps`'s range has its own harness (with the rounding left to the solver: 130 s; apart, 16 s and 18 s).
- **CaDiCaL, Kani's default solver.** Kissat, which Kani also ships, was faster on some harnesses and slower on others, run under the same load: the range of `mul_bps` 12 s against 130 s, a top-up's bounds over five minutes against 272 s, a repayment's and a return's about the same. One solver for all keeps the command plain.
- **The harnesses.** Times are Kani's verification time for each harness alone on the shared 4-CPU container; compiling the crate for Kani adds about 6 s per run. They are a solver's search times, so they move with changes that do not change what a harness says: the range of `mul_bps` with the rounding left to the solver took 130 s, and 548 s with one more assertion that always holds; the same body of a `decide` harness took 135 s in one file and 376 s in another.

| Harness | Proves | Inputs | Time |
|---|---|---|---|
| `sums_are_exact` | `Usd::checked_add` and `checked_sub` return the exact sum or difference, and `Overflow` exactly when it is not an amount | Every pair of amounts | 0.5 s |
| `conversions_are_exact` | `Usd::from_wide` refuses exactly what does not fit, `saturating_from_wide` takes the nearest amount, `Bps::share` accepts exactly 0 to 100%, `Divisor::new` exactly the positive values; the sign helpers agree with the sign | Every `i128`, every amount | 0.7 s |
| `products_fit_in_95_bits` | An amount times a fraction is below 2^95 in magnitude: the bound the comments on the unchecked arithmetic build on | Every amount, every `u32` fraction | 0.1 s |
| `division_never_panics` | `div_round` never panics: rounding up never overflows | Every `i128` dividend, every positive divisor, both roundings | 0.7 s |
| `division_stays_within_the_dividend` | `div_round` lies between zero and the dividend | The same | 74 s |
| `division_is_exactly_rounded` | `div_round` is the quotient rounded as asked | Dividends of 8 bits with a sign, divisors 1 to 16, both roundings | 3.8 s |
| `mul_bps_is_exactly_rounded` | `mul_bps` is the product rounded as asked | Amounts of 8 bits with a sign, fractions of 16 bits, both roundings | 11 s |
| `mul_bps_rounding_down_fails_exactly_out_of_range` | `mul_bps` fails exactly when the product, rounded down, is not an amount; it never panics | Every amount, every `u32` fraction | 14 s |
| `mul_bps_rounding_up_fails_exactly_out_of_range` | The same, rounded up | The same | 17 s |
| `health_refuses_exactly_negative_values` | `LendingHealth::new` and `TradingHealth::new` accept exactly what a venue can report and refuse the rest with `NegativeValue`; the getters return what went in | Every amount in every place | 0.4 s |
| `lending_measures_stay_within_the_position` | The lending measures never panic; the excess debt is between zero and the debt, the borrow capacity between zero and the allowed debt | Every position, every pair of fractions | 7.9 s |
| `trading_measures_stay_within_the_account` | The trading measures never panic; a withdrawal takes exactly its amount and fails only as documented; the shortfall is zero or more, or `Overflow`; what is free is between zero and what the venue lets withdraw; what is locked is zero or more | Every account, fraction and amount | 5.2 s |
| `reduction_to_ratio_is_a_share` | `reduction_to_ratio` never panics and answers a share from 0 to 100%, or none: the contract its stub assumes | Every account, ratio and slippage | 16 s |
| `reduction_to_free_is_a_share` | The same for `reduction_to_free` | Every account, ratio, amount and slippage | 94 s |
| `excess_debt_is_the_least_repayment` | The excess debt is the least repayment that brings the position to the ratio | Amounts and fractions of 16 bits | 26 s |
| `borrow_capacity_is_the_most_room` | The borrow capacity is the most that keeps the allowed debt, the cap and the trigger | The same | 148 s |
| `shortfall_is_the_least_deposit` | The shortfall is the least deposit that lifts the account to the ratio | The same | 102 s |
| `free_above_is_the_most_withdrawal` | What is free is the most that can leave without dropping below the ratio | The same | 76 s |
| `validate_accepts_exactly_ordered_bands` | `Settings::validate` accepts exactly the ordered bands in range, and otherwise names the first rule broken | Every settings value | 0.4 s |
| `changes_without_risk_compose` | Keeping settings is no risk increase, and two changes without risk add none together: no chain of changes that apply at once walks around the timelock | Every three settings values | 0.9 s |
| `simulate_never_panics` | `simulate` never panics, for any action | Every portfolio, action and settings value | 88 s |
| `decide_fails_only_as_documented` | `decide` never panics; it fails with `InvalidSettings` exactly when the settings are invalid, and otherwise only with `Overflow` | Every portfolio and settings value; the reductions by their contracts | 67 s |
| `decide_top_ups_are_zero_or_more` | A top-up is never negative | The same | 64 s |
| `decide_top_ups_stay_within_the_allowed_debt` | A top-up borrows nothing beyond the allowed debt, or beyond the debt if that is higher | The same | 82 s |
| `decide_repayments_stay_within_the_portfolio` | A repayment is between zero and both the debt and what the trading venue lets withdraw | The same | 62 s |
| `decide_returns_stay_within_the_portfolio` | A return of excess is positive, at least the threshold, and at most the debt and what the trading venue lets withdraw | The same | 45 s |
| `decide_reductions_stay_within_the_portfolio` | Closing is a share above 0 and at most 100%, of positions that exist; a sale of collateral is at most the collateral | The same | 81 s |
| `decide_sells_a_positive_amount` | A sale of collateral is positive | The same | 150 s |
| `decide_acts_only_on_danger` | Nothing without danger; a top-up only below the trading minimum; a repayment or a sale only when the lending venue alone is in danger; a return of excess only above the trading maximum and without danger; closing positions only for the trading venue, or for the lending venue when the owner put the hedge first; no remedy only in danger | The same; the three questions answer anything | 63 s |

- **Running them.** `make kani` installs Kani with `scripts/toolchains.py`, as it installs Solana's tools: the driver from crates.io at 0.68.0, the bundle checked against its pinned size and SHA-256 into `.cache/kani/`. Then it runs every harness, one after another: about 23 minutes. `KANI_ARGS="--harness <name>"` runs the harnesses whose names contain `<name>`; with `--exact`, the one named `proofs::<name>`. The workspace's `[workspace.metadata.kani]` turns stubbing on, so a plain `cargo kani -p ballast-math` runs them the same way.

## What is not proven, and why

- **That `TradingHealth::max_free` never panics.** No harness finished. Every input: over 3 minutes. With `div_round` replaced by its contract: over 5 minutes with CaDiCaL, over 7 with Kissat and MiniSat. 16-bit amounts and fractions: over 5 minutes; 8-bit ones, with the stub or without: over 4. Its margins multiply a computed share by a 96-bit gain and divide by the difference of two gains: 128-bit circuits whatever the size of the values. What stands for the proof: the bounds argued beside each operation, the unit test `conditions_at_their_bounds_are_exact`, the corners of `tests/extremes.rs`, and `never_panics`. `decide`'s harnesses assume it; the share's range they also assume is plain in the code (it starts at zero and takes only values `Bps::share` accepts).
- **Exact rounding at full width.** That `div_round` and `mul_bps` return the rounded quotient is proven on small dividends only, for the reason above. At full width it rests on `i128::div_euclid` and `rem_euclid`, which the standard library defines exactly; the harnesses over every input show the division never panics, stays between zero and the dividend, and that `mul_bps` fails exactly where the rounded product is not an amount.
- **`decide` with its real reductions**, and the promises of the reductions: that closing a share restores the trading target, that selling collateral brings the lending venue to its target. The reductions' arithmetic is the intractable part; the property tests check these promises, with a slack of 10 micro-dollars for rounding.
- **The promises of the transfers**: that a top-up or a repayment is positive, not only zero or more; that after a top-up the trading venue is not below its minimum and the lending venue keeps its limits; that after a repayment the lending venue is not above its trigger and the trading venue not below its target. Positive rests on exact rounding (below the minimum, the shortfall rounded up is at least one micro-dollar); the rest needs `decide` and `simulate` in one formula, which with 8-bit amounts and the reductions stubbed took over five minutes. The property tests check them exactly, without slack.
- **Properties that compare two decisions**: no ping-pong, a worse market never softens the action, the mode does not change the decision, money stays inside. They need the rule twice in one formula, and a stub answers each call independently, so two calls with the same inputs could differ and fail the proof for nothing. The property tests check them.
- **What runs on chain and in the SDK.** Kani checks the crate's Rust as its own compiler sees it, not the SBF binary Solana's tools build, nor the WebAssembly module the SDK runs; the golden vectors tie those to this code.

## Alternatives

- **Verus.** Proves unbounded properties with Z3, nonlinear ones too (`by (nonlinear_arith)`, or lemmas from its arithmetic library), but only of code written in its dialect, inside `verus!` with its own standard library and toolchain. The crate would have to be restated, and the proof would cover the restatement, not the code the program runs and the vectors pin. Rejected.
- **Prusti.** Proves the absence of panics and overflow without annotations, which is the question here. Its last release (February 2024) is built on `nightly-2023-09-15`, older than the `strict_*` methods, let chains and edition 2024 the crate uses; its main branch has moved to a newer nightly since October 2026, with pre-release builds only, and its guide still marks closures, which the reductions use, as not yet supported. Rejected; revisit when a release follows.
- **Creusot.** Deductive verification through Why3 and several SMT solvers, unbounded: it could prove the bounds Kani cannot, such as `max_free`'s. It needs a contract on every function on the path, lemmas for the nonlinear steps, a pinned nightly plus an OCaml toolchain, Why3 and five provers in CI, and calls itself very experimental. Rejected for now; the candidate if `max_free` must be proven.
- **proptest alone.** Kept: it checks the promises on realistic values and samples the extremes. It cannot show that no input panics; Kani shows it for all of the crate but `max_free`.

## Consequences

- **CI runs them** (`.github/workflows/kani.yml`) on pull requests and pushes that touch the crate, the workspace's manifest or lockfile, the toolchain or the install script, and on demand: about 23 minutes on the development container, too long for every push. The job's timeout leaves room for the factor of two the times move by, and for a slower runner. The driver is cached with the crates; the bundle is downloaded and checked again each run, since Kani's setup links it to a nightly Rust that rustup keeps outside `.cache/`, and `scripts/toolchains.py` sets up again a bundle left without it.
- A change to the crate reruns the harnesses. A harness that grows past a few minutes is bounded or split, and its comment and this ADR say so. Since the times move by a factor of two or more between spellings, the CI job's timeout leaves that much room.
- A change to a reduction's contract changes its stub; otherwise `decide`'s harnesses prove less than they seem to.
- Revisit `max_free` with a later Kani or CBMC, or with Creusot if its proof is needed.
