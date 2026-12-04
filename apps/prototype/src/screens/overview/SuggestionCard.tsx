/**
 * What the autopilot suggests in the warn-only mode (docs/ux/flows.md, 10): the action, why,
 * and "Do it". It heads the overview, above the headroom, so the first screen says what needs
 * the owner and what to do. Doing it opens a dialog with "before → after" and the signature;
 * what became of it then stays in the same place.
 */
import { useId, useRef, useState } from "react";
import { useI18n, usePrototype } from "../../app/context.js";
import { type Transaction, useTransaction } from "../../app/wallet.js";
import { Button } from "../../components/Button.js";
import { Dialog, SignActions } from "../../components/Dialog.js";
import { Icon } from "../../components/Icon.js";
import { Preview } from "../../components/Preview.js";
import { ExplorerLink, TxStatus } from "../../components/Transaction.js";
import type { State, Suggestion } from "../../model/data.js";
import { suggestionLine, whyLine } from "../../view/autopilot.js";
import { suggestionChange } from "../../view/preview.js";

export function SuggestionCard({
  state,
  suggestion,
}: {
  readonly state: State;
  readonly suggestion: Suggestion | null;
}) {
  const { scenario, dispatch, route } = usePrototype();
  const i18n = useI18n();
  const tx = useTransaction(route.walletRejects);
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const doneRef = useRef<HTMLParagraphElement>(null);
  const titleId = useId();

  if (suggestion === null && done === null) {
    return null;
  }

  const close = () => {
    setOpen(false);
    tx.reset();
  };
  const sign = (line: string) =>
    tx.send(
      () => {
        setDone(line);
        dispatch({ type: "suggestionDone" });
        // The "Do it" button is gone: focus goes to what became of it.
        window.setTimeout(() => doneRef.current?.focus(), 0);
      },
      () => setOpen(false),
    );

  return (
    <section
      className="suggestion-block"
      aria-labelledby={suggestion === null ? undefined : titleId}
    >
      {suggestion === null ? null : (
        <div className="suggestion tone-warning">
          <h2 className="suggestion-title" id={titleId}>
            <Icon name="warning" />
            <span>{i18n.t("autopilot.warn.title")}</span>
          </h2>
          <p className="suggestion-action">{suggestionLine(suggestion.action.action, i18n)}</p>
          <p className="secondary">{whyLine(suggestion.action, scenario.settings, i18n)}</p>
          <Button variant="primary" onClick={() => setOpen(true)}>
            {i18n.t("autopilot.warn.do.button")}
          </Button>
          {open ? (
            <SuggestionDialog
              state={state}
              suggestion={suggestion}
              tx={tx}
              onSign={() => sign(suggestionLine(suggestion.action.action, i18n))}
              onDismiss={close}
            />
          ) : null}
        </div>
      )}
      {done === null ? null : (
        <p className="suggestion-done" ref={doneRef} tabIndex={-1}>
          {done}
        </p>
      )}
      {/* While the dialog is open, it shows the signature's status itself. */}
      <TxStatus phase={open ? "idle" : tx.phase} />
      {tx.phase === "confirmed" ? <ExplorerLink /> : null}
    </section>
  );
}

function SuggestionDialog({
  state,
  suggestion,
  tx,
  onSign,
  onDismiss,
}: {
  readonly state: State;
  readonly suggestion: Suggestion;
  readonly tx: Transaction;
  readonly onSign: () => void;
  readonly onDismiss: () => void;
}) {
  const { scenario } = usePrototype();
  const i18n = useI18n();
  const change = suggestionChange(state, suggestion.after, i18n);
  const { network, slippage } = suggestion.action.cost;
  const signing = tx.phase === "awaitingSignature";
  return (
    <Dialog
      title={suggestionLine(suggestion.action.action, i18n)}
      dismissible={!signing}
      onDismiss={onDismiss}
      actions={<SignActions signing={signing} onSign={onSign} onDismiss={onDismiss} />}
    >
      <p>{whyLine(suggestion.action, scenario.settings, i18n)}</p>
      <Preview change={change} fees={i18n.usd(network + slippage, { rounding: "awayFromZero" })} />
      <TxStatus phase={signing || tx.phase === "rejected" ? tx.phase : "idle"} />
    </Dialog>
  );
}
