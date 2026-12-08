/**
 * The alerting rules (README.md, "Monitoring"): `prometheus/rules.yml` is what `src/rules.ts`
 * writes, every expression parses as Prometheus' own grammar reads it, and names only the
 * metrics, labels and values the keeper exports. Prometheus is not run here: what the rules do
 * over time is the reasoning in `src/rules.ts`.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parser } from "@prometheus-io/lezer-promql";
import { describe, expect, it } from "vitest";
import { CANARY_OPERATIONS, CANARY_STATES, Canary } from "../src/canary.js";
import { Chain } from "../src/chain.js";
import { jsonLog } from "../src/log.js";
import { ALERT_KINDS } from "../src/metrics.js";
import { RpcPool } from "../src/rpc.js";
import { type AlertRule, JOB, RULE_GROUPS, rulesYaml } from "../src/rules.js";
import { PHOENIX_GROUPS, WATCHED_PROGRAMS, Watch } from "../src/watch.js";
import { KEY } from "./fake.js";
import { CANARY, harness, putCanary } from "./harness.js";

const RULES_FILE = new URL("../prometheus/rules.yml", import.meta.url);
const ROOT = new URL("../../../", import.meta.url);
const RULES = RULE_GROUPS.flatMap((group) => group.rules);

/** Labels every scraped series has, which Prometheus adds. */
const TARGET_LABELS = ["job", "instance"];
/** Functions that take a range of samples, not a value. */
const RANGE_FUNCTIONS = ["rate", "increase", "last_over_time", "max_over_time", "changes"];
/**
 * The kinds of alert no rule on `keeper_alerts_total` reads, and why: a kind added to the
 * keeper without a rule, or a reason here, fails the tests.
 */
const KINDS_WITHOUT_RULE: Readonly<Record<string, string>> = {
  lowBalance: "KeeperUnhealthy, from the keeper's own minimum",
  rentBudget: "nothing to do: the owner closes the accounts",
  programChanged: "the rules on the deployed slot and the authority, which hold across restarts",
  multisig: "UpgradeMultisigActive, which holds across restarts",
  phoenixArenas: "PhoenixArenaAdded, on the count of arenas, which holds across restarts",
  canary:
    "CanaryExitBroken and CanaryBroken, on the rounds in a row broken: the alert is the first",
};

// Set by `make keeper-rules`: rewrite the file instead of checking it.
// biome-ignore lint/complexity/useLiteralKeys: noPropertyAccessFromIndexSignature needs brackets.
if (process.env["BALLAST_UPDATE_RULES"] === "1") {
  writeFileSync(RULES_FILE, rulesYaml());
}

type Tree = ReturnType<typeof parser.parse>;
type Node = Tree["topNode"];

/** Every node of the expression, in order. */
function nodes(expr: string): Node[] {
  const found: Node[] = [];
  parser.parse(expr).iterate({ enter: (ref) => void found.push(ref.node) });
  return found;
}

const text = (expr: string, node: Node | null) =>
  node === null ? "" : expr.slice(node.from, node.to);

/** A selector's matchers: label, operator, value. */
function matchers(expr: string, selector: Node) {
  return (selector.getChild("LabelMatchers")?.getChildren("UnquotedLabelMatcher") ?? []).map(
    (matcher) => ({
      label: text(expr, matcher.getChild("LabelName")),
      op: text(expr, matcher.getChild("MatchOp")),
      value: JSON.parse(text(expr, matcher.getChild("StringLiteral"))) as string,
    }),
  );
}

/** Each metric the keeper exports, with the labels its series carry once it has run. */
async function exported(): Promise<Map<string, Set<string>>> {
  const multisig = KEY(200);
  const h = await harness({ config: { watch: { multisig }, canary: { account: CANARY } } });
  await h.chain.account(KEY(101), {}, { rule: "topUpTrading" });
  await putCanary(h.chain);
  for (const [i, program] of [
    h.config.programAddress,
    ...Object.values(WATCHED_PROGRAMS),
  ].entries()) {
    h.chain.deploy(program, KEY(150 + i), 500n, KEY(199));
  }
  for (const at of Object.values(PHOENIX_GROUPS)) {
    h.chain.arenas(at, 1);
  }
  const options = {
    chain: new Chain(
      new RpcPool([{ name: "rpc1", rpc: h.chain.rpc() }], { now: () => h.clock.now }),
      h.config.programAddress,
    ),
    config: h.config,
    metrics: h.metrics,
    log: jsonLog([], () => undefined),
    now: () => h.clock.now,
  };
  await new Watch(options).tick();
  await new Canary(options).tick();
  await h.tick();
  const labels = new Map<string, Set<string>>();
  for (const line of h.metrics.registry.render().split("\n")) {
    const series = /^([a-z_]+)(?:\{(.*)\})? /.exec(line);
    if (series === null) {
      continue;
    }
    const [, name = "", inside = ""] = series;
    const known = labels.get(name) ?? new Set<string>();
    for (const [, label = ""] of inside.matchAll(/([a-z_]+)="/g)) {
      known.add(label);
    }
    labels.set(name, known);
  }
  return labels;
}

describe("the alerting rules", () => {
  it("are what src/rules.ts writes (make keeper-rules)", () => {
    expect(readFileSync(RULES_FILE, "utf8")).toBe(rulesYaml());
  });

  it("parse as Prometheus reads them", () => {
    for (const rule of RULES) {
      const broken = nodes(rule.expr).filter((node) => node.type.isError);
      expect(broken.map((node) => `${rule.alert} at ${node.from}`)).toEqual([]);
    }
  });

  it("give every function of a range a range", () => {
    for (const rule of RULES) {
      for (const call of nodes(rule.expr).filter((node) => node.name === "FunctionCall")) {
        const name = text(rule.expr, call.getChild("FunctionIdentifier"));
        if (!RANGE_FUNCTIONS.includes(name)) {
          continue;
        }
        const argument = call.getChild("FunctionCallBody")?.firstChild ?? null;
        const range =
          argument?.name === "MatrixSelector" ||
          (argument?.name === "OffsetExpr" && argument.firstChild?.name === "MatrixSelector");
        expect(range, `${rule.alert}: ${name}(${text(rule.expr, argument)})`).toBe(true);
      }
    }
  });

  it("read only the keepers' series, by the metrics, labels and values they export", async () => {
    const labels = await exported();
    labels.set("up", new Set());
    const programs = ["ballast", ...Object.keys(WATCHED_PROGRAMS)];
    const everyLabel = new Set([
      ...TARGET_LABELS,
      ...[...labels.values()].flatMap((set) => [...set]),
    ]);
    for (const rule of RULES) {
      const all = nodes(rule.expr);
      for (const selector of all.filter((node) => node.name === "VectorSelector")) {
        const metric = text(rule.expr, selector.getChild("Identifier"));
        const where = `${rule.alert}: ${metric}`;
        expect(labels.has(metric), `${where} is not exported`).toBe(true);
        const found = matchers(rule.expr, selector);
        expect(found, `${where} reads other jobs`).toContainEqual({
          label: "job",
          op: "=",
          value: JOB,
        });
        for (const { label, value } of found) {
          expect([...TARGET_LABELS, ...(labels.get(metric) ?? [])], where).toContain(label);
          if (label === "kind") {
            expect(ALERT_KINDS, where).toContain(value);
          }
          if (label === "program") {
            expect(programs, where).toContain(value);
          }
          if (label === "operation") {
            for (const operation of value.split("|")) {
              expect(CANARY_OPERATIONS, where).toContain(operation);
            }
          }
          if (label === "state") {
            expect(CANARY_STATES, where).toContain(value);
          }
        }
      }
      for (const grouping of all.filter((node) => node.name === "GroupingLabels")) {
        for (const label of grouping.getChildren("LabelName")) {
          expect([...everyLabel], rule.alert).toContain(text(rule.expr, label));
        }
      }
    }
  });

  it("read every kind of the keepers' alerts that asks something of a person", () => {
    const read = RULES.flatMap((rule) =>
      [...rule.expr.matchAll(/kind="([a-zA-Z]+)"/g)].map(([, kind]) => kind),
    );
    for (const kind of ALERT_KINDS) {
      expect(
        read.includes(kind) || kind in KINDS_WITHOUT_RULE,
        `${kind} has no rule and no reason`,
      ).toBe(true);
    }
    expect(Object.keys(KINDS_WITHOUT_RULE).filter((kind) => read.includes(kind))).toEqual([]);
  });

  it("each have a name, a severity, a wait and a runbook that exists", () => {
    const names = RULES.map((rule) => rule.alert);
    expect(new Set(names).size).toBe(names.length);
    for (const rule of RULES) {
      expect(rule.alert).toMatch(/^[A-Z][A-Za-z]+$/);
      expect(["page", "ticket"]).toContain(rule.severity);
      expect(rule.for).toMatch(/^\d+[smh]$/);
      expect(runbookFound(rule), `${rule.alert}: ${rule.runbook}`).toBe(true);
    }
  });

  it("page for the program, the multisig, Phoenix's arenas, a broken remedy or way out, and no keeper at all", () => {
    const pages = RULES.filter((rule) => rule.severity === "page").map((rule) => rule.alert);
    expect(pages).toEqual([
      "NoKeeperProtecting",
      "RemedyBroken",
      "AccountOutOfBand",
      "AccountUnreadable",
      "BallastProgramChanged",
      "BallastUpgradeAuthorityChanged",
      "UpgradeMultisigActive",
      "PhoenixArenaAdded",
      "CanaryExitBroken",
    ]);
  });

  it("tell of Lighthouse's program as of a venue's: a ticket", () => {
    const reading = (program: string) =>
      RULES.filter((rule) =>
        nodes(rule.expr)
          .filter((node) => node.name === "VectorSelector")
          .some((selector) => {
            const found = matchers(rule.expr, selector).filter(({ label }) => label === "program");
            return found.length > 0 && found.every((matcher) => selects(matcher, program));
          }),
      ).map((rule) => `${rule.alert}: ${rule.severity}`);
    expect(reading("lighthouse")).toEqual([
      "VenueProgramChanged: ticket",
      "VenueUpgradeAuthorityChanged: ticket",
    ]);
    expect(reading("lighthouse")).toEqual(reading("klend"));
  });
});

/** Whether a matcher on the label `program` selects `program`'s series. */
function selects(matcher: { readonly op: string; readonly value: string }, program: string) {
  const pattern = new RegExp(`^(?:${matcher.value})$`);
  switch (matcher.op) {
    case "=":
      return program === matcher.value;
    case "!=":
      return program !== matcher.value;
    case "=~":
      return pattern.test(program);
    case "!~":
      return !pattern.test(program);
    default:
      return false;
  }
}

/** The runbook's file exists and has a heading its anchor names, as GitHub makes anchors. */
function runbookFound(rule: AlertRule): boolean {
  const [path = "", anchor] = rule.runbook.split("#");
  const file = new URL(path, ROOT);
  if (!existsSync(file)) {
    return false;
  }
  if (anchor === undefined) {
    return true;
  }
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => /^#{1,6} /.test(line))
    .map((line) =>
      line
        .replace(/^#{1,6} /, "")
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s-]/gu, "")
        .replace(/\s/g, "-"),
    )
    .includes(anchor);
}
