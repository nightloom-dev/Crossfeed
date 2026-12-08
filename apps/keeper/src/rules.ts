/**
 * The alerting rules for the keepers and what they watch (README.md, "Monitoring"), as data:
 * `prometheus/rules.yml` is written from them (`make keeper-rules`), and the tests check that
 * every expression parses and names only the metrics and labels the keeper exports.
 *
 * Two kinds of rule. A rule on state reads a gauge, and Prometheus, which keeps the series,
 * compares its value now with the last one before, however long ago the keeper restarted: a
 * deployment while no keeper ran is still told. A rule on events reads
 * `keeper_alerts_total`: what one run of a keeper told, while it ran.
 *
 * A page is for a person now; a ticket waits for working hours (docs/ops/incident-response.md,
 * "Severity"). Several keepers each fire the same alert: Alertmanager groups them by
 * `alertname` and `program` (README.md, "Monitoring").
 */

import { EXIT_OPERATIONS } from "./canary.js";

export type Severity = "page" | "ticket";

export interface AlertRule {
  /** Its name: what Alertmanager groups and routes by. */
  readonly alert: string;
  readonly expr: string;
  /** How long the expression holds before the alert fires: "0s" at once. */
  readonly for: string;
  readonly severity: Severity;
  /** One line for the person paged; Prometheus fills in `{{ $labels.… }}`. */
  readonly summary: string;
  /** What to do: a file in this repository and its heading. */
  readonly runbook: string;
}

export interface RuleGroup {
  readonly name: string;
  readonly rules: readonly AlertRule[];
}

/** The job Prometheus scrapes the keepers as: every rule reads only its series. */
export const JOB = "ballast-keeper";

const job = `job="${JOB}"`;
/** How long a change of state is told: the value now differs from the last one before this. */
const TOLD_FOR = "15m";
/** How far back the last value before is looked for: Prometheus' retention must hold it. */
const REMEMBERED = "7d";

/** The series of `selector` whose value differs from the last one before {@link TOLD_FOR}. */
const changed = (selector: string) =>
  `${selector}\n  != last_over_time(${selector}[${REMEMBERED}] offset ${TOLD_FOR})`;

/**
 * Who may upgrade a program, as a label, newly: an address never seen in the window before
 * {@link TOLD_FOR}, for a program that had another in it. A keeper's first read is not news.
 */
const newAuthority = (selector: string) => {
  const before = `last_over_time(${selector}[${REMEMBERED}] offset ${TOLD_FOR})`;
  return `(\n  ${selector}\n    unless on(job, instance, program, authority) ${before}\n)\n  and on(job, instance, program) ${before}`;
};

const RESPONSE = "docs/ops/incident-response.md";
const UPGRADES = "docs/ops/program-upgrade.md";
const CANARY = "docs/ops/canary.md";
const KEEPER = "apps/keeper/README.md";

const KEEPERS: readonly AlertRule[] = [
  {
    alert: "NoKeeperProtecting",
    expr: `(\n  count(\n    keeper_healthy{${job}} == 1\n      and on(job, instance) rate(keeper_ticks_total{${job}}[2m]) > 0\n  )\n  or vector(0)\n) == 0`,
    for: "2m",
    severity: "page",
    summary: "No keeper is healthy and ticking: no account is protected.",
    runbook: `${RESPONSE}#our-keepers-are-down-or-behind-t-65-t-66`,
  },
  {
    alert: "KeeperDown",
    expr: `up{${job}} == 0`,
    for: "5m",
    severity: "ticket",
    summary: "The keeper at {{ $labels.instance }} does not answer on /metrics.",
    runbook: `${KEEPER}#container`,
  },
  {
    alert: "KeeperStuck",
    expr: `rate(keeper_ticks_total{${job}}[5m]) == 0`,
    for: "5m",
    severity: "ticket",
    summary: "The keeper at {{ $labels.instance }} answers, but its loop has stopped.",
    runbook: `${KEEPER}#container`,
  },
  {
    alert: "KeeperUnhealthy",
    expr: `keeper_healthy{${job}} == 0`,
    for: "5m",
    severity: "ticket",
    summary:
      "The keeper at {{ $labels.instance }} fails /health: its reasons say whether the accounts are not listed, one was not checked lately, or the key is low.",
    runbook: `${KEEPER}#endpoints`,
  },
  {
    alert: "KeeperRpcErrors",
    expr: `sum by (job, instance, provider) (rate(keeper_rpc_errors_total{${job}}[5m])) > 0.1`,
    for: "10m",
    severity: "ticket",
    summary:
      "The keeper at {{ $labels.instance }} sees {{ $labels.provider }} fail a request every ten seconds or more often.",
    runbook: `${KEEPER}#run`,
  },
];

/** The keepers' own alerts that ask something of a person (README.md, "Alerts"). */
const told = (
  alert: string,
  kind: string,
  severity: Severity,
  summary: string,
  runbook: string,
): AlertRule => ({
  alert,
  expr: `increase(keeper_alerts_total{${job}, kind="${kind}"}[10m]) > 0`,
  for: "0s",
  severity,
  summary,
  runbook,
});

const TOLD: readonly AlertRule[] = [
  told(
    "RemedyBroken",
    "broken",
    "page",
    "A remedy fails in simulation otherwise than the program says it should: a venue changed, or the lookup table lacks an address.",
    `${RESPONSE}#a-venues-change-broke-a-remedy-or-an-owners-instruction-t-39-t-40`,
  ),
  told(
    "AccountOutOfBand",
    "outOfBand",
    "page",
    "An account stays out of band while the keeper sends its remedy.",
    `${KEEPER}#alerts`,
  ),
  told(
    "AccountUnreadable",
    "unreadable",
    "page",
    "An account of the program does not decode: a newer program than this keeper.",
    `${KEEPER}#alerts`,
  ),
  told(
    "OwnerMustAct",
    "noInstruction",
    "ticket",
    "The rule names an action no instruction runs: only the owner can act.",
    `${KEEPER}#alerts`,
  ),
  told(
    "RemedyWaiting",
    "waiting",
    "ticket",
    "A remedy waits on a pending withdrawal longer than it should.",
    `${KEEPER}#alerts`,
  ),
];

const WATCH: readonly AlertRule[] = [
  {
    alert: "BallastProgramChanged",
    expr: changed(`keeper_program_deployed_slot{${job}, program="ballast"}`),
    for: "0s",
    severity: "page",
    summary:
      "Ballast's program was deployed again, or its data closed: deployed slot {{ printf `%.0f` $value }}. Unless an upgrade was executed now, this is SEV-1.",
    runbook: `${RESPONSE}#the-multisig-or-the-program-changed-when-nobody-expected-it`,
  },
  {
    alert: "VenueProgramChanged",
    expr: changed(`keeper_program_deployed_slot{${job}, program!="ballast"}`),
    for: "0s",
    severity: "ticket",
    summary:
      "{{ $labels.program }} was deployed again, or its data closed: run the fork tests on a fresh snapshot.",
    runbook: `${KEEPER}#watch`,
  },
  {
    alert: "BallastUpgradeAuthorityChanged",
    expr: newAuthority(`keeper_program_authority{${job}, program="ballast"}`),
    for: "0s",
    severity: "page",
    summary:
      "Who may upgrade Ballast's program changed: now {{ $labels.authority }}. Unless the multisig executed it now, this is SEV-1.",
    runbook: `${RESPONSE}#the-multisig-or-the-program-changed-when-nobody-expected-it`,
  },
  {
    alert: "VenueUpgradeAuthorityChanged",
    expr: newAuthority(`keeper_program_authority{${job}, program!="ballast"}`),
    for: "0s",
    severity: "ticket",
    summary:
      "Who may upgrade {{ $labels.program }} changed: now {{ $labels.authority }}. Read the venue's announcement.",
    runbook: `${KEEPER}#watch`,
  },
  {
    alert: "UpgradeMultisigActive",
    expr: changed(`keeper_multisig_latest_slot{${job}}`),
    for: "0s",
    severity: "page",
    summary:
      "The upgrade multisig took part in a transaction: a proposal, an approval, a cancellation or an execution. Unless it was planned, this is SEV-1.",
    runbook: `${UPGRADES}#watching`,
  },
  {
    alert: "PhoenixArenaAdded",
    expr: `keeper_phoenix_arenas{${job}} != 1`,
    for: "0s",
    severity: "page",
    summary:
      "Phoenix's {{ $labels.group }} spans {{ $value }} arenas: Ballast's program passes one, so every call that names it fails. Deploy the version that passes them.",
    runbook: `${KEEPER}#watch`,
  },
];

/** The canary's operations that are steps of the way out, as a label's pattern. */
const exits = EXIT_OPERATIONS.join("|");
/**
 * Rounds in a row an operation must fail before a rule fires: one odd answer of an RPC pages
 * nobody. Counted by the keeper, so a round that does not finish never confirms a break; a
 * keeper that restarts counts from nothing, and fires two rounds after it starts at worst.
 */
const BROKEN_ROUNDS = 2;
const broken = (match: "=~" | "!~") =>
  `keeper_canary_broken_rounds{${job}, operation${match}"${exits}"} >= ${BROKEN_ROUNDS}`;

/**
 * The canary's operations (`src/canary.ts`), probed a round every five minutes by default,
 * ten at most (`canary.every`).
 */
const CANARY_RULES: readonly AlertRule[] = [
  {
    alert: "CanaryExitBroken",
    expr: broken("=~"),
    for: "0s",
    severity: "page",
    summary:
      "On the canary, {{ $labels.operation }} fails in simulation otherwise than the program says it may, {{ printf `%.0f` $value }} rounds in a row: a step of the owners' way out. A venue or the program changed, a venue's prices are failing, or the canary lacks SOL.",
    runbook: `${CANARY}#an-operation-fails-on-the-canary`,
  },
  {
    alert: "CanaryBroken",
    expr: broken("!~"),
    for: "0s",
    severity: "ticket",
    summary:
      "On the canary, {{ $labels.operation }} fails in simulation otherwise than the program says it may, {{ printf `%.0f` $value }} rounds in a row: owners cannot do it now.",
    runbook: `${CANARY}#an-operation-fails-on-the-canary`,
  },
  {
    alert: "CanaryNotProbed",
    // Ten minutes more: a keeper probing the canary for the first time has counted one round
    // only, which is no increase until its second.
    expr: `(sum(increase(keeper_canary_rounds_total{${job}}[30m])) or vector(0)) == 0`,
    for: "10m",
    severity: "ticket",
    summary:
      "No keeper finished a round of the canary's probes in thirty minutes: its keeper is down, or the canary cannot be read.",
    runbook: `${CANARY}#the-canary-is-not-probed`,
  },
  {
    alert: "CanaryOperationSkipped",
    expr: `keeper_canary_operation{${job}, state="skipped"} == 1`,
    for: "1h",
    severity: "ticket",
    summary:
      "On the canary, {{ $labels.operation }} has not been probed for an hour: the canary lacks what it moves. Restore its shape.",
    runbook: `${CANARY}#an-operation-is-skipped`,
  },
];

export const RULE_GROUPS: readonly RuleGroup[] = [
  { name: "ballast-keepers", rules: [...KEEPERS, ...TOLD] },
  { name: "ballast-watch", rules: WATCH },
  { name: "ballast-canary", rules: CANARY_RULES },
];

/** The rules as Prometheus reads them: `prometheus/rules.yml`. */
export function rulesYaml(groups: readonly RuleGroup[] = RULE_GROUPS): string {
  const lines = [
    "# Written by `make keeper-rules` from apps/keeper/src/rules.ts: change that, not this.",
    '# What each alert asks of a person: apps/keeper/README.md, "Monitoring".',
    "groups:",
  ];
  for (const group of groups) {
    lines.push(`  - name: ${group.name}`, "    rules:");
    for (const rule of group.rules) {
      lines.push(
        `      - alert: ${rule.alert}`,
        "        expr: |-",
        ...rule.expr.split("\n").map((line) => `          ${line}`),
        `        for: ${rule.for}`,
        "        labels:",
        `          severity: ${rule.severity}`,
        "        annotations:",
        `          summary: ${JSON.stringify(rule.summary)}`,
        `          runbook: ${JSON.stringify(rule.runbook)}`,
      );
    }
  }
  return `${lines.join("\n")}\n`;
}
