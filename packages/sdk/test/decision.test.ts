/**
 * The decision's read against the program's own (`programs/ballast/vectors/decisions.json`):
 * every case was run through the program's code on the host, and the SDK must read the same
 * health, positions, queue and action from the same bytes, or name the same refusal.
 */
import { readFileSync } from "node:fs";
import { loadBallastMath, type Settings } from "@ballast/math";
import type { Address } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { DecisionRefused, readDecision } from "../src/index.js";
import { fromHex, toJson } from "./helpers.js";

/** An account's data as the vectors give it: its length, and its runs of bytes that are not zero. */
interface Data {
  readonly length: number;
  readonly runs: readonly (readonly [number, string])[];
}

interface Case {
  readonly case: string;
  readonly now: { readonly slot: number; readonly unixTimestamp: number };
  readonly settings: Omit<Settings, "returnThreshold"> & { readonly returnThreshold: string };
  readonly markets: readonly number[];
  readonly lendingMarket: Data;
  readonly obligation: Data | null;
  readonly debtReserve: Data;
  readonly queue: Data;
  readonly views: readonly string[];
  readonly health?: unknown;
  readonly positions?: unknown;
  readonly queued?: unknown;
  readonly action?: unknown;
  readonly error?: string;
}

const file = JSON.parse(
  readFileSync(
    new URL("../../../programs/ballast/vectors/decisions.json", import.meta.url),
    "utf8",
  ),
) as { readonly trader: Address; readonly cases: readonly Case[] };

function bytes(data: Data): Uint8Array {
  const whole = new Uint8Array(data.length);
  for (const [offset, hex] of data.runs) {
    whole.set(fromHex(hex), offset);
  }
  return whole;
}

const math = await loadBallastMath();

const read = (vector: Case) =>
  readDecision(
    {
      now: { slot: BigInt(vector.now.slot), unixTimestamp: BigInt(vector.now.unixTimestamp) },
      settings: { ...vector.settings, returnThreshold: BigInt(vector.settings.returnThreshold) },
      markets: vector.markets,
      trader: file.trader,
      lendingMarket: bytes(vector.lendingMarket),
      obligation: vector.obligation === null ? null : bytes(vector.obligation),
      debtReserve: bytes(vector.debtReserve),
      queue: bytes(vector.queue),
      views: vector.views.map(fromHex),
    },
    math,
  );

describe("the decision's read", () => {
  it("has the program's cases to match", () => {
    expect(file.cases.length).toBeGreaterThanOrEqual(33);
  });

  it.each(file.cases.map((vector) => [vector.case, vector] as const))("%s", (_, vector) => {
    if (vector.error !== undefined) {
      let refused: unknown;
      try {
        read(vector);
      } catch (error) {
        refused = error;
      }
      expect(refused).toBeInstanceOf(DecisionRefused);
      expect((refused as DecisionRefused).program).toBe(vector.error);
      return;
    }
    const { health, positions, queued, action } = vector;
    expect(toJson(read(vector))).toEqual({ health, positions, queued, action });
  });

  it("refuses to decide for an account whose autopilot does not act", () => {
    const [vector] = file.cases;
    if (vector === undefined) {
      throw new Error("no case");
    }
    const off = { ...vector, settings: { ...vector.settings, mode: "warnOnly" as const } };
    expect(() => read(off)).toThrow("AutopilotOff");
  });
});
