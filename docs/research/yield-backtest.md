# What the strategies earned, 2024–2026

Date: 2026-12-05. Question: with its default settings, what would each strategy of the crash scenarios have earned, and from what? And what does the wider Phoenix band cost, which the crash scenarios left to the project owner (`docs/research/crash-scenarios.md`)?

The numbers below come from `docs/research/yield-backtest-results.md`, which `make backtest-yields` generates. The code is `crates/ballast-backtest`:

- the rates and their checks: `fetch_rates.py`, `src/rates.rs`;
- what a hold earned, by where it came from: `src/income.rs`;
- the holds: `src/yields.rs`;
- the tests, which pin every claim below: `tests/yields.rs`;
- a second measure of the collaterals' own yields: `own_yields.py`.

## Answer

- **Nothing was liquidated.** Each strategy was held 30 times for 90 days, and once over all 976 days, from 2024-02-28 to 2026-10-31. The defaults were used throughout, with the autopilot checking every minute and the venues seeing each minute's close.
- **`jlp-1x` earned 19.6% a year in the median window, mostly from JLP's own yield.** The pool's fees and its traders' losses gave 15.2%, funding 1.8%, and borrowing cost 0.8%. 2 of 30 windows lost money.
- **The yields fell year by year.** `jlp-1x`'s median window earned 42.3% a year in windows that start in 2024, 16.8% in 2025 and 6.6% in 2026. JLP's yield beyond its delta fell from 56.7% a year in 2024 to 16.6% and 9.7%. Funding fell too. A help page that quotes the median of the whole span promises three times what 2026 paid.
- **2× adds little, and cuts the hedge.** `jlp-2x`'s median window earned 24.7% a year against 19.6% for `jlp-1x`. The second JLP earns as much as the first, but the loan that buys it costs 9.7% a year. 6 of 30 windows at 2× ended with the hedge cut, against none at 1×. Over all 976 days, 2× made $3,973 and 1× made $7,277.
- **`lst` lives on funding.** Its median window earned 6.7% a year: staking 6.3%, funding 2.2%, borrowing −1.1%. Funding paid it 9.3% a year in the median window that starts in 2024, and was below zero in 2025 and 2026. Without Binance's interest part of funding, which Phoenix may not pay, the median window lost 2.7% a year.
- **A trading account's result is its bet.** The trading accounts' totals follow SOL, from −281% to +603% a year. Their yield is small next to that: USDC on Kamino earned 4.8% a year in the median window, the borrowed margin cost 1–3%, and funding cost the longs and paid the shorts.
- **Held without a rebuild, the hedges go, and money follows.** Over all 976 days, each hedged strategy lost part or all of its hedge in a rally, and nothing rebuilt it:
  - `lst` closed 63.5% of its short on 2024-03-18, at SOL $194, and the rest on 2026-02-05, at $82. It ended $5,039 down, half its capital.
  - `jlp-2x` closed all its shorts within two weeks.
  - `jlp-1x` closed 35% in November 2024. It still made $7,277, from JLP's own yield.

  This is new evidence for the proportional deleverage, and for alerting the owner when the hedge leaves 90–110% (`docs/research/backtest.md`, the rule's limit).
- **A wider band costs 0.3–0.7% a year at the median, and cuts more often.** For `lst`, the band 1000% / 1500% / 2500% raised the median cost of borrowing from 1.1% to 2.0% a year. 6 windows ended with the hedge cut instead of 2. For `jlp-2x` a wider band is dangerous: it borrows more for margin and opens closer to Kamino's trigger. In the window from 2024-12-24, the rally of January 2025 cut its hedge before the crash that followed. With 800% / 1200% / 2000% that window lost 53% of the capital in 90 days; the default band kept the hedge whole and made money. Over the whole span, never rebuilt, the wider bands ended better; a single path is decided by when its cuts came.
- **The JLP figures carry a hedge error.** The backtest hedges what the pool holds, at its weights of 2026-12-03: SOL 45.6%. JLP's price follows less SOL than that when its traders are long: 0.19 per dollar of JLP in 2024, 0.36 in 2025, 0.45 in 2026. The app sizes the hedge from the same weights of 2026-12-03 (`JLP_WEIGHTS` in `packages/sdk/src/risk/market.ts`), not from that delta. One window can be off by a tenth of the capital.

## What was held

**The strategies** are those of the crash scenarios, with the same defaults and $10,000 each:

| Key | Strategy | Collateral on Kamino | Borrowed in | Positions on Phoenix | Own yield of the collateral |
|---|---|---|---|---|---|
| `jlp-1x` | JLP without SOL price | JLP | JLP market | short every SOL, ETH and BTC in the JLP | the pool's fees and its traders' losses |
| `jlp-2x` | JLP without SOL price | JLP at 2× | JLP market | the same | the same, twice |
| `lst` | JitoSOL without SOL price | JitoSOL | main market | short its SOL | staking |
| `trade-jlp-long`, `trade-jlp-short` | trading account | JLP | JLP market | long or short $10,000 of SOL | the pool's |
| `trade-usdc-long`, `trade-usdc-short` | trading account | USDC | main market | long or short $20,000 of SOL | none |

The defaults are those of `docs/research/backtest.md`: the Phoenix band 600% / 900% / 1500% of maintenance; the Kamino band with a target of 70% and a trigger of 85% of the liquidation debt; the strategy's borrow cap; the return threshold of $50; 0.5% per reduction; positions reduced before collateral is sold.

**The holds.**

- **Windows.** 30 windows of 90 days, one starting every 30 days from 2024-02-28. That is the first full day of Kamino's JLP market. The last window ends on 2026-10-31. Windows overlap, so they are about ten independent samples, not 30.
- **The whole span.** One hold of 976 days per strategy, never rebuilt.
- **The bands.** Every hold is replayed with the default band and with the two wider bands of the crash scenarios.

Each hold opens a fresh account at its first minute's closes. The autopilot checks every minute. The venues see each minute's close: the wicks are the crash scenarios' subject, and they decide survival, not yield.

## How the income is counted

Each hold replays the account as the crash scenarios do. It records the account at every hour's start: the collateral's tokens, the debt, each position's notional, the net value and what reductions have cost. The income is counted beside the run, from these snapshots, in seven parts:

| Part | What it is | How it is counted |
|---|---|---|
| Prices | The change in the account's value at the models' prices, before costs. For a hedged account, what the hedge did not cover; for a trading account, what its positions made. Zero for a full hedge. | Net value at the end, less at the start, plus costs. |
| Collateral | The token's own yield beyond its basket. | Kamino's price of the token at each day's end, scaled to the model's basket at the hold's start, less the basket's change. Counted on the tokens held at the day's start. Nothing for USDC. |
| Supply | Kamino's interest on the collateral. | Each hour, on the collateral at the hour's start, at the supply rate of the last day that ended before the hour. |
| Borrow | Kamino's interest on the debt. | The same, on the debt, at the borrow rate. |
| Funding | Funding on the positions. | At each Binance payment within the hold, on the notional of the last snapshot at or before it. Shorts receive a positive rate. |
| Funding baseline | The part of funding at Binance's interest rate, 0.01% every 8 hours. | The same, at that rate. |
| Costs | What reductions and sales paid: 0.5% of what they closed or sold. | From the run. |

The total is the sum of the parts. A part a year is the part as a share of the account's value as it opened, times 365 over the hold's days, not compounded, rounded down.

Interest and funding are never fed back into the run. The debt does not grow with its interest, and the collateral does not grow with its yield. So the runs are the same as in the crash scenarios, and every part can be read on its own. The cost of this is in [Limits](#limits).

**The rates.** `fetch_rates.py` takes them from two sources, and `src/rates.rs` checks every file against the manifest's SHA-256 and refuses a gap:

- **Kamino's API** gives each reserve's history, day by day: borrow and supply APY, and the token's price. Kamino labels each row with the day's start and gives the values at its end. Its SOL price matches Binance's close at the next midnight to 0.12% (median) and the close at the label's own midnight only to 2.3%; the test `kamino_gives_each_day_its_end` pins this. So a rate is used only from the end of its day: the backtest never uses a rate before it was known. APYs are kept as continuous rates, ln(1 + APY), so that interest over any stretch is the rate times its length. The JLP market's history starts on 2024-02-27, the main market's on 2024-01-01; no day is missing.
- **Binance's funding archives** are checked against Binance's published SHA-256. They hold 3,105 payments per asset, every 8 hours, to 2026-10-31 16:00.

Kamino's rates spike. USDC's borrow APY in the JLP market reached 83% on one day, and in the main market 43%. The backtest pays the spikes at daily resolution; it misses those within a day.

## Findings

### JLP without SOL price

The median window, a year:

| | Total | JLP's own yield | Funding | of which the baseline | Borrow |
|---|---|---|---|---|---|
| `jlp-1x` | 19.6% | 15.2% | 1.8% | 6.5% | −0.8% |
| `jlp-2x` | 24.7% | 30.0% | 2.7% | 12.1% | −9.7% |

The medians of the parts do not add up to the median total.

**The yield is JLP's own.** A hedged JLP keeps what the pool earns beyond its holdings: its fees and its traders' losses. Funding adds little: Binance's rates on SOL, ETH and BTC averaged close to their interest part in 2024 and below it since. The loan pays only for Phoenix's margin at 1×: 0.8% a year.

**It fell year by year.** The median window, a year, by the year it starts:

| | 2024 | 2025 | 2026 |
|---|---|---|---|
| `jlp-1x` | 42.3% | 16.8% | 6.6% |
| `jlp-2x` | 60.6% | 30.4% | 8.0% |
| `lst` | 14.0% | 3.8% | 3.0% |

`own_yields.py` measures JLP's yield another way: it regresses JLP's daily return on those of SOL, ETH and BTC, one year at a time. What JLP earned beyond its delta was 56.7% a year in 2024, 16.6% in 2025 and 9.7% in 2026. The two measures agree.

**2× pays for its loan.** The second JLP doubles the own yield. The loan that buys it costs 9.7% a year in the JLP market, whose USDC borrow rate swung between a few percent and 83%. The median window gains 5.1% a year over 1×, and in 2026 only 1.4%. At 2× the account opens at 71% of Kamino's liquidation debt, 14 points below the trigger. A rally reaches the trigger, and the rule cuts the hedge: in 6 of 30 windows, against none at 1×. Held over the whole span, 2× made $3,973 against $7,277 at 1×.

**The hedge error.** The model's basket holds the SOL, ETH and BTC that the pool held on 2026-12-03, and the backtest hedges exactly that. But the pool is the other side of its traders' positions. When they are long SOL, JLP's price follows less SOL than the pool holds. The app sizes its hedge from the same fixed weights (`JLP_WEIGHTS`), so a live account is exposed to the same error. `own_yields.py` estimates the delta:

| Year | Days | JLP beyond its delta, a year | SOL | ETH | BTC | R² |
|---|---|---|---|---|---|---|
| holdings, 2026-12-03 | | | 0.456 | 0.076 | 0.092 | |
| 2024 | 308 | 56.7% | 0.192 | 0.081 | 0.016 | 0.78 |
| 2025 | 365 | 16.6% | 0.358 | 0.078 | 0.132 | 0.98 |
| 2026 | 304 | 9.7% | 0.450 | 0.069 | 0.154 | 0.97 |

In 2024 the backtest shorts more than twice the SOL that JLP followed. The difference lands in "Collateral", the token's price against the basket. In a single window it can dominate. From 2024-08-26, SOL rose 60%. JLP rose less than its holdings, and the over-hedge lost about a tenth of the capital: `jlp-1x` shows −41.7% a year for that window. The test `jlp_hedged_at_its_holdings_misses_its_delta` pins this. The error cancels out across windows as SOL goes up and down, so the medians are a fair estimate. No single window is.

### JitoSOL without SOL price

The median window earned 6.7% a year:

- staking 6.3%;
- funding 2.2%;
- borrowing for Phoenix's margin −1.1%.

**Staking.** `own_yields.py` reads it from JitoSOL's price in SOL on Kamino: 7.9% a year in 2024, 7.6% in 2025, 5.2% in 2026 to October. Kamino's daily prices of JitoSOL and SOL move against each other by about 0.1% a day, and at most 1.4%. A 90-day window's staking is therefore uncertain by a fraction of a percent of the capital.

**Funding decides.** Funding on `lst`'s short, in the median window that starts in each year: 9.3% of the capital a year in 2024, −0.2% in 2025, −0.6% in 2026. In 2026 `lst` earned 3.0% a year: staking less borrowing, minus a little funding. Without Binance's interest part of funding, the median window lost 2.7% a year. A warning when funding or the total turns negative would not be an edge case. It is `lst`'s normal state since 2025.

### The trading accounts

A trading account's total is its bet. Over 90-day windows, the accounts made from −281% to +603% a year. Their yield is in the other parts, at the median:

| | Collateral's yield | Supply | Borrow | Funding | of which the baseline |
|---|---|---|---|---|---|
| `trade-jlp-long` | 15.2% | 0 | −1.5% | −1.4% | −10.1% |
| `trade-jlp-short` | 15.2% | 0 | −1.3% | 2.2% | 9.8% |
| `trade-usdc-long` | 0 | 4.8% | −3.1% | −2.6% | −17.7% |
| `trade-usdc-short` | 0 | 4.8% | −2.1% | 3.4% | 16.8% |

The margin the autopilot keeps on Phoenix is borrowed. It cost 1.3–1.5% of the capital a year in the JLP accounts, and 2.1–3.1% in the USDC accounts, whose positions are twice as large. On a large long, funding weighs more. Binance's interest part alone, 0.01% every 8 hours, would have cost the long of $20,000 17.7% of the capital a year at the median. The rest of Binance's funding gave most of it back, and the long paid 2.6%. How Phoenix's funding will split is not known ([Limits](#limits)).

### Held for 976 days, never rebuilt

| | Made | A year | Prices, a year | Positions kept at the end |
|---|---|---|---|---|
| `jlp-1x` | $7,277 | 27.2% | −9.6% | 65% |
| `jlp-2x` | $3,973 | 14.9% | −22.0% | 0% |
| `lst` | −$5,039 | −18.8% | −21.8% | 0% |

Every hedged strategy met its cap or Kamino's trigger in a rally, and the rule closed shorts:

- **`lst`** closed 63.5% of its short on 2024-03-18, at SOL $194.42, three weeks after it opened at $108.45. From then on it was mostly long JitoSOL with USDC debt. When SOL fell, the debt was too large for the collateral: on 2026-02-05, at $82.22, the rule closed the rest of the short and sold $1,689 of collateral. It ended down $5,039, half its capital.
- **`jlp-2x`** closed all of its shorts on 2024-03-13, at SOL $160.81. It then sold collateral twice: $7,114 at SOL $121.00 in April 2024, and $3,703 at $80.62 in February 2026. JLP's own yield carried it to a gain.
- **`jlp-1x`** closed 34.8% on 2024-11-21, at SOL $258.46, at its borrow cap of 50%. It lost 9.6% a year on prices and gained 38.2% a year from JLP.

The test `held_without_a_rebuild_the_hedges_go` pins these.

The windows show strategies that start again every 30 days; the whole span shows one that nobody touches. A real account lies between: the app shows how much of the collateral's crypto the shorts cover, and warns below 95% (`HEDGE_WARN_BPS` in `apps/web/src/account.ts`); nothing notifies the owner of it. The owner can rebuild the hedge, but at the borrow cap only by adding money or selling collateral. The proportional deleverage would do that sale itself: sell a share of the collateral and close the same share of the hedge. It is still the project owner's decision (`docs/research/backtest.md`, the rule's limit). These runs show what going without it can cost: once its hedge was cut, `lst` lost 21.8% of its capital a year on prices, and half of it over 2024–2026.

### What the wider band costs

The median window, a year, with each band:

| | Band | Total | Borrow | Difference from the default | Windows ending cut | Worst window |
|---|---|---|---|---|---|---|
| `lst` | 600/900/1500% (default) | 6.7% | −1.1% | | 2 of 30 | −35.8% |
| | 800/1200/2000% | 6.5% | −1.5% | −0.4% | 3 of 30 | −78.0% |
| | 1000/1500/2500% | 5.0% | −2.0% | −0.7% | 6 of 30 | −35.7% |
| `jlp-2x` | 600/900/1500% (default) | 24.7% | −9.7% | | 6 of 30 | −51.2% |
| | 800/1200/2000% | 31.4% | −9.7% | −0.4% | 12 of 30 | −216.5% |
| | 1000/1500/2500% | 33.9% | −9.9% | −0.7% | 16 of 30 | −159.0% |

A difference is each window's total with the band less the same window's with the default, and the column gives its median. It is not the difference of the medians: for `jlp-2x` the median total rises with the band, while the median window loses.

A wider band keeps more margin on Phoenix, all of it borrowed. That costs interest, and it uses the Kamino headroom the rule needs in a rally:

- **`lst`.** With 1000% / 1500% / 2500% it pays 0.9% a year more interest, its median window earns 0.7% a year less, and 6 windows end cut instead of 2. The window from 2024-09-25 shows what a cut costs. With 800% / 1200% / 2000%, the rule closed 53.7% of the short on 2024-11-22, at SOL $253.57, and by the window's end SOL was back at $190. The window lost 19% of the capital in 90 days (−78.0% a year). With the default band it kept its hedge whole and was `lst`'s best window, +19.2% a year.
- **`jlp-2x`** opens at 75% of Kamino's liquidation debt with 800% / 1200% / 2000%, against 71% with the default. In the window from 2024-12-24, SOL rose from $190 to $266 by 2025-01-18, when the rule closed 92% of the hedge; it closed the rest on 2025-02-03. SOL went on to $296 the next day, and then fell to $112 by 2025-03-11. The window lost 53% of the capital in 90 days, counting JLP's own yield and the interest; at the models' prices, the account's value fell by two thirds. With the default band it kept its hedge and ended with a gain. The test `a_wider_band_cuts_2x_jlp_before_the_crash_of_2025` pins this.

**Over the whole span the wider bands ended better.** Never rebuilt, `lst` lost 9.0% and 6.9% a year with the wider bands, against 18.8% with the default; `jlp-2x` made 27.3% and 42.7% a year, against 14.9%. Each run cut its hedge at another moment and by another share. With 800% / 1200% / 2000%, `lst` closed 48.3% of its short on 2024-03-15 and kept the rest to the end. With the default it closed 63.5% three days later, and the rest at SOL $82 in February 2026. A single path is one draw, decided by its cuts; the 30 windows are the measure.

**For the project owner's decision on the band for books that are all SOL** (crash scenarios): the widest band survives every wick of 2021–2026. In the windows of 2024–2026 it would have cost `lst` about 0.7–0.9% a year, a tenth of its yield, and cut its hedge three times as often. It should not reach `jlp-2x`, whose windows ended cut 16 times in 30 with it, against 6.

## For the templates and the help

These are inputs for the strategies' templates, help and yield calculation. They are not decisions.

- **Quote the recent regime, not the whole span.** `jlp-1x` earned 6.6% a year in windows that start in 2026, against a median of 19.6%. `lst` earned 3.0%. The help should show the yield by year, or the last twelve months, with the parts.
- **Show the parts.** The backtest's split is a usable model: the collateral's own yield, Kamino's supply interest, the borrow interest including the margin parked on Phoenix, funding, and reductions' costs. For `lst` funding is the sign of the total.
- **`lst` must warn about funding.** Since 2025 SOL's funding has been about zero or below. A warning when funding or the total turns negative would have been on most of the time.
- **2× needs its own disclosure.** At the median it added 5% a year in 2024–2026 and 1.4% in 2026, and it cut the hedge in a fifth of the windows. A template should not default to it.
- **The hedge can be cut.** Say before opening that a long rally can close part of the hedge, that the account is then long, and that the app will ask the owner to rebuild it.
- **A trading account's borrow cap is its stop-loss** (crash scenarios), and its margin costs interest even when no position needs it.

## Limits

- **Phoenix has no history.** It launched in late 2026, so Binance's funding stands in. Phoenix pays funding every hour, by a formula not yet known. The baseline shows the share of Binance's interest part; without it, what remains is the premium beyond Binance's clamp, which is only a rough guide.
- **JLP's hedge is sized from its weights of 2026-12-03,** not from its delta of the day, so single JLP windows carry an error of up to a tenth of the capital (above). The app sizes it from the same weights. The medians and `own_yields.py` agree on the trend.
- **Income is not fed back.** The venues see the models' prices, so Kamino values JLP without its yield. By October 2026 the real JLP was worth about twice the model's basket. The debt does not grow with its interest either, and the hedge of `lst` does not grow with staking. Over 90 days these are a few percent. Over the whole span, JLP's real collateral would have left the account much more room at Kamino, and the JLP strategies' cuts would have come later. `lst`'s cut came three weeks in, so it would not have changed.
- **Daily rates.** Kamino's rates are those at each day's end; spikes within a day are missed.
- **Overlapping windows.** 30 windows of 90 days every 30 days are about ten independent samples.
- **Today's parameters.** Kamino's LTVs and Phoenix's margin are those of 2026-12, applied to 2024. JitoSOL's liquidation threshold in the main market was 55% in 2024, for example.
- **What is left out.** Phoenix's trading fees, the keeper fee (none in this version, ADR 0009), transaction fees, and the delay of Phoenix's withdrawal queue.
- **`lst`, and a trading account on JitoSOL or USDC, cannot open today.** `open_kamino` pins the JLP market (crash scenarios). Whether klend lends USDC against USDC is still to be checked on the fork.
- **USDC is $1** and prices are in USDT, as in the crash scenarios.

## How to run

```bash
make backtest-data backtest-rates
```

```bash
make backtest-yields
```

`make backtest-rates` fetches Kamino's daily history of its reserves and Binance's funding for 2024-01 to 2026-10 into `crates/ballast-backtest/data-rates/`: a few megabytes, nothing committed. `make backtest-yields` runs the tests, then the report, in under a minute. The second measure of the own yields reads the same files:

```bash
python3 -I crates/ballast-backtest/own_yields.py
```

To see what the autopilot did over the whole span, trace a strategy as in the crash scenarios:

```bash
cargo run --package ballast-backtest --release -- trace --strategy lst --every 1 --from 2024-02-28 --days 976 --marks closes
```
