/** What every screen has: its title, and the states of reading the chain. */
import { Button, Card, Spinner, useI18n } from "@ballast/ui";
import { type ReactNode, useEffect, useRef } from "react";
import type { Route } from "../route.js";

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

/** The network or the RPC didn't answer. */
export function ReadError({ retry }: { readonly retry: () => void }) {
  const i18n = useI18n();
  return (
    <Card title={i18n.t("check.error.title")}>
      <p>{i18n.t("check.error.body")}</p>
      <div className="actions">
        <Button onClick={retry}>{i18n.t("common.retry.button")}</Button>
      </div>
    </Card>
  );
}
