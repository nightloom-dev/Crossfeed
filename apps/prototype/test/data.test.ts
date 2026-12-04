import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadBallastMath } from "@ballast/math";
import { expect, it } from "vitest";
import { DATA } from "../src/data/scenarios.generated.js";
import { DATA_FILE, dataModule, generate } from "../src/model/generate.js";

/** Set by `make prototype-data`: rewrite the data instead of checking it. */
// biome-ignore lint/complexity/useLiteralKeys: noPropertyAccessFromIndexSignature needs brackets.
const UPDATE = process.env["BALLAST_UPDATE_PROTOTYPE"] === "1";

it("is generated from the model and the decision rule", async () => {
  const data = generate(await loadBallastMath());
  const content = dataModule(data);
  if (UPDATE) {
    writeFileSync(DATA_FILE, content);
  }
  const current = existsSync(DATA_FILE) ? readFileSync(DATA_FILE, "utf8") : "";
  expect(
    current,
    `${fileURLToPath(DATA_FILE)} is stale: run \`make prototype-data\` and review the diff`,
  ).toBe(content);
  if (!UPDATE) {
    expect(DATA).toEqual(data);
  }
}, 60_000);
