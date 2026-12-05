/** What one check found, and how the report prints it. */

export type Level = "ok" | "warn" | "fail" | "info";

export interface Finding {
  readonly level: Level;
  readonly label: string;
  readonly detail: string;
}

const MARK: Readonly<Record<Level, string>> = { ok: "✓", warn: "!", fail: "✗", info: "·" };

export const ok = (label: string, detail: string): Finding => ({ level: "ok", label, detail });
export const warn = (label: string, detail: string): Finding => ({ level: "warn", label, detail });
export const fail = (label: string, detail: string): Finding => ({ level: "fail", label, detail });
export const info = (label: string, detail: string): Finding => ({ level: "info", label, detail });

/** One line a finding, then the verdict. Exit code 1 when anything failed. */
export function render(findings: readonly Finding[]): {
  readonly text: string;
  readonly code: 0 | 1;
} {
  const width = Math.max(0, ...findings.map(({ label }) => label.length));
  const lines = findings.map(
    ({ level, label, detail }) => `${MARK[level]} ${label.padEnd(width)}  ${detail}`,
  );
  const failed = findings.filter(({ level }) => level === "fail").length;
  const warned = findings.filter(({ level }) => level === "warn").length;
  const verdict =
    failed > 0
      ? `Not ready: ${failed} failed, ${warned} to look at.`
      : warned > 0
        ? `Ready, with ${warned} to look at.`
        : "Ready.";
  return { text: [...lines, "", verdict].join("\n"), code: failed > 0 ? 1 : 0 };
}

/** Dollars from micro-dollars, for reading: "$1,234.56". */
export function usd(micro: bigint): string {
  const cents = Number(micro / 10_000n) / 100;
  return `$${cents.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** A token amount in base units with `decimals`, for reading. */
export function amount(units: bigint, decimals: number): string {
  return (Number(units) / 10 ** decimals).toLocaleString("en-US", { maximumFractionDigits: 4 });
}
