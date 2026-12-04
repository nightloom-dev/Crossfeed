import { describe, expect, it } from "vitest";
import { clockOf, MINUTE, reduce, type Session, startSession } from "../../src/app/session.js";

const START = Date.UTC(2026, 11, 4, 10, 0);
const at = (minutes: number) => START + minutes * MINUTE;

describe("session", () => {
  it("tightens protection at once", () => {
    const session = reduce(startSession("off", START), {
      type: "modeChanged",
      to: "protect",
      delay: null,
      at: at(1),
    });
    expect(session.mode).toBe("protect");
    expect(session.pending).toBeNull();
    expect(session.notice).toEqual({ kind: "applied", from: "off", to: "protect" });
  });

  it("weakens protection only when the timelock runs out", () => {
    let session = reduce(startSession("protect", START), {
      type: "modeChanged",
      to: "off",
      delay: 60,
      at: at(5),
    });
    expect(session.mode).toBe("protect");
    expect(session.pending).toEqual({ from: "protect", to: "off", due: at(65) });

    session = reduce(session, { type: "ticked", at: at(64) });
    expect(session.mode).toBe("protect");

    session = reduce(session, { type: "ticked", at: at(65) });
    expect(session.mode).toBe("off");
    expect(session.pending).toBeNull();
    expect(session.notice).toEqual({ kind: "applied", from: "protect", to: "off" });
  });

  it("applies a due change when the facilitator skips ahead", () => {
    let session = reduce(startSession("protect", START), {
      type: "modeChanged",
      to: "warnOnly",
      delay: 60,
      at: at(0),
    });
    session = reduce(session, { type: "skipped", minutes: 30, at: at(10) });
    expect(session.mode).toBe("protect");
    expect(clockOf(session, at(10))).toBe(at(40));

    session = reduce(session, { type: "skipped", minutes: 30, at: at(11) });
    expect(session.mode).toBe("warnOnly");
    expect(session.skipped).toBe(60);
  });

  it("counts the timelock on the prototype's clock, skipped minutes included", () => {
    const skipped: Session = { ...startSession("protect", START), skipped: 120 };
    const session = reduce(skipped, { type: "modeChanged", to: "off", delay: 60, at: at(0) });
    expect(session.pending?.due).toBe(at(180));
  });

  it("lets the owner cancel the pending change, and a new change replace it", () => {
    const pending = reduce(startSession("protect", START), {
      type: "modeChanged",
      to: "off",
      delay: 60,
      at: at(0),
    });
    const cancelled = reduce(pending, { type: "pendingCancelled" });
    expect(cancelled.pending).toBeNull();
    expect(cancelled.mode).toBe("protect");
    expect(cancelled.notice).toEqual({ kind: "cancelled" });
    expect(reduce(cancelled, { type: "noticeSeen" }).notice).toBeNull();

    const replaced = reduce(pending, {
      type: "modeChanged",
      to: "warnOnly",
      delay: 60,
      at: at(20),
    });
    expect(replaced.pending).toEqual({ from: "protect", to: "warnOnly", due: at(80) });
  });

  it("remembers the suggestion done and the account closed", () => {
    const session = reduce(reduce(startSession("warnOnly", START), { type: "suggestionDone" }), {
      type: "closed",
    });
    expect(session.suggestionDone).toBe(true);
    expect(session.closed).toBe(true);
  });
});
