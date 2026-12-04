/**
 * The account as the screens show it: which state and which mode's view are in force
 * after what the participant did, the venues' health scales, where the money is, the
 * yield and the banners.
 */
import { HEALTH_TONES, type Tone } from "@ballast/tokens";
import type { I18n } from "../app/i18n.js";
import type { Session } from "../app/session.js";
import type {
  AccountView,
  Action,
  ActionRecord,
  CloseStep,
  HealthLevel,
  Mode,
  ModeView,
  Scenario,
  Settings,
  State,
  Suggestion,
  Venue,
  YieldView,
} from "../model/data.js";

/** What the account screens show now. */
export interface Current {
  /** `null` for an empty account, or once everything is closed. */
  readonly state: State | null;
  readonly mode: Mode;
  /** The view of the mode in force: its actions in flight and its headroom. */
  readonly view: ModeView | null;
  /** The autopilot's actions on their way: only when it protects. */
  readonly acting: readonly ActionRecord[];
  /** The warn-only suggestion, until the participant has done it. */
  readonly suggestion: Suggestion | null;
}

export function currentOf(scenario: Scenario, session: Session): Current {
  const mode = session.mode;
  const state = session.closed
    ? null
    : session.suggestionDone && scenario.suggestion !== null
      ? scenario.suggestion.after
      : scenario.now;
  if (state === null) {
    return { state, mode, view: null, acting: [], suggestion: null };
  }
  const view = mode === "protect" ? state.protect : state.notActing;
  return {
    state,
    mode,
    view,
    acting: view.acting,
    suggestion: mode === "warnOnly" && !session.suggestionDone ? scenario.suggestion : null,
  };
}

/** A venue's health scale (docs/ux/risk-visualization.md, "Здоровье площадок"). */
export interface VenueMeter {
  readonly venue: Venue;
  readonly name: string;
  readonly health: HealthLevel;
  readonly tone: Tone;
  /** "Debt load" or "Margin level". */
  readonly metric: string;
  readonly value: string;
  /** How far the fill reaches, 0–100: liquidation is always on the right. */
  readonly fill: number;
  /** The autopilot's thresholds on the scale; liquidation is its right end. */
  readonly ticks: readonly { readonly at: number; readonly label: string }[];
  /** The autopilot's threshold in a sentence. */
  readonly threshold: string;
  /** The meter's value for a screen reader. */
  readonly valueText: string;
}

const clampShare = (share: number) => Math.min(100, Math.max(0, share * 100));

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
): readonly VenueMeter[] {
  const liquidation = i18n.t("venue.liquidationAt100");
  const meters: VenueMeter[] = [];

  const load = account.kamino.debtLoad;
  const kaminoHealth = venueHealth("kamino", account, settings, decision);
  const trigger = i18n.t("venue.trigger", { trigger: i18n.bps(settings.lending.trigger) });
  const loadLabel = i18n.t("venue.debtLoad.label");
  meters.push({
    venue: "kamino",
    name: i18n.t("venue.kamino"),
    health: kaminoHealth,
    tone: HEALTH_TONES[kaminoHealth],
    metric: loadLabel,
    value: i18n.bps(load),
    fill: clampShare(load / 10_000),
    ticks: [
      { at: settings.lending.target / 100, label: i18n.bps(settings.lending.target) },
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
    const minimum = i18n.t("venue.minimum", { min: i18n.bps(min) });
    const levelLabel = i18n.t("venue.marginLevel.label");
    meters.push({
      venue: "phoenix",
      name: i18n.t("venue.phoenix"),
      health: phoenixHealth,
      tone: HEALTH_TONES[phoenixHealth],
      metric: levelLabel,
      value: i18n.bps(level),
      fill: at(level),
      ticks: [
        { at: at(max), label: i18n.bps(max) },
        { at: at(target), label: i18n.bps(target) },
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
  const part = (id: MoneyPart["id"], earning: boolean): MoneyPart => ({
    id,
    label: i18n.t(
      id === "collateral" ? "money.collateral" : id === "margin" ? "money.margin" : "money.free",
    ),
    amount: i18n.usd(amounts[id]),
    earning,
    share: Number((positive(amounts[id]) * 10_000n) / total) / 100,
  });
  const debt = account.kamino.debt;
  const rate = debt === 0n ? 0 : Number((-yieldView.borrowInterest * 10_000n) / debt);
  return {
    parts: [part("collateral", true), part("margin", false), part("free", false)],
    debt: {
      label: i18n.t("money.debt"),
      amount: i18n.usd(-debt),
      rate: i18n.t("account.yield.perYear", { rate: i18n.rate(rate) }),
    },
    netValue: { label: i18n.t("account.netValue.title"), amount: i18n.usd(account.netValue) },
    earningShare: i18n.t("money.earningShare", {
      share: i18n.bps(
        account.netValue > 0n ? Number((amounts.collateral * 10_000n) / account.netValue) : 0,
      ),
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
  const signed = (value: bigint) => i18n.usd(value, { sign: "always" });
  return [
    { label: i18n.t("yield.jlp"), amount: signed(yieldView.jlp) },
    { label: i18n.t("yield.borrowInterest"), amount: signed(yieldView.borrowInterest) },
    { label: i18n.t("yield.funding"), amount: signed(yieldView.funding) },
    { label: i18n.t("yield.fees"), amount: signed(yieldView.fees) },
    { label: i18n.t("yield.total"), amount: signed(yieldView.total), total: true },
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

/** One step of "close everything", with what it moves. */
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
