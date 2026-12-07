/**
 * Points the SDK at the deployed program (docs/ops/mainnet-launch.md): sets
 * `BALLAST_PROGRAM_ADDRESS` in src/core.ts and `EVENT_AUTHORITY_ADDRESS`, the program's
 * `__event_authority` address, derived here. Checks that the program's vectors already name
 * the same program: set the id in `declare_id!` and run `make vectors` first.
 *
 *   node packages/sdk/scripts/set-program.mjs <program id> [--dry]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { address, getProgramDerivedAddress } from "@solana/kit";

const [id, flag] = process.argv.slice(2);
if (id === undefined || (flag !== undefined && flag !== "--dry")) {
  console.error("usage: node packages/sdk/scripts/set-program.mjs <program id> [--dry]");
  process.exit(2);
}
const program = address(id);
const [authority] = await getProgramDerivedAddress({
  programAddress: program,
  seeds: [new TextEncoder().encode("__event_authority")],
});

const core = new URL("../src/core.ts", import.meta.url);
const vectors = new URL("../../../programs/ballast/vectors/instructions.json", import.meta.url);
const before = readFileSync(core, "utf8");
const set = (text, name, value) => {
  const pattern = new RegExp(
    `(export const ${name}: Address = address\\(\\s*")[1-9A-HJ-NP-Za-km-z]+(")`,
  );
  if (!pattern.test(text)) throw new Error(`${name} not found in src/core.ts`);
  return text.replace(pattern, `$1${value}$2`);
};
const after = set(
  set(before, "BALLAST_PROGRAM_ADDRESS", program),
  "EVENT_AUTHORITY_ADDRESS",
  authority,
);

console.log(`program          ${program}`);
console.log(`event authority  ${authority}`);
const named = JSON.parse(readFileSync(vectors, "utf8")).program;
if (named !== program) {
  console.log(
    `! the vectors still name ${named}: set the id in declare_id! and run \`make vectors\` first`,
  );
}
if (flag === "--dry") {
  console.log(
    after === before
      ? "src/core.ts already says so"
      : "src/core.ts would change (--dry: not written)",
  );
} else {
  writeFileSync(core, after);
  console.log(after === before ? "src/core.ts already says so" : "src/core.ts updated");
  console.log("next: pnpm run check, then rebuild and redeploy the site and the notifier");
}
