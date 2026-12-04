/**
 * A transaction's status under the action that sent it (docs/ux/design-system.md, "Статус
 * транзакции"), and the link to it in an explorer, which in the prototype only says that
 * there is nothing to see.
 */
import { useId, useState } from "react";
import { useI18n } from "../app/context.js";
import type { TxPhase } from "../app/wallet.js";
import { Icon } from "./Icon.js";
import { Spinner } from "./Status.js";

/**
 * The status line. Its region is on the page before the first change, so that every
 * change is read; "rejected" is read politely too: nothing went wrong, nothing changed.
 */
export function TxStatus({
  phase,
  className,
}: {
  readonly phase: TxPhase;
  readonly className?: string;
}) {
  return (
    <div className={["tx-status", className].filter(Boolean).join(" ")} role="status">
      {phase === "idle" ? null : <TxLine phase={phase} />}
    </div>
  );
}

function TxLine({ phase }: { readonly phase: Exclude<TxPhase, "idle"> }) {
  const i18n = useI18n();
  switch (phase) {
    case "awaitingSignature":
      return (
        <p className="tx-line">
          <Icon name="pending" />
          <span>{i18n.t("tx.status.awaitingSignature")}</span>
        </p>
      );
    case "sent":
      return (
        <p className="tx-line">
          <Spinner />
          <span>{i18n.t("tx.status.sent")}</span>
        </p>
      );
    case "confirmed":
      return (
        <p className="tx-line tone-good">
          <Icon name="good" />
          <span>{i18n.t("tx.status.confirmed")}</span>
        </p>
      );
    case "rejected":
      return (
        <p className="tx-line tone-info">
          <Icon name="info" />
          <span>{i18n.t("tx.rejected.body")}</span>
        </p>
      );
  }
}

/** "View in explorer": the prototype sends nothing, so the button explains instead. */
export function ExplorerLink() {
  const i18n = useI18n();
  const [open, setOpen] = useState(false);
  const noteId = useId();
  return (
    <div className="explorer">
      <button
        type="button"
        className="button button-quiet"
        aria-expanded={open}
        aria-controls={noteId}
        onClick={() => setOpen(!open)}
      >
        <Icon name="external" />
        <span>{i18n.t("common.explorer.button")}</span>
      </button>
      <p id={noteId} className="note" hidden={!open}>
        {i18n.p("explorer.note")}
      </p>
    </div>
  );
}
