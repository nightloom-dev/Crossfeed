/**
 * Buttons (docs/ux/design-system.md, "Кнопка"): primary for the one main action of a
 * screen or dialog, regular for the rest, quiet for secondary actions inside a block.
 *
 * Unavailable buttons stay focusable (`aria-disabled`) and say why next to themselves,
 * so a keyboard and screen reader user learns the reason too. A busy button keeps its
 * text and width and ignores presses.
 */
import { type ReactNode, useId } from "react";
import { Spinner } from "./Status.js";

/** `danger`: the main action when signing it leaves a liquidation a day's move away. */
export type ButtonVariant = "primary" | "danger" | "regular" | "quiet";

interface Common {
  readonly variant?: ButtonVariant | undefined;
  readonly children: ReactNode;
  readonly icon?: ReactNode;
  /** Why the action is unavailable now; the button is unavailable when this is set. */
  readonly unavailable?: string | null | undefined;
  readonly className?: string | undefined;
}

export interface ButtonProps extends Common {
  readonly onClick: () => void;
  readonly busy?: boolean | undefined;
  readonly type?: "button" | "submit" | undefined;
  readonly describedBy?: string | undefined;
  readonly expanded?: boolean | undefined;
  readonly controls?: string | undefined;
  readonly id?: string | undefined;
}

function classes(variant: ButtonVariant, className: string | undefined, off: boolean) {
  return ["button", `button-${variant}`, off ? "is-unavailable" : null, className]
    .filter(Boolean)
    .join(" ");
}

export function Button({
  variant = "regular",
  children,
  icon,
  unavailable = null,
  className,
  onClick,
  busy = false,
  type = "button",
  describedBy,
  expanded,
  controls,
  id,
}: ButtonProps) {
  const reasonId = useId();
  const off = unavailable !== null;
  const describers = [describedBy, off ? reasonId : null].filter(Boolean).join(" ");
  return (
    <>
      <button
        id={id}
        type={type}
        className={classes(variant, className, off)}
        aria-disabled={off || undefined}
        aria-busy={busy || undefined}
        aria-describedby={describers === "" ? undefined : describers}
        aria-expanded={expanded}
        aria-controls={controls}
        onClick={() => {
          if (!off && !busy) {
            onClick();
          }
        }}
      >
        {busy ? <Spinner /> : icon}
        <span>{children}</span>
      </button>
      {off ? (
        <span id={reasonId} className="button-reason">
          {unavailable}
        </span>
      ) : null}
    </>
  );
}

/** A link to another screen of the prototype, styled as a button. */
export function ButtonLink({
  variant = "regular",
  children,
  icon,
  className,
  href,
}: Omit<Common, "unavailable"> & { readonly href: string }) {
  return (
    <a className={classes(variant, className, false)} href={href}>
      {icon}
      <span>{children}</span>
    </a>
  );
}
