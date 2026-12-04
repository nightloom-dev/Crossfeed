/**
 * The steps of a multi-step operation (docs/ux/design-system.md, "Степпер многошаговой
 * операции"): "Step 2 of 5", each step with its status in words, and that every step can be
 * repeated and leaves the account safe. A step's new status is read politely.
 */
import { type Ref, useEffect, useRef } from "react";
import { useI18n } from "../app/context.js";
import { useAnnounce } from "./Announcer.js";
import { Icon } from "./Icon.js";
import { Spinner } from "./Status.js";

export type StepStatus = "upcoming" | "active" | "done";

export interface Step {
  readonly id: string;
  readonly label: string;
  readonly detail: string;
  readonly status: StepStatus;
}

export function Stepper({
  steps,
  progressRef,
}: {
  readonly steps: readonly Step[];
  /** The "Step 2 of 5" line, for a screen that moves focus to it when the steps start. */
  readonly progressRef?: Ref<HTMLParagraphElement> | undefined;
}) {
  const i18n = useI18n();
  const announce = useAnnounce();
  const total = steps.length;
  const activeIndex = steps.findIndex((step) => step.status === "active");
  const doneCount = steps.filter((step) => step.status === "done").length;
  const current = activeIndex === -1 ? Math.max(1, doneCount) : activeIndex + 1;

  // Each step that finishes is read: "Step 2 of 5: Done".
  const announced = useRef(doneCount);
  useEffect(() => {
    if (doneCount > announced.current) {
      announce(
        `${i18n.t("stepper.progress", { current: String(doneCount), total: String(total) })}: ${i18n.t("stepper.status.done")}`,
      );
    }
    announced.current = doneCount;
  }, [doneCount, total, announce, i18n]);

  return (
    <div className="stepper">
      <p className="stepper-progress" ref={progressRef} tabIndex={-1}>
        {i18n.t("stepper.progress", { current: String(current), total: String(total) })}
      </p>
      {/* `role="list"` keeps the list a list for VoiceOver once its markers are hidden. */}
      {/* biome-ignore lint/a11y/noRedundantRoles: see above */}
      <ol className="steps" role="list">
        {steps.map((step, index) => (
          <li
            key={step.id}
            className={`step step-${step.status}`}
            aria-current={step.status === "active" ? "step" : undefined}
          >
            <span className="step-number" aria-hidden="true">
              {step.status === "done" ? <Icon name="check" /> : index + 1}
            </span>
            <span className="step-text">
              <span className="step-label">{step.label}</span>
              <span className="step-detail">{step.detail}</span>
            </span>
            <span className="step-status">
              {step.status === "active" ? <Spinner /> : null}
              <span>{i18n.t(`stepper.status.${step.status}`)}</span>
            </span>
          </li>
        ))}
      </ol>
      <p className="note">{i18n.t("stepper.safe.note")}</p>
    </div>
  );
}
