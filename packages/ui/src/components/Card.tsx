/**
 * A card (docs/ux/design-system.md, "Карточка"): a titled block of the overview. A
 * collapsible card is closed until asked for, unless what it holds is a warning:
 * warnings never hide in a disclosure (principle 5).
 */
import { type ReactNode, useId, useState } from "react";
import { Icon } from "./Icon.js";

export type HeadingLevel = 2 | 3;

interface CardProps {
  readonly title: string;
  /** 2 for a card of a screen, 3 for a card inside a titled section. */
  readonly level?: HeadingLevel | undefined;
  /** One quiet action or the update time, to the right of the title. */
  readonly action?: ReactNode;
  readonly children: ReactNode;
  readonly className?: string | undefined;
  /** The heading's id, so that a link or a banner can bring focus to it. */
  readonly headingId?: string | undefined;
}

export function Card({ title, level = 2, action, children, className, headingId }: CardProps) {
  const Heading = level === 2 ? "h2" : "h3";
  return (
    <section className={["card", className].filter(Boolean).join(" ")}>
      <div className="card-head">
        <Heading
          className="card-title"
          id={headingId}
          tabIndex={headingId === undefined ? undefined : -1}
        >
          {title}
        </Heading>
        {action}
      </div>
      {children}
    </section>
  );
}

interface CollapsibleCardProps {
  readonly title: string;
  readonly level?: HeadingLevel | undefined;
  readonly defaultOpen?: boolean | undefined;
  readonly children: ReactNode;
  readonly className?: string | undefined;
  /** The title button's id, so that an address can bring focus to it. */
  readonly headingId?: string | undefined;
  /** What the card says in a few words, shown beside the title while it is closed. */
  readonly summary?: string | undefined;
}

/** A card whose title opens and closes it: a heading with a button inside. */
export function CollapsibleCard({
  title,
  level = 2,
  defaultOpen = false,
  children,
  className,
  headingId,
  summary,
}: CollapsibleCardProps) {
  const [open, setOpen] = useState(defaultOpen);
  const bodyId = useId();
  const Heading = level === 2 ? "h2" : "h3";
  return (
    <section className={["card", "card-collapsible", className].filter(Boolean).join(" ")}>
      <Heading className="card-title">
        <button
          type="button"
          id={headingId}
          className="card-toggle"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen((value) => !value)}
        >
          <span className="card-toggle-text">
            <span>{title}</span>
            {open || summary === undefined ? null : (
              <span className="card-toggle-summary">{summary}</span>
            )}
          </span>
          <Icon name="chevron" />
        </button>
      </Heading>
      <div id={bodyId} className="card-body" hidden={!open}>
        {children}
      </div>
    </section>
  );
}
