/**
 * The confirmation dialog (docs/ux/design-system.md, "Диалог подтверждения"): a native
 * modal `<dialog>`, so the page under it is inert and Tab stays inside. Focus goes to the
 * title, so a screen reader reads it first, and back to the opener on close. Esc is the
 * same as "Cancel", except while the wallet waits for a signature: then the dialog reminds
 * that the signature is cancelled in the wallet. The page under a modal dialog is inert,
 * its live regions too, so the dialog carries its own.
 *
 * Rendered only while open: its contents start fresh every time.
 */
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useI18n } from "../app/context.js";
import { Button } from "./Button.js";

interface DialogProps {
  readonly title: string;
  /** Esc or "Cancel". */
  readonly onDismiss: () => void;
  /** `false` while the wallet waits for a signature. */
  readonly dismissible: boolean;
  readonly children: ReactNode;
  /** The buttons, the main one first. */
  readonly actions: ReactNode;
}

export function Dialog({ title, onDismiss, dismissible, children, actions }: DialogProps) {
  const i18n = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const [reminder, setReminder] = useState("");

  useEffect(() => {
    const element = dialog.current;
    if (element === null) {
      return undefined;
    }
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!element.open) {
      element.showModal();
    }
    heading.current?.focus();
    return () => {
      if (element.open) {
        element.close();
      }
      if (opener?.isConnected) {
        opener.focus();
      }
    };
  }, []);

  useEffect(() => {
    if (dismissible) {
      setReminder("");
    }
  }, [dismissible]);

  const requestDismiss = () => {
    if (dismissible) {
      onDismiss();
      return;
    }
    // Emptied first, so that a second Esc reminds again.
    setReminder("");
    window.setTimeout(() => setReminder(i18n.t("tx.awaitingSignature.note")), 60);
  };

  return (
    <dialog
      ref={dialog}
      className="dialog"
      aria-labelledby={titleId}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          // Handled here rather than by the browser, which may close the dialog anyway.
          event.preventDefault();
          requestDismiss();
        }
      }}
      onCancel={(event) => {
        event.preventDefault();
        requestDismiss();
      }}
    >
      <div className="dialog-body">
        <h2 className="dialog-title" id={titleId} ref={heading} tabIndex={-1}>
          {title}
        </h2>
        {children}
        <div className="visually-hidden" role="status">
          {reminder}
        </div>
      </div>
      <div className="dialog-actions">{actions}</div>
    </dialog>
  );
}

/**
 * The buttons of a dialog that ends in a signature: "Sign in wallet", busy while the wallet
 * asks, and "Cancel", unavailable meanwhile because the signature is cancelled in the wallet.
 */
export function SignActions({
  signing,
  onSign,
  onDismiss,
}: {
  readonly signing: boolean;
  readonly onSign: () => void;
  readonly onDismiss: () => void;
}) {
  const i18n = useI18n();
  return (
    <>
      <Button variant="primary" busy={signing} onClick={onSign}>
        {i18n.t("tx.sign.button")}
      </Button>
      <Button
        variant="quiet"
        unavailable={signing ? i18n.t("tx.awaitingSignature.note") : null}
        onClick={onDismiss}
      >
        {i18n.t("common.cancel.button")}
      </Button>
    </>
  );
}
