#!/usr/bin/env python3
"""Fetch the minute prices the backtest replays (crates/ballast-backtest).

Downloads Binance's monthly 1-minute spot klines for SOLUSDT, ETHUSDT and BTCUSDT
from data.binance.vision, checks each archive against the SHA-256 that Binance
publishes next to it, and writes into crates/ballast-backtest/data/:

- <ASSET>/<YYYY-MM>.csv  one row per minute, `time,high,low,close`: the minute's
                         start in Unix seconds, then Binance's prices as published
                         (decimal text, not converted);
- manifest.json          where and when everything was fetched: each archive's URL
                         and published SHA-256, and each CSV's SHA-256, row count and
                         first and last minute.

A month from an earlier fetch is reused if Binance still publishes the same checksum
for it. The data is written to a temporary directory and moved into place only when
complete. It is Binance's market data: fetched, never committed.

Usage: python3 -I crates/ballast-backtest/fetch_prices.py [--from YYYY-MM] [--to YYYY-MM] [--out DIR]
--to defaults to the last month Binance has published: it publishes a month a few
days after it ends.
"""

from __future__ import annotations

import argparse
import datetime as dt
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

SOURCE = "https://data.binance.vision/data/spot/monthly/klines"
PAIRS = {"SOL": "SOLUSDT", "ETH": "ETHUSDT", "BTC": "BTCUSDT"}
HERE = Path(__file__).resolve().parent
FORMAT = 1
DECIMAL = re.compile(r"\d+(\.\d+)?")
SHA256 = re.compile(r"[0-9a-f]{64}")
MONTH = re.compile(r"\d{4}-\d{2}")


class FetchError(Exception):
    pass


def get(url: str) -> bytes:
    """GET with retries for rate limits and network errors."""
    for attempt in range(6):
        try:
            with urllib.request.urlopen(url, timeout=120) as response:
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


def month_bounds(month: str) -> tuple[int, int]:
    """Unix seconds of the month's first minute and of the next month's first minute."""
    year, number = (int(part) for part in month.split("-"))
    start = dt.datetime(year, number, 1, tzinfo=dt.UTC)
    if number == 12:
        end = dt.datetime(year + 1, 1, 1, tzinfo=dt.UTC)
    else:
        end = start.replace(month=number + 1)
    return int(start.timestamp()), int(end.timestamp())


def month_before(day: dt.date) -> dt.date:
    return day.replace(day=1) - dt.timedelta(days=1)


def latest_published() -> str:
    """The last complete month if Binance has published it, otherwise the month before."""
    last = month_before(dt.datetime.now(dt.UTC).date())
    pair = next(iter(PAIRS.values()))
    url = f"{SOURCE}/{pair}/1m/{pair}-1m-{last:%Y-%m}.zip"
    try:
        published_sha256(url)
    except FetchError:
        return f"{month_before(last):%Y-%m}"
    return f"{last:%Y-%m}"


def seconds(open_time: str) -> int:
    """Binance stamps klines in milliseconds, and in microseconds from 2025 on."""
    stamp = int(open_time)
    divisor = 1_000_000 if stamp >= 10**15 else 1_000
    if stamp < 10**12 or stamp % divisor:
        raise FetchError(f"unexpected open time {open_time}")
    return stamp // divisor


def to_rows(csv_text: str, month: str) -> tuple[list[str], int, int]:
    """Keeps the open time (as Unix seconds), high, low and close of every minute."""
    start, end = month_bounds(month)
    rows: list[str] = []
    previous = start - 60
    for number, line in enumerate(csv_text.splitlines()):
        fields = line.split(",")
        if number == 0 and not fields[0].isdigit():
            continue  # a header row
        if len(fields) < 5:
            raise FetchError(f"{month}, line {number + 1}: {len(fields)} fields")
        minute = seconds(fields[0])
        high, low, close = fields[2], fields[3], fields[4]
        if minute % 60 or minute <= previous or minute >= end:
            raise FetchError(f"{month}, line {number + 1}: minute {minute} out of order or range")
        if not all(DECIMAL.fullmatch(price) for price in (high, low, close)):
            raise FetchError(f"{month}, line {number + 1}: not a price")
        rows.append(f"{minute},{high},{low},{close}")
        previous = minute
    if not rows:
        raise FetchError(f"{month}: no rows")
    return rows, int(rows[0].split(",")[0]), previous


def published_sha256(url: str) -> str:
    """The checksum Binance publishes next to an archive: `<sha256>  <file name>`."""
    digest = get(f"{url}.CHECKSUM").decode().split()[0]
    if not SHA256.fullmatch(digest):
        raise FetchError(f"{url}.CHECKSUM: not a SHA-256")
    return digest


def fetch_month(asset: str, month: str, url: str, digest: str, out: Path) -> dict[str, Any]:
    archive = get(url)
    if hashlib.sha256(archive).hexdigest() != digest:
        raise FetchError(f"{url}: SHA-256 differs from the published one")
    with zipfile.ZipFile(io.BytesIO(archive)) as bundle:
        names = bundle.namelist()
        expected = url.rsplit("/", 1)[1].removesuffix(".zip") + ".csv"
        if names != [expected]:
            raise FetchError(f"{url}: expected only {expected}, found {names}")
        text = bundle.read(expected).decode()
    rows, first, last = to_rows(text, month)
    path = f"{asset}/{month}.csv"
    raw = ("time,high,low,close\n" + "\n".join(rows) + "\n").encode()
    (out / path).write_bytes(raw)
    return {
        "asset": asset,
        "pair": PAIRS[asset],
        "month": month,
        "url": url,
        "zip_sha256": digest,
        "path": path,
        "sha256": hashlib.sha256(raw).hexdigest(),
        "rows": len(rows),
        "first": first,
        "last": last,
    }


def reusable(
    previous: dict[tuple[str, str], dict[str, Any]], old: Path, key: tuple[str, str], digest: str
) -> dict[str, Any] | None:
    """An earlier fetch's record of the same archive, if its file is still intact."""
    record = previous.get(key)
    if record is None or record["zip_sha256"] != digest:
        return None
    file = old / record["path"]
    if not file.is_file() or hashlib.sha256(file.read_bytes()).hexdigest() != record["sha256"]:
        return None
    return record


def load_previous(out: Path) -> dict[tuple[str, str], dict[str, Any]]:
    manifest = out / "manifest.json"
    if not manifest.is_file():
        return {}
    files = json.loads(manifest.read_text()).get("files", [])
    return {(record["asset"], record["month"]): record for record in files}


def check_replaceable(out: Path) -> None:
    """Refuse to replace anything at `out` but an earlier fetch."""
    if out.exists() and not (out / "manifest.json").is_file():
        raise FetchError(f"{out} exists and is not price data: not replacing it")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--from", dest="first", default="2024-01")
    parser.add_argument("--to", dest="last")
    parser.add_argument("--out", type=Path, default=HERE / "data")
    args = parser.parse_args()

    try:
        args.last = args.last or latest_published()
        for month in (args.first, args.last):
            if not MONTH.fullmatch(month):
                raise FetchError(f"not a YYYY-MM month: {month}")
        wanted = months(args.first, args.last)
        if not wanted:
            raise FetchError(f"--from {args.first} is after --to {args.last}")
        check_replaceable(args.out)
        previous = load_previous(args.out)
        out = Path(tempfile.mkdtemp(prefix="data-", dir=args.out.parent))
        try:
            records, reused = [], 0
            for asset, pair in PAIRS.items():
                (out / asset).mkdir()
                for month in wanted:
                    url = f"{SOURCE}/{pair}/1m/{pair}-1m-{month}.zip"
                    digest = published_sha256(url)
                    record = reusable(previous, args.out, (asset, month), digest)
                    if record is None:
                        print(f"fetching {pair} {month}", file=sys.stderr)
                        record = fetch_month(asset, month, url, digest, out)
                    else:
                        shutil.copyfile(args.out / record["path"], out / record["path"])
                        reused += 1
                    records.append(record)
            manifest = {
                "format": FORMAT,
                "source": SOURCE,
                "interval": "1m",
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

    rows = sum(record["rows"] for record in records)
    size = sum(p.stat().st_size for p in args.out.rglob("*") if p.is_file())
    print(
        f"{args.first} to {args.last}: {len(records)} files ({reused} reused), "
        f"{rows:,} minute rows, {size / 1e6:.1f} MB in {args.out}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
