/**
 * The account overview's cards after headroom (docs/ux/information-architecture.md, "Обзор
 * счёта"): net value and yield at once; where the money is and the venues' health on
 * request, unless a venue needs attention.
 */
import type { Settings } from "@ballast/math";
import type { State, Venue } from "@ballast/sdk/risk";
import type { ReactNode } from "react";
import { MoneyBar } from "../charts/MoneyBar.js";
import { VenueMeter } from "../charts/VenueMeter.js";
import { Card, CollapsibleCard } from "../components/Card.js";
import { Disclosure } from "../components/Disclosure.js";
import { StatusLine } from "../components/Status.js";
import { useI18n } from "../i18n.js";
import {
  autopilotHandling,
  closePlan,
  moneyOf,
  usdcUp,
  venueMeters,
  yieldRows,
} from "../view/account.js";

/**
 * Net value and yield: the two numbers after headroom. `closeLink` leads to closing, under
 * what it needs; `yieldAs` "example" folds the yield away for an account whose numbers are
 * otherwise all read from the chain: at example rates it is no figure of the account's.
 */
export function FigureCards({
  state,
  closeLink = null,
  closeNote = true,
  yieldAs = "figure",
  past = null,
  since = null,
  today = null,
}: {
  readonly state: State;
  readonly closeLink?: ReactNode;
  /** A line under the net value on how it changed since the account opened. */
  readonly since?: ReactNode;
  /** What closing would take, under the net value: not for an account still to be opened. */
  readonly closeNote?: boolean;
  readonly yieldAs?: "figure" | "example";
  /** What the strategy made on past prices, beside the example. */
  readonly past?: { readonly label: string; readonly value: string } | null;
  /** Today's rates the yield is at, in words: the figure is then no example. */
  readonly today?: string | null;
}) {
  const i18n = useI18n();
  const { yield: yieldView, account } = state;
  const close = closePlan(state);
  const rate = (
    <p className="figure-estimate">
      {i18n.t("account.yield.perYear", {
        rate: i18n.bps(roundRate(yieldView.rate), { fractionDigits: 0 }),
      })}
    </p>
  );
  const breakdown = (
    <dl className="rows">
      {yieldRows(yieldView, i18n).map((row) => (
        <div key={row.label} className={row.total === true ? "row is-total" : "row"}>
          <dt>{row.label}</dt>
          <dd className="number">{row.amount}</dd>
        </div>
      ))}
    </dl>
  );
  const losing =
    yieldView.rate < 0 ? (
      <StatusLine tone="warning">
        {i18n.t("account.yield.negative", { rate: i18n.rate(yieldView.rate) })}
      </StatusLine>
    ) : null;
  return (
    <div className="figures">
      <Card title={i18n.t("account.netValue.title")} className="card-figure">
        <p className="display">{i18n.usd(account.netValue)}</p>
        <p className="secondary">{i18n.t("account.netValue.hint")}</p>
        {since === null ? null : <p className="note">{since}</p>}
        {closeNote && close.send >= WHOLE_USDC ? (
          <>
            {/* What one ends up with, then both sides of it: what comes back, what is sent. */}
            <p className="pair close-pair">
              <span className="pair-label">{i18n.t("account.netValue.close.label")}</span>
              <span>
                <strong className="pair-value">
                  {i18n.t("account.netValue.close.value", {
                    net: i18n.usd(close.back - close.send, { precision: "whole" }),
                  })}
                </strong>{" "}
                <span className="secondary">
                  {i18n.t("account.netValue.close.costs", {
                    // Costs round up, as on the closing screen: never less than they will be.
                    costs: i18n.usd(close.costs, { rounding: "awayFromZero", precision: "whole" }),
                  })}
                </span>
              </span>
            </p>
            <p className="note">
              {i18n.t("account.netValue.close.note", {
                jlp: i18n.token(close.jlp, 9, { symbol: "JLP", maxFractionDigits: 2 }),
                value: i18n.usd(close.back, { precision: "whole" }),
                amount: usdcUp(close.send, i18n),
              })}
            </p>
            {closeLink === null ? null : <p className="card-links">{closeLink}</p>}
          </>
        ) : null}
      </Card>
      {yieldAs === "example" ? (
        <Card title={i18n.t("account.yield.unmeasured.title")} className="card-figure">
          <p>{i18n.t("account.yield.unmeasured.body")}</p>
          {losing}
          <Disclosure label={i18n.t("account.yield.example.label")}>
            {rate}
            <p className="note">{i18n.t("account.yield.estimate.note")}</p>
            {breakdown}
            {past === null ? null : (
              <p className="pair">
                <span className="pair-label">{past.label}</span>
                <span className="pair-value">{past.value}</span>
              </p>
            )}
          </Disclosure>
        </Card>
      ) : (
        <Card
          title={i18n.t(today === null ? "account.yield.title" : "account.yield.live.title")}
          className="card-figure"
        >
          {rate}
          <p className="secondary">
            {i18n.t("account.yield.month", {
              amount: i18n.usd(roundTo(yieldView.last30, 10_000_000n), {
                sign: "always",
                precision: "whole",
              }),
            })}
          </p>
          <p className="note">{today ?? i18n.t("account.yield.estimate.note")}</p>
          {past === null ? null : (
            <p className="pair">
              <span className="pair-label">{past.label}</span>
              <span className="pair-value">{past.value}</span>
            </p>
          )}
          {losing}
          <Disclosure label={i18n.t("yield.breakdown.title")}>{breakdown}</Disclosure>
        </Card>
      )}
    </div>
  );
}

/**
 * Whether the screen is wide enough for the overview's two columns (60em): there a card that
 * asks to be open when wide starts open, since there is room for it beside the headroom.
 */
function wide(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.("(min-width: 60em)").matches === true;
}

export function MoneyCard({
  state,
  openWhenWide = false,
}: {
  readonly state: State;
  /** Open from the start on a wide screen. */
  readonly openWhenWide?: boolean;
}) {
  const i18n = useI18n();
  return (
    <CollapsibleCard
      title={i18n.t("money.title")}
      className="card-money"
      defaultOpen={openWhenWide && wide()}
    >
      <MoneyBar money={moneyOf(state.account, state.yield, i18n)} />
    </CollapsibleCard>
  );
}

/**
 * The venues' health: open from the start when a venue needs attention (principle 5), or
 * when the address leads to it (`addressed`).
 */
export function VenuesCard({
  state,
  settings,
  addressed = false,
  openWhenWide = false,
}: {
  readonly state: State;
  /** The autopilot's settings in force: its thresholds are on the scales. */
  readonly settings: Settings;
  readonly addressed?: boolean;
  /** Open from the start on a wide screen. */
  readonly openWhenWide?: boolean;
}) {
  const i18n = useI18n();
  const meters = venueMeters(state.account, settings, state.decision, i18n);
  const handled = autopilotHandling(state, settings);
  // The venue out of its settings, named with its number and the limit it crossed.
  const out = meters.find((meter) => meter.health !== "ok");
  const outside = (venue: Venue) =>
    venue === "kamino"
      ? i18n.t("venue.outside.kamino", {
          value: i18n.bps(state.account.kamino.debtLoad),
          limit: i18n.bps(settings.lending.trigger),
        })
      : i18n.t("venue.outside.phoenix", {
          value: i18n.bps(state.account.phoenix.marginLevel ?? 0),
          limit: i18n.bps(settings.trading.min),
        });
  return (
    <CollapsibleCard
      // An address that leads here opens the card, even if it was closed.
      key={addressed ? "addressed" : "card"}
      title={i18n.t("venue.health.title")}
      defaultOpen={
        addressed || (openWhenWide && wide()) || meters.some((meter) => meter.health !== "ok")
      }
      className="card-venues"
      headingId="section-venues"
      summary={
        state.health === "ok" ? i18n.t("venue.health.ok.label") : i18n.t(`health.${state.health}`)
      }
    >
      <p className="venues-summary">
        {state.health === "watch" && out !== undefined
          ? `${outside(out.venue)} ${i18n.t(
              // The banner above says what the autopilot does: here, only that it does.
              settings.mode === "protect" && state.protect.acting.length > 0
                ? "health.watch.protect.acting.tail"
                : `health.watch.${settings.mode}.tail`,
            )}`
          : i18n.t(
              state.health === "watch"
                ? `health.watch.${settings.mode}.description`
                : `health.${state.health}.description`,
            )}
      </p>
      <div className="venues">
        {meters.map((meter) => (
          <VenueMeter key={meter.venue} meter={meter} handled={handled} />
        ))}
      </div>
    </CollapsibleCard>
  );
}

/** Less than a dollar from the wallet to close isn't worth a line on the overview. */
const WHOLE_USDC = 1_000_000n;

/** An estimate at example rates claims no more than whole percent. */
function roundRate(bps: number): number {
  return Math.round(bps / 100) * 100;
}

/** An amount rounded to the nearest `step`, both in micro-dollars. */
function roundTo(amount: bigint, step: bigint): bigint {
  const half = step / 2n;
  return amount >= 0n ? ((amount + half) / step) * step : -((-amount + half) / step) * step;
}
