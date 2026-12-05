/**
 * `/account/{id}/close` (`docs/ux/flows.md`, 8, «Закрыть всё»): what closing everything
 * would do, step by step, what would return to the wallet and what it would cost, from the
 * account as the chain has it; and, for the owner, the run itself (`closing.ts`): the command
 * line tool's steps, each asked about before it is signed.
 */
import { Button, Card, closeSteps, StatusLine, useI18n } from "@ballast/ui";
import type { Address as SolanaAddress } from "@solana/kit";
import { forgetAccounts, useAccount } from "../account.js";
import { type Closing, useClosing } from "../closing.js";
import { EXAMPLE } from "../rpc.js";
import { useWallet } from "../wallet.js";
import { ReadError, Reading, Title } from "./parts.js";

export function CloseAll({ account }: { readonly account: SolanaAddress | typeof EXAMPLE }) {
  const i18n = useI18n();
  const read = useAccount(account);
  const { connected } = useWallet();
  const run = useClosing(connected?.address, account === EXAMPLE ? null : account);
  const title = <Title>{i18n.t("closeAll.title")}</Title>;
  if (read.status === "loading") {
    return (
      <>
        {title}
        <Reading>{i18n.t("account.loading")}</Reading>
      </>
    );
  }
  if (read.status === "error") {
    return (
      <>
        {title}
        <ReadError retry={forgetAccounts} />
      </>
    );
  }
  const shown = read.status === "done" ? read.account : null;
  const view = shown?.state?.closeAll ?? null;
  if (shown === null || view === null) {
    return (
      <>
        {title}
        <p>{i18n.t(shown === null ? "account.notFound.body" : "closeAll.empty")}</p>
      </>
    );
  }
  const steps = closeSteps(view.steps, i18n);
  const sold = view.steps.find((step) => step.step === "repayDebt")?.sold ?? 0n;
  const reason =
    account === EXAMPLE
      ? "closeAll.start.example"
      : connected === null
        ? "closeAll.start.connect"
        : shown.owner !== connected.address
          ? "closeAll.start.readOnly"
          : null;
  const { status } = run.closing;
  return (
    <div className="screen close-all">
      {title}
      <p className="lead">{i18n.t("closeAll.intro")}</p>
      <Card title={i18n.t("common.estimate.label")} className="card-close">
        <p className="close-figure">
          {i18n.t("closeAll.estimate", { amount: i18n.usd(view.returned) })}
        </p>
        <p className="secondary">
          {i18n.t("closeAll.costs", {
            amount: i18n.usd(view.costs, { rounding: "awayFromZero" }),
          })}
        </p>
        <h3 className="label">{i18n.t("closeAll.steps.title")}</h3>
        <ol className="close-steps">
          {steps.map((step, index) => (
            <li key={step.step}>
              <span className="close-step-number" aria-hidden="true">
                {index + 1}
              </span>
              <span className="step-label">{step.label}</span>
              <span className="step-detail">{step.detail}</span>
            </li>
          ))}
        </ol>
        {sold > 0n ? <StatusLine tone="warning">{i18n.t("closeAll.topUp.body")}</StatusLine> : null}
      </Card>
      {status === "idle" ? null : <Run closing={run.closing} answer={run.answer} />}
      {status === "running" || status === "done" ? null : (
        <div className="actions">
          <Button
            variant="primary"
            unavailable={reason === null ? null : i18n.t(reason)}
            onClick={run.start}
          >
            {i18n.t(status === "idle" ? "closeAll.start.button" : "closeAll.resume.button")}
          </Button>
        </div>
      )}
      <p className="note">{i18n.t("closeAll.run.note")}</p>
    </div>
  );
}

/** The run: what the tool wrote, what it asks, and how it ended. */
function Run({
  closing,
  answer,
}: {
  readonly closing: Closing;
  readonly answer: (yes: boolean) => void;
}) {
  const i18n = useI18n();
  const { status, lines, question, reason } = closing;
  return (
    <Card title={i18n.t("closeAll.run.title")} className="card-close-run">
      <div className="close-log" role="log" aria-label={i18n.t("closeAll.run.title")}>
        {lines.map((line, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the log only grows, a line never moves.
          <p key={index}>{line}</p>
        ))}
      </div>
      {question === null ? null : (
        <fieldset className="close-ask">
          <legend>{question}</legend>
          <div className="actions">
            <Button variant="primary" onClick={() => answer(true)}>
              {i18n.t("closeAll.run.yes.button")}
            </Button>
            <Button onClick={() => answer(false)}>{i18n.t("closeAll.run.no.button")}</Button>
          </div>
        </fieldset>
      )}
      {status === "running" && question === null ? (
        <Reading>{i18n.t("closeAll.run.working")}</Reading>
      ) : null}
      {status === "done" ? (
        <StatusLine tone="good">{i18n.t("closeAll.done.title")}</StatusLine>
      ) : null}
      {status === "stopped" || status === "failed" ? (
        <>
          <StatusLine tone={status === "failed" ? "critical" : "warning"}>
            {i18n.t(
              status === "failed" ? "closeAll.run.failed.title" : "closeAll.run.stopped.title",
            )}
          </StatusLine>
          <p className="close-reason">{reason}</p>
          <p className="secondary">{i18n.t("closeAll.run.resume.body")}</p>
        </>
      ) : null}
    </Card>
  );
}
