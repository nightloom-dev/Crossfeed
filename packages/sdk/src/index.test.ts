import { describe, expect, it } from "vitest";
import { SDK_NAME } from "./index.js";

describe("sdk", () => {
  it("exposes its package name", () => {
    expect(SDK_NAME).toBe("@ballast/sdk");
  });
});
