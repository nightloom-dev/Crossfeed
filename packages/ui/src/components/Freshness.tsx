/**
 * "Updated 10 seconds ago" (docs/ux/design-system.md, "Свежесть данных"). Out of date, it
 * gets the "watch" icon and the primary ink. It is not a live region: read when reached,
 * not every second.
 */
import { useI18n } from "../i18n.js";
import { Icon } from "./Icon.js";

/** How finely the age is told, in milliseconds. */
const STEP = 10_000;

export function Freshness({
  updated,
  now,
  stale,
}: {
  readonly updated: number;
  readonly now: number;
  readonly stale: boolean;
}) {
  const i18n = useI18n();
  // In steps of ten seconds: "now", "10 seconds ago"… A line that changed every second would
  // pull the eye, and the header's width with it.
  const shown = updated + Math.floor(Math.max(now - updated, 0) / STEP) * STEP;
  return (
    <p className={`freshness${stale ? " is-stale tone-warning" : ""}`}>
      {stale ? <Icon name="warning" /> : null}
      <span>{i18n.t("common.updated", { ago: i18n.ago(updated, shown) })}</span>
    </p>
  );
}
