/**
 * The crash of 5–6 February 2026 on a hedged JLP account, once left to the venues and once
 * with the autopilot: what happened to each, minute by minute. Offline: the prices of
 * those two days are part of the SDK.
 */
import { loadBallastMath } from "@ballast/math";
import { crashTest } from "../src/risk/index.js";

export async function crashOfFebruary(): Promise<readonly string[]> {
  // The rule that decides is the program's own, compiled to WebAssembly.
  const test = crashTest("feb2026", await loadBallastMath());
  return test.events.map(({ minute, account, event }) => {
    const what = event.kind === "acted" ? `the autopilot: ${event.action.kind}` : event.kind;
    return `minute ${minute}, the ${account} account: ${what}`;
  });
}
