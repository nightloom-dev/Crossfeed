/**
 * Metrics in Prometheus' text format (ADR 0012, "Observability"): counters, gauges and
 * histograms, with labels. Nothing here knows the keeper; the keeper names what it counts.
 */

type Labels = Readonly<Record<string, string>>;

interface Family {
  readonly name: string;
  readonly help: string;
  readonly type: "counter" | "gauge" | "histogram";
  render(): string[];
}

const key = (labels: Labels) =>
  Object.keys(labels)
    .sort()
    .map((name) => `${name}="${quoted(labels[name] ?? "")}"`)
    .join(",");

const quoted = (value: string) =>
  value.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("\n", "\\n");

const line = (name: string, labels: string, value: number) =>
  `${name}${labels.length === 0 ? "" : `{${labels}}`} ${Number.isFinite(value) ? value : 0}`;

export class Counter implements Family {
  readonly type = "counter";
  readonly #values = new Map<string, number>();

  constructor(
    readonly name: string,
    readonly help: string,
  ) {}

  inc(labels: Labels = {}, by = 1): void {
    const at = key(labels);
    this.#values.set(at, (this.#values.get(at) ?? 0) + by);
  }

  get(labels: Labels = {}): number {
    return this.#values.get(key(labels)) ?? 0;
  }

  render(): string[] {
    return [...this.#values].map(([labels, value]) => line(this.name, labels, value));
  }
}

export class Gauge implements Family {
  readonly type = "gauge";
  readonly #values = new Map<string, number>();

  constructor(
    readonly name: string,
    readonly help: string,
  ) {}

  set(value: number, labels: Labels = {}): void {
    this.#values.set(key(labels), value);
  }

  /** Stops exporting the series: for a label whose value changed, such as who holds a key. */
  delete(labels: Labels = {}): void {
    this.#values.delete(key(labels));
  }

  get(labels: Labels = {}): number | undefined {
    return this.#values.get(key(labels));
  }

  render(): string[] {
    return [...this.#values].map(([labels, value]) => line(this.name, labels, value));
  }
}

export class Histogram implements Family {
  readonly type = "histogram";
  readonly #series = new Map<string, { counts: number[]; sum: number; count: number }>();

  constructor(
    readonly name: string,
    readonly help: string,
    readonly buckets: readonly number[],
  ) {}

  observe(value: number, labels: Labels = {}): void {
    const at = key(labels);
    const series = this.#series.get(at) ?? {
      counts: this.buckets.map(() => 0),
      sum: 0,
      count: 0,
    };
    this.buckets.forEach((bound, i) => {
      if (value <= bound) {
        series.counts[i] = (series.counts[i] ?? 0) + 1;
      }
    });
    series.sum += value;
    series.count += 1;
    this.#series.set(at, series);
  }

  render(): string[] {
    return [...this.#series].flatMap(([labels, series]) => {
      const withLe = (le: string) => (labels.length === 0 ? `le="${le}"` : `${labels},le="${le}"`);
      return [
        ...this.buckets.map((bound, i) =>
          line(`${this.name}_bucket`, withLe(String(bound)), series.counts[i] ?? 0),
        ),
        line(`${this.name}_bucket`, withLe("+Inf"), series.count),
        line(`${this.name}_sum`, labels, series.sum),
        line(`${this.name}_count`, labels, series.count),
      ];
    });
  }
}

/** Every family the keeper exports, rendered together. */
export class Registry {
  readonly #families: Family[] = [];

  counter(name: string, help: string): Counter {
    return this.add(new Counter(name, help));
  }

  gauge(name: string, help: string): Gauge {
    return this.add(new Gauge(name, help));
  }

  histogram(name: string, help: string, buckets: readonly number[]): Histogram {
    return this.add(new Histogram(name, help, buckets));
  }

  /** The text `/metrics` answers with. */
  render(): string {
    return `${this.#families
      .flatMap((family) => [
        `# HELP ${family.name} ${family.help}`,
        `# TYPE ${family.name} ${family.type}`,
        ...family.render(),
      ])
      .join("\n")}\n`;
  }

  private add<F extends Family>(family: F): F {
    if (this.#families.some((known) => known.name === family.name)) {
      throw new RangeError(`the metric ${family.name} is registered twice`);
    }
    this.#families.push(family);
    return family;
  }
}

/**
 * Every kind of alert the keeper raises (README.md, "Alerts"). Each starts at zero, so that
 * Prometheus sees the first of a kind rise: a series that appears at 1 has risen from nothing
 * it saw.
 */
export const ALERT_KINDS = [
  "lowBalance",
  "broken",
  "outOfBand",
  "noInstruction",
  "waiting",
  "rentBudget",
  "unreadable",
  "programChanged",
  "multisig",
  "phoenixArenas",
  "canary",
] as const;

export type AlertKind = (typeof ALERT_KINDS)[number];

/**
 * What the keeper counts (ADR 0012, "Observability"). The counters Prometheus' rules read for
 * a rise start at zero: each kind of alert, and each of `providers`' failures.
 */
export function keeperMetrics(
  providers: readonly string[] = [],
  registry: Registry = new Registry(),
) {
  const alerts = registry.counter("keeper_alerts_total", "Alerts raised, by kind.");
  for (const kind of ALERT_KINDS) {
    alerts.inc({ kind }, 0);
  }
  const rpcErrors = registry.counter("keeper_rpc_errors_total", "Failed requests, by provider.");
  for (const provider of providers) {
    rpcErrors.inc({ provider }, 0);
  }
  return {
    registry,
    ticks: registry.counter("keeper_ticks_total", "Looks at what is due."),
    accounts: registry.gauge("keeper_accounts", "Accounts the keeper follows, by state."),
    simulations: registry.counter(
      "keeper_simulations_total",
      "Simulations, by what the program answered.",
    ),
    transactions: registry.counter(
      "keeper_transactions_total",
      "Transactions sent, by what they did and how they ended.",
    ),
    dueToLanded: registry.histogram(
      "keeper_due_to_landed_seconds",
      "From an account found out of band to its remedy landed.",
      [1, 2, 5, 10, 20, 30, 60, 120, 300],
    ),
    oldestCheck: registry.gauge(
      "keeper_oldest_check_seconds",
      "How long ago the account checked least recently was checked.",
    ),
    healthy: registry.gauge(
      "keeper_healthy",
      "1 while /health passes: the accounts listed, each checked lately, the key above its minimum.",
    ),
    balance: registry.gauge("keeper_balance_lamports", "What the keeper's key holds."),
    rpcErrors,
    rentCreations: registry.counter(
      "keeper_token_accounts_created_total",
      "Token accounts the keeper created and paid rent for.",
    ),
    alerts,
    deployedSlot: registry.gauge(
      "keeper_program_deployed_slot",
      "The slot each watched program was last deployed in, by program; 0 once its data is closed.",
    ),
    programAuthority: registry.gauge(
      "keeper_program_authority",
      "Who may upgrade each watched program, as a label: an address, or none. Always 1.",
    ),
    multisigLatestSlot: registry.gauge(
      "keeper_multisig_latest_slot",
      "The slot of the newest transaction the upgrade multisig took part in; 0 for none.",
    ),
    multisigTransactions: registry.counter(
      "keeper_multisig_transactions_total",
      "Transactions the upgrade multisig took part in since the keeper started.",
    ),
    phoenixArenas: registry.gauge(
      "keeper_phoenix_arenas",
      "How many arenas each of Phoenix's groups of accounts spans, by group: Ballast's program passes one.",
    ),
    canaryOperation: registry.gauge(
      "keeper_canary_operation",
      "1 for the state each owner's operation was in at the canary's last round, 0 for the others.",
    ),
    canaryBrokenRounds: registry.gauge(
      "keeper_canary_broken_rounds",
      "Rounds in a row in which each owner's operation failed on the canary otherwise than its own state explains: 0 once it runs or is refused; a round that skips it, or does not finish, leaves it as it was.",
    ),
    canaryRounds: registry.counter(
      "keeper_canary_rounds_total",
      "Rounds of the canary's probes finished: each operation simulated, or skipped for a reason.",
    ),
  };
}

export type KeeperMetrics = ReturnType<typeof keeperMetrics>;
