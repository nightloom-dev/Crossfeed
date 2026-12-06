/**
 * A venue's health scale (docs/ux/risk-visualization.md, "Здоровье площадок"): the status
 * in an icon, a word and a color, the metric as a number, the scale with the autopilot's
 * thresholds, liquidation always on the right and named there, the risky end from the
 * autopilot's threshold tinted, the value a mark on it, and the threshold in a sentence. For a
 * screen reader the scale is a meter whose value is said in words.
 */

import { AutopilotActing, HealthBadge } from "../components/Status.js";
import { useI18n } from "../i18n.js";
import type { VenueMeterView } from "../view/account.js";

export function VenueMeter({
  meter,
  handled = false,
}: {
  readonly meter: VenueMeterView;
  /** The autopilot is handling the account: a venue out of its band says so, not "Needs attention". */
  readonly handled?: boolean;
}) {
  const i18n = useI18n();
  return (
    <div className={`venue tone-${meter.tone}`}>
      <div className="venue-head">
        <h3 className="venue-name">{meter.name}</h3>
        {handled && meter.health === "watch" ? (
          <AutopilotActing badge="card" />
        ) : (
          <HealthBadge level={meter.health} size="card" />
        )}
        <p className="venue-metric">
          <span>{meter.metric}</span> <span className="number">{meter.value}</span>
        </p>
      </div>
      {/* biome-ignore lint/a11y/useSemanticElements: a native <meter> can't carry the thresholds or the reversed axis; the role gives it the same semantics */}
      <div
        className="meter"
        role="meter"
        aria-label={meter.metric}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(meter.fill)}
        aria-valuetext={meter.valueText}
      >
        <div className="meter-value" aria-hidden="true">
          <span className={edge(meter.fill)} style={{ left: `${meter.fill}%` }}>
            {meter.value}
          </span>
        </div>
        <div className="meter-track">
          <span className="meter-risky" style={{ left: `${meter.risky}%` }} />
          <span className="meter-end" />
          {meter.ticks.map((tick) => (
            <span key={tick.label} className="meter-tick" style={{ left: `${tick.at}%` }} />
          ))}
          <span className="meter-fill" style={{ left: `${meter.fill}%` }} />
        </div>
        <div className="meter-labels" aria-hidden="true">
          {meter.ticks.map((tick) => (
            <span
              key={tick.label}
              className={tick.at <= 0 ? "at-start" : undefined}
              style={{ left: `${tick.at}%` }}
            >
              {tick.label}
            </span>
          ))}
        </div>
        <div className="meter-ends" aria-hidden="true">
          <span>{i18n.t("venue.scale.safer")}</span>
          <span className="meter-end-label">{i18n.t("venue.scale.liquidation")}</span>
        </div>
      </div>
      <p className="venue-threshold">
        {meter.threshold}. {i18n.t("venue.liquidationAt100")}.
      </p>
    </div>
  );
}

/** A label near an end of the scale is held inside it. */
function edge(at: number): string | undefined {
  return at < 8 ? "at-start" : at > 92 ? "at-end" : undefined;
}
