/**
 * Phoenix's uncross crank as the keeper sends it (T-87): the SDK's `uncrossCrankInstruction`,
 * pinned here to the bytes `phoenix-rise-ix` 0.15 builds, which the fork pins
 * (`the_uncross_crank_is_what_the_keeper_and_the_cli_send`), so a change in the SDK that the
 * keeper cannot send fails here.
 */
import {
  PHOENIX_ACTIVE_TRADER_BUFFER,
  PHOENIX_ETERNAL_ADDRESS,
  PHOENIX_GLOBAL_CONFIG,
  PHOENIX_GLOBAL_TRADER_INDEX,
  PHOENIX_LOG_AUTHORITY,
  PHOENIX_PERP_ASSET_MAP,
  UNCROSS_MATCHES,
  uncrossCrankInstruction,
} from "@ballast/sdk";
import { AccountRole } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { KEY } from "./fake.js";

describe("the uncross crank", () => {
  it("goes to Eternal with its discriminator and a match limit of 32", () => {
    const crank = uncrossCrankInstruction({ orderbook: KEY(1), splines: KEY(2) });
    expect(crank.programAddress).toBe(PHOENIX_ETERNAL_ADDRESS);
    expect(UNCROSS_MATCHES).toBe(32n);
    expect([...(crank.data ?? [])]).toEqual([
      196, 121, 94, 253, 139, 42, 252, 147, 32, 0, 0, 0, 0, 0, 0, 0,
    ]);
  });

  it("names Phoenix's accounts in its order, the book and its splines last, signing none", () => {
    const crank = uncrossCrankInstruction({ orderbook: KEY(1), splines: KEY(2) });
    expect(crank.accounts).toEqual([
      { address: PHOENIX_ETERNAL_ADDRESS, role: AccountRole.READONLY },
      { address: PHOENIX_LOG_AUTHORITY, role: AccountRole.READONLY },
      { address: PHOENIX_GLOBAL_CONFIG, role: AccountRole.WRITABLE },
      { address: PHOENIX_PERP_ASSET_MAP, role: AccountRole.WRITABLE },
      { address: PHOENIX_GLOBAL_TRADER_INDEX, role: AccountRole.WRITABLE },
      { address: PHOENIX_ACTIVE_TRADER_BUFFER, role: AccountRole.WRITABLE },
      { address: KEY(1), role: AccountRole.WRITABLE },
      { address: KEY(2), role: AccountRole.WRITABLE },
    ]);
  });
});
