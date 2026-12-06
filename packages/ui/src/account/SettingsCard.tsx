/**
 * The autopilot's settings (docs/ux/information-architecture.md, «Автопилот»), read only:
 * when it acts, in a sentence per threshold, always in view, since that is what the product
 * does; then every value as it is in force, and why it is what it is, on request.
 */
import type { Settings } from "@ballast/math";
import { HEDGED_JLP, KAMINO } from "@ballast/sdk/risk";
import type { ReactNode } from "react";
import { Card } from "../components/Card.js";
import { Disclosure } from "../components/Disclosure.js";
import { StatusLine } from "../components/Status.js";
import { useI18n } from "../i18n.js";

export function SettingsCard({
  settings,
  slippageCeiling,
  action,
}: {
  readonly settings: Settings;
  /** The most slippage the rule lets the settings allow, in basis points. */
  readonly slippageCeiling: number;
  /** The owner's way to change them, under the values. */
  readonly action?: ReactNode;
}) {
  const i18n = useI18n();
  const { trading, lending, maxSlippage, deleverageOrder, returnThreshold } = settings;
  const level = (label: string, value: number) => `${label} ${i18n.bps(value)}`;
  // The cap is set as LTV, Kamino's own measure; the rest of the page speaks of debt load.
  const capLoad = Math.round((lending.borrowCapLtv * 10_000) / Number(KAMINO.liquidationLtv));
  const items = [
    {
      id: "marginBand",
      label: i18n.t("autopilot.settings.marginBand.label"),
      value: [
        level(i18n.t("autopilot.settings.min.label"), trading.min),
        level(i18n.t("autopilot.settings.target.label"), trading.target),
        level(i18n.t("autopilot.settings.max.label"), trading.max),
      ].join(" · "),
      hint: i18n.t("autopilot.settings.marginBand.hint"),
    },
    {
      id: "debtBand",
      label: i18n.t("autopilot.settings.debtBand.label"),
      value: [
        level(i18n.t("autopilot.settings.target.label"), lending.target),
        level(i18n.t("autopilot.settings.trigger.label"), lending.trigger),
      ].join(" · "),
      hint: i18n.t("autopilot.settings.debtBand.hint"),
    },
    {
      id: "borrowCap",
      label: i18n.t("autopilot.settings.borrowCap.label"),
      value: i18n.t("autopilot.settings.borrowCap.value", {
        ltv: i18n.bps(lending.borrowCapLtv),
        load: i18n.bps(capLoad),
      }),
      hint: i18n.t("autopilot.settings.borrowCap.hint"),
    },
    {
      id: "returnThreshold",
      label: i18n.t("autopilot.settings.returnThreshold.label"),
      // Set in whole dollars, and read so.
      value: i18n.usd(returnThreshold, { precision: "whole" }),
      hint: i18n.t("autopilot.settings.returnThreshold.hint"),
    },
    {
      id: "slippage",
      label: i18n.t("autopilot.settings.slippage.label"),
      value: i18n.bps(maxSlippage),
      hint: i18n.t("autopilot.settings.slippage.hint", { max: i18n.bps(slippageCeiling) }),
    },
    {
      id: "order",
      label: i18n.t("autopilot.settings.order.label"),
      value: i18n.t(
        deleverageOrder === "tradingFirst"
          ? "autopilot.settings.order.hedgeFirst"
          : "autopilot.settings.order.collateralFirst",
      ),
      hint: i18n.t("autopilot.settings.order.hint"),
    },
  ];
  const min = i18n.bps(trading.min);
  const trigger = i18n.bps(lending.trigger);
  // A cap below the debt target: past it the hedge gives way, not the loan. The strategy's own
  // cap is such a cap, and a rule of it: said in the list. Lowered further by the owner, it
  // is a warning under the list, as the editor says it.
  const capBelow =
    settings.mode === "protect" && capLoad <= lending.trigger && capLoad < lending.target;
  const capWarns = capBelow && lending.borrowCapLtv < HEDGED_JLP.settings.lending.borrowCapLtv;
  const summary =
    settings.mode === "protect"
      ? [
          i18n.t("autopilot.thresholds.margin.protect.note", {
            min,
            target: i18n.bps(trading.target),
          }),
          i18n.t("autopilot.thresholds.excess.protect.note", { max: i18n.bps(trading.max) }),
          i18n.t("autopilot.thresholds.debt.protect.note", {
            trigger,
            target: i18n.bps(lending.target),
          }),
          // The cap is a loan-to-value; the trigger above is a debt load: the cap on both scales.
          // The autopilot borrows up to the lower of the cap and the trigger: the one in force.
          capLoad > lending.trigger
            ? i18n.t("autopilot.thresholds.cap.trigger.note", {
                trigger,
                load: i18n.bps(capLoad),
              })
            : capWarns
              ? null
              : capBelow
                ? i18n.t("autopilot.thresholds.cap.hedge.note", { load: i18n.bps(capLoad) })
                : i18n.t("autopilot.thresholds.cap.protect.note", { load: i18n.bps(capLoad) }),
        ].filter((line) => line !== null)
      : settings.mode === "warnOnly"
        ? [
            i18n.t("autopilot.thresholds.margin.warnOnly.note", { min }),
            i18n.t("autopilot.thresholds.debt.warnOnly.note", { trigger }),
            i18n.t("autopilot.thresholds.act.warnOnly.note"),
          ]
        : [i18n.t("autopilot.thresholds.off.note")];
  return (
    <Card title={i18n.t("autopilot.thresholds.title")} className="card-settings">
      {summary.length === 1 ? (
        <p>{summary[0]}</p>
      ) : (
        <ul className="threshold-list">
          {summary.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      {capWarns ? (
        <StatusLine tone="warning">
          {i18n.t("autopilot.thresholds.cap.below.note", {
            load: i18n.bps(capLoad),
            target: i18n.bps(settings.lending.target),
          })}
        </StatusLine>
      ) : null}
      {action === undefined ? null : <div className="actions">{action}</div>}
      <Disclosure label={i18n.t("autopilot.settings.all.label")}>
        <dl className="settings">
          {items.map((item) => (
            <div key={item.id} className="setting">
              <dt>{item.label}</dt>
              <dd className="setting-value">{item.value}</dd>
              <dd className="setting-hint">{item.hint}</dd>
            </div>
          ))}
        </dl>
        <p className="note">{i18n.t("autopilot.settings.defaults.note")}</p>
      </Disclosure>
    </Card>
  );
}
