# The strategies through the crashes and rallies of 2021–2026

Date: 2026-12-05. Question: with its default settings, does each strategy below survive the historical crashes? And what must each strategy's owner be told?

The numbers below come from `docs/research/crash-scenarios-results.md`, which `make backtest-crashes` generates. The code is `crates/ballast-backtest`:

- the strategies and their defaults: `src/strategies.rs`;
- the episodes: `src/episodes.rs`;
- the runs: `src/crashes.rs`;
- the scenario tests, which pin every claim below: `tests/history.rs`.

## Answer

- **When the venues see each minute's close, no strategy was liquidated, in any of 16 episodes.** The defaults were used throughout, with the autopilot checking every minute.
- **When the venues see every Binance wick, only May 19–20, 2021 liquidates.** Five of the seven strategies were liquidated there. Four one-minute wicks of SOL did it, of 14% to 25%, and three of them were gone by the minute's close (see [May 19–20, 2021](#may-1920-2021-four-one-minute-wicks)). `jlp-1x` survived even those, with its margin down to 197% of maintenance.
- **The venues smooth one exchange's wicks, so the truth lies between.** Phoenix's mark is a median of its oracle, its book and an external perp. Nothing proves that a wick which closes within its minute would reach it.
- **Surviving every wick costs interest.** A Phoenix band of 1000% / 1500% / 2500% of maintenance survives every wick of every episode. It needs more borrowed margin: `lst`'s average debt over the episodes is $5,874 instead of $4,490. Whether to pay for that is a decision for the project owner. The yield backtest prices it: in 2024–2026, about 0.7–0.9% of `lst`'s capital a year, with its hedge cut three times as often (`docs/research/yield-backtest.md`).
- **A keeper that falls minutes behind is not safe.** With checks every five minutes, May 2021 liquidated six of the seven strategies, `jlp-1x` among them. A one-minute rise of SOL on 2021-09-07 then liquidated two of the SOL-only shorts again. The keeper checks every 30 seconds, and its health check fails when an account goes unchecked for a minute (ADR 0012).
- **Without the autopilot every strategy was liquidated in 9 to 12 of the 16 episodes.**
- **Long rallies cut the hedge (the rule's limit).** When Kamino cannot lend more, the rule closes positions, and a hedged account ends long. `jlp-1x` kept 37% of its hedge in SOL's rallies of 2021 and 2023. `jlp-2x` lost all of it in four rallies, and `lst` lost most of it in three. This adds evidence for the proportional deleverage, a decision still open.
- **For a trading account the borrow cap is the stop-loss.** The autopilot keeps adding margin borrowed on Kamino, so a trade that keeps losing costs up to the borrow cap: 70% of the capital with USDC. Without the autopilot, Phoenix would have liquidated the posted margin, about a third of the capital. The owner must be told this before opening.
- **`lst`, and a trading account on JitoSOL or USDC, cannot open today.** `open_kamino` pins the JLP market. Opening them needs a change to the program, with an ADR.

## What was replayed

**The strategies.** Each opens with $10,000 of the owner's money:

| Key | Strategy | Collateral on Kamino | Positions on Phoenix | Borrow cap |
|---|---|---|---|---|
| `jlp-1x` | JLP without SOL price | JLP in the JLP market | short every SOL, ETH and BTC in the JLP | 50% LTV |
| `jlp-2x` | JLP without SOL price | JLP at 2× | the same | 75% LTV |
| `lst` | JitoSOL without SOL price | JitoSOL in the main market | short its SOL | 60% LTV |
| `trade-jlp-long`, `trade-jlp-short` | trading account | JLP | long or short $10,000 of SOL | 50% LTV |
| `trade-usdc-long`, `trade-usdc-short` | trading account | USDC in the main market | long or short $20,000 of SOL | 70% LTV |

A trading account has no template of positions, so the tests take four typical ones.

Each borrow cap leaves room above the opening LTV for top-ups. It is also below the trigger of the Kamino band, 85% of the liquidation threshold, so at the cap the rule closes positions before Kamino needs to step in. 2× JLP is the exception. It opens at 61–64% LTV, too close to the trigger at 72.25% to leave room for top-ups below it, so its cap of 75% is above the trigger (`docs/research/backtest.md`).

**The settings.** The defaults of `docs/research/backtest.md`, for every strategy:

- the Phoenix band is 600% / 900% / 1500% of maintenance, and the account opens at the target;
- the Kamino band has a target of 70% and a trigger of 85% of the liquidation debt;
- the return threshold is $50;
- slippage is 0.5%;
- positions are reduced before collateral is sold;
- the autopilot checks every minute.

The comparisons replay checks every five minutes, no autopilot, and two wider bands: 800% / 1200% / 2000% and 1000% / 1500% / 2500%.

**The episodes.** These are 16 windows of 30 to 90 days, from the crash of May 2021 to that of February 2026. They include:

- the large crashes since 2021: May 2021, Terra, FTX, August 2024, October 10 2025, February 2026, and others;
- the long rallies, which test hedges hardest: SOL's rallies of 2021 and 2023, early 2024, and the US election of 2024.

The table in the results lists each episode with SOL's largest move within a minute and within a day. Each episode opens a fresh account at its first minute's closes.

**The data.** Binance spot 1-minute klines of SOLUSDT, ETHUSDT and BTCUSDT from September 2020 to October 2026: 3,242,880 minutes. `fetch_prices.py` checks every archive against Binance's published checksum. Nothing is committed.

**The models** are those of `docs/research/backtest.md`, with two additions:

- **Kamino's main market,** read on mainnet at slot 477,581,469 on 2026-12-05:
  - JitoSOL as collateral has an LTV of 65% and a liquidation threshold of 73%;
  - USDC as collateral has an LTV of 80% and a liquidation threshold of 90%;
  - both have a close factor of 10% and full liquidation from 95%;
  - the liquidation bonus is 1–10%: JitoSOL's reserve allows up to 15% and USDC's 10%, and the tighter bound applies.
- **JitoSOL is 1.3091 SOL,** its exchange rate on 2026-10-31. Over a window, staking raises it by about 0.02% a day; the model leaves that out.

## Findings

### May 19–20, 2021: four one-minute wicks

On May 19, 2021, as China's mining ban hit, SOLUSDT on Binance printed wicks far beyond its closes. The defaults' liquidations under wicks all come from these minutes:

| Minute (UTC) | Close before | Extreme within the minute | Close | Liquidated |
|---|---|---|---|---|
| 05-19 11:34 | $43.05 | high $49.19 (+14.3%) | $43.08 (+0.1%) | `jlp-2x`, `trade-jlp-short`, `trade-usdc-short` |
| 05-19 12:51 | $33.38 | high $41.56 (+24.5%) | $33.29 (−0.3%) | none here; `jlp-2x` opened on May 18 (below) |
| 05-19 12:55 | $31.46 | low $26.50 (−15.8%) | $29.86 (−5.1%) | `trade-usdc-long` |
| 05-20 17:01 | $45.14 | high $53.00 (+17.4%) | $50.97 (+12.9%) | `lst` |

Band E's margin absorbs a jump of about 15.7% of SOL from its target of 900%, and about 9.8% from its minimum of 600%. A check every minute cannot help within a minute. Whether an account survived came down to where its margin stood when the wick came. That is why the accounts did not all fall on the same minute.

Opened on May 18 instead, `jlp-2x` came through 11:34 and was liquidated at 12:51:

```bash
cargo run --package ballast-backtest --release -- trace --strategy jlp-2x --every 1 --from 2021-05-18 --days 2 --data crates/ballast-backtest/data-history
```

- **`trade-usdc-long` reached its borrow cap first.** It topped up Phoenix all the way down the fall, from $41.62 to $31.46 in an hour and a half. Then Kamino could lend only $82 more. The next minute's wick to $26.50 took the account from about 610% of maintenance.
- **`jlp-1x` survived.** Its hedge is 73% SOL, 12% ETH and 15% BTC. ETH and BTC moved less in those minutes, and Phoenix's margin is shared. Its lowest ratio was 197% of maintenance, at 17:01 on May 20. It was close.
- **At closes, all seven survived.** The real venues would have seen something between the closes and the wicks. Phoenix marks at the median of its oracle, its book and an external perp; Kamino prices through Scope. A median of three sources is unlikely to follow one exchange's wick that is gone within the minute. But nothing in this backtest proves it.

### What surviving every wick costs

With checks every minute and the venues seeing every wick, over the 16 episodes:

| Strategy | Band E (default) | 800/1200/2000% | 1000/1500/2500% | Average debt: E → 1000/1500/2500% |
|---|---|---|---|---|
| `jlp-1x` | survives | survives | survives | $2,939 → $3,503 |
| `jlp-2x` | May 2021 | survives | survives | $12,116 → $13,555 |
| `lst` | May 2021 | May 2021 | survives | $4,490 → $5,874 |
| `trade-jlp-long` | survives | survives | survives | $1,897 → $2,623 |
| `trade-jlp-short` | May 2021 | survives | survives | $3,599 → $4,297 |
| `trade-usdc-long` | May 2021 | survives | survives | $3,596 → $4,721 |
| `trade-usdc-short` | May 2021 | May 2021 | survives | $4,061 → $4,846 |

The extra debt is margin parked on Phoenix, and it earns nothing there. At a 10% borrow rate, `lst`'s extra $1,400 costs about $140 a year per $10,000, about 1.4% of the capital a year. The episodes overweight rallies, when the margin grows; in calm months the difference is the margin's alone, about $1,200 for `lst`.

A wider band also ends with the hedge cut more often at 2× (`docs/research/backtest.md`, the rule's limit). This makes the band a trade-off, not a free gain in safety.

**Decision for the project owner:** the Phoenix band for books that are all SOL (`lst`, and trading accounts with SOL positions). The options:

- keep band E, accepting the May 2021 wicks as the one known failure;
- take 1000% / 1500% / 2500% and pay the interest above.

The yield backtest gives the net yield with each (`docs/research/yield-backtest.md`, "What the wider band costs"). In 2024–2026, `lst`'s median 90-day window earned 6.7% a year with band E and 5.0% with 1000% / 1500% / 2500%. With the wider band, 6 windows of 30 ended with the hedge cut instead of 2.

### A keeper that falls behind

With checks every five minutes and the venues seeing wicks:

- May 2021 liquidated six of seven strategies, `jlp-1x` included, at 05-20 17:01.
- SOL's rise of 9.2% within a minute on 2021-09-07 liquidated `lst` and `trade-jlp-short`.

At closes, nothing was liquidated. The keeper checks every account every 30 seconds, and its `/health` fails when one goes unchecked for a minute (ADR 0012). These runs are why that alert must page someone.

### Without the autopilot

A plain account, which nobody tops up, was liquidated in:

| `jlp-1x` | `jlp-2x` | `lst` | `trade-jlp-long` | `trade-jlp-short` | `trade-usdc-long` | `trade-usdc-short` |
|---|---|---|---|---|---|---|
| 9 of 16 | 11 of 16 | 9 of 16 | 12 of 16 | 9 of 16 | 12 of 16 | 9 of 16 |

The numbers are the same at closes and at wicks. With the autopilot, at closes, none was liquidated.

### The rule's limit: hedges cut in long rallies

In a rally, the shorts lose, and the autopilot tops them up with money borrowed on Kamino. The collateral gains in value as much as the shorts lose, but Kamino lends only part of that gain, while the debt grows by the whole top-up. Sooner or later the rule meets the borrow cap or Kamino's trigger. It then closes positions to free margin and repay Kamino. The account is safe, but no longer neutral.

Share of the collateral's crypto still shorted at the end, with checks every minute (wicks):

| Episode | `jlp-1x` | `jlp-2x` | `lst` |
|---|---|---|---|
| SOL's rally of 2021 (SOL $25 → $215) | 37% | 0% | 38% |
| SOL's rally of 2023 (SOL $21 → $120) | 38% | 0% | 0% |
| Early 2024 (SOL +126%) | 100% | 0% | 27% |
| The US election (SOL +70%) | 100% | 0% | 100% |

`lst` meets its cap when SOL has risen by about 80–100% from the opening, because its short is the whole collateral. `jlp-1x` shorts 62% of its JLP, so it lasts longer.

The account's value does not suffer in the rally itself: an account that stops hedging is long into a rally. The risk comes when the rally reverses.

- **`jlp-2x` lost 5.7%** in the US election episode.
- **`lst` sold collateral.** After the 2023 rally SOL fell 16% in two days. By then `lst` was unhedged JitoSOL with USDC debt, and the rule sold $5,556 of collateral to repay Kamino. The program has no instruction for that sale (ADR 0009): the keeper would alert the owner instead.
- **Kamino came close.** `lst`'s Kamino utilization reached 89.9% of the liquidation debt.

A proportional deleverage would keep these accounts neutral: sell a share of the collateral and close the same share of the positions. It still awaits the project owner's decision (`docs/research/backtest.md`, the rule's limit). The scenario test `the_hedge_is_cut_only_in_long_rallies` pins the current behaviour.

### Trading accounts: the borrow cap is the stop-loss

A trading account's positions are the owner's bet, so a hedge cannot protect it. The autopilot defends the positions with margin borrowed against the collateral until the borrow cap. So a trade that keeps losing costs up to the cap:

| Episode | Account | With the autopilot | Without it |
|---|---|---|---|
| SOL's rally of 2021 | `trade-usdc-short` | −70.0% | −33.3% |
| FTX's collapse | `trade-usdc-long` | −69.8% | −36.8% |
| FTX's collapse | `trade-jlp-long` | −68.2% | −46.9% |

Without the autopilot, Phoenix liquidates the posted margin, and the rest of the collateral stays. With it, the position survives until the cap, and it recovers only if the price comes back. The owner must know before opening that the borrow cap is the most they can lose on the positions. For the trading account's risk disclosure and template, two points:

- say this plainly;
- consider a lower default cap for trading accounts, or ask the owner to choose one.

The scenario test `a_losing_trade_costs_up_to_the_borrow_cap` pins this.

## Limits

- **The venues are today's, and several did not exist before 2023.** The episodes of 2021–2022 ask what today's venues, with today's parameters, would have done at those prices. JLP's composition is fixed at its measurement of 2026-12-03 (`docs/research/backtest.md`).
- **Wicks versus closes.** One exchange's prices stand in for the venues' marks. Both extremes are shown; the truth lies between.
- **Parameters change over time.** Kamino's parameters are those of 2026-12-05. JitoSOL's liquidation threshold in the main market was 55% in 2024, for example (Kamino's daily history, `fetch_rates.py`).
- **No depegs.** Prices are quoted in USDT and USDC counts as $1, so USDC's weekend at $0.87 in March 2023 is not modelled. JitoSOL is a fixed amount of SOL. A discount of JitoSOL to SOL is not hedged by a short of SOL: it would cost the owner, and raise Kamino's LTV.
- **No income.** Interest, funding and the collateral's yield are left out here. They belong to the yield backtest (`docs/research/yield-backtest.md`).
- **Sales of collateral run in the backtest.** The program cannot make them (ADR 0009): where the rule would sell, the keeper alerts the owner.
- **USDC against USDC is not checked on Kamino.** A trading account on USDC borrows USDC against USDC, both in the main market's USDC reserve. Whether klend lends that way is to be checked on the fork, with the program change that opens the main market.
- **Liquidations are harsher than the venues'.** Phoenix liquidates step by step and can transfer positions. The model closes everything at the minute's worst prices and charges 0.5%.

## How to run

```bash
make backtest-data backtest-history
```

```bash
make backtest-crashes
```

`make backtest-history` fetches the prices of 2020–2023 (about 260 MB) into `crates/ballast-backtest/data-history/`. `make backtest-crashes` runs the scenario tests, then the report, in under half a minute.

To see what the autopilot did, with what the rule saw before each action, trace any strategy by its key. Prices before 2024 come from `--data crates/ballast-backtest/data-history`:

```bash
cargo run --package ballast-backtest --release -- trace --strategy lst --every 1 --from 2021-05-05 --days 45 --data crates/ballast-backtest/data-history
```

`--band A..F` replaces the Phoenix band, and `--marks closes` shows the venues only each minute's close.
