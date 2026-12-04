/**
 * "Details" (docs/ux/design-system.md, "Раскрытие «Подробнее»"): a quiet button with an
 * arrow that shows or hides a block. Its text is the block's name, or "Details" / "Hide
 * details" when the block has none.
 */
import { type ReactNode, useId, useState } from "react";
import { useI18n } from "../app/context.js";
import { Icon } from "./Icon.js";

interface DisclosureProps {
  /** The block's name; without one, the button says "Details" and "Hide details". */
  readonly label?: string | undefined;
  readonly children: ReactNode;
  readonly defaultOpen?: boolean | undefined;
  /** Told when the block opens or closes. */
  readonly onToggle?: ((open: boolean) => void) | undefined;
  readonly className?: string | undefined;
}

export function Disclosure({
  label,
  children,
  defaultOpen = false,
  onToggle,
  className,
}: DisclosureProps) {
  const i18n = useI18n();
  const [open, setOpen] = useState(defaultOpen);
  const bodyId = useId();
  const text =
    label ?? (open ? i18n.t("common.hideDetails.button") : i18n.t("common.details.button"));
  return (
    <div className={["disclosure", className].filter(Boolean).join(" ")}>
      <button
        type="button"
        className="button button-quiet disclosure-toggle"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => {
          setOpen(!open);
          onToggle?.(!open);
        }}
      >
        <Icon name="chevron" />
        <span>{text}</span>
      </button>
      <div id={bodyId} className="disclosure-body" hidden={!open}>
        {children}
      </div>
    </div>
  );
}
