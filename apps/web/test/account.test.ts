import { loadBallastMath } from "@ballast/math";
import { OPENING } from "@ballast/sdk/risk";
import { describe, expect, it, vi } from "vitest";

// The module makes the app's RPC from the page's address: there is no page here.
vi.stubGlobal("location", { origin: "http://localhost" });
const { exampleAccount, shown } = await import("../src/account.js");
const math = await loadBallastMath();

describe("what the overview shows of an account", () => {
  it("is the strategy's state for the example: hedged, healthy, the autopilot idle", () => {
    const { state, settings } = shown(exampleAccount(), math);
    expect(settings.mode).toBe("protect");
    expect(state?.health).toBe("ok");
    expect(state?.decision.kind).toBe("none");
    expect(state?.account.netValue).toBeGreaterThan((OPENING.capital * 99n) / 100n);
    expect(state?.account.phoenix.positions).toHaveLength(3);
    expect(state?.protect.acting).toEqual([]);
    // Hedged: a fall within the search never puts the portfolio at risk.
    expect(state?.protect.risk.headroom.down).toBeNull();
  });

  it("is nothing for an account that holds nothing", () => {
    const held = exampleAccount();
    const nothing = {
      ...held,
      model: {
        ...held.model,
        jlp: 0n,
        debt: 0n,
        margin: 0n,
        idle: 0n,
        positions: {
          sol: { size: 0n, entry: 0n },
          eth: { size: 0n, entry: 0n },
          btc: { size: 0n, entry: 0n },
        },
      },
    };
    expect(shown(nothing, math).state).toBeNull();
  });

  it("builds a state for an account with collateral alone, or USDC alone", () => {
    const held = exampleAccount();
    const none = {
      sol: { size: 0n, entry: 0n },
      eth: { size: 0n, entry: 0n },
      btc: { size: 0n, entry: 0n },
    };
    const collateral = { ...held.model, debt: 0n, margin: 0n, idle: 0n, positions: none };
    expect(shown({ ...held, model: collateral }, math).state?.health).toBe("ok");
    const cash = { ...collateral, jlp: 0n, idle: 500_000_000n };
    expect(shown({ ...held, model: cash }, math).state?.account.netValue).toBe(500_000_000n);
  });
});
