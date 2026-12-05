import { describe, expect, it } from "vitest";
import { jsonLog } from "../src/log.js";

describe("the log", () => {
  const lines: string[] = [];
  const log = jsonLog(
    ["https://rpc.example/?api-key=SECRET", ""],
    (line) => lines.push(line),
    () => new Date(0),
  );

  it("writes a JSON line with the time, the level, the message and the fields", () => {
    log.info("hello", { n: 5n, nested: { ok: true } });
    expect(JSON.parse(lines.at(-1) ?? "")).toEqual({
      time: "1970-01-01T00:00:00.000Z",
      level: "info",
      message: "hello",
      n: "5",
      nested: { ok: true },
    });
  });

  it("never writes a secret, wherever it was quoted", () => {
    log.error("failed: https://rpc.example/?api-key=SECRET", {
      error: new Error("fetch https://rpc.example/?api-key=SECRET"),
      nested: { url: 'a "https://rpc.example/?api-key=SECRET"' },
      list: ["https://rpc.example/?api-key=SECRET"],
    });
    const line = lines.at(-1) ?? "";
    expect(line).not.toMatch(/SECRET/);
    expect(line.match(/\[secret\]/g)).toHaveLength(4);
  });

  it("writes alerts at their own level", () => {
    log.alert("low", { kind: "lowBalance" });
    expect(JSON.parse(lines.at(-1) ?? "")).toMatchObject({ level: "alert", kind: "lowBalance" });
  });
});
