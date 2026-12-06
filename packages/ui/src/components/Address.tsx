/**
 * A short address and its copy button (docs/ux/design-system.md, "Адрес и транзакция").
 * The button's name is its text and the address's label, "Copy Account address", so it is
 * clear what is copied; the full address is in the tooltip. "Copied" shows for two
 * seconds and is read politely.
 */
import { shortAddress } from "@ballast/copy";
import { useEffect, useId, useState } from "react";
import { useI18n } from "../i18n.js";
import { useAnnounce } from "./Announcer.js";
import { Icon } from "./Icon.js";

const COPIED_FOR = 2_000;

export function Address({
  address,
  label,
  shown,
}: {
  readonly address: string;
  readonly label: string;
  /** What to show in place of the short address; the button still copies `address`. */
  readonly shown?: string;
}) {
  const i18n = useI18n();
  const announce = useAnnounce();
  const [copied, setCopied] = useState(false);
  const labelId = useId();
  const buttonId = useId();

  useEffect(() => {
    if (!copied) {
      return undefined;
    }
    const timer = window.setTimeout(() => setCopied(false), COPIED_FOR);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address);
    } catch {
      // The clipboard can be off limits (an embedded page, no permission): nothing is copied.
      return;
    }
    setCopied(true);
    announce(i18n.t("common.copied"));
  };

  return (
    <span className="address">
      <span id={labelId} className="visually-hidden">
        {label}
      </span>
      <code className="address-text" title={address}>
        {shown ?? shortAddress(address)}
      </code>
      <button
        id={buttonId}
        type="button"
        className="icon-button"
        aria-labelledby={`${buttonId} ${labelId}`}
        title={address}
        onClick={() => {
          void copy();
        }}
      >
        <Icon name={copied ? "check" : "copy"} />
        <span className="visually-hidden">
          {copied ? i18n.t("common.copied") : i18n.t("common.copy.button")}
        </span>
      </button>
    </span>
  );
}
