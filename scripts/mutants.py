"""Breaks each check of the program that guards an invariant, in turn, and runs the instruction
sequences against it (ADR 0011): every mutation must make them fail.

Run from the repository's root, `make mutants`, or with names to run only those:

    python3 -I scripts/mutants.py apply-early cap-unchecked

With `--fork`, `make mutants-fork`, each mutation is built for SBF (`make sbf`) and the fork's
sequences run against the build instead (ADR 0011; they need the mainnet snapshot): fewer
cases, the program as mainnet runs it. The build is made again from the source as it was at the
end, so `target/deploy` holds no mutation.

Each mutation edits one source file; the file is written back as it was after the run, and so
is the sequences' file of failing seeds, which a caught mutation would otherwise fill. The
script refuses to start if a file it edits has uncommitted changes. Each run's output is kept
in `target/mutants/NAME.log`.

Exit status: 0 if every mutation was caught; 1 if one survived; 2 if one no longer applies or
does not compile, which means this list needs updating.
"""

import os
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = "programs/ballast/src/"
SEEDS = ROOT / "programs/ballast/tests/sequences.proptest-regressions"
# Each mutation's run, kept for reading what caught it.
LOGS = ROOT / "target/mutants"
CASES = "1000"
# The fork's sequences for each mutation, about 35 seconds of them: each runs 32 steps, two
# exits and every check.
FORK_SEQUENCES = "64"

# (name, file, text, replacement): the text must occur exactly once in the file.
MUTATIONS = [
    (
        "apply-early",
        SRC + "instructions/apply_settings.rs",
        "if now.unix_timestamp < effective_at {",
        "if now.unix_timestamp < effective_at - 3_600 {",
    ),
    (
        "apply-keeps-pending",
        SRC + "instructions/apply_settings.rs",
        "        state.pending = PendingSettings::NONE;",
        "        {}",
    ),
    (
        "riskier-at-once",
        SRC + "instructions/update_settings.rs",
        "if current.is_risk_increase_to(&new) {",
        "if false && current.is_risk_increase_to(&new) {",
    ),
    (
        "owner-unchecked",
        SRC + "checked.rs",
        "if self.read()?.owner != *owner.key() {",
        "if false && self.read()?.owner != *owner.key() {",
    ),
    (
        "token-owner-unchecked",
        SRC + "checked.rs",
        "|| data.get(Self::OWNER) != Some(owner.as_slice())",
        "|| false",
    ),
    (
        "lamports-below-rent",
        SRC + "instructions/withdraw_lamports.rs",
        "let above = account.lamports().saturating_sub(minimum);",
        "let above = account.lamports().saturating_sub(minimum / 2);",
    ),
    (
        "cap-unchecked",
        SRC + "envelope.rs",
        "if health.is_above_cap(band.borrow_cap_ltv) {",
        "if false && health.is_above_cap(band.borrow_cap_ltv) {",
    ),
    (
        "trigger-unchecked",
        SRC + "envelope.rs",
        "if health.is_above(band.trigger) {",
        "if false && health.is_above(band.trigger) {",
    ),
    (
        "trading-minimum-unchecked",
        SRC + "envelope.rs",
        "    if health.is_below(band.min) {\n        return Err(BallastError::BelowTradingMinimum);",
        "    if false && health.is_below(band.min) {\n"
        "        return Err(BallastError::BelowTradingMinimum);",
    ),
    (
        "owner-withdraws-while-pending",
        SRC + "instructions/trading.rs",
        "if autopilot_withdrawing && matches!(operation, MarginOperation::Withdraw(_)) {",
        "if false && autopilot_withdrawing && matches!(operation, MarginOperation::Withdraw(_)) {",
    ),
    (
        "rule-top-up-below-target",
        "crates/ballast-math/src/decide.rs",
        "    if t.is_below(s.trading.min) {\n        let capacity",
        "    if t.is_below(s.trading.target) {\n        let capacity",
    ),
    (
        "guard-allows-all",
        SRC + "guard.rs",
        "if !allowed(&instruction?, running) {",
        "if false && !allowed(&instruction?, running) {",
    ),
    (
        "guard-lighthouse-beside-remedies",
        SRC + "guard.rs",
        "return running == Tag::FinishWithdrawal;",
        "return true;",
    ),
    (
        "top-up-not-healthier",
        SRC + "instructions/top_up_trading.rs",
        "if !autopilot::trading_rose(&autopilot.before.trading, &trading) {",
        "if false && !autopilot::trading_rose(&autopilot.before.trading, &trading) {",
    ),
    (
        "reduce-grows",
        SRC + "instructions/reduce_trading.rs",
        "if autopilot.positions.grew(&after.positions) {",
        "if false && autopilot.positions.grew(&after.positions) {",
    ),
    (
        "reduce-for-lending-while-pending",
        SRC + "instructions/reduce_trading.rs",
        "        autopilot.require_no_withdrawal()?;",
        "        let _ = autopilot.require_no_withdrawal();",
    ),
    (
        "finish-window-1-slot",
        SRC + "instructions/finish_withdrawal.rs",
        "Some(since) if now.slot.saturating_sub(since) >= PAYOUT_WINDOW_SLOTS => (0, 0),",
        "Some(since) if now.slot.saturating_sub(since) >= 1 => (0, 0),",
    ),
    (
        "event-seq-skips",
        SRC + "state/account.rs",
        "            .checked_add(1)\n            .ok_or(BallastError::MathOverflow)?;\n"
        "        self.event_count = seq.into();",
        "            .checked_add(2)\n            .ok_or(BallastError::MathOverflow)?;\n"
        "        self.event_count = seq.into();",
    ),
]


def dirty(path):
    """Whether `path` has changes git has not committed."""
    run = subprocess.run(["git", "diff", "--quiet", "HEAD", "--", path], cwd=ROOT)
    return run.returncode != 0


def build_sbf():
    """Builds the program for SBF; returns its output if the build failed."""
    run = subprocess.run(["make", "sbf"], cwd=ROOT, capture_output=True, text=True)
    return None if run.returncode == 0 else run.stdout + run.stderr


def run_sequences(name, fork):
    """Runs the sequences, on the host or on the fork against the SBF build; returns the
    verdict. The run's output goes to `target/mutants/NAME.log`."""
    if fork:
        if build_sbf() is not None:
            return "does not compile"
        command = ["cargo", "test", "--package", "ballast-fork", "--locked", "--test",
                   "deployed", "sequences", "--", "--include-ignored"]
        env = {**os.environ, "BALLAST_FORK_SEQUENCES": FORK_SEQUENCES}
    else:
        command = ["cargo", "test", "--package", "ballast-program", "--release", "--locked",
                   "--test", "sequences"]
        env = {**os.environ, "PROPTEST_CASES": CASES}
    run = subprocess.run(command, cwd=ROOT, capture_output=True, text=True, env=env)
    output = run.stdout + run.stderr
    LOGS.mkdir(parents=True, exist_ok=True)
    (LOGS / f"{name}.log").write_text(output)
    if "error: could not compile" in output:
        return "does not compile"
    if run.returncode == 0:
        return "survived"
    # proptest prints the shrunk case's failure last; on the fork, the first failure is the
    # step that broke, and later ones may follow from it.
    messages = re.findall(r"panicked at [^\n]*\n([^\n]*)", output)
    message = (messages[0] if fork else messages[-1]) if messages else "the run failed"
    return "caught: " + message[:160]


def main(arguments):
    fork = "--fork" in arguments
    names = [name for name in arguments if name != "--fork"]
    unknown = set(names) - {name for name, *_ in MUTATIONS}
    if unknown:
        sys.exit(f"no such mutation: {', '.join(sorted(unknown))}")
    chosen = [m for m in MUTATIONS if not names or m[0] in names]
    edited = sorted({path for _, path, _, _ in chosen})
    changed = [path for path in edited if dirty(path)]
    if changed:
        sys.exit(f"commit or stash these first: {', '.join(changed)}")
    seeds = SEEDS.read_text() if SEEDS.exists() else None
    status = 0
    for name, path, text, replacement in chosen:
        source = ROOT / path
        original = source.read_text()
        if original.count(text) != 1:
            print(f"{name}: no longer applies to {path}", flush=True)
            status = 2
            continue
        source.write_text(original.replace(text, replacement))
        try:
            verdict = run_sequences(name, fork)
        finally:
            source.write_text(original)
            if seeds is None:
                SEEDS.unlink(missing_ok=True)
            else:
                SEEDS.write_text(seeds)
        print(f"{name}: {verdict}", flush=True)
        if verdict == "survived":
            status = max(status, 1)
        elif not verdict.startswith("caught"):
            status = 2
    if fork:
        failed = build_sbf()
        if failed is not None:
            sys.exit(f"the build of the unmutated source failed:\n{failed}")
    sys.exit(status)


if __name__ == "__main__":
    main(sys.argv[1:])
