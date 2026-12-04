/**
 * "Close everything" (docs/ux/flows.md, 8): first the preview (the steps, what returns to
 * the wallet and what it costs), then one signature, the steps as they run, and what came
 * back. The preview is taken when the screen opens and stays put while the account
 * empties.
 */
import { useEffect, useRef, useState } from "react";
import { useCurrent } from "../app/account.js";
import { useI18n, usePrototype } from "../app/context.js";
import { useTransaction } from "../app/wallet.js";
import { Button, ButtonLink } from "../components/Button.js";
import { Card } from "../components/Card.js";
import { StatusLine } from "../components/Status.js";
import { type Step, Stepper } from "../components/Stepper.js";
import { ExplorerLink, TxStatus } from "../components/Transaction.js";
import type { CloseAllView } from "../model/data.js";
import { screenTitle, useHref } from "../shell/nav.js";
import { type CloseStepView, closeSteps } from "../view/account.js";
import { EmptyAccount } from "./EmptyAccount.js";
import { ScreenTitle } from "./ScreenTitle.js";

/** How long each step takes in the prototype, in milliseconds. */
const STEP_TIME = 1_200;

/** Before the signature; while the steps run, with how many are done; once all are. */
type Phase =
  | { readonly kind: "preview" }
  | { readonly kind: "running"; readonly done: number }
  | { readonly kind: "done" };

export function CloseAll() {
  const i18n = useI18n();
  const { state } = useCurrent();
  const [view] = useState(() => state?.closeAll ?? null);
  return (
    <div className="screen close-all">
      <ScreenTitle>{screenTitle("close", i18n)}</ScreenTitle>
      {view === null ? <EmptyAccount /> : <Closing view={view} />}
    </div>
  );
}

function Closing({ view }: { readonly view: CloseAllView }) {
  const { scenario, dispatch, route } = usePrototype();
  const i18n = useI18n();
  const tx = useTransaction(route.walletRejects);
  const [phase, setPhase] = useState<Phase>({ kind: "preview" });
  const progress = useRef<HTMLParagraphElement>(null);
  const steps = closeSteps(view.steps, i18n);
  const total = steps.length;

  // One step after another once the signature is sent; the last one empties the account.
  const running = phase.kind === "running" ? phase.done : null;
  useEffect(() => {
    if (running === null) {
      return undefined;
    }
    const timer = window.setTimeout(() => {
      if (running + 1 < total) {
        setPhase({ kind: "running", done: running + 1 });
      } else {
        dispatch({ type: "closed" });
        setPhase({ kind: "done" });
      }
    }, STEP_TIME);
    return () => window.clearTimeout(timer);
  }, [running, total, dispatch]);

  // The start button is gone once the steps run: focus goes to where they are.
  const started = phase.kind !== "preview";
  useEffect(() => {
    if (started) {
      progress.current?.focus();
    }
  }, [started]);

  const sold = view.steps.find((step) => step.step === "repayDebt")?.sold ?? 0n;
  return (
    <>
      <p className="lead">{i18n.t("closeAll.intro")}</p>
      <Card title={i18n.t("common.estimate.label")} className="card-close">
        <p className="estimate">
          {i18n.t("closeAll.estimate", { amount: i18n.usd(view.returned) })}
        </p>
        <p className="secondary">
          {i18n.t("closeAll.costs", {
            amount: i18n.usd(view.costs, { rounding: "awayFromZero" }),
          })}
        </p>
        {started ? (
          <Stepper steps={stepsAt(steps, phase)} progressRef={progress} />
        ) : (
          <PlannedSteps steps={steps} />
        )}
        {sold > 0n ? (
          <StatusLine tone="info">
            {i18n.t("closeAll.sellCollateral.body", {
              slippage: i18n.bps(scenario.settings.maxSlippage),
            })}
          </StatusLine>
        ) : null}
      </Card>
      {phase.kind === "preview" ? (
        <div className="close-start">
          <div className="actions">
            <Button
              variant="primary"
              busy={tx.phase === "awaitingSignature"}
              onClick={() =>
                tx.send(
                  () => undefined,
                  () => setPhase({ kind: "running", done: 0 }),
                )
              }
            >
              {i18n.t("closeAll.start.button")}
            </Button>
          </div>
          <TxStatus phase={tx.phase} />
          <p className="note">{i18n.t("closeAll.withoutUs.note")}</p>
        </div>
      ) : null}
      {phase.kind === "done" ? <Done returned={view.returned} /> : null}
    </>
  );
}

/** The steps' statuses: those before `done` finished, the next one running. */
function stepsAt(steps: readonly CloseStepView[], phase: Phase): readonly Step[] {
  const done = phase.kind === "done" ? steps.length : phase.kind === "running" ? phase.done : 0;
  return steps.map((step, index) => ({
    id: step.step,
    label: step.label,
    detail: step.detail,
    status: index < done ? "done" : index === done ? "active" : "upcoming",
  }));
}

/** The steps in the preview: what each will do, in order. */
function PlannedSteps({ steps }: { readonly steps: readonly CloseStepView[] }) {
  return (
    <ol className="planned-steps">
      {steps.map((step) => (
        <li key={step.step}>
          <span className="step-label">{step.label}</span>
          <span className="step-detail">{step.detail}</span>
        </li>
      ))}
    </ol>
  );
}

function Done({ returned }: { readonly returned: bigint }) {
  const i18n = useI18n();
  const href = useHref();
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    title.current?.focus();
  }, []);
  return (
    <section className="card card-done" aria-labelledby="close-done">
      <h2 className="card-title" id="close-done" ref={title} tabIndex={-1}>
        {i18n.t("closeAll.done.title")}
      </h2>
      <StatusLine tone="good">
        {i18n.t("closeAll.done.body", { amount: i18n.usd(returned) })}
      </StatusLine>
      <ExplorerLink />
      <div className="actions">
        <ButtonLink variant="primary" href={href({ screen: "overview" })}>
          {i18n.t("common.done.button")}
        </ButtonLink>
      </div>
    </section>
  );
}
