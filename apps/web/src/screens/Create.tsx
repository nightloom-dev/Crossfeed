/**
 * `/new`: what will be created and what it costs, a step a transaction the owner signs
 * (`create.ts`): the account with Kamino, Phoenix's registration, then pinning Phoenix. An
 * account left half-way opens at the step it stopped on.
 */
import { shortAddress } from "@ballast/copy";
import { Button, Card, Stepper, TxStatus, useI18n } from "@ballast/ui";
import { useEffect, useState } from "react";
import { type Creation, STEPS, useCreation } from "../create.js";
import { rememberMine } from "../mine.js";
import { problemOf, useTransaction } from "../tx.js";
import { useWallet } from "../wallet.js";
import { FEE_BOUND, ProblemCard, Report, SigningNote, TxLink } from "./fundsParts.js";
import { Risks } from "./Help.js";
import { type Go, PreviewNote, ReadError, Reading, Title, useFocusedHeading } from "./parts.js";

const SOL_DECIMALS = 9;

export function Create({ go }: { readonly go: Go }) {
  const i18n = useI18n();
  const { connected } = useWallet();
  const [attempt, setAttempt] = useState(0);
  // A step was confirmed on this visit: its end is said, not skipped.
  const [took, setTook] = useState(false);
  const owner = connected?.address ?? null;
  const state = useCreation(owner, attempt);
  const again = () => setAttempt((n) => n + 1);

  useEffect(() => {
    if (owner === null) {
      go({ screen: "connect" }, true);
    }
  }, [owner, go]);

  return (
    <>
      <Title>{i18n.t("create.title")}</Title>
      <PreviewNote />
      {owner === null || state.status === "loading" ? (
        <Reading>{i18n.t("create.loading")}</Reading>
      ) : state.status === "error" ? (
        state.phoenix === "blocked" ? (
          <Card title={i18n.t("region.blocked.title")}>
            <p>{i18n.t("region.blocked.body")}</p>
          </Card>
        ) : state.phoenix === "down" ? (
          <Card title={i18n.t("create.phoenixDown.title")}>
            <p>{i18n.t("create.phoenixDown.body")}</p>
            <div className="actions">
              <Button onClick={again}>{i18n.t("common.retry.button")}</Button>
            </div>
          </Card>
        ) : state.refused ? (
          <NotActivated code="phoenix-answer" retry={again} />
        ) : (
          <ReadError retry={again} />
        )
      ) : (
        <Plan
          key={`${state.creation.account}:${state.creation.step}`}
          creation={state.creation}
          owner={owner}
          go={go}
          took={took}
          next={() => {
            setTook(true);
            again();
          }}
        />
      )}
    </>
  );
}

/** Phoenix did not register or activate the trading account; `code` is what to report. */
function NotActivated({ code, retry }: { readonly code: string; readonly retry?: () => void }) {
  const i18n = useI18n();
  return (
    <Card title={i18n.t("create.activationFailed.title")}>
      <p>{i18n.t("create.activationFailed.body")}</p>
      <Report problem={{ kind: "chain", code, short: code.slice(0, 48) }} />
      {retry === undefined ? null : (
        <div className="actions">
          <Button onClick={retry}>{i18n.t("create.activate.button")}</Button>
        </div>
      )}
    </Card>
  );
}

function Plan({
  creation,
  owner,
  go,
  took,
  next,
}: {
  readonly creation: Creation;
  readonly owner: NonNullable<ReturnType<typeof useWallet>["connected"]>["address"];
  readonly go: Go;
  readonly took: boolean;
  /** The step was confirmed: read what is left. */
  readonly next: () => void;
}) {
  const i18n = useI18n();
  const { state, send } = useTransaction();
  const { account, step, preview, cost, fee } = creation;
  const sol = (lamports: bigint) => `${i18n.token(lamports, SOL_DECIMALS)} SOL`;

  useEffect(() => {
    if (step === null && !took) {
      go({ screen: "account", account }, true);
    }
  }, [step, took, account, go]);
  // A step was signed, so the account exists: the bars lead back to it from now on.
  useEffect(() => {
    if (took) {
      rememberMine(owner, account);
    }
  }, [took, owner, account]);
  // After a step, the next one (or the end) takes its place: focus goes to its title.
  const headingId = useFocusedHeading(took);

  if (step === null) {
    return took ? (
      <Card title={i18n.t("create.done.title")} headingId={headingId}>
        <p>{i18n.t("create.done.body")}</p>
        <div className="actions">
          <Button
            variant="primary"
            onClick={() => go({ screen: "account", account, page: "strategy" })}
          >
            {i18n.t("account.openStrategy.button")}
          </Button>
        </div>
      </Card>
    ) : null;
  }
  // The problem the owner sees: the one their transaction met, or the one the preview found.
  const problem =
    state.problem ??
    (preview.ok ? undefined : problemOf(preview.programError, preview.error, preview.logs));
  const at = STEPS.indexOf(step);
  return (
    <div className="check-found screen-text">
      {/* The three signatures named, and which one this is. */}
      <Stepper
        steps={STEPS.map((id, index) => ({
          id,
          label: i18n.t(`create.step.${id}`),
          detail: "",
          status: index < at ? "done" : index === at ? "active" : "upcoming",
        }))}
        busy={false}
      />
      <Card title={i18n.t("create.what.title")}>
        <ul className="help-lines">
          <li>{i18n.t("create.item.account")}</li>
          <li>{i18n.t("create.item.kamino")}</li>
          <li>{i18n.t("create.item.phoenix")}</li>
        </ul>
        {/* Which wallet owns it: the one connected, and only it, for good. */}
        <p className="note">{i18n.t("create.owner.note", { wallet: shortAddress(owner) })}</p>
      </Card>
      {step === "account" ? (
        <Card title={i18n.t("help.risks.title")}>
          <Risks />
        </Card>
      ) : (
        <Card title={i18n.t(`create.${step}.title`)} headingId={headingId}>
          <p>{i18n.t(`create.${step}.body`)}</p>
        </Card>
      )}
      <Card title={i18n.t("create.cost.title")}>
        {cost === null ? null : (
          <>
            <p>{i18n.t("create.cost.rent", { amount: sol(cost - fee) })}</p>
            <p>{i18n.t("create.cost.fees", { amount: sol(fee), bound: i18n.usd(FEE_BOUND) })}</p>
          </>
        )}
      </Card>
      <div className="actions">
        <Button
          variant="primary"
          busy={state.busy}
          onClick={() =>
            void send(owner, creation.instructions, creation.submit).then(
              (confirmed) => confirmed && next(),
            )
          }
        >
          {i18n.t(
            step === "account"
              ? "create.submit.button"
              : step === "pin"
                ? "create.pin.button"
                : state.problem === undefined
                  ? "create.register.button"
                  : "create.activate.button",
          )}
        </Button>
      </div>
      {/* How many times the wallet will ask, said where the asking starts. */}
      <p className="note">{i18n.t("create.signatures.note", { count: STEPS.length - at })}</p>
      <TxStatus phase={state.phase} />
      <SigningNote state={state} />
      {state.phase === "confirmed" ? null : <TxLink signature={state.signature} />}
      {step === "register" && state.phase === "sent" ? (
        <Card title={i18n.t("create.activating.title")}>
          <p>{i18n.t("create.activating.body")}</p>
        </Card>
      ) : null}
      {problem === undefined ? null : step === "register" && problem.kind === "chain" ? (
        // Phoenix's API or its program refused: the account and Kamino are as they were.
        <NotActivated code={problem.code} />
      ) : (
        <ProblemCard problem={problem} landed={state.landed === true} />
      )}
    </div>
  );
}
