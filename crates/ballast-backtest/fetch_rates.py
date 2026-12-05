#!/usr/bin/env python3
"""Fetch the rates the yield backtest replays (crates/ballast-backtest, phase 9).

Writes into crates/ballast-backtest/data-rates/:

- kamino/<market>-<token>.csv  one row per day of a Kamino reserve's history, from
                               Kamino's public API: `time,borrow_apy,supply_apy,price,
                               ltv,liquidation_ltv`. `time` is the day Kamino labels the
                               row with, in Unix seconds; the values are those at the end
                               of that day (`docs/research/yield-backtest.md`). APYs are
                               fractions (0.05 is 5% a year), prices dollars, LTVs
                               fractions; empty where Kamino gives none.
- funding/<ASSET>.csv          every funding event of Binance's USD-M perpetual, from
                               data.binance.vision: `time,interval_hours,rate`, the time
                               in Unix seconds and the rate as Binance publishes it, its
                               exponent written out (`-1.0E-7` as `-0.00000010`).
- manifest.json                where and when everything was fetched: each request's URL
                               and the SHA-256 of its answer (Kamino publishes no
                               checksum) or each archive's published SHA-256 (Binance),
                               and each CSV's SHA-256, row count, first and last time.

Every value is written as the source gives it, as decimal text, never through a binary
float: Kamino's APYs come as JSON numbers and are written as the shortest decimal that
reads back as the same number. It is the venues' and Binance's data: fetched, never
committed.

Usage: python3 -I crates/ballast-backtest/fetch_rates.py [--from YYYY-MM] [--to YYYY-MM] [--out DIR]
"""

from __future__ import annotations

import argparse
import datetime as dt
import decimal
import hashlib
import io
import json
import re
import shutil
import sys
import tempfile
import time
import urllib.error
import urllib.request
import zipfile
from pathlib import Path
from typing import Any

KAMINO = "https://api.kamino.finance"
FUNDING = "https://data.binance.vision/data/futures/um/monthly/fundingRate"
HERE = Path(__file__).resolve().parent
FORMAT = 1
MONTH = re.compile(r"\d{4}-\d{2}")
SHA256 = re.compile(r"[0-9a-f]{64}")
DECIMAL = re.compile(r"-?\d+(\.\d+)?")
SCIENTIFIC = re.compile(r"-?\d+(\.\d+)?[eE][-+]?\d+")
DAY = 86_400
# Kamino's API refuses Python's default User-Agent; this one names only the tool.
AGENT = "ballast-backtest-fetch-rates/1"

# The reserves the strategies use (`ballast.md`, section 3.4). Kamino's JLP market lends
# USDC against JLP (9.1, 9.2); its main market lends USDC against JitoSOL (9.3), whose
# price over SOL's is the staking yield.
JLP_MARKET = "DxXdAyU3kCjnyggvHmY5nAwg5cRbbmdyX3npfDMjjMek"
MAIN_MARKET = "7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF"
RESERVES = [
    ("jlp-market", JLP_MARKET, "USDC", "Ga4rZytCpq1unD4DbEJ5bkHeUz9g3oh9AAFEi6vSauXp"),
    ("jlp-market", JLP_MARKET, "JLP", "DdTmCCjv7zHRD1hJv3E8bpnSEQBzdKkzB1j9ApXX5QoP"),
    ("main-market", MAIN_MARKET, "USDC", "D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59"),
    ("main-market", MAIN_MARKET, "JITOSOL", "EVbyPKrHG6WBfm4dLxLMJpUDY43cCAcHSpV3KYjKsktW"),
    ("main-market", MAIN_MARKET, "SOL", "d4A2prbA2whesmvHaL88BH6Ewn5N4bTSU2Ze8P6Bc4Q"),
]
PAIRS = {"SOL": "SOLUSDT", "ETH": "ETHUSDT", "BTC": "BTCUSDT"}
KAMINO_HEADER = "time,borrow_apy,supply_apy,price,ltv,liquidation_ltv"
FUNDING_HEADER = "time,interval_hours,rate"


class FetchError(Exception):
    pass


def get(url: str) -> bytes:
    """GET with retries for rate limits and network errors."""
    for attempt in range(6):
        try:
            request = urllib.request.Request(url, headers={"Accept": "application/json", "User-Agent": AGENT})
            with urllib.request.urlopen(request, timeout=120) as response:
                return response.read()
        except urllib.error.HTTPError as error:
            if error.code == 404:
                raise FetchError(f"{url}: not published (yet?); pass an earlier --to") from error
            if error.code != 429 and error.code < 500:
                raise FetchError(f"{url}: HTTP {error.code}") from error
            failure: Exception = error
        except (urllib.error.URLError, TimeoutError) as error:
            failure = error
        if attempt == 5:
            raise FetchError(f"{url}: {failure}") from failure
        time.sleep(2**attempt)
    raise AssertionError("unreachable")


def months(first: str, last: str) -> list[str]:
    year, month = (int(part) for part in first.split("-"))
    end = tuple(int(part) for part in last.split("-"))
    out = []
    while (year, month) <= end:
        out.append(f"{year:04d}-{month:02d}")
        year, month = (year + 1, 1) if month == 12 else (year, month + 1)
    return out


def month_start(month: str) -> dt.datetime:
    year, number = (int(part) for part in month.split("-"))
    return dt.datetime(year, number, 1, tzinfo=dt.UTC)


def month_after(month: str) -> dt.datetime:
    start = month_start(month)
    return start.replace(year=start.year + 1, month=1) if start.month == 12 else start.replace(month=start.month + 1)


def text_of(value: Any, what: str) -> str:
    """A value as decimal text: strings as given, numbers as their shortest decimal."""
    if value is None:
        return ""
    if isinstance(value, bool):
        raise FetchError(f"{what}: a boolean where a number belongs")
    if isinstance(value, (int, float)):
        text = format(decimal.Decimal(repr(value)), "f")
    elif isinstance(value, str):
        text = value
    else:
        raise FetchError(f"{what}: {type(value).__name__} where a number belongs")
    if not DECIMAL.fullmatch(text):
        raise FetchError(f"{what}: {text!r} is not a decimal")
    return text


def kamino_rows(answer: dict[str, Any], reserve: str, start: int, end: int) -> list[str]:
    """One CSV row per day of a reserve's history, checked."""
    if answer.get("reserve") != reserve or not isinstance(answer.get("history"), list):
        raise FetchError(f"Kamino answered for {answer.get('reserve')!r}, not {reserve}")
    rows: list[str] = []
    previous = start - DAY
    for entry in answer["history"]:
        stamp = entry.get("timestamp")
        if not isinstance(stamp, str) or not stamp.endswith("T00:00:00.000Z"):
            raise FetchError(f"{reserve}: {stamp!r} is not the start of a day")
        day = int(dt.datetime.fromisoformat(stamp.replace("Z", "+00:00")).timestamp())
        if day <= previous or day >= end:
            raise FetchError(f"{reserve}: day {stamp} out of order or range")
        metrics = entry.get("metrics")
        if not isinstance(metrics, dict):
            raise FetchError(f"{reserve} {stamp}: no metrics")
        fields = [
            text_of(metrics.get("borrowInterestAPY"), f"{reserve} {stamp} borrowInterestAPY"),
            text_of(metrics.get("supplyInterestAPY"), f"{reserve} {stamp} supplyInterestAPY"),
            text_of(metrics.get("assetPriceUSD"), f"{reserve} {stamp} assetPriceUSD"),
            text_of(metrics.get("loanToValue"), f"{reserve} {stamp} loanToValue"),
            text_of(metrics.get("liquidationThreshold"), f"{reserve} {stamp} liquidationThreshold"),
        ]
        if not fields[0] or not fields[2]:
            raise FetchError(f"{reserve} {stamp}: no borrow APY or price")
        rows.append(",".join([str(day), *fields]))
        previous = day
    return rows


def fetch_reserve(label: str, market: str, token: str, reserve: str, first: str, last: str, out: Path) -> dict[str, Any]:
    start, end = month_start(first), month_after(last)
    url = (
        f"{KAMINO}/kamino-market/{market}/reserves/{reserve}/metrics/history"
        f"?env=mainnet-beta&start={start:%Y-%m-%dT%H:%M:%SZ}&end={end:%Y-%m-%dT%H:%M:%SZ}&frequency=day"
    )
    print(f"fetching Kamino {label} {token}", file=sys.stderr)
    body = get(url)
    try:
        answer = json.loads(body)
    except json.JSONDecodeError as error:
        raise FetchError(f"{url}: not JSON") from error
    rows = kamino_rows(answer, reserve, int(start.timestamp()), int(end.timestamp()))
    if not rows:
        raise FetchError(f"{url}: no history")
    path = f"kamino/{label}-{token}.csv"
    raw = (KAMINO_HEADER + "\n" + "\n".join(rows) + "\n").encode()
    (out / path).write_bytes(raw)
    first_day, last_day = int(rows[0].split(",")[0]), int(rows[-1].split(",")[0])
    return {
        "kind": "kamino",
        "market": market,
        "reserve": reserve,
        "token": token,
        "url": url,
        "answer_sha256": hashlib.sha256(body).hexdigest(),
        "path": path,
        "sha256": hashlib.sha256(raw).hexdigest(),
        "rows": len(rows),
        "first": first_day,
        "last": last_day,
        "missing_days": (last_day - first_day) // DAY + 1 - len(rows),
    }


def published_sha256(url: str) -> str:
    """The checksum Binance publishes next to an archive: `<sha256>  <file name>`."""
    digest = get(f"{url}.CHECKSUM").decode().split()[0]
    if not SHA256.fullmatch(digest):
        raise FetchError(f"{url}.CHECKSUM: not a SHA-256")
    return digest


def plain(text: str) -> str | None:
    """A decimal as plain text, exactly: Binance writes small rates as `-1.0E-7`."""
    if DECIMAL.fullmatch(text):
        return text
    if not SCIENTIFIC.fullmatch(text):
        return None
    return format(decimal.Decimal(text), "f")


def funding_rows(csv_text: str, month: str) -> list[str]:
    """`calc_time,funding_interval_hours,last_funding_rate` rows, checked."""
    start, end = int(month_start(month).timestamp()), int(month_after(month).timestamp())
    rows: list[str] = []
    previous = start - 1
    for number, line in enumerate(csv_text.splitlines()):
        fields = line.split(",")
        if number == 0 and not fields[0].isdigit():
            continue  # the header row
        if len(fields) != 3:
            raise FetchError(f"{month}, line {number + 1}: {len(fields)} fields")
        stamp, hours, published = fields
        rate = plain(published)
        if not stamp.isdigit() or not hours.isdigit() or rate is None:
            raise FetchError(f"{month}, line {number + 1}: {line!r}")
        # Milliseconds, a few of them past the second at times (1704412800001).
        seconds = int(stamp) // 1000
        if seconds <= previous or seconds >= end or int(hours) not in (1, 2, 4, 8):
            raise FetchError(f"{month}, line {number + 1}: out of order or range")
        rows.append(f"{seconds},{hours},{rate}")
        previous = seconds
    if not rows:
        raise FetchError(f"{month}: no funding events")
    return rows


def fetch_funding(asset: str, pair: str, wanted: list[str], out: Path) -> dict[str, Any]:
    rows: list[str] = []
    archives = []
    for month in wanted:
        url = f"{FUNDING}/{pair}/{pair}-fundingRate-{month}.zip"
        digest = published_sha256(url)
        print(f"fetching funding {pair} {month}", file=sys.stderr)
        archive = get(url)
        if hashlib.sha256(archive).hexdigest() != digest:
            raise FetchError(f"{url}: SHA-256 differs from the published one")
        with zipfile.ZipFile(io.BytesIO(archive)) as bundle:
            expected = url.rsplit("/", 1)[1].removesuffix(".zip") + ".csv"
            if bundle.namelist() != [expected]:
                raise FetchError(f"{url}: expected only {expected}, found {bundle.namelist()}")
            rows.extend(funding_rows(bundle.read(expected).decode(), month))
        archives.append({"month": month, "url": url, "zip_sha256": digest})
    path = f"funding/{asset}.csv"
    raw = (FUNDING_HEADER + "\n" + "\n".join(rows) + "\n").encode()
    (out / path).write_bytes(raw)
    return {
        "kind": "funding",
        "asset": asset,
        "pair": pair,
        "archives": archives,
        "path": path,
        "sha256": hashlib.sha256(raw).hexdigest(),
        "rows": len(rows),
        "first": int(rows[0].split(",")[0]),
        "last": int(rows[-1].split(",")[0]),
    }


def check_replaceable(out: Path) -> None:
    """Refuse to replace anything at `out` but an earlier fetch."""
    if out.exists() and not (out / "manifest.json").is_file():
        raise FetchError(f"{out} exists and is not rate data: not replacing it")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--from", dest="first", default="2024-01")
    parser.add_argument("--to", dest="last", required=True)
    parser.add_argument("--out", type=Path, default=HERE / "data-rates")
    args = parser.parse_args()

    try:
        for month in (args.first, args.last):
            if not MONTH.fullmatch(month):
                raise FetchError(f"not a YYYY-MM month: {month}")
        wanted = months(args.first, args.last)
        if not wanted:
            raise FetchError(f"--from {args.first} is after --to {args.last}")
        check_replaceable(args.out)
        out = Path(tempfile.mkdtemp(prefix="data-rates-", dir=args.out.parent))
        try:
            (out / "kamino").mkdir()
            (out / "funding").mkdir()
            records = [
                fetch_reserve(label, market, token, reserve, args.first, args.last, out)
                for label, market, token, reserve in RESERVES
            ]
            records += [fetch_funding(asset, pair, wanted, out) for asset, pair in PAIRS.items()]
            manifest = {
                "format": FORMAT,
                "kamino": KAMINO,
                "funding": FUNDING,
                "from": args.first,
                "to": args.last,
                "fetched_at": dt.datetime.now(dt.UTC).replace(microsecond=0).isoformat(),
                "files": records,
            }
            (out / "manifest.json").write_text(json.dumps(manifest, indent=2, sort_keys=True) + "\n")
            if args.out.exists():
                check_replaceable(args.out)
                shutil.rmtree(args.out)
            out.rename(args.out)
        except BaseException:
            shutil.rmtree(out, ignore_errors=True)
            raise
    except FetchError as error:
        print(f"fetch failed: {error}", file=sys.stderr)
        return 1

    for record in records:
        missing = record.get("missing_days")
        gaps = f", {missing} days missing" if missing else ""
        print(f"{record['path']}: {record['rows']} rows{gaps}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
