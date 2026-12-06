/**
 * The account as the screens show it: the venues' health scales, where the money is, the
 * yield, the banners and the steps of "close everything".
 */
import type { Action, Settings } from "@ballast/math";
import type {
  AccountView,
  CloseStep,
  HealthLevel,
  State,
  Venue,
  YieldView,
} from "@ballast/sdk/risk";
import { HEALTH_TONES, type Tone } from "@ballast/tokens";
import type { I18n } from "../i18n.js";
import { usdTogether } from "./i18n.js";

/** A venue's health scale (docs/ux/risk-visualization.md, "Здоровье площадок"). */
export interface VenueMeterView {
  readonly venue: Venue;
  readonly name: string;
  readonly health: HealthLevel;
  readonly tone: Tone;
  /** "Debt load" or "Margin level". */
  readonly metric: string;
  readonly value: string;
  /** Where the value is on the scale, 0–100: liquidation is always on the right. */
  readonly fill: number;
  /** Where the autopilot's concern starts, 0–100: from there to liquidation is the risky end. */
  readonly risky: number;
  /** The autopilot's thresholds on the scale; liquidation is its right end. */
  readonly ticks: readonly { readonly at: number; readonly label: string }[];
  /** The autopilot's threshold in a sentence. */
  readonly threshold: string;
  /** The meter's value for a screen reader. */
  readonly valueText: string;
}

const clampShare = (share: number) => Math.min(100, Math.max(0, share * 100));

/**
 * The autopilot is handling it: in the protect mode, a venue is out of its band and a
 * transfer is on its way. Then the screens say "Autopilot acting" in place of "Needs
 * attention": there is nothing for the owner to do.
 */
export function autopilotHandling(state: State, settings: Settings): boolean {
  return settings.mode === "protect" && state.health === "watch" && state.protect.acting.length > 0;
}

/**
 * The target's tick on a scale: its number, or "target" when the value stands right on it, so
 * the same number isn't said twice, over the mark and under it.
 */
function targetLabel(target: number, value: number, i18n: I18n): string {
  return i18n.bps(target) === i18n.bps(value) ? i18n.t("venue.scale.target") : i18n.bps(target);
}

/**
 * A venue's health: liquidating at 100%, otherwise out of the autopilot's band means
 * "watch", or "danger" when the rule has to reduce positions or can't help.
 */
export function venueHealth(
  venue: Venue,
  account: AccountView,
  settings: Settings,
  decision: Action,
): HealthLevel {
  const reducing = ["reduceTrading", "reduceLending", "noRemedy"].includes(decision.kind);
  if (venue === "kamino") {
    const load = account.kamino.debtLoad;
    if (load >= 10_000) {
      return "liquidating";
    }
    return load > settings.lending.trigger ? (reducing ? "danger" : "watch") : "ok";
  }
  const level = account.phoenix.marginLevel;
  if (level === null) {
    return "ok";
  }
  if (level <= 10_000) {
    return "liquidating";
  }
  return level < settings.trading.min ? (reducing ? "danger" : "watch") : "ok";
}

export function venueMeters(
  account: AccountView,
  settings: Settings,
  decision: Action,
  i18n: I18n,
): readonly VenueMeterView[] {
  const liquidation = i18n.t("venue.liquidationAt100");
  const meters: VenueMeterView[] = [];

  const load = account.kamino.debtLoad;
  const kaminoHealth = venueHealth("kamino", account, settings, decision);
  const trigger = i18n.t("venue.trigger", {
    trigger: i18n.bps(settings.lending.trigger),
    target: i18n.bps(settings.lending.target),
  });
  const loadLabel = i18n.t("venue.debtLoad.label");
  meters.push({
    venue: "kamino",
    name: i18n.t("venue.kamino"),
    health: kaminoHealth,
    tone: HEALTH_TONES[kaminoHealth],
    metric: loadLabel,
    value: i18n.bps(load),
    fill: clampShare(load / 10_000),
    risky: settings.lending.trigger / 100,
    ticks: [
      {
        at: settings.lending.target / 100,
        label: targetLabel(settings.lending.target, load, i18n),
      },
      { at: settings.lending.trigger / 100, label: i18n.bps(settings.lending.trigger) },
    ],
    threshold: trigger,
    valueText: `${loadLabel} ${i18n.bps(load)}. ${trigger}. ${liquidation}`,
  });

  const level = account.phoenix.marginLevel;
  if (level !== null) {
    // Reversed: the top of the band on the left, liquidation (100%) on the right.
    const { min, target, max } = settings.trading;
    const at = (value: number) => clampShare((max - value) / (max - 10_000));
    const phoenixHealth = venueHealth("phoenix", account, settings, decision);
    const minimum = i18n.t("venue.minimum", {
      min: i18n.bps(min),
      target: i18n.bps(target),
      max: i18n.bps(max),
    });
    const levelLabel = i18n.t("venue.marginLevel.label");
    meters.push({
      venue: "phoenix",
      name: i18n.t("venue.phoenix"),
      health: phoenixHealth,
      tone: HEALTH_TONES[phoenixHealth],
      metric: levelLabel,
      value: i18n.bps(level),
      fill: at(level),
      risky: at(min),
      ticks: [
        { at: at(max), label: i18n.bps(max) },
        { at: at(target), label: targetLabel(target, level, i18n) },
        { at: at(min), label: i18n.bps(min) },
      ],
      threshold: minimum,
      valueText: `${levelLabel} ${i18n.bps(level)}. ${minimum}. ${liquidation}`,
    });
  }
  return meters;
}

/** One part of "where the money is". */
export interface MoneyPart {
  readonly id: "collateral" | "margin" | "free";
  readonly label: string;
  readonly amount: string;
  readonly earning: boolean;
  /** Its share of the bar, 0–100; a negative balance takes none. */
  readonly share: number;
}

export interface Money {
  readonly parts: readonly MoneyPart[];
  readonly debt: { readonly label: string; readonly amount: string; readonly rate: string };
  readonly netValue: { readonly label: string; readonly amount: string };
  readonly earningShare: string;
  readonly positions: readonly {
    readonly asset: string;
    readonly side: string;
    readonly size: string;
    readonly notional: string;
    readonly pnl: string;
  }[];
}

export function moneyOf(account: AccountView, yieldView: YieldView, i18n: I18n): Money {
  const amounts = {
    collateral: account.kamino.collateral,
    margin: account.phoenix.equity,
    free: account.idle,
  };
  const positive = (value: bigint) => (value > 0n ? value : 0n);
  const total =
    positive(amounts.collateral) + positive(amounts.margin) + positive(amounts.free) || 1n;
  const debt = account.kamino.debt;
  // The parts, the debt and the net value are one column: one precision.
  const [collateral = "", margin = "", free = "", owed = "", net = ""] = usdTogether(
    [amounts.collateral, amounts.margin, amounts.free, -debt, account.netValue],
    i18n,
  );
  const shown = { collateral, margin, free };
  const part = (id: MoneyPart["id"], earning: boolean): MoneyPart => ({
    id,
    label: i18n.t(
      id === "collateral" ? "money.collateral" : id === "margin" ? "money.margin" : "money.free",
    ),
    amount: shown[id],
    earning,
    share: Number((positive(amounts[id]) * 10_000n) / total) / 100,
  });
  const rate = debt === 0n ? 0 : Number((-yieldView.borrowInterest * 10_000n) / debt);
  return {
    parts: [part("collateral", true), part("margin", false), part("free", false)],
    debt: {
      label: i18n.t("money.debt"),
      amount: owed,
      rate: i18n.t("account.yield.perYear", { rate: i18n.rate(rate) }),
    },
    netValue: { label: i18n.t("account.netValue.title"), amount: net },
    earningShare: i18n.t("money.earningShare", {
      amount: i18n.usd(amounts.collateral),
      share: i18n.bps(
        account.netValue > 0n ? Number((amounts.collateral * 10_000n) / account.netValue) : 0,
      ),
      loan: amounts.collateral > account.netValue && debt > 0n ? "yes" : "no",
    }),
    positions: account.phoenix.positions.map((position) => ({
      asset: position.asset.toUpperCase(),
      side: i18n.t(position.size < 0n ? "trade.side.short" : "trade.side.long"),
      size: i18n.token(position.size < 0n ? -position.size : position.size, 9, {
        symbol: position.asset.toUpperCase(),
      }),
      notional: i18n.usd(position.notional),
      pnl: i18n.usd(position.pnl, { sign: "always" }),
    })),
  };
}

/** The yield breakdown: each part per year, signed. */
export function yieldRows(
  yieldView: YieldView,
  i18n: I18n,
): readonly { readonly label: string; readonly amount: string; readonly total?: true }[] {
  // One column: one precision.
  const [jlp = "", interest = "", funding = "", fees = "", total = ""] = usdTogether(
    [yieldView.jlp, yieldView.borrowInterest, yieldView.funding, yieldView.fees, yieldView.total],
    i18n,
    { sign: "always" },
  );
  return [
    { label: i18n.t("yield.jlp"), amount: jlp },
    { label: i18n.t("yield.borrowInterest"), amount: interest },
    { label: i18n.t("yield.funding"), amount: funding },
    { label: i18n.t("yield.fees"), amount: fees },
    { label: i18n.t("yield.total"), amount: total, total: true },
  ];
}

/** A banner (docs/ux/information-architecture.md, "Навигация"). */
export interface BannerView {
  readonly id: "liquidation" | "noRemedy" | "venueDegraded" | "stale" | "pending";
  readonly priority: number;
  readonly tone: Tone;
  readonly title: string;
  readonly body: string | null;
  /** Priorities 1–3 stay until their cause is gone. */
  readonly dismissible: boolean;
}

export interface BannerInputs {
  readonly state: State | null;
  readonly settings: Settings;
  readonly degraded: Venue | null;
  /** When the data was last updated, if it is out of date (prototype clock). */
  readonly staleSince: number | null;
  /** When a pending change takes effect, if there is one. */
  readonly pendingDue: number | null;
  readonly now: number;
}

/** The banners in force, most urgent first. */
export function bannersFor(inputs: BannerInputs, i18n: I18n): readonly BannerView[] {
  const banners: BannerView[] = [];
  const { state } = inputs;
  const venueName = (venue: Venue) => i18n.t(venue === "kamino" ? "venue.kamino" : "venue.phoenix");
  if (state !== null) {
    for (const venue of ["kamino", "phoenix"] as const) {
      if (venueHealth(venue, state.account, inputs.settings, state.decision) === "liquidating") {
        banners.push({
          id: "liquidation",
          priority: 1,
          tone: "critical",
          title: i18n.t("banner.liquidation.title", { venue: venueName(venue) }),
          body: i18n.t("banner.liquidation.body"),
          dismissible: false,
        });
      }
    }
    if (state.decision.kind === "noRemedy") {
      const venue =
        venueHealth("kamino", state.account, inputs.settings, state.decision) === "ok"
          ? "phoenix"
          : "kamino";
      banners.push({
        id: "noRemedy",
        priority: 2,
        tone: "serious",
        title: i18n.t("banner.noRemedy.title"),
        body: i18n.t("banner.noRemedy.body", { venue: venueName(venue) }),
        dismissible: false,
      });
    }
  }
  if (inputs.degraded !== null) {
    banners.push({
      id: "venueDegraded",
      priority: 3,
      tone: "warning",
      title: i18n.t("banner.venueDegraded.title", { venue: venueName(inputs.degraded) }),
      body: i18n.t("banner.venueDegraded.body", { venue: venueName(inputs.degraded) }),
      dismissible: false,
    });
  }
  if (inputs.staleSince !== null) {
    banners.push({
      id: "stale",
      priority: 4,
      tone: "warning",
      title: i18n.t("banner.stale.title"),
      body: i18n.t("banner.stale.body", { ago: i18n.ago(inputs.staleSince, inputs.now) }),
      dismissible: true,
    });
  }
  if (inputs.pendingDue !== null) {
    banners.push({
      id: "pending",
      priority: 6,
      tone: "info",
      title: i18n.t("banner.pending.title", {
        remaining: i18n.duration(inputs.pendingDue - inputs.now),
      }),
      body: null,
      dismissible: true,
    });
  }
  return banners.sort((a, b) => a.priority - b.priority);
}

/**
 * What closing everything needs from the owner's wallet: the Kamino debt that the account's
 * own USDC, its Phoenix margin and free balance, doesn't cover. Zero when it covers it.
 */
export function closeShortfall(state: State): bigint {
  const { steps } = state.closeAll;
  const margin = steps.find((step) => step.step === "withdrawMargin")?.amount ?? 0n;
  const debt = steps.find((step) => step.step === "repayDebt")?.amount ?? 0n;
  const cash = margin + state.account.idle;
  return debt > cash ? debt - cash : 0n;
}

/**
 * Closing everything as the close screen tells it: all the JLP comes back, and the loan is
 * repaid with the account's own USDC and, for what that doesn't cover, the owner's. The
 * overview says the same numbers.
 */
export interface ClosePlan {
  /** USDC the owner sends from the wallet to repay the rest of the loan, in micro-dollars. */
  readonly send: bigint;
  /** All the collateral, in JLP billionths. */
  readonly jlp: bigint;
  /** USDC left over once the debt is repaid. */
  readonly leftover: bigint;
  /** What returns to the wallet: the collateral and the USDC left, in micro-dollars. */
  readonly back: bigint;
  /** Fees and slippage, without a sale of collateral. */
  readonly costs: bigint;
}

export function closePlan(state: State): ClosePlan {
  const { steps } = state.closeAll;
  const margin = steps.find((step) => step.step === "withdrawMargin")?.amount ?? 0n;
  const repay = steps.find(
    (step): step is Extract<CloseStep, { step: "repayDebt" }> => step.step === "repayDebt",
  );
  const debt = repay?.amount ?? 0n;
  const cash = margin + state.account.idle;
  const leftover = cash > debt ? cash - debt : 0n;
  const { jlp, collateral } = state.account.kamino;
  return {
    send: closeShortfall(state),
    jlp,
    leftover,
    back: collateral + leftover,
    costs: state.closeAll.costs - (repay?.cost ?? 0n),
  };
}

/** USDC to send, in whole USDC rounded up: a cent short would stop the closing. */
export function usdcUp(amount: bigint, i18n: I18n): string {
  const whole = ((amount + 999_999n) / 1_000_000n) * 1_000_000n;
  return i18n.token(whole, 6, { symbol: "USDC", maxFractionDigits: 0 });
}

export interface CloseStepView {
  readonly step: CloseStep["step"];
  readonly label: string;
  readonly detail: string;
}

export function closeSteps(steps: readonly CloseStep[], i18n: I18n): readonly CloseStepView[] {
  return steps.map((step) => ({
    step: step.step,
    label: i18n.t(`closeAll.step.${step.step}`),
    detail: stepDetail(step, i18n),
  }));
}

/** What a step moves: the positions' size, the money, or the collateral and its value. */
function stepDetail(step: CloseStep, i18n: I18n): string {
  switch (step.step) {
    case "closePositions":
      return i18n.usd(step.notional);
    case "withdrawMargin":
    case "repayDebt":
    case "sweep":
      return i18n.usd(step.amount);
    case "withdrawCollateral":
      return `${i18n.token(step.jlp, 9, { symbol: "JLP", maxFractionDigits: 2 })} · ${i18n.usd(step.value)}`;
  }
}
