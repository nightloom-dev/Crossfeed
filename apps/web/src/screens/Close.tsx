/**
 * `/account/{id}/close` (`docs/ux/flows.md`, 8, «Закрыть всё»): what closing everything
 * would do, step by step, what would return to the wallet and what it would cost, from the
 * account as the chain has it; and, for the owner, the run itself (`closing.ts`): the command
 * line tool's steps, each asked about before it is signed.
 */

import type { Phase } from "@ballast/close-all";
import { shortAddress } from "@ballast/copy";
import { readTokenBalances, USDC_MINT } from "@ballast/sdk";
import type { CloseAllView, CloseStep, State } from "@ballast/sdk/risk";
import {
  Button,
  Card,
  type ClosePlan,
  closePlan,
  closeSteps,
  Disclosure,
  type I18n,
  SEARCH_LIMIT,
  StatusLine,
  usdcUp,
  useAnnounce,
  useI18n,
} from "@ballast/ui";
import type { Address as SolanaAddress } from "@solana/kit";
import { useEffect, useId, useRef, useState } from "react";
import { forgetAccounts, useAccount } from "../account.js";
import { type Closing, useClosing } from "../closing.js";
import { EXAMPLE, rpc } from "../rpc.js";
import { RouteLink } from "../shell.js";
import { useWallet } from "../wallet.js";
import { TxLink } from "./fundsParts.js";
import { BackToOverview, type Go, ReadError, Reading, Title, useFocusedHeading } from "./parts.js";

export function CloseAll({
  account,
  go,
}: {
  readonly account: SolanaAddress | typeof EXAMPLE;
  readonly go: Go;
}) {
  const i18n = useI18n();
  const read = useAccount(account);
  const { connected } = useWallet();
  const run = useClosing(connected?.address, account === EXAMPLE ? null : account);
  // The run as it started: its steps, and the account they close. The chain read after a stop
  // no longer has the steps already done, and the list keeps them, marked done; read after
  // the run is done, the account holds nothing, and what it held stays on screen.
  const frozen = useRef<Snapshot | null>(null);
  const held = useWalletUsdc(account === EXAMPLE ? null : (connected?.address ?? null));
  // The step that waits for the owner takes focus: its button is what to press next.
  const signId = useId();
  const asking = run.closing.stepAsked && run.closing.question !== null;
  useEffect(() => {
    if (asking) {
      document.getElementById(signId)?.focus();
    }
  }, [asking, signId]);
  const title = (
    <>
      <BackToOverview account={account} go={go} />
      <Title>{i18n.t("closeAll.title")}</Title>
    </>
  );
  const loaded = read.status === "done" ? read.account : null;
  const live =
    loaded === null || loaded.state === null || loaded.state.closeAll === null
      ? null
      : { state: loaded.state, owner: loaded.owner, view: loaded.state.closeAll };
  if (run.closing.status === "idle") {
    frozen.current = null;
  } else if (frozen.current === null && live !== null) {
    const plan = closePlan(live.state);
    frozen.current = { ...live, plan, steps: stepsShown(live.view, live.state, plan, i18n) };
  }
  const kept = frozen.current;
  const now =
    run.closing.status === "done" && kept !== null
      ? kept
      : live === null
        ? null
        : { ...live, plan: closePlan(live.state) };
  // Every state in the same frame: the heading that navigation focused stays the same element.
  if (now === null) {
    return (
      <div className="screen close-all">
        {title}
        {read.status === "loading" ? (
          <Reading>{i18n.t("account.loading")}</Reading>
        ) : read.status === "error" ? (
          <ReadError retry={forgetAccounts} />
        ) : (
          <p>{i18n.t(loaded === null ? "account.notFound.body" : "closeAll.empty")}</p>
        )}
      </div>
    );
  }
  const { plan } = now;
  const listed = kept?.steps ?? stepsShown(now.view, now.state, plan, i18n);
  // The tool's last phase takes out whatever the account still holds, JLP and SOL too, and
  // closes its token accounts even when empty; the estimate lists it only for USDC above a
  // cent. Once the run reaches it, the step is on the list: the run is what the page follows.
  const steps =
    run.closing.phase === "tokens" && !listed.some((step) => step.step === "sweep")
      ? [
          ...listed,
          {
            step: "sweep" as const,
            label: i18n.t("closeAll.step.sweep"),
            detail: i18n.t("closeAll.step.sweep.tool.detail"),
          },
        ]
      : listed;
  const isOwner = account !== EXAMPLE && connected !== null && now.owner === connected.address;
  const usdc = (amount: bigint) => i18n.token(amount, 6, { symbol: "USDC", maxFractionDigits: 2 });
  // What has to be sent reads in whole USDC, rounded up, as the overview says it.
  const toSend = (amount: bigint) => usdcUp(amount, i18n);
  // Closing stops before the loan is repaid when the wallet can't send what it lacks, and
  // leaves the loan without its hedge: it doesn't start then.
  const missing = held === null || held >= plan.send ? 0n : plan.send - held;
  const reason =
    account === EXAMPLE
      ? i18n.t("closeAll.start.example")
      : connected === null
        ? i18n.t("closeAll.start.connect")
        : !isOwner
          ? i18n.t("closeAll.start.readOnly")
          : missing > 0n && run.closing.status === "idle"
            ? i18n.t("closeAll.start.short", { missing: toSend(missing) })
            : null;
  const { status } = run.closing;
  const jlp = i18n.token(plan.jlp, 9, { symbol: "JLP", maxFractionDigits: 2 });
  const backText =
    plan.leftover > 0n
      ? i18n.t("closeAll.back.both", { jlp, usdc: usdc(plan.leftover), value: i18n.usd(plan.back) })
      : i18n.t("closeAll.back.jlp", { jlp, value: i18n.usd(plan.back) });
  return (
    <div className="screen close-all">
      {title}
      <p className="lead">{i18n.t("closeAll.intro")}</p>
      <Card title={i18n.t("common.estimate.label")} className="card-close">
        <dl className="rows close-sum">
          <div className="row">
            <dt>{i18n.t("closeAll.back.label")}</dt>
            <dd className="number">+{backText}</dd>
          </div>
          {plan.send > 0n ? (
            <div className="row">
              <dt>{i18n.t("closeAll.send.label")}</dt>
              <dd className="number">
                {i18n.t("closeAll.send.value", { amount: toSend(plan.send) })}
              </dd>
            </div>
          ) : null}
          {/* The sum under a line, after what makes it up: the fees are already inside it. */}
          <div className="row is-total close-total">
            <dt>
              {i18n.t("closeAll.result.label", {
                costs: i18n.usd(plan.costs, { rounding: "awayFromZero", precision: "whole" }),
              })}
            </dt>
            <dd className="number">
              {i18n.t("closeAll.result.value", { amount: i18n.usd(plan.back - plan.send) })}
            </dd>
          </div>
        </dl>
        {plan.send > 0n ? (
          <>
            {/* What to send is in the estimate and at its step: said again only when it's short. */}
            {held !== null && isOwner && missing <= 0n ? null : (
              <StatusLine tone="warning">
                {i18n.t("closeAll.send.body", { amount: toSend(plan.send) })}
              </StatusLine>
            )}
            {held === null || !isOwner ? null : (
              <StatusLine tone={missing > 0n ? "critical" : "good"}>
                {missing > 0n
                  ? i18n.t("closeAll.wallet.short.body", {
                      amount: usdc(held),
                      missing: toSend(missing),
                    })
                  : i18n.t("closeAll.wallet.enough.body", { amount: usdc(held) })}
              </StatusLine>
            )}
            {/* Not a dead end: the account's own JLP can pay what the wallet lacks, in rounds.
                Said on the example too, where the sum is as large as the account. */}
            {account === EXAMPLE || (held !== null && isOwner && missing > 0n) ? (
              <Disclosure label={i18n.t("closeAll.rounds.title")} className="close-rounds">
                <ol className="help-lines close-rounds-steps">
                  <li>
                    {i18n.t("closeAll.rounds.withdraw")}
                    {account === EXAMPLE ? null : (
                      <>
                        {" "}
                        <RouteLink to={{ screen: "account", account, page: "withdraw" }} go={go}>
                          {i18n.t("closeAll.wallet.fromAccount.link")}
                        </RouteLink>
                      </>
                    )}
                  </li>
                  <li>{i18n.t("closeAll.rounds.swap")}</li>
                  <li>
                    {i18n.t("closeAll.rounds.repay")}
                    {account === EXAMPLE ? null : (
                      <>
                        {" "}
                        <RouteLink to={{ screen: "account", account, page: "loan" }} go={go}>
                          {i18n.t("closeAll.wallet.repay.link")}
                        </RouteLink>
                      </>
                    )}
                  </li>
                  <li>{i18n.t("closeAll.rounds.repeat")}</li>
                </ol>
                <p className="note">{i18n.t("closeAll.rounds.order.note")}</p>
              </Disclosure>
            ) : null}
          </>
        ) : null}
        <h3 className="subheading">{i18n.t("closeAll.steps.title", { count: steps.length })}</h3>
        {/* The one risk of closing, where it is read: above the steps, not under them. */}
        {steps.some((step) => step.step === "closePositions") &&
        steps.some((step) => step.step === "repayDebt") ? (
          <StatusLine tone="warning">{gapNote(now.state, i18n)}</StatusLine>
        ) : null}
        <ol className="close-steps">
          {steps.map((step, index) => {
            const gap =
              run.closing.landed.positions !== undefined && run.closing.landed.debt === undefined;
            const progress = progressOf(step.step, run.closing);
            const asked =
              progress === "now" && run.closing.stepAsked && run.closing.question !== null;
            const signature = run.closing.landed[PHASES[step.step]];
            return (
              <li
                key={step.step}
                className={progress === null ? undefined : `is-${progress}`}
                aria-current={progress === "now" ? "step" : undefined}
              >
                <span className="close-step-number" aria-hidden="true">
                  {index + 1}
                </span>
                <span className="step-label">
                  {step.label}
                  {progress === null ? null : (
                    <span className="tag">{i18n.t(`closeAll.progress.${progress}`)}</span>
                  )}
                </span>
                <span className="step-detail">{step.detail}</span>
                {progress === "done" && signature !== undefined ? (
                  <TxLink signature={signature} />
                ) : null}
                {progress === "now" && run.closing.signing ? (
                  // The wallet asks now: the step says so where its button was.
                  <span className="close-step-ask">
                    <StatusLine tone="info">
                      {i18n.t("closeAll.run.signing", { number: String(index + 1) })}
                    </StatusLine>
                  </span>
                ) : null}
                {asked && run.closing.refused ? (
                  <span className="close-step-ask">
                    <Said
                      text={
                        run.closing.wrongWallet && now.owner !== null
                          ? i18n.t("closeAll.run.wrongWallet", {
                              number: String(index + 1),
                              owner: shortAddress(now.owner),
                            })
                          : i18n.t("closeAll.run.refused", { number: String(index + 1) })
                      }
                    />
                  </span>
                ) : null}
                {asked ? (
                  <span className="actions close-step-ask">
                    <Button id={signId} variant="primary" onClick={() => run.answer(true)}>
                      {i18n.t("strategy.step.sign.button", { number: String(index + 1) })}
                    </Button>
                    {/* Between the hedge closed and the loan repaid, stopping is the risk:
                        a quiet button that says so. */}
                    {gap ? (
                      <Button variant="quiet" onClick={() => run.answer(false)}>
                        {i18n.t("closeAll.run.no.unhedged.button")}
                      </Button>
                    ) : (
                      <Button onClick={() => run.answer(false)}>
                        {i18n.t("closeAll.run.no.button")}
                      </Button>
                    )}
                  </span>
                ) : null}
              </li>
            );
          })}
        </ol>
        <p className="note">{i18n.t("closeAll.run.note")}</p>
        <p className="note">{i18n.t("closeAll.jlp.note")}</p>
      </Card>
      {status === "idle" ? null : (
        <Run closing={run.closing} answer={run.answer} steps={steps} signId={signId} />
      )}
      {status === "done" ? (
        // What came back, and the way on: the account is empty now.
        <Card title={i18n.t("closeAll.done.title")}>
          <p>{i18n.t("closeAll.done.body", { amount: backText })}</p>
          <div className="actions">
            <Button variant="primary" onClick={() => go({ screen: "account", account })}>
              {i18n.t("common.backToOverview.button")}
            </Button>
          </div>
        </Card>
      ) : null}
      {account === EXAMPLE ? (
        // Not a dead end: what closing shows, on an account of one's own.
        <div className="actions">
          <p className="note">{reason}</p>
          <Button variant="primary" onClick={() => go({ screen: "new" })}>
            {i18n.t("account.demo.create.button")}
          </Button>
        </div>
      ) : status === "running" || status === "done" ? null : (
        <div className="actions">
          <Button variant="primary" unavailable={reason} onClick={run.start}>
            {i18n.t(status === "idle" ? "closeAll.start.button" : "closeAll.resume.button")}
          </Button>
        </div>
      )}
    </div>
  );
}

/**
 * The one risk of closing, with the number: how far crypto can fall while the loan is open
 * without its hedge, before Kamino liquidates it on its own.
 */
/** A warning read out as it appears: focus stays on the button to press again. */
function Said({ text }: { readonly text: string }) {
  const announce = useAnnounce();
  useEffect(() => {
    announce(text);
  }, [announce, text]);
  return <StatusLine tone="warning">{text}</StatusLine>;
}

function gapNote(state: State, i18n: I18n): string {
  const kamino = state.notActing.risk.headroom.kamino;
  return kamino === null
    ? i18n.t("closeAll.gap.far.note", { move: i18n.bps(SEARCH_LIMIT) })
    : i18n.t("closeAll.gap.note", {
        move: i18n.bps(-kamino, { rounding: "towardZero" }),
      });
}

/** The account and its steps as closing started. */
interface Snapshot {
  readonly state: State;
  readonly owner: SolanaAddress | null;
  readonly view: NonNullable<State["closeAll"]>;
  readonly plan: ClosePlan;
  readonly steps: ReturnType<typeof stepsShown>;
}

/** The site's steps, by the tool's phase of each. */
const PHASES: Readonly<Record<CloseStep["step"], Phase>> = {
  closePositions: "positions",
  withdrawMargin: "margin",
  repayDebt: "debt",
  withdrawCollateral: "collateral",
  sweep: "tokens",
};

const ORDER: readonly Phase[] = [
  "autopilot",
  "positions",
  "margin",
  "debt",
  "collateral",
  "tokens",
];

/** Where a step is in the run: done, the one now, next, or `null` before the run. */
function progressOf(step: CloseStep["step"], closing: Closing): "done" | "now" | "next" | null {
  if (closing.status === "done") {
    return "done";
  }
  if (closing.phase === null) {
    return null;
  }
  const at = ORDER.indexOf(closing.phase);
  const mine = ORDER.indexOf(PHASES[step]);
  return mine < at ? "done" : mine === at ? "now" : "next";
}

/** The run: where it is, what it asks beyond a step, how it ended, and the tool's own lines. */
function Run({
  closing,
  answer,
  steps,
  signId,
}: {
  readonly closing: Closing;
  readonly answer: (yes: boolean) => void;
  readonly steps: readonly { readonly step: CloseStep["step"]; readonly label: string }[];
  /** The id of the button that signs the step asked about, which takes focus. */
  readonly signId: string;
}) {
  const i18n = useI18n();
  const { status, lines, reason } = closing;
  const at = steps.findIndex((step) => progressOf(step.step, closing) === "now");
  // A step's own question is asked at the step; one of a phase with no step on the list (the
  // autopilot's withdrawal), and any other, here: the run never waits without a button.
  const unlisted = closing.stepAsked && at < 0;
  const question = closing.stepAsked && !unlisted ? null : closing.question;
  const hedgeClosed = closing.landed.positions !== undefined && closing.landed.debt === undefined;
  // The run takes the place of the button that started it: focus comes to its title.
  const headingId = useFocusedHeading();
  return (
    <Card title={i18n.t("closeAll.run.title")} className="card-close-run" headingId={headingId}>
      {closing.phase === "autopilot" && status === "running" ? (
        <p>{i18n.t("closeAll.run.autopilot.body")}</p>
      ) : null}
      {question === null ? null : (
        <fieldset className="close-ask">
          {/* A step's question is the tool's "Sign and send it?": said in the page's words. */}
          <legend>{unlisted ? i18n.t("closeAll.run.ask.unlisted") : question}</legend>
          <div className="actions">
            <Button
              id={unlisted ? signId : undefined}
              variant="primary"
              onClick={() => answer(true)}
            >
              {i18n.t("closeAll.run.yes.button")}
            </Button>
            <Button onClick={() => answer(false)}>{i18n.t("closeAll.run.no.button")}</Button>
          </div>
        </fieldset>
      )}
      {/* One live region from the run's first frame: what changes in it is read out. */}
      <div role="status">
        {status === "running" && question === null ? (
          closing.signing ? (
            <StatusLine tone="info">
              {at >= 0
                ? i18n.t("closeAll.run.signing", { number: String(at + 1) })
                : i18n.t("closeAll.run.signing.unlisted")}
            </StatusLine>
          ) : closing.stepAsked && closing.question !== null && at >= 0 ? (
            // The run waits for the owner, not the network: no spinner.
            <StatusLine tone="info">
              {i18n.t("closeAll.run.waiting", { number: String(at + 1) })}
            </StatusLine>
          ) : (
            <Reading>{i18n.t("closeAll.run.working")}</Reading>
          )
        ) : null}
        {status === "done" ? (
          <StatusLine tone="good">{i18n.t("closeAll.done.title")}</StatusLine>
        ) : null}
        {status === "stopped" || status === "failed" ? (
          <StatusLine tone={status === "failed" ? "critical" : "warning"}>
            {i18n.t(
              status === "failed" ? "closeAll.run.failed.title" : "closeAll.run.stopped.title",
            )}
          </StatusLine>
        ) : null}
      </div>
      {status === "stopped" || status === "failed" ? (
        <>
          {closing.byOwner && at >= 0 ? (
            <p>
              {i18n.t("closeAll.run.stoppedAt.body", {
                number: String(at + 1),
                step: steps[at]?.label ?? "",
              })}
            </p>
          ) : (
            // Which step, in the page's words; then the tool's own, which are English and raw.
            <>
              {at >= 0 ? (
                <p>
                  {i18n.t("closeAll.run.failedAt.body", {
                    number: String(at + 1),
                    step: steps[at]?.label ?? "",
                  })}
                </p>
              ) : null}
              <p className="note close-reason">{reason}</p>
            </>
          )}
          {hedgeClosed ? (
            <StatusLine tone="warning">{i18n.t("closeAll.run.unhedged.body")}</StatusLine>
          ) : null}
          <p className="secondary">{i18n.t("closeAll.run.resume.body")}</p>
        </>
      ) : null}
      {/* The tool's own lines, as the command line shows them: for whoever wants them. */}
      <Disclosure label={i18n.t("closeAll.run.details.label")}>
        <div className="close-log" role="log" aria-label={i18n.t("closeAll.run.title")}>
          {lines.map((line, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the log only grows, a line never moves.
            <p key={index}>{line}</p>
          ))}
        </div>
      </Disclosure>
    </Card>
  );
}

/**
 * What closing does in fact: the tool sells no collateral (`scripts/close-all`, `plan.ts`). A
 * debt the account's USDC does not cover is repaid with USDC the owner sends from the wallet,
 * and all the collateral returns. The SDK's estimate sells collateral for that part instead:
 * the same costs but the sale's, read the other way.
 */
/** The steps, with what each moves as the tool moves it. */
function stepsShown(view: CloseAllView, state: State, plan: ClosePlan, i18n: I18n) {
  return closeSteps(view.steps, i18n)
    .filter((step) => step.step !== "sweep" || plan.leftover > 0n)
    .map((step) => {
      switch (step.step) {
        case "closePositions": {
          const shown = view.steps.find((one) => one.step === "closePositions");
          return {
            ...step,
            detail: i18n.t("closeAll.step.closePositions.detail", {
              count: state.account.phoenix.positions.length,
              notional: i18n.usd(shown?.step === "closePositions" ? shown.notional : 0n),
            }),
          };
        }
        case "withdrawMargin": {
          const shown = view.steps.find((one) => one.step === "withdrawMargin");
          return {
            ...step,
            detail: i18n.t("closeAll.step.withdrawMargin.detail", {
              amount: i18n.usd(shown?.step === "withdrawMargin" ? shown.amount : 0n),
            }),
          };
        }
        case "repayDebt": {
          // Where the repayment comes from, so the sums add up: the margin just withdrawn,
          // the account's free USDC, and the wallet for the rest.
          const shown = view.steps.find((one) => one.step === "repayDebt");
          const debt = shown?.step === "repayDebt" ? shown.amount : 0n;
          const margin = view.steps.find((one) => one.step === "withdrawMargin");
          const fromMargin = margin?.step === "withdrawMargin" ? margin.amount : 0n;
          const free = state.account.idle;
          const parts = [
            fromMargin > 0n
              ? i18n.t("closeAll.part.margin", {
                  amount: i18n.usd(fromMargin < debt ? fromMargin : debt, { precision: "whole" }),
                })
              : null,
            free > 0n && fromMargin < debt
              ? i18n.t("closeAll.part.free", {
                  amount: i18n.usd(free < debt - fromMargin ? free : debt - fromMargin, {
                    precision: "whole",
                  }),
                })
              : null,
            plan.send > 0n
              ? i18n.t("closeAll.part.wallet", { amount: usdcUp(plan.send, i18n) })
              : null,
          ].filter((part): part is string => part !== null);
          return parts.length < 2
            ? step
            : {
                ...step,
                detail: i18n.t("closeAll.step.repayDebt.detail", {
                  amount: i18n.usd(debt),
                  parts: new Intl.ListFormat(i18n.locale, { type: "conjunction" }).format(parts),
                }),
              };
        }
        case "withdrawCollateral":
          return {
            ...step,
            detail: `${i18n.token(plan.jlp, 9, { symbol: "JLP", maxFractionDigits: 2 })} · ${i18n.usd(state.account.kamino.collateral)}`,
          };
        case "sweep":
          return { ...step, detail: i18n.usd(plan.leftover) };
        default:
          return step;
      }
    });
}

/**
 * The USDC in the owner's wallet, which closing may ask for; `null` until it is read, or
 * without an owner. Unread, nothing is said or held back: the tool checks the wallet again
 * before it asks.
 */
function useWalletUsdc(owner: SolanaAddress | null): bigint | null {
  const [held, setHeld] = useState<bigint | null>(null);
  useEffect(() => {
    setHeld(null);
    if (owner === null) {
      return;
    }
    let live = true;
    readTokenBalances(rpc, owner, [USDC_MINT]).then(
      ([amount]) => {
        if (live) {
          setHeld(amount ?? 0n);
        }
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [owner]);
  return held;
}
