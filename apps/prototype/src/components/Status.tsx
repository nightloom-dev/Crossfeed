/**
 * Status in three ways: an icon of its own shape, a word and a color (principle 11). The
 * health label of the header and the venue cards, the "autopilot acting" line, and the
 * activity indicator that stands still when motion is reduced.
 */
import { HEALTH_TONES, type Tone } from "@ballast/tokens";
import type { ReactNode } from "react";
import { useI18n } from "../app/context.js";
import type { HealthLevel } from "../model/data.js";
import { Icon } from "./Icon.js";

/**
 * Something is happening: a turning arc, or "…" standing still when the system asks for
 * less motion (docs/ux/design-system.md, "Слои, тени, движение"). The style sheet shows one.
 */
export function Spinner() {
  return (
    <span className="spinner">
      <Icon name="spinner" />
      <Icon name="pending" />
    </span>
  );
}

/** The health label (docs/ux/design-system.md, "Метка здоровья"): plain text, not a button. */
export function HealthBadge({
  level,
  size = "header",
}: {
  readonly level: HealthLevel;
  readonly size?: "header" | "card";
}) {
  const i18n = useI18n();
  const tone = HEALTH_TONES[level];
  return (
    <span className={`badge badge-${size} tone-${tone}`}>
      <Icon name={tone} size={size === "card" ? 20 : 16} />
      <span>{i18n.t(`health.${level}`)}</span>
    </span>
  );
}

/** "Autopilot acting", with the activity indicator. */
export function AutopilotActing() {
  const i18n = useI18n();
  return (
    <span className="acting">
      <Spinner />
      <span>{i18n.t("health.autopilotActing")}</span>
    </span>
  );
}

/** A line with a status icon before it, in the tone's color. */
export function StatusLine({
  tone,
  children,
  className,
}: {
  readonly tone: Tone;
  readonly children: ReactNode;
  readonly className?: string | undefined;
}) {
  return (
    <p className={["status-line", `tone-${tone}`, className].filter(Boolean).join(" ")}>
      <Icon name={tone} />
      <span>{children}</span>
    </p>
  );
}
