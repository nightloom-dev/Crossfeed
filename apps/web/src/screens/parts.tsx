/** What every screen has: its title, and the states of reading the chain. */
import { Button, Card, Spinner, useI18n } from "@ballast/ui";
import type { ReactNode } from "react";
import type { Route } from "../route.js";

export const SCREEN_TITLE_ID = "screen-title";

/** Goes to a route; `replace` takes the current one out of the back button's way. */
export type Go = (route: Route, replace?: boolean) => void;

/** The screen's heading, which navigation moves focus to. */
export function Title({ children }: { readonly children: ReactNode }) {
  return (
    <h1 id={SCREEN_TITLE_ID} className="screen-title" tabIndex={-1}>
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
