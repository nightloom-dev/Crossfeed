import { getAddressEncoder } from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  PROGRAM_DATA_HEADER,
  programDataAddress,
  readProgramData,
  UPGRADEABLE_LOADER,
} from "../src/loader.js";
import { fail, info, ok, render, usd, warn } from "../src/report.js";

const KEY = "11111111111111111111111111111111";
const encode = (address: string) => getAddressEncoder().encode(address as never) as Uint8Array;

function bincode(tag: number, ...parts: Uint8Array[]): Uint8Array {
  const head = new Uint8Array(4);
  new DataView(head.buffer).setUint32(0, tag, true);
  const out = new Uint8Array([...head, ...parts.flatMap((p) => [...p])]);
  return out;
}

describe("the loader's accounts", () => {
  it("reads the program data's address from the program", () => {
    expect(programDataAddress(bincode(2, encode(UPGRADEABLE_LOADER)))).toBe(UPGRADEABLE_LOADER);
    expect(programDataAddress(bincode(3, encode(UPGRADEABLE_LOADER)))).toBeNull();
  });

  it("reads the slot, the authority and the size from the program data", () => {
    const slot = new Uint8Array(8);
    new DataView(slot.buffer).setBigUint64(0, 123n, true);
    const elf = new Uint8Array(1000);
    const data = bincode(3, slot, Uint8Array.of(1), encode(KEY), elf);
    expect(data.length).toBe(PROGRAM_DATA_HEADER + 1000);
    expect(readProgramData(data)).toEqual({ slot: 123n, authority: KEY, size: 1000 });
    const final = bincode(3, slot, Uint8Array.of(0), new Uint8Array(32), elf);
    expect(readProgramData(final)?.authority).toBeNull();
  });
});

describe("the report", () => {
  it("fails when anything failed, and says what to look at otherwise", () => {
    expect(render([ok("A", "fine"), warn("B", "look")]).text).toContain(
      "Ready, with 1 to look at.",
    );
    const failed = render([ok("RPC", "fine"), fail("Program", "missing"), info("C", "note")]);
    expect(failed.code).toBe(1);
    expect(failed.text.split("\n")[1]).toBe("✗ Program  missing");
    expect(render([ok("A", "fine")])).toEqual({ text: "✓ A  fine\n\nReady.", code: 0 });
  });

  it("writes dollars from micro-dollars", () => {
    expect(usd(1_234_560_000n)).toBe("$1,234.56");
  });
});
