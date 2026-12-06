/** What every screen has: its title, and the states of reading the chain. */
import { Button, Card, Icon, Spinner, useI18n } from "@ballast/ui";
import type { Address } from "@solana/kit";
import { type ReactNode, useEffect, useId, useRef } from "react";
import type { Route } from "../route.js";
import { EXAMPLE, LIVE } from "../rpc.js";
import { RouteLink } from "../shell.js";

export const SCREEN_TITLE_ID = "screen-title";

/** Goes to a route; `replace` takes the current one out of the back button's way. */
export type Go = (route: Route, replace?: boolean) => void;

/** Navigation happened while the new screen's code was on its way: its heading takes focus when it shows. */
let focusOwed = false;

/** Moves focus to the screen's heading (docs/ux/accessibility.md, «Фокус»), now or once it shows. */
export function focusScreenTitle(): void {
  const title = document.getElementById(SCREEN_TITLE_ID);
  // While the new screen's code is fetched, the old screen stays on the page, hidden.
  focusOwed = title === null || !title.checkVisibility();
  if (!focusOwed) {
    title?.focus();
  }
}

/**
 * The id for the heading of a block that takes the place of the button that asked for it (a
 * success, the next step): focus moves to it when it shows, so that keyboard and screen
 * reader stay where the page changed (docs/ux/accessibility.md, «Фокус»).
 */
export function useFocusedHeading(focus = true): string {
  const id = useId();
  useEffect(() => {
    if (focus) {
      document.getElementById(id)?.focus();
    }
  }, [id, focus]);
  return id;
}

/** The screen's heading, which navigation moves focus to. */
export function Title({
  children,
  className,
}: {
  readonly children: ReactNode;
  readonly className?: string;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focusOwed) {
      focusOwed = false;
      heading.current?.focus();
    }
  }, []);
  return (
    <h1
      ref={heading}
      id={SCREEN_TITLE_ID}
      className={className === undefined ? "screen-title" : `screen-title ${className}`}
      tabIndex={-1}
    >
      {children}
    </h1>
  );
}

export function Reading({ children }: { readonly children: ReactNode }) {
  return (
    <p className="status-line" role="status">
      <Spinner />
      <span>{children}</span>
    </p>
  );
}

/** Names for the grey places: a key that is not an index. */
const PLACES = ["first", "second", "third", "fourth"] as const;

/**
 * Reading an account: the words, and the cards' places in grey, so the screen doesn't jump
 * when they come.
 */
export function ReadingCards({
  children,
  cards = 4,
  column = false,
}: {
  readonly children: ReactNode;
  readonly cards?: number;
  /** One card under another at any width, as a list's are. */
  readonly column?: boolean;
}) {
  return (
    <div className="reading-cards">
      <Reading>{children}</Reading>
      <div className={column ? "skeleton-grid is-column" : "skeleton-grid"} aria-hidden="true">
        {PLACES.slice(0, cards).map((place) => (
          <div key={place} className="skeleton-card">
            <span className="skeleton-line is-title" />
            <span className="skeleton-line" />
            <span className="skeleton-line is-short" />
          </div>
        ))}
      </div>
    </div>
  );
}

/** The network or the RPC didn't answer. */
export function ReadError({
  retry,
  children,
}: {
  readonly retry: () => void;
  /** Another way on, beside trying again. */
  readonly children?: ReactNode;
}) {
  const i18n = useI18n();
  return (
    <Card title={i18n.t("check.error.title")} className="card-read-error">
      <p>{i18n.t("check.error.body")}</p>
      <div className="actions">
        <Button variant="primary" onClick={retry}>
          {i18n.t("common.retry.button")}
        </Button>
        {children}
      </div>
    </Card>
  );
}

/** That the program isn't live yet, where a visitor would act as if it were. */
export function PreviewNote() {
  const i18n = useI18n();
  return LIVE ? null : (
    <div className="banner tone-info preview-note">
      <Icon name="info" size={20} />
      <div className="banner-text">
        <p className="banner-title">{i18n.t("previewMode.title")}</p>
        <p>{i18n.t("previewMode.body")}</p>
      </div>
    </div>
  );
}

/**
 * A link that leads nowhere: the page isn't there, or an address in it isn't one. The ways
 * on are the site's own.
 */
export function NotFound({ go, name }: { readonly go: Go; readonly name?: string }) {
  const i18n = useI18n();
  return (
    <>
      <Title>{i18n.t(name === undefined ? "notFound.title" : "notFound.address.title")}</Title>
      <p>
        {name === undefined
          ? i18n.t("notFound.body")
          : i18n.t("notFound.address.body", {
              name: name.length > 48 ? `${name.slice(0, 48)}…` : name,
            })}
      </p>
      <div className="actions">
        <Button variant="primary" onClick={() => go({ screen: "wallet-check" })}>
          {i18n.t("nav.check")}
        </Button>
        <Button onClick={() => go({ screen: "account", account: EXAMPLE })}>
          {i18n.t("nav.example")}
        </Button>
        <Button variant="quiet" onClick={() => go({ screen: "help" })}>
          {i18n.t("nav.help")}
        </Button>
      </div>
    </>
  );
}

/** The way back to an account's overview, above the title of a screen the overview leads to. */
export function BackToOverview({
  account,
  go,
}: {
  readonly account: Address | typeof EXAMPLE;
  readonly go: Go;
}) {
  const i18n = useI18n();
  return (
    <p className="back-link">
      <RouteLink to={{ screen: "account", account }} go={go}>
        <span aria-hidden="true">←</span>
        {i18n.t("nav.overview")}
      </RouteLink>
    </p>
  );
}
