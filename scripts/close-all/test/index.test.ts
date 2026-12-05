/**
 * The contract the site imports (`src/index.ts`): a value added or taken away fails here first,
 * so the change goes to the site's side for review (ADR 0013, Refinements, "the site's run").
 */
import { describe, expect, it } from "vitest";
import * as closeAllPackage from "../src/index.js";

describe("the package's root", () => {
  it("exports the run, the chain, the words for an error and the price rules, nothing else", () => {
    expect(Object.keys(closeAllPackage).sort()).toEqual([
      "Chain",
      "EXIT",
      "closeAll",
      "describe",
      "freshIndexPrice",
      "reductionLimit",
    ]);
  });

  it("keeps the exit codes the site reads", () => {
    expect(closeAllPackage.EXIT).toEqual({ done: 0, failed: 1, usage: 2, owner: 3 });
  });
});
