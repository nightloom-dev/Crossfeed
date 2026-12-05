/**
 * An action of the autopilot in words, before it is history: what it is doing now
 * (`autopilot.acting.*`), what it suggests in the warn-only mode (`autopilot.warn.*`), why
 * the rule chose it (`autopilot.action.*.why`) and what it changes
 * (`autopilot.action.result.line`). The overview of a real account and the prototype's say
 * it with the same words.
 */
import type { MessageKey } from "@ballast/copy";
import type { Settings } from "@ballast/math";
import type { ActionRecord, Result } from "@ballast/sdk/risk";
import type { I18n } from "./i18n.js";

type Executed = ActionRecord["action"];

/** The money an action moves, or the share of the hedge it closes, formatted. */
function amountOf(action: Executed, i18n: I18n): { amount: string } | { fraction: string } {
  switch (action.kind) {
    case "topUpTrading":
    case "repayLending":
    case "returnExcess":
      return { amount: i18n.usd(action.amount) };
    case "reduceLending":
      return { amount: i18n.usd(action.collateral) };
    case "reduceTrading":
      return { fraction: i18n.bps(action.fraction) };
  }
}

/**
 * A message that takes the action's amount (or fraction). The catalog gives each kind
 * the argument its action has, so the cast only bridges what TypeScript can't follow
 * through a template key.
 */
export function actionWords(key: MessageKey, action: Executed, i18n: I18n): string {
  const translate = i18n.t as (key: MessageKey, values: Record<string, string>) => string;
  return translate(key, amountOf(action, i18n));
}

/** What the autopilot is doing now: "The autopilot is borrowing $1,234 on Kamino…". */
export function actingLine(action: Executed, i18n: I18n): string {
  return actionWords(`autopilot.acting.${action.kind}`, action, i18n);
}

/** What the autopilot suggests in the warn-only mode: "Borrow $1,234 on Kamino…". */
export function suggestionLine(action: Executed, i18n: I18n): string {
  return actionWords(`autopilot.warn.${action.kind}`, action, i18n);
}

/** Why the rule acted, from the levels it saw and the account's settings. */
export function whyLine(record: ActionRecord, settings: Settings, i18n: I18n): string {
  const level = record.seen.marginLevel === null ? "—" : i18n.bps(record.seen.marginLevel);
  const load = i18n.bps(record.seen.debtLoad);
  switch (record.action.kind) {
    case "topUpTrading":
      return i18n.t("autopilot.action.topUpTrading.why", {
        level,
        min: i18n.bps(settings.trading.min),
      });
    case "repayLending":
      return i18n.t("autopilot.action.repayLending.why", {
        load,
        trigger: i18n.bps(settings.lending.trigger),
      });
    case "returnExcess":
      return i18n.t("autopilot.action.returnExcess.why", {
        level,
        max: i18n.bps(settings.trading.max),
      });
    case "reduceTrading":
      return record.limit === null
        ? i18n.t("autopilot.action.reduceTrading.why.debt", { load })
        : i18n.t("autopilot.action.reduceTrading.why.margin", {
            level,
            reason: i18n.t(`autopilot.reason.${record.limit}`),
          });
    case "reduceLending":
      return i18n.t("autopilot.action.reduceLending.why", { load });
  }
}

/** What the action changed: "Phoenix margin level: 590% → 900%". */
export function resultLine(result: Result, i18n: I18n): string {
  const metric = i18n.t(
    result.metric === "marginLevel"
      ? "preview.row.marginLevel"
      : result.metric === "debtLoad"
        ? "preview.row.debtLoad"
        : "preview.row.debt",
  );
  const change =
    result.metric === "debt"
      ? i18n.t("common.change", { before: i18n.usd(result.before), after: i18n.usd(result.after) })
      : i18n.t("common.change", { before: i18n.bps(result.before), after: i18n.bps(result.after) });
  return i18n.t("autopilot.action.result.line", { metric, change });
}
