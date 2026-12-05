/**
 * The page around every screen (docs/ux/information-architecture.md, «Навигация»;
 * docs/ux/design-system.md, «Шапка счёта и навигация»): the skip link, the top bar with the
 * sections on a wide screen, the account's header, the bottom bar on a phone, the footer.
 */
import type { MessageKey } from "@ballast/copy";
import {
  Address,
  AutopilotActing,
  Freshness,
  HealthBadge,
  headroomWords,
  Icon,
  type IconName,
  useBarHeight,
  useI18n,
} from "@ballast/ui";
import { isAddress, type Address as SolanaAddress } from "@solana/kit";
import { type ReactNode, useRef } from "react";
import { type AccountState, isStale, useAccount, useNow } from "./account.js";
import { type AccountPage, formatRoute, type Route } from "./route.js";
import { EXAMPLE } from "./rpc.js";
import type { Go } from "./screens/parts.js";
import { useWallet } from "./wallet.js";

/** The product's name, which is not translated. */
export const PRODUCT = "Crossfeed";
export const REPOSITORY = "https://github.com/nightloom-dev/Crossfeed";

/** A link within the app: an address of its own, and no page load. */
export function RouteLink({
  to,
  go,
  className,
  current,
  children,
}: {
  readonly to: Route;
  readonly go: Go;
  readonly className?: string;
  readonly current?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <a
      className={className}
      href={formatRoute(to)}
      aria-current={current ? "page" : undefined}
      onClick={(event) => {
        // A new tab or window is the browser's to open.
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
          return;
        }
        event.preventDefault();
        go(to);
      }}
    >
      {children}
    </a>
  );
}

/** Two flows that cross: money moving between two venues. */
export function Mark() {
  return (
    <svg className="logo-mark" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path className="logo-mark-back" d="M3 7h4c3 0 4 2 5 5s2 5 5 5h4m-2.5-2.5L21 17l-2.5 2.5" />
      <path className="logo-mark-front" d="M3 17h4c3 0 4-2 5-5s2-5 5-5h4m-2.5-2.5L21 7l-2.5 2.5" />
    </svg>
  );
}

interface Section {
  readonly label: MessageKey;
  readonly icon: IconName;
  readonly to: Route;
  readonly current: boolean;
}

/** The sections the bars show: an account's on its screens, the site's elsewhere. */
export function sections(route: Route): readonly Section[] {
  if (route.screen !== "account") {
    return [
      {
        label: "nav.check",
        icon: "check",
        to: { screen: "home" },
        current: route.screen === "home" || route.screen === "check",
      },
      {
        label: "nav.crashTest",
        icon: "trade",
        to: { screen: "crash-test" },
        current: route.screen === "crash-test",
      },
      {
        label: "nav.example",
        icon: "overview",
        to: { screen: "account", account: EXAMPLE },
        current: false,
      },
      { label: "nav.help", icon: "info", to: { screen: "help" }, current: route.screen === "help" },
    ];
  }
  const { account, page } = route;
  const at = (to?: AccountPage): Route =>
    to === undefined ? { screen: "account", account } : { screen: "account", account, page: to };
  const overview: Section = {
    label: "nav.overview",
    icon: "overview",
    to: at(),
    current: page === undefined,
  };
  const history: Section = {
    label: "nav.history",
    icon: "history",
    to: at("history"),
    current: page === "history",
  };
  const autopilot: Section = {
    label: "nav.autopilot",
    icon: "autopilot",
    to: at("autopilot"),
    current: page === "autopilot",
  };
  // The example has nothing to sign: it shows what an account and its autopilot look like.
  return isAddress(account)
    ? [
        overview,
        {
          label: "nav.funds",
          icon: "funds",
          to: at("deposit"),
          current: page === "deposit" || page === "withdraw",
        },
        { label: "nav.loan", icon: "loan", to: at("loan"), current: page === "loan" },
        autopilot,
        history,
      ]
    : [overview, autopilot, history];
}

function SkipLink() {
  const i18n = useI18n();
  return (
    // biome-ignore lint/a11y/useValidAnchor: a skip link is a link; the address belongs to the router
    <a
      className="skip-link"
      href="#main"
      onClick={(event) => {
        event.preventDefault();
        document.getElementById("main")?.focus();
      }}
    >
      {i18n.t("nav.skipToContent")}
    </a>
  );
}

/** How fresh the account's data is: the example reads nothing, so it has no age. */
function Read({ read }: { readonly read: AccountState & { readonly status: "done" } }) {
  const now = useNow();
  return <Freshness updated={read.readAt} now={now} stale={isStale(read, now)} />;
}

/**
 * The account's header: whose it is, its health and its headroom, and how fresh they are,
 * on each of its screens.
 */
function AccountBar({
  account,
  closing,
  go,
}: {
  readonly account: SolanaAddress | typeof EXAMPLE;
  /** Whether the screen shown is "close everything" itself. */
  readonly closing: boolean;
  readonly go: Go;
}) {
  const i18n = useI18n();
  const read = useAccount(account);
  const { connected } = useWallet();
  const shown = read.status === "done" ? read.account : null;
  const state = shown?.state ?? null;
  const view =
    shown === null || state === null
      ? null
      : shown.settings.mode === "protect"
        ? state.protect
        : state.notActing;
  const words = view === null ? null : headroomWords(view.risk.headroom, i18n);
  const viewOnly = account !== EXAMPLE && shown !== null && shown.owner !== connected?.address;
  return (
    <div className="account-header">
      <div className="account-header-inner">
        <p className="account-id">
          <span className="account-name">
            {i18n.t(account === EXAMPLE ? "header.example" : "header.account")}
          </span>
          {account === EXAMPLE ? null : (
            <Address address={account} label={i18n.t("header.address.label")} />
          )}
        </p>
        {state === null || view === null || words === null ? null : (
          <div className="account-state">
            <div className="account-health">
              <HealthBadge level={state.health} />
              {view.acting.length > 0 ? <AutopilotActing /> : null}
            </div>
            <p className="account-headroom">
              <span aria-hidden="true">{words.header}</span>
              <span className="visually-hidden">{words.summary}</span>
            </p>
          </div>
        )}
        {account !== EXAMPLE && read.status === "done" ? (
          <div className="account-meta">
            {viewOnly ? <p className="account-note">{i18n.t("banner.readOnly.title")}</p> : null}
            <Read read={read} />
          </div>
        ) : null}
        {/* The way out is on every screen of an account that holds something. */}
        {state === null || closing ? null : (
          <RouteLink
            className="button button-regular account-close"
            to={{ screen: "account", account, page: "close" }}
            go={go}
          >
            {i18n.t("header.closeAll.button")}
          </RouteLink>
        )}
      </div>
    </div>
  );
}

export function Shell({
  route,
  go,
  wallet,
  children,
}: {
  readonly route: Route;
  readonly go: Go;
  /** The wallet's corner of the top bar. */
  readonly wallet: ReactNode;
  readonly children: ReactNode;
}) {
  const i18n = useI18n();
  const header = useRef<HTMLElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const bottom = useRef<HTMLElement>(null);
  useBarHeight(header, "--header-height");
  // With a wallet connected the top bar takes two lines on a phone: it scrolls away whole.
  useBarHeight(top, "--topbar-height");
  useBarHeight(bottom, "--bottom-bar-height");
  const shown = sections(route);
  const label = i18n.t(route.screen === "account" ? "nav.main.label" : "nav.site.label");
  const account =
    route.screen === "account" && (route.account === EXAMPLE || isAddress(route.account))
      ? route.account
      : null;
  return (
    <>
      <SkipLink />
      <header className="site-header" ref={header}>
        <div className="topbar" ref={top}>
          <div className="topbar-inner">
            <RouteLink className="logo" to={{ screen: "home" }} go={go}>
              <Mark />
              <span>{PRODUCT}</span>
            </RouteLink>
            <nav className="nav-top" aria-label={label}>
              <ul>
                {shown.map((section) => (
                  <li key={section.label}>
                    <RouteLink to={section.to} go={go} current={section.current}>
                      {i18n.t(section.label)}
                    </RouteLink>
                  </li>
                ))}
              </ul>
            </nav>
            {wallet}
          </div>
        </div>
        {account === null ? null : (
          <AccountBar
            key={account}
            account={account}
            closing={route.screen === "account" && route.page === "close"}
            go={go}
          />
        )}
      </header>
      <main id="main" tabIndex={-1}>
        {children}
      </main>
      <footer className="site-footer">
        <div className="site-footer-inner">
          <p className="site-footer-brand">
            <Mark />
            <span>{PRODUCT}</span>
          </p>
          <p>{i18n.t("footer.claim")}</p>
          <RouteLink to={{ screen: "help" }} go={go}>
            {i18n.t("nav.help")}
          </RouteLink>
          <a href={REPOSITORY} rel="noreferrer">
            {i18n.t("footer.code")}
          </a>
        </div>
      </footer>
      <nav className="nav-bottom" aria-label={label} ref={bottom}>
        <ul style={{ gridTemplateColumns: `repeat(${shown.length}, minmax(0, 1fr))` }}>
          {shown.map((section) => (
            <li key={section.label}>
              <RouteLink to={section.to} go={go} current={section.current}>
                <Icon name={section.icon} size={24} />
                <span>{i18n.t(section.label)}</span>
              </RouteLink>
            </li>
          ))}
        </ul>
      </nav>
    </>
  );
}
