/**
 * A transaction's status under the action that sent it (docs/ux/design-system.md, «Статус
 * транзакции»).
 */
import { useI18n } from "../i18n.js";
import { Icon } from "./Icon.js";
import { Spinner } from "./Status.js";

/** Where a transaction is. */
export type TxPhase =
  | "idle"
  | "awaitingSignature"
  | "rejected"
  | "sent"
  | "confirmed"
  | "failed"
  | "expired";

/**
 * The status line. Its region is on the page before the first change, so that every
 * change is read; "rejected" is read politely too: nothing went wrong, nothing changed.
 * Why a transaction failed is the screen's to say, next to what to do about it.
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
      // The button that asked shows the spinner: one sign of waiting, the words here.
      return (
        <p className="tx-line">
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
    case "failed":
      return (
        <p className="tx-line tone-critical">
          <Icon name="critical" />
          <span>{i18n.t("tx.status.failed")}</span>
        </p>
      );
    case "expired":
      return (
        <p className="tx-line tone-warning">
          <Icon name="warning" />
          <span>{i18n.t("tx.expired.body")}</span>
        </p>
      );
  }
}
