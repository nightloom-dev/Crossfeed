/**
 * `/new`: what will be created and what it costs, then one transaction the owner signs. The
 * trading venue is opened in a step of its own: Phoenix activates its account itself.
 */
import { SIGNATURE_FEE } from "@ballast/sdk";
import { Button, Card, TxStatus, useI18n } from "@ballast/ui";
import { useEffect, useState } from "react";
import { type Creation, useCreation } from "../create.js";
import { problemOf, problemText, useTransaction } from "../tx.js";
import { useWallet } from "../wallet.js";
import { SigningNote } from "./fundsParts.js";
import { Risks } from "./Help.js";
import { type Go, ReadError, Reading, Title } from "./parts.js";

const SOL_DECIMALS = 9;

export function Create({ go }: { readonly go: Go }) {
  const i18n = useI18n();
  const { connected } = useWallet();
  const [attempt, setAttempt] = useState(0);
  const owner = connected?.address ?? null;
  const state = useCreation(owner, attempt);

  useEffect(() => {
    if (owner === null) {
      go({ screen: "connect" }, true);
    }
  }, [owner, go]);

  return (
    <>
      <Title>{i18n.t("create.title")}</Title>
      {owner === null || state.status === "loading" ? (
        <Reading>{i18n.t("create.loading")}</Reading>
      ) : state.status === "error" ? (
        <ReadError retry={() => setAttempt((n) => n + 1)} />
      ) : (
        <Plan key={state.creation.account} creation={state.creation} owner={owner} go={go} />
      )}
    </>
  );
}

function Plan({
  creation,
  owner,
  go,
}: {
  readonly creation: Creation;
  readonly owner: NonNullable<ReturnType<typeof useWallet>["connected"]>["address"];
  readonly go: Go;
}) {
  const i18n = useI18n();
  const { state, send } = useTransaction();
  const { account, exists, preview, cost } = creation;
  const sol = (lamports: bigint) => `${i18n.token(lamports, SOL_DECIMALS)} SOL`;

  useEffect(() => {
    if (exists) {
      go({ screen: "account", account }, true);
    }
  }, [exists, account, go]);

  if (state.phase === "confirmed") {
    return (
      <Card title={i18n.t("create.done.title")}>
        <p>{i18n.t("create.done.body")}</p>
        <div className="actions">
          <Button variant="primary" onClick={() => go({ screen: "account", account })}>
            {i18n.t("create.done.button")}
          </Button>
        </div>
      </Card>
    );
  }
  // The problem the owner sees: the one their transaction met, or the one the preview found.
  const problem =
    state.problem ?? (preview.ok ? undefined : problemOf(preview.programError, preview.error));
  return (
    <div className="check-found">
      <Card title={i18n.t("create.what.title")}>
        <ul>
          <li>{i18n.t("create.item.account")}</li>
          <li>{i18n.t("create.item.kamino")}</li>
        </ul>
      </Card>
      <Card title={i18n.t("help.risks.title")}>
        <Risks />
      </Card>
      {cost === null ? null : (
        <Card title={i18n.t("create.cost.title")}>
          <p>{i18n.t("create.cost.rent", { amount: sol(cost - SIGNATURE_FEE) })}</p>
          <p>{i18n.t("create.cost.fees", { amount: sol(SIGNATURE_FEE) })}</p>
          <p className="note">{i18n.t("create.signatures", { count: 1 })}</p>
        </Card>
      )}
      <div className="actions">
        <Button
          variant="primary"
          busy={state.busy}
          onClick={() => void send(owner, creation.instructions)}
        >
          {i18n.t("create.submit.button")}
        </Button>
      </div>
      <TxStatus phase={state.phase} />
      <SigningNote state={state} />
      {problem === undefined ? null : (
        <Card title={i18n.t("error.title")}>
          <p>
            {state.landed
              ? i18n.t("tx.failed.body", { reason: problemText(i18n, problem) })
              : problemText(i18n, problem)}
          </p>
        </Card>
      )}
    </div>
  );
}
