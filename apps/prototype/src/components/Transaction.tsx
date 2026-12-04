/**
 * The link to a transaction in an explorer, which in the prototype only says that there is
 * nothing to see. The status line is the shared one.
 */

import { Icon } from "@ballast/ui";
import { useId, useState } from "react";
import { useI18n } from "../app/context.js";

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

export { TxStatus } from "@ballast/ui";
