#!/usr/bin/env python3
"""Coverage gate: every code region outside test modules must run.

The one exception is the error branch of `?` (the early return when a checked
operation overflows or a value is out of range). Checked arithmetic puts one on
almost every line; most can only fire on absurd inputs, and the property test
`never_panics` exercises them in aggregate. Everything else, including every arm
of every `if` and `match`, must be covered.

Usage: coverage_gate.py <cargo llvm-cov --json output> <source root>
"""

import json
import sys
from collections import defaultdict
from pathlib import Path

CODE_REGION = 0


def region_text(lines: list[str], start: tuple[int, int], end: tuple[int, int]) -> str:
    (line_start, col_start), (line_end, col_end) = start, end
    first = lines[line_start - 1]
    if line_start == line_end:
        return first[col_start - 1 : col_end - 1]
    return first[col_start - 1 :] + " …"


def test_module_start(lines: list[str]) -> int:
    """First line of the `#[cfg(test)]` module, which sits at the end of each file."""
    for number, line in enumerate(lines, 1):
        if line.strip() == "#[cfg(test)]":
            return number
    return len(lines) + 1


def main() -> int:
    report, root = Path(sys.argv[1]), Path(sys.argv[2]).resolve()
    data = json.loads(report.read_text())["data"][0]

    # A region can appear once per instantiation; it counts as covered if any ran it.
    counts: dict[tuple[str, int, int, int, int], int] = defaultdict(int)
    for function in data["functions"]:
        files = function["filenames"]
        for line_s, col_s, line_e, col_e, count, file_id, _, kind in function["regions"]:
            if kind != CODE_REGION:
                continue
            key = (files[file_id], line_s, col_s, line_e, col_e)
            counts[key] = max(counts[key], count)

    sources: dict[str, list[str]] = {}
    failures, error_branches, total = [], 0, 0
    for (file, line_s, col_s, line_e, col_e), count in sorted(counts.items()):
        path = Path(file).resolve()
        if root not in path.parents:
            continue
        lines = sources.setdefault(file, path.read_text().splitlines())
        if line_s >= test_module_start(lines):
            continue
        total += 1
        if count:
            continue
        text = region_text(lines, (line_s, col_s), (line_e, col_e))
        if text == "?":
            error_branches += 1
            continue
        failures.append(f"{path.relative_to(root)}:{line_s}:{col_s}: {text.strip()[:70]!r}")

    print(f"{total} code regions; {error_branches} uncovered `?` error branches (allowed)")
    if failures:
        print(f"{len(failures)} uncovered regions:")
        print("\n".join(f"  {f}" for f in failures))
        return 1
    print("every other region is covered")
    return 0


if __name__ == "__main__":
    sys.exit(main())
