#!/usr/bin/env python3
"""Fetch the mainnet state the fork harness loads (ADR 0003).

Reads fork/accounts.toml and writes, into fork/snapshot/:

- programs/<name>.so          the ELF of each upgradeable program, as deployed;
- accounts/<group>.<name>.bin the data of each account;
- sysvars/<name>.bin          the clock, rent, epoch schedule and last restart slot
                              sysvars;
- manifest.json               where and when everything was fetched: the RPC, the
                              slot and clock, each account's owner, lamports and
                              hash, each program's deploy slot and upgrade
                              authority, and the runtime features active on mainnet.

The sysvars and accounts come from one `getMultipleAccounts` call where possible,
so they describe the same slot. The snapshot is written to a temporary directory
and moved into place only when complete.

Usage: python3 -I fork/snapshot.py [--rpc URL] [--list PATH] [--out DIR]
The RPC defaults to $BALLAST_FORK_RPC, then to the public mainnet endpoint.
"""

from __future__ import annotations

import argparse
import base64
import datetime as dt
import hashlib
import json
import os
import shutil
import struct
import sys
import tempfile
import time
import tomllib
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

PUBLIC_RPC = "https://api.mainnet-beta.solana.com"
HERE = Path(__file__).resolve().parent

# Fetched with every snapshot: the fork runs at mainnet's clock, rent and epochs, and
# at its last restart slot, which Phoenix checks before every trade.
SYSVARS = {
    "clock": "SysvarC1ock11111111111111111111111111111111",
    "epoch_schedule": "SysvarEpochSchedu1e111111111111111111111111",
    "last_restart_slot": "SysvarLastRestartS1ot1111111111111111111111",
    "rent": "SysvarRent111111111111111111111111111111111",
}
FEATURE_PROGRAM = "Feature111111111111111111111111111111111111"
UPGRADEABLE_LOADER = "BPFLoaderUpgradeab1e11111111111111111111111"
# The previous loader: the program account holds the ELF itself.
LOADER_V2 = "BPFLoader2111111111111111111111111111111111"
MAX_ACCOUNTS_PER_CALL = 100
# Programdata header: u32 variant, u64 deploy slot, Option<Pubkey> upgrade authority.
PROGRAMDATA_HEADER = 45
ELF_HEADER = 64

BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"


class SnapshotError(Exception):
    pass


def b58encode(raw: bytes) -> str:
    number = int.from_bytes(raw, "big")
    digits = ""
    while number:
        number, rest = divmod(number, 58)
        digits = BASE58[rest] + digits
    return "1" * (len(raw) - len(raw.lstrip(b"\0"))) + digits


def b58decode(text: str) -> bytes:
    number = 0
    for char in text:
        if char not in BASE58:
            raise SnapshotError(f"{text!r} is not base58")
        number = number * 58 + BASE58.index(char)
    raw = number.to_bytes((number.bit_length() + 7) // 8, "big")
    return b"\0" * (len(text) - len(text.lstrip("1"))) + raw


def check_address(name: str, address: str) -> str:
    if len(b58decode(address)) != 32:
        raise SnapshotError(f"{name}: {address!r} is not a 32-byte address")
    return address


class Rpc:
    """A minimal JSON-RPC client with retries for rate limits and network errors."""

    def __init__(self, url: str) -> None:
        self.url = url

    def call(self, method: str, params: list[Any]) -> Any:
        body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
        request = urllib.request.Request(
            self.url, body.encode(), {"Content-Type": "application/json"}
        )
        for attempt in range(6):
            try:
                with urllib.request.urlopen(request, timeout=120) as response:
                    reply = json.load(response)
                break
            except urllib.error.HTTPError as error:
                if error.code != 429 and error.code < 500:
                    raise SnapshotError(f"{method}: HTTP {error.code}") from error
                failure: Exception = error
            except (urllib.error.URLError, TimeoutError) as error:
                failure = error
            if attempt == 5:
                raise SnapshotError(f"{method}: {failure}") from failure
            time.sleep(2**attempt)
        if "error" in reply:
            raise SnapshotError(f"{method}: {reply['error']}")
        return reply["result"]

    def accounts(self, addresses: list[str], data_slice: dict[str, int] | None = None) -> tuple[int, list[Any]]:
        config: dict[str, Any] = {"encoding": "base64", "commitment": "finalized"}
        if data_slice is not None:
            config["dataSlice"] = data_slice
        result = self.call("getMultipleAccounts", [addresses, config])
        return result["context"]["slot"], result["value"]


def public_origin(url: str) -> str:
    """The scheme and host of an RPC URL: providers put API keys in the path or query."""
    parts = urllib.parse.urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise SnapshotError(f"not an HTTP(S) URL: {parts.scheme}://...")
    port = f":{parts.port}" if parts.port else ""
    return f"{parts.scheme}://{parts.hostname}{port}"


def account_data(account: dict[str, Any]) -> bytes:
    data, encoding = account["data"]
    assert encoding == "base64"
    return base64.b64decode(data)


def sha256(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def decode_clock(raw: bytes) -> dict[str, int]:
    slot, epoch_start_timestamp, epoch, leader_schedule_epoch, unix_timestamp = struct.unpack_from(
        "<QqQQq", raw
    )
    return {
        "slot": slot,
        "epoch_start_timestamp": epoch_start_timestamp,
        "epoch": epoch,
        "leader_schedule_epoch": leader_schedule_epoch,
        "unix_timestamp": unix_timestamp,
    }


def elf_length(header: bytes) -> int:
    """The length of an ELF64 file from its header: programdata pads it with zeros."""
    if header[:4] != b"\x7fELF":
        raise SnapshotError("programdata does not hold an ELF file")
    program_headers, section_headers = struct.unpack_from("<QQ", header, 0x20)
    program_entry, program_count, section_entry, section_count = struct.unpack_from(
        "<HHHH", header, 0x36
    )
    return max(
        program_headers + program_entry * program_count,
        section_headers + section_entry * section_count,
    )


def record(address: str, account: dict[str, Any], raw: bytes, file: Path) -> dict[str, Any]:
    return {
        "address": address,
        "owner": account["owner"],
        "lamports": account["lamports"],
        "executable": account["executable"],
        "rent_epoch": account["rentEpoch"],
        "size": len(raw),
        "sha256": sha256(raw),
        "file": file.as_posix(),
    }


def fetch_accounts(
    rpc: Rpc, accounts: dict[str, str], out: Path
) -> tuple[dict[str, int], dict[str, Any], dict[str, Any]]:
    """The sysvars and the listed accounts; returns the clock and both sets of records."""
    entries = [("sysvars", name, address) for name, address in SYSVARS.items()]
    entries += [("accounts", name, address) for name, address in accounts.items()]
    addresses = [address for _, _, address in entries]
    slots: set[int] = set()
    values: list[Any] = []
    for start in range(0, len(addresses), MAX_ACCOUNTS_PER_CALL):
        slot, chunk = rpc.accounts(addresses[start : start + MAX_ACCOUNTS_PER_CALL])
        slots.add(slot)
        values.extend(chunk)
    if len(slots) > 1:
        print(f"warning: accounts span slots {sorted(slots)}", file=sys.stderr)

    missing = [name for (_, name, _), account in zip(entries, values) if account is None]
    if missing:
        raise SnapshotError(f"accounts not found on mainnet: {', '.join(missing)}")
    records: dict[str, dict[str, Any]] = {"sysvars": {}, "accounts": {}}
    clock: dict[str, int] = {}
    for (kind, name, address), account in zip(entries, values):
        raw = account_data(account)
        file = Path(kind) / f"{name}.bin"
        (out / file).write_bytes(raw)
        records[kind][name] = record(address, account, raw, file)
        if kind == "sysvars" and name == "clock":
            clock = decode_clock(raw)
    return clock, records["sysvars"], records["accounts"]


def fetch_programs(rpc: Rpc, programs: dict[str, str], out: Path) -> dict[str, Any]:
    names = list(programs)
    slot, accounts = rpc.accounts([programs[name] for name in names])
    records: dict[str, Any] = {}
    for name, account in zip(names, accounts):
        if account is None:
            raise SnapshotError(f"program {name} not found on mainnet")
        if not account["executable"]:
            raise SnapshotError(f"{name} is not a program")
        raw = account_data(account)
        if account["owner"] == LOADER_V2:
            elf, record = raw, {"fetched_at_slot": slot}
        elif account["owner"] == UPGRADEABLE_LOADER:
            elf, record = fetch_upgradeable(rpc, name, raw)
        else:
            raise SnapshotError(f"program {name} has an unsupported loader {account['owner']}")
        file = Path("programs") / f"{name}.so"
        (out / file).write_bytes(elf)
        records[name] = {
            "id": programs[name],
            "loader": account["owner"],
            "programdata": None,
            "deploy_slot": None,
            "upgrade_authority": None,
            **record,
            "size": len(elf),
            "sha256": sha256(elf),
            "file": file.as_posix(),
        }
    return records


def fetch_upgradeable(rpc: Rpc, name: str, program: bytes) -> tuple[bytes, dict[str, Any]]:
    """The ELF of an upgradeable program, from its programdata account."""
    (variant,) = struct.unpack_from("<I", program)
    if variant != 2:
        raise SnapshotError(f"program {name}: unexpected loader state {variant}")
    programdata = b58encode(program[4:36])

    slot, (header,) = rpc.accounts(
        [programdata], {"offset": 0, "length": PROGRAMDATA_HEADER + ELF_HEADER}
    )
    head = account_data(header)
    (deploy_slot,) = struct.unpack_from("<Q", head, 4)
    authority = b58encode(head[13:45]) if head[12] == 1 else None
    length = elf_length(head[PROGRAMDATA_HEADER:])

    _, (body,) = rpc.accounts([programdata], {"offset": PROGRAMDATA_HEADER, "length": length})
    elf = account_data(body)
    if len(elf) != length or elf[:ELF_HEADER] != head[PROGRAMDATA_HEADER:]:
        raise SnapshotError(f"program {name} changed while it was being fetched; run again")
    return elf, {
        "programdata": programdata,
        "deploy_slot": deploy_slot,
        "upgrade_authority": authority,
        "fetched_at_slot": slot,
    }


def fetch_features(rpc: Rpc) -> dict[str, int]:
    """Runtime features active on mainnet, with the slot each was activated at."""
    accounts = rpc.call(
        "getProgramAccounts", [FEATURE_PROGRAM, {"encoding": "base64", "commitment": "finalized"}]
    )
    active: dict[str, int] = {}
    for entry in accounts:
        raw = account_data(entry["account"])
        # Feature { activated_at: Option<u64> }, bincode.
        if len(raw) >= 9 and raw[0] == 1:
            (activated_at,) = struct.unpack_from("<Q", raw, 1)
            active[entry["pubkey"]] = activated_at
    if not active:
        raise SnapshotError("the RPC returned no active features")
    return dict(sorted(active.items()))


def load_list(path: Path) -> tuple[dict[str, str], dict[str, str]]:
    config = tomllib.loads(path.read_text())
    programs = {name: check_address(name, address) for name, address in config["programs"].items()}
    accounts = {
        f"{group}.{name}": check_address(f"{group}.{name}", address)
        for group, entries in config["accounts"].items()
        for name, address in entries.items()
    }
    duplicates = {a for a in accounts.values() if list(accounts.values()).count(a) > 1}
    if duplicates:
        raise SnapshotError(f"listed more than once: {', '.join(sorted(duplicates))}")
    return programs, accounts


def check_replaceable(out: Path) -> None:
    """Refuse to replace anything at `out` but an earlier snapshot."""
    if out.exists() and not (out / "manifest.json").is_file():
        raise SnapshotError(f"{out} exists and is not a snapshot: not replacing it")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    # An empty value (an unset CI secret) means the public endpoint too.
    parser.add_argument("--rpc", default=os.environ.get("BALLAST_FORK_RPC") or PUBLIC_RPC)
    parser.add_argument("--list", type=Path, default=HERE / "accounts.toml")
    parser.add_argument("--out", type=Path, default=HERE / "snapshot")
    args = parser.parse_args()

    try:
        check_replaceable(args.out)
        programs, accounts = load_list(args.list)
        origin = public_origin(args.rpc)
        rpc = Rpc(args.rpc)
        version = rpc.call("getVersion", [])
        out = Path(tempfile.mkdtemp(prefix="snapshot-", dir=args.out.parent))
        try:
            for kind in ("programs", "accounts", "sysvars"):
                (out / kind).mkdir()
            clock, sysvar_records, account_records = fetch_accounts(rpc, accounts, out)
            program_records = fetch_programs(rpc, programs, out)
            upgraded = [
                name
                for name, program in program_records.items()
                if (program["deploy_slot"] or 0) > clock["slot"]
            ]
            if upgraded:
                raise SnapshotError(
                    f"upgraded while the snapshot was taken: {', '.join(upgraded)}; run again"
                )
            features = fetch_features(rpc)
            manifest = {
                "format": 2,
                "rpc": origin,
                "node_version": version.get("solana-core"),
                "fetched_at": dt.datetime.now(dt.UTC).replace(microsecond=0).isoformat(),
                "clock": clock,
                "programs": program_records,
                "accounts": account_records,
                "sysvars": sysvar_records,
                "features": features,
            }
            (out / "manifest.json").write_text(json.dumps(manifest, indent=2, sort_keys=True) + "\n")
            if args.out.exists():
                check_replaceable(args.out)
                shutil.rmtree(args.out)
            out.rename(args.out)
        except BaseException:
            shutil.rmtree(out, ignore_errors=True)
            raise
    except SnapshotError as error:
        print(f"snapshot failed: {error}", file=sys.stderr)
        return 1

    size = sum(p.stat().st_size for p in args.out.rglob("*") if p.is_file())
    print(
        f"snapshot of slot {clock['slot']} ({dt.datetime.fromtimestamp(clock['unix_timestamp'], dt.UTC):%Y-%m-%d %H:%M} UTC): "
        f"{len(program_records)} programs, {len(account_records)} accounts, "
        f"{len(features)} active features, {size / 1e6:.1f} MB in {args.out}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
