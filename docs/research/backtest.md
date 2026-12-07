# Backtest of the decision rule on price history

Date: 2026-12-04. Question: how often should the autopilot check the account, and which thresholds should it use, so that it neither pays for needless transfers nor comes too late?

The numbers below come from `docs/research/backtest-results.md`, which `make backtest` generates. The code is `crates/ballast-backtest`. The rule is `decide` in `crates/ballast-math/src/decide.rs`: the program runs this code, and clients run the same code compiled to WebAssembly, `@ballast/math` in `packages/math` (ADR 0002). Synthetic paths with known outcomes check the engine, the venue models and the rule: `crates/ballast-backtest/tests/scenarios.rs`.

## Answer

- **Check every minute, or on every price update.** A check is free: the keeper reads the venues' accounts and runs the rule off-chain. Only an action costs a transaction. Slower checks save few actions, and the band then has to absorb larger moves between checks.
- **Default Phoenix band: 600% / 900% / 1500% of maintenance margin** (band E below). With it, none of 144 windows of 30 days from 2024-01 to 2026-10 was liquidated, at 1× or 2× JLP, with checks from every minute to every hour. The autopilot made 8 transfers per 30 days at 1× and 10 at 2×. The narrowest band tried, A at 130% / 150% / 200%, was liquidated in 114 of 144 windows even with a check every minute.
- **How to pick the minimum for another check interval.** Let m be the largest rise of the hedge between two actions. Phoenix liquidates unless the margin ratio before the rise is at least 1 + m × (1 + 1.89%) / 1.89%, about 1 + 54 × m. Over 2024–2026 that needs 376% for one minute, 634% for 5 minutes, 793% for 15 minutes and 1014% for an hour. Set the minimum well above the value for the interval plus the time an action takes to land.
- **Kamino band: target 70%, trigger 85% of the liquidation debt.** Borrow cap: 50% LTV at 1×, 75% at 2×.
- **Return threshold: a dust filter, $50 per $10,000.** Immediate withdrawals from Phoenix are free; only a queued one costs $0.50. A large threshold leaves the excess on Phoenix and in effect widens the band. This matters most at 1×: there the loan is small, and a return never exceeds it.
- **The price of safety is interest.** A wider band keeps more borrowed margin on Phoenix. Band E at 1× holds about $1,200 there on average, against $880 for band D. The extra $330 of debt costs $33 a year at a 10% borrow rate.
- **A limit of the rule needs a decision.** When Kamino cannot lend more, the rule closes part of the hedge, and the account is no longer neutral. This happens at the borrow cap, or above Kamino's trigger at 2× in a long rally. At 2× with band E, 10 of 144 windows ended with the hedge below 90% of JLP's crypto; with band F, 27. A proportional deleverage would keep the account neutral: sell JLP and close the matching share of the hedge. See [The rule's limit](#the-rules-limit-neutrality-when-kamino-cannot-lend).

## What was replayed

**The strategy.** "JLP without SOL price":

- $10,000 of the owner's money buys JLP at 1× or 2×. The JLP goes to Kamino's JLP market as collateral; at 2× Kamino lends the second $10,000.
- Phoenix shorts every SOL, ETH and BTC that the JLP holds.
- The Phoenix margin is borrowed on Kamino and opens at the band's target. Phoenix's initial margin is 200% of maintenance, so no position opens below that.

**The settings.**

| | Values |
|---|---|
| Phoenix band (min / target / max) | A 130/150/200%, B 200/300/500%, C 300/450/750%, D 400/600/1000%, E 600/900/1500%, F 800/1200/2000% of maintenance |
| Checks | every 1, 5, 15 or 60 minutes, or no autopilot ("plain") |
| Kamino band | target 70%, trigger 85% of the liquidation debt |
| Borrow cap | 50% LTV at 1×, 75% at 2× (2× opens at 61–64% LTV, depending on the band) |
| Return threshold | $50 |
| Slippage | 0.5% |
| Deleverage order | hedge first |

**The data.** Binance spot 1-minute klines of SOLUSDT, ETHUSDT and BTCUSDT, January 2024 to October 2026: 1,490,400 minutes. `fetch_prices.py` checks every archive against the checksum Binance publishes. The prices are fetched and never committed.

**The windows.** 30 days each, one starting every 7 days: 144 windows. Each opens a fresh account at its first minute.

**Each minute:**

1. The venues act first, at the minute's worst prices.
   - Phoenix liquidates if equity is below maintenance margin at the highs, since the account is short.
   - Kamino liquidates if the debt reaches the liquidation threshold at JLP's lowest price, which takes every asset at its low at once.
2. At check minutes, the autopilot runs `ballast_math::decide` at the minute's closes. It executes the action, then asks again, up to 8 times. No check ever reached that limit.

## Models and their limits

Mainnet parameters on 2026-12-03:

- **Phoenix** follows its published margin rules.
  - Initial margin is notional over the maximum leverage: SOL and ETH 25× (4%), BTC 40× (2.5%). Maintenance is half of that, 1.89% of the hedge's notional at JLP's weights.
  - Equity is collateral plus unrealized PnL. The owner may withdraw what exceeds initial margin, counting only 70% of positive unrealized PnL.
  - A liquidation closes every position at the minute's worst prices and charges 0.5%. Real Phoenix liquidates step by step and can transfer positions, so the model is harsher.
- **Kamino** uses the JLP market's rules: LTV 84%, liquidation at 85%, close factor 10%, full liquidation from 95%, bonus 1–10% (`docs/research/kamino-jupiter.md`).
- **JLP** is a basket of 45.58% SOL, 7.56% ETH, 9.16% BTC and 37.70% stablecoins, measured on mainnet. The amounts per JLP stay fixed within a window. JLP's fee income and traders' PnL are left out.
- **Costs.** Every reduction pays 0.5% slippage on what it closes or sells. Transfers are free:
  - a Solana transaction costs a fraction of a cent;
  - Phoenix deposits are free, and its immediate withdrawals were free on the fork;
  - a withdrawal that waits in Phoenix's queue costs $0.50.
- **Left out:**
  - interest on the loan, funding, and JLP's yield;
  - the delay of Phoenix's withdrawal queue;
  - Kamino's price checks, which block new borrows while JLP's price is more than 10% from its TWAP (`docs/research/kamino-jupiter.md`, §0.2, B3).
- **Prices.** The venues do not price from Binance. Phoenix's mark is a median of its oracle, its book and an external perp, and Kamino uses Scope oracles. Both smooth one exchange's wicks. So the study runs twice:
  - with the venues seeing every Binance wick (pessimistic);
  - with them seeing only each minute's close (optimistic).

  Each cell of the liquidation tables shows both: "wicks / closes". The truth lies between, and the recommendations hold under both.

## Findings

### The hedge's margin is thin, so the band must be wide

The hedge's maintenance margin is 1.89% of its notional. A margin ratio of R therefore absorbs a rise of (R − 1) × 1.85% of the hedge's prices:

- 150% absorbs 0.9%;
- 600% absorbs 9.3%;
- 1200% absorbs 20%.

The hedge is 73.2% SOL, 12.1% ETH and 14.7% BTC. Its largest rises in 2024–2026:

| Within | Largest rise | Ratio that survives it |
|---|---|---|
| 1 minute | +5.1% (2025-12-31) | 376% |
| 5 minutes | +9.9% (2024-03-05) | 634% |
| 15 minutes | +12.9% (2025-03-02) | 793% |
| 1 hour | +17.0% (2025-03-02) | 1014% |
| 1 day | +28.6% (2026-02-06) | 1642% |

A check can only find what has already happened since the last one. So the band's minimum must cover the largest move within one check interval, plus the time the action takes to land. The simulation agrees with this table. Out of 144 windows, liquidated ("wicks / closes"):

| Band | 1× every minute | 1× every 5 min | 1× every 60 min | 2× every minute | 2× every 5 min | 2× every 60 min |
|---|---|---|---|---|---|---|
| A 130/150/200% | 114 / 83 | 131 / 124 | 134 / 134 | 132 / 104 | 141 / 136 | 144 / 144 |
| B 200/300/500% | 8 / 5 | 18 / 8 | 93 / 89 | 12 / 8 | 37 / 21 | 110 / 108 |
| C 300/450/750% | 0 / 0 | 3 / 1 | 11 / 9 | 0 / 0 | 10 / 2 | 26 / 22 |
| D 400/600/1000% | 0 / 0 | 0 / 0 | 2 / 1 | 0 / 0 | 2 / 0 | 8 / 5 |
| E 600/900/1500% | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| F 800/1200/2000% | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |

- **Band A is unworkable.** Even with checks every minute it was liquidated in 114 windows at 1× and 132 at 2×. With no autopilot at all, 130 windows are lost. The autopilot also returns margin above 200%, which a plain account keeps, so at 2× band A does worse than nothing.
- **D needs fast checks.** At 1× it survives checks up to every 15 minutes. At 2× it needs checks every minute: with 5-minute checks it was liquidated on 2025-10-10, the day of the October 2025 crash.
- **E and F survive every interval at both leverages.** E's lowest margin ratio, with checks every minute, was 457% (1× and 2×); with hourly checks, 213%.

### Checking less often saves little

Fewer checks mean fewer actions, but not many fewer. Band E at 1× made 7.7 actions per 30 days with checks every minute and 6.3 with hourly checks. The slower keeper needs a wider band, though, and the wider band costs more interest every day. A check costs nothing, so the keeper should check as often as it can read the accounts.

The scenario `checking_less_often_saves_little_and_risks_much` shows this on a path of +1% a minute for 12 minutes, with band D:

- every minute: 3 transfers;
- every 5 minutes: 2 transfers;
- every 15 or 60 minutes: liquidated.

### Narrow bands churn

A band can sit through a price swing from L to H without acting only if the hedge's loss over the swing fits inside the band. The loss is (H − L) of the notional, and it must fit between max × maintenance at L and min × maintenance at H. Otherwise the autopilot tops up on every rise and returns on every fall.

For a ±6% swing the loss is 12% of the notional. Band D has room for 9.8%, band F for 19.5%. In the scenario `a_whipsaw_wider_than_the_band_costs_transfers_and_a_wider_band_holds_still`, over 24 such swings:

- band D tops up 45 times and returns 24 times;
- band F does nothing.

On history, actions per 30 days with checks every minute:

| Band | A | B | C | D | E | F |
|---|---|---|---|---|---|---|
| 1× | 48.8 | 37.8 | 20.9 | 13.3 | 7.7 | 5.0 |
| 2× | 72.9 | 58.1 | 32.0 | 19.2 | 10.1 | 6.8 |

### What the margin costs

The margin on Phoenix is borrowed on Kamino. Averages per window with checks every minute:

| | D | E | F |
|---|---|---|---|
| 1×: Phoenix equity | $878 | $1,208 | $1,555 |
| 1×: Kamino debt | $965 | $1,294 | $1,642 |
| 2×: Phoenix equity | $1,556 | $2,229 | $2,736 |
| 2×: Kamino debt | $11,730 | $12,404 | $12,895 |

Each step from D to E to F adds $330–350 of debt at 1× and $490–670 at 2×. At a 10% borrow rate each step costs $33–67 a year per $10,000 of capital. A liquidation of the hedge costs far more:

- the slippage on the whole notional;
- the loss of the hedge at the worst moment;
- the exposure afterwards.

### The return threshold

The threshold keeps the autopilot from moving tiny amounts. A return repays the loan, so it never exceeds the debt. At 1× the debt is only the Phoenix margin, about $1,300 with band E. A large threshold then blocks many returns and leaves the excess on Phoenix above the band's maximum, which in effect widens the band.

An earlier run used $500.

- With band E at 1× it returned less often: 2.0 withdrawals per 30 days instead of 2.5. It also kept $50 more on Phoenix on average.
- With the narrow bands it hid their weakness. Band A at 1× with checks every minute was liquidated in 90 windows instead of 114.

The study uses $50 per $10,000, so that the band decides. As a setting, a threshold this small still filters dust. A transfer costs a fraction of a cent, and a queued withdrawal $0.50.

### The rule's limit: neutrality when Kamino cannot lend

In a rally the hedge loses, and the autopilot tops it up with money borrowed on Kamino. The JLP collateral gains as much in value as the hedge loses. But Kamino counts only 85% of the collateral's value toward the liquidation debt, while the debt rises by the full top-up. So every rally raises Kamino's utilization.

At 1× the utilization starts low, and no 30-day window ran into trouble. At 2× it opens at 71–75% of the liquidation debt, depending on the band, and a long rally reaches the trigger of 85%. The rule then deleverages in the owner's order. "Hedge first" closes part of the hedge and repays Kamino with the margin it frees: the account stays safe but is now long the crypto in its JLP.

Windows that ended with the hedge below 90% of JLP's crypto, with checks every minute:

| | C | D | E | F |
|---|---|---|---|---|
| 1× | 0 | 0 | 0 | 0 |
| 2× | 1 | 2 | 10 | 27 |

A wider band borrows more for margin, so at 2× it reaches the trigger sooner. That is why F ends unhedged more often than E.

One account at 2× with band F, held for the whole history:

```bash
cargo run --package ballast-backtest --release -- trace --strategy 2x --band F --every 1 --from 2024-01-01 --days 1035
```

- On 2024-02-29, after a two-month rally, Kamino reached 85.1% of its liquidation debt. The rule closed 86.2% of the hedge.
- When crypto fell in February 2026, the account was mostly unhedged leveraged JLP. The rule closed the rest of the hedge and sold $5,699 of JLP to repay Kamino.
- The net value ended at $7,132 of $10,000, before interest and yield.

"Collateral first" does not keep the account neutral either. Selling JLP leaves the shorts larger than the crypto in the JLP that remains.

A third order would keep it neutral: **sell a share of the JLP and close the same share of the hedge**, repaying Kamino with the proceeds and the freed margin. The account shrinks but stays hedged. This changes the decision rule, its settings, property tests, vectors and documents, so it is a decision for the project owner. The scenarios `at_the_borrow_cap_the_rule_closes_part_of_the_hedge_instead_of_topping_up` and `at_two_times_a_long_rally_makes_the_rule_close_part_of_the_hedge` pin the current behaviour. Until then:

- the interface should show the hedge ratio;
- the keeper should alert the owner when it leaves 90–110%.

### Without the autopilot

A plain account, which the venues simply liquidate, lost the hedge in 49 to 130 of 144 windows depending on the band. Even 1200% of maintenance, six times Phoenix's initial margin, lost it in 49 windows (1×). Each such loss leaves the JLP unhedged at the top of a rally. Avoiding that is what the product is for.

## Recommended settings

| Setting | Recommended | Why |
|---|---|---|
| Checks | every minute or faster; on every price update if the keeper can | free; a slower keeper needs a wider, more expensive band |
| Phoenix band | 600% / 900% / 1500% of maintenance | no liquidations at any interval at 1× and 2×; ~8–10 transfers a month |
| Kamino band | target 70%, trigger 85% of the liquidation debt | never liquidated; at 2× the trigger limits the rally the hedge can follow |
| Borrow cap | 50% LTV at 1×, 75% at 2× | room above the opening LTV for top-ups |
| Return threshold | about 0.5% of capital ($50 per $10,000) | filters dust without widening the band |
| Deleverage order | hedge first, until a proportional order exists | see the rule's limit |

A different check interval needs a different minimum. For a hedge rise m within one interval, the minimum should be well above 1 + m × (1 + mm) / mm, where mm is the hedge's maintenance share. The hedge's largest rises over each interval are in `docs/research/backtest-results.md`.

## How to run

```bash
make backtest-data
```

```bash
make backtest
```

`make backtest-data` fetches the prices (about 230 MB) into `crates/ballast-backtest/data/`. `make backtest` runs the study (about a minute and a half on 4 cores) and rewrites `docs/research/backtest-results.md`.

To see what the autopilot did in one configuration, with what the rule saw before each action:

```bash
cargo run --package ballast-backtest --release -- trace --strategy 2x --band E --every 1 --from 2025-10-01 --days 30
```
