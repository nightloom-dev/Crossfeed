/**
 * "Updated 3 seconds ago" (docs/ux/design-system.md, "Свежесть данных"). Out of date, it
 * gets the "watch" icon and the primary ink. It is not a live region: read when reached,
 * not every second.
 */
import { useI18n } from "../app/context.js";
import { Icon } from "./Icon.js";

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
  return (
    <p className={`freshness${stale ? " is-stale tone-warning" : ""}`}>
      {stale ? <Icon name="warning" /> : null}
      <span>{i18n.t("common.updated", { ago: i18n.ago(updated, now) })}</span>
    </p>
  );
}
