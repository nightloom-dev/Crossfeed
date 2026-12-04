/**
 * The autopilot's advanced settings (docs/ux/information-architecture.md, «Автопилот»),
 * read only: each value as it is in force, and why it is what it is. Closed until asked
 * for: the mode is what an owner sets, and these are what an expert checks.
 */
import type { Settings } from "@ballast/math";
import { CollapsibleCard } from "../components/Card.js";
import { useI18n } from "../i18n.js";

export function SettingsCard({
  settings,
  slippageCeiling,
}: {
  readonly settings: Settings;
  /** The most slippage the rule lets the settings allow, in basis points. */
  readonly slippageCeiling: number;
}) {
  const i18n = useI18n();
  const { trading, lending, maxSlippage, deleverageOrder, returnThreshold } = settings;
  const level = (label: string, value: number) => `${label} ${i18n.bps(value)}`;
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
      value: i18n.bps(lending.borrowCapLtv),
      hint: i18n.t("autopilot.settings.borrowCap.hint"),
    },
    {
      id: "returnThreshold",
      label: i18n.t("autopilot.settings.returnThreshold.label"),
      value: i18n.usd(returnThreshold),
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
  return (
    <CollapsibleCard title={i18n.t("autopilot.settings.advanced.title")} className="card-settings">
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
    </CollapsibleCard>
  );
}
