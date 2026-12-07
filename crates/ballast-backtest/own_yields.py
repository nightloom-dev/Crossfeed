#!/usr/bin/env python3
"""Check the collaterals' own yields that the yield backtest counts (crates/ballast-backtest).

The backtest values each collateral as a fixed basket and counts what the token earns
beyond it from Kamino's daily prices (`docs/research/yield-backtest.md`). This script
measures the same yields another way, year by year, from the same fetched files:

- **JLP: its delta, and its yield beyond it.** The backtest's basket holds the amounts of
  SOL, ETH and BTC the pool held on 2026-12-03 (`Basket::JLP_WEIGHTS`), and the backtest
  hedges them. The pool is also the other side of its traders' positions, so JLP's price
  follows less of an asset than the pool holds when its traders are long it; the hedge of
  the JLP strategies is sized from that delta. The script regresses JLP's daily return on the daily
  returns of SOL, ETH and BTC, with an intercept, by ordinary least squares. Each slope
  is JLP's delta to the asset, in dollars of it per dollar of JLP; the intercept times
  365 is JLP's yield beyond its delta, a year, not compounded: the pool's fees and its
  traders' losses.
- **JitoSOL: staking.** JitoSOL's price over SOL's, both Kamino's at the same day's end,
  is JitoSOL's exchange rate in SOL; its growth is the staking yield. The script gives
  it a year, not compounded, and how much the ratio moves from one day to the next.

JLP's price is Kamino's at the end of each day (`fetch_rates.py`); SOL, ETH and BTC's are
Binance's closes at the same midnights UTC (`fetch_prices.py`). Reads only the fetched
files; writes nothing.

Usage: python3 -I crates/ballast-backtest/own_yields.py [--data DIR] [--rates DIR]
"""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import itertools
import statistics
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
DAY = 86_400
ASSETS = ("SOL", "ETH", "BTC")
# `Basket::JLP_WEIGHTS`: the pool's holdings per dollar of JLP on 2026-12-03.
HOLDINGS = {"SOL": 0.4558, "ETH": 0.0756, "BTC": 0.0916}


def kamino_prices(rates: Path, name: str) -> dict[int, float]:
    """A reserve's price on Kamino by the midnight that ends its day."""
    prices = {}
    with open(rates / "kamino" / f"{name}.csv", newline="") as f:
        for row in csv.DictReader(f):
            # Kamino labels a day with its start and gives the values at its end.
            prices[int(row["time"]) + DAY] = float(row["price"])
    return prices


def midnight_closes(data: Path, asset: str) -> dict[int, float]:
    """Binance's close of the minute that ends at each midnight UTC."""
    closes = {}
    for path in sorted((data / asset).glob("*.csv")):
        with open(path, newline="") as f:
            for row in csv.DictReader(f):
                end = int(row["time"]) + 60
                if end % DAY == 0:
                    closes[end] = float(row["close"])
    return closes


def solve(matrix: list[list[float]], vector: list[float]) -> list[float]:
    """Solves `matrix · x = vector` by Gaussian elimination with partial pivoting."""
    n = len(vector)
    rows = [matrix[i][:] + [vector[i]] for i in range(n)]
    for col in range(n):
        pivot = max(range(col, n), key=lambda r: abs(rows[r][col]))
        rows[col], rows[pivot] = rows[pivot], rows[col]
        for r in range(n):
            if r != col:
                factor = rows[r][col] / rows[col][col]
                for k in range(col, n + 1):
                    rows[r][k] -= factor * rows[col][k]
    return [rows[i][n] / rows[i][i] for i in range(n)]


def regress(samples: list[tuple[float, list[float]]]) -> tuple[list[float], float]:
    """Least squares of `y` on `x` with an intercept: the coefficients, intercept first,
    and R²."""
    n = len(samples[0][1]) + 1
    xtx = [[0.0] * n for _ in range(n)]
    xty = [0.0] * n
    for y, x in samples:
        v = [1.0, *x]
        for i in range(n):
            xty[i] += v[i] * y
            for j in range(n):
                xtx[i][j] += v[i] * v[j]
    beta = solve(xtx, xty)
    mean = sum(y for y, _ in samples) / len(samples)
    total = sum((y - mean) ** 2 for y, _ in samples)
    residual = sum((y - sum(b * v for b, v in zip(beta, [1.0, *x]))) ** 2 for y, x in samples)
    return beta, 1 - residual / total


def year_of(unix: int) -> int:
    return dt.datetime.fromtimestamp(unix, dt.timezone.utc).year


def date_of(unix: int) -> dt.date:
    return dt.datetime.fromtimestamp(unix, dt.timezone.utc).date()


def daily_steps(days: list[int]) -> list[tuple[int, int]]:
    """Each pair of consecutive midnights a day apart."""
    return [(a, b) for a, b in itertools.pairwise(days) if b - a == DAY]


def jlp(data: Path, rates: Path) -> None:
    prices = kamino_prices(rates, "jlp-market-JLP")
    closes = {asset: midnight_closes(data, asset) for asset in ASSETS}
    days = sorted(t for t in prices if all(t in closes[a] for a in ASSETS))
    by_year: dict[int, list[tuple[float, list[float]]]] = {}
    for start, end in daily_steps(days):
        y = prices[end] / prices[start] - 1
        x = [closes[a][end] / closes[a][start] - 1 for a in ASSETS]
        by_year.setdefault(year_of(start), []).append((y, x))
    print(f"JLP: daily returns on SOL, ETH and BTC's, midnights UTC from {date_of(days[0])} to {date_of(days[-1])}")
    print("holdings per dollar of JLP (the backtest's basket): " + ", ".join(f"{a} {HOLDINGS[a]:.3f}" for a in ASSETS))
    print(f"{'year':<6}{'days':>6}{'beyond delta, a year':>22}" + "".join(f"{a + ' delta':>11}" for a in ASSETS) + f"{'R²':>7}")
    for year in sorted(by_year):
        samples = by_year[year]
        beta, r2 = regress(samples)
        deltas = "".join(f"{b:>11.3f}" for b in beta[1:])
        print(f"{year:<6}{len(samples):>6}{beta[0] * 365 * 100:>21.1f}%{deltas}{r2:>7.2f}")


def jitosol(rates: Path) -> None:
    jito = kamino_prices(rates, "main-market-JITOSOL")
    sol = kamino_prices(rates, "main-market-SOL")
    days = sorted(t for t in jito if t in sol)
    ratio = {t: jito[t] / sol[t] for t in days}
    print()
    print(f"JitoSOL: its price over SOL's on Kamino, day ends from {date_of(days[0])} to {date_of(days[-1])}")
    print(f"{'year':<6}{'days':>6}{'first':>10}{'last':>10}{'staking, a year':>17}{'daily move, median':>20}{'largest':>10}")
    for year in sorted({year_of(t - DAY) for t in days}):
        # From the year's first midnight, or the first day end after it, to the next
        # year's: each year starts where the one before it ends.
        start = int(dt.datetime(year, 1, 1, tzinfo=dt.timezone.utc).timestamp())
        end = int(dt.datetime(year + 1, 1, 1, tzinfo=dt.timezone.utc).timestamp())
        within = [t for t in days if start <= t <= end]
        steps = daily_steps(within)
        first, last = within[0], within[-1]
        growth = (ratio[last] / ratio[first] - 1) * 365 * DAY / (last - first)
        moves = [abs(ratio[b] / ratio[a] - 1) for a, b in steps]
        print(
            f"{year:<6}{len(steps):>6}{ratio[first]:>10.5f}{ratio[last]:>10.5f}{growth * 100:>16.2f}%"
            f"{statistics.median(moves) * 100:>19.3f}%{max(moves) * 100:>9.2f}%"
        )


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--data", type=Path, default=HERE / "data")
    parser.add_argument("--rates", type=Path, default=HERE / "data-rates")
    args = parser.parse_args()
    jlp(args.data, args.rates)
    jitosol(args.rates)
    return 0


if __name__ == "__main__":
    sys.exit(main())
