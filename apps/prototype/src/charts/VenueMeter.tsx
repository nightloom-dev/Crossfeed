/**
 * A venue's health scale (docs/ux/risk-visualization.md, "Здоровье площадок"): the status
 * in an icon, a word and a color, the metric as a number, the scale with the autopilot's
 * thresholds, liquidation always on the right, and the threshold in a sentence. For a
 * screen reader the scale is a meter whose value is said in words.
 */
import { useI18n } from "../app/context.js";
import { HealthBadge } from "../components/Status.js";
import type { VenueMeter as Meter } from "../view/account.js";

export function VenueMeter({ meter }: { readonly meter: Meter }) {
  const i18n = useI18n();
  return (
    <div className={`venue tone-${meter.tone}`}>
      <div className="venue-head">
        <h3 className="venue-name">{meter.name}</h3>
        <HealthBadge level={meter.health} size="card" />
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
        <div className="meter-track">
          <span className="meter-fill" style={{ width: `${meter.fill}%` }} />
          {meter.ticks.map((tick) => (
            <span key={tick.label} className="meter-tick" style={{ left: `${tick.at}%` }} />
          ))}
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
      </div>
      <p className="venue-threshold">
        {meter.threshold}. {i18n.t("venue.liquidationAt100")}.
      </p>
    </div>
  );
}
