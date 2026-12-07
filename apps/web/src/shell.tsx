/**
 * The page around every screen (docs/ux/information-architecture.md, «Навигация»;
 * docs/ux/design-system.md, «Шапка счёта и навигация»): the skip link, the top bar with the
 * sections on a wide screen, the account's header, the bottom bar on a phone, the footer.
 */
import type { MessageKey } from "@ballast/copy";
import { BALLAST_PROGRAM_ADDRESS } from "@ballast/sdk";
import {
  Address,
  AutopilotActing,
  autopilotHandling,
  Freshness,
  HealthBadge,
  headroomWords,
  Icon,
  type IconName,
  LogoMark,
  useBarHeight,
  useI18n,
} from "@ballast/ui";
import { isAddress, type Address as SolanaAddress } from "@solana/kit";
import { type ReactNode, useId, useRef } from "react";
import { type AccountState, hedgeWarns, isStale, useAccount, useNow } from "./account.js";
import { useOwnership } from "./mine.js";
import { type AccountPage, formatRoute, type Route } from "./route.js";
import { EXAMPLE, LIVE } from "./rpc.js";
import type { Go } from "./screens/parts.js";
import { useWallet } from "./wallet.js";

/** The product's name, which is not translated. */
export const PRODUCT = "Crossfeed";
export const REPOSITORY = "https://github.com/nightloom-dev/Crossfeed";
/** Where a problem is reported: the repository's issues, public. */
export const ISSUES = `${REPOSITORY}/issues/new`;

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

interface Section {
  readonly label: MessageKey;
  /** A shorter label for the phone's bar, where the full one doesn't fit. */
  readonly tab?: MessageKey;
  readonly icon: IconName;
  readonly to: Route;
  readonly current: boolean;
}

/** Whose the page is to the visitor: the connected owner's account, and whether the one shown is someone else's. */
export interface Whose {
  readonly mine?: SolanaAddress | null;
  readonly viewOnly?: boolean;
  /** The connected wallet is the shown account's owner, as read from the chain. */
  readonly owned?: boolean;
}

/**
 * The sections the bars show: an account's on its screens, the site's elsewhere. A visitor
 * gets an account's sections to look at, not the owner's to act in; a connected owner gets
 * their own account first among the site's.
 */
export function sections(route: Route, whose: Whose = {}): readonly Section[] {
  const mine = whose.mine ?? null;
  // A link with no account in it leads nowhere of an account's.
  if (route.screen !== "account" || (route.account !== EXAMPLE && !isAddress(route.account))) {
    return [
      ...(mine === null
        ? []
        : [
            {
              label: "nav.mine",
              // One word under its icon, as every tab: two break in two at 320 px.
              tab: "nav.mineTab",
              icon: "overview",
              to: { screen: "account", account: mine },
              current: false,
            } as const,
          ]),
      // In the order a visitor takes them: see it work, see an account, then check their own.
      {
        label: "nav.crashTest",
        icon: "trade",
        to: { screen: "crash-test" },
        current: route.screen === "crash-test",
      },
      {
        label: "nav.example",
        tab: "nav.exampleTab",
        icon: "strategies",
        to: { screen: "account", account: EXAMPLE },
        current: false,
      },
      {
        label: "nav.check",
        tab: "nav.checkTab",
        icon: "search",
        to: { screen: "wallet-check" },
        current: route.screen === "wallet-check" || route.screen === "check",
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
    // A strategy to open, the hedge to rebalance and closing everything are reached from the
    // overview, each with its way back to it: they are its, and the tab says where one is.
    current: page === undefined || page === "strategy" || page === "hedge" || page === "close",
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
  // The example has nothing to sign: it shows what an account and its autopilot look like. The
  // sections that sign show once the connected wallet is read to be the owner.
  return isAddress(account) && whose.owned === true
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

/**
 * The site's pages the top bar keeps beside an account's sections, on a wide screen: the
 * owner's own account when another is shown, the way back to the wallet check from the
 * example, and the help.
 */
export function asides(route: Route, whose: Whose = {}): readonly Section[] {
  if (route.screen !== "account" || (route.account !== EXAMPLE && !isAddress(route.account))) {
    return [];
  }
  const mine = whose.mine ?? null;
  return [
    ...(mine === null || mine === route.account
      ? []
      : [
          {
            label: "nav.mine",
            tab: "nav.mineTab",
            icon: "overview",
            to: { screen: "account", account: mine },
            current: false,
          } as const,
        ]),
    // A visitor comes to the example from the wallet check, and goes back to try their own.
    ...(route.account === EXAMPLE
      ? [
          {
            label: "nav.check",
            // One word under its icon: "Wallet check" breaks in two at 320 px.
            tab: "nav.checkTab",
            icon: "search",
            to: { screen: "wallet-check" },
            current: false,
          } as const,
        ]
      : []),
    { label: "nav.help", icon: "info", to: { screen: "help" }, current: false },
  ];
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
 * on each of its screens. A visitor's is marked as theirs to look at, with no way to act.
 */
/** "Hedge 80%" beside the health: where the owner can rebalance it, a way there. */
function HedgeTag({
  share,
  to,
  go,
}: {
  readonly share: string;
  readonly to: Route | null;
  readonly go: Go;
}) {
  const i18n = useI18n();
  const inside = (
    <>
      <Icon name="warning" size={16} />
      <span aria-hidden="true">{i18n.t("header.hedge.tag", { share })}</span>
      {/* Only where it leads somewhere does it say what to do. */}
      <span className="visually-hidden">
        {i18n.t(to === null ? "header.hedge.view.label" : "header.hedge.label", { share })}
      </span>
    </>
  );
  return to === null ? (
    <span className="badge badge-header tone-warning hedge-tag">{inside}</span>
  ) : (
    <RouteLink className="badge badge-header tone-warning hedge-tag" to={to} go={go}>
      {inside}
    </RouteLink>
  );
}

function AccountBar({
  account,
  closing,
  viewOnly,
  go,
}: {
  readonly account: SolanaAddress | typeof EXAMPLE;
  /** Whether the screen shown is "close everything" itself. */
  readonly closing: boolean;
  readonly viewOnly: boolean;
  readonly go: Go;
}) {
  const i18n = useI18n();
  const read = useAccount(account);
  const now = useNow();
  const shown = read.status === "done" ? read.account : null;
  const state = shown?.state ?? null;
  const view =
    shown === null || state === null
      ? null
      : shown.settings.mode === "protect"
        ? state.protect
        : state.notActing;
  const words = view === null ? null : headroomWords(view.risk.headroom, i18n);
  const wayOut = (where: string) =>
    state === null || closing || viewOnly ? null : (
      <RouteLink
        className={`button button-regular account-close ${where}`}
        to={{ screen: "account", account, page: "close" }}
        go={go}
      >
        {/* On the example, nothing closes: the page shows how closing goes. */}
        {i18n.t(account === EXAMPLE ? "header.closeAll.example.button" : "header.closeAll.button")}
      </RouteLink>
    );
  return (
    <div className="account-header">
      <div className="account-header-inner">
        <p className="account-id">
          <span className={account === EXAMPLE ? "account-name" : "account-name is-generic"}>
            {i18n.t(account === EXAMPLE ? "header.example" : "header.account")}
          </span>
          {account === EXAMPLE ? null : (
            <Address address={account} label={i18n.t("header.address.label")} />
          )}
          {/* On a phone an old reading is said beside whose it is: the header keeps two lines. */}
          {account !== EXAMPLE && read.status === "done" && isStale(read, now) ? (
            <span className="account-fresh-inline">
              <Read read={read} />
            </span>
          ) : null}
          {viewOnly ? (
            <span className="view-only" title={i18n.t("banner.readOnly.body")}>
              {i18n.t("banner.readOnly.title")}
            </span>
          ) : null}
        </p>
        {/* On a phone the way out shares the first line, so it comes before the state. */}
        {wayOut("account-close-phone")}
        {state === null || view === null || words === null || shown === null ? null : (
          <div className="account-state">
            <div className="account-health">
              {autopilotHandling(state, shown.settings) ? (
                <AutopilotActing badge="header" />
              ) : (
                <>
                  <HealthBadge level={state.health} />
                  {view.acting.length > 0 ? <AutopilotActing /> : null}
                </>
              )}
              {/* Health is about liquidation; a hedge off JLP's mix is said beside it. */}
              {hedgeWarns(state, shown.hedge) ? (
                <HedgeTag
                  share={i18n.bps(state.account.hedge ?? 0, { fractionDigits: 0 })}
                  to={
                    account === EXAMPLE || viewOnly
                      ? null
                      : { screen: "account", account, page: "hedge" }
                  }
                  go={go}
                />
              ) : null}
            </div>
            <p className="account-headroom">
              <span aria-hidden="true" className="headroom-long">
                {words.header}
              </span>
              <span aria-hidden="true" className="headroom-short">
                {i18n.t("header.headroom.short", { down: words.fall, up: words.rise })}
              </span>
              <span className="visually-hidden">
                {i18n.t("headroom.card.summary", { fall: words.fall, rise: words.rise })}
              </span>
            </p>
          </div>
        )}
        {/*
         * How fresh, after the state: its width changes as it ages, and nothing that matters
         * more stands after it to be pushed along.
         */}
        {account !== EXAMPLE && read.status === "done" ? (
          <div className="account-meta">
            <Read read={read} />
          </div>
        ) : null}
        {/* The way out is on every screen of an account that holds something, for its owner. */}
        {wayOut("account-close-wide")}
      </div>
    </div>
  );
}

/** A link in the top bar. */
function TopLink({ section, go }: { readonly section: Section; readonly go: Go }) {
  const i18n = useI18n();
  return (
    <li>
      <RouteLink to={section.to} go={go} current={section.current}>
        {i18n.t(section.label)}
      </RouteLink>
    </li>
  );
}

/** A link to another site, marked as one. */
function OutLink({ href, children }: { readonly href: string; readonly children: ReactNode }) {
  return (
    <a href={href} rel="noreferrer">
      <span>{children}</span>
      <Icon name="external" size={16} />
    </a>
  );
}

/**
 * The page's foot: what Crossfeed is in a sentence, the site's map in two groups named alike
 * with the header's sections, and where the program runs.
 */
function SiteFooter({ go, site }: { readonly go: Go; readonly site: readonly Section[] }) {
  const i18n = useI18n();
  const productId = useId();
  const resourcesId = useId();
  const help = site.filter((section) => section.label === "nav.help");
  const group = (id: string, links: readonly Section[], more?: ReactNode) => (
    <ul aria-labelledby={id}>
      {links.map((section) => (
        <li key={section.label}>
          <RouteLink to={section.to} go={go}>
            {i18n.t(section.label)}
          </RouteLink>
        </li>
      ))}
      {more}
    </ul>
  );
  return (
    <footer className="site-footer">
      <div className="site-footer-inner">
        <div className="site-footer-about">
          <p className="site-footer-brand">
            <LogoMark />
            <span>{PRODUCT}</span>
          </p>
          <p>{i18n.t("footer.about.body")}</p>
        </div>
        <div className="site-footer-links">
          <nav className="site-footer-nav" aria-label={i18n.t("nav.siteMap.label")}>
            <div className="site-footer-group">
              <p className="label" id={productId}>
                {i18n.t("footer.product.label")}
              </p>
              {group(
                productId,
                site.filter((section) => section.label !== "nav.help"),
              )}
            </div>
            <div className="site-footer-group">
              <p className="label" id={resourcesId}>
                {i18n.t("footer.resources.label")}
              </p>
              {group(
                resourcesId,
                help,
                <>
                  <li>
                    <OutLink href={REPOSITORY}>{i18n.t("footer.code")}</OutLink>
                  </li>
                  <li>
                    <OutLink href={ISSUES}>{i18n.t("footer.report")}</OutLink>
                  </li>
                </>,
              )}
            </div>
          </nav>
          {/* Where the program runs: its address once it is live, to compare with the wallet's. */}
          <div className="site-footer-group">
            <p className="label">{i18n.t("footer.network.label")}</p>
            {LIVE ? (
              <>
                <p className="site-footer-fact">{i18n.t("footer.network.mainnet")}</p>
                <p className="label">{i18n.t("footer.program.label")}</p>
                <p className="help-address">{BALLAST_PROGRAM_ADDRESS}</p>
              </>
            ) : (
              <p className="site-footer-fact">{i18n.t("previewMode.label")}</p>
            )}
          </div>
        </div>
      </div>
    </footer>
  );
}

export function Shell({
  route,
  go,
  wallet,
  mine,
  children,
}: {
  readonly route: Route;
  readonly go: Go;
  /** The wallet's corner of the top bar. */
  readonly wallet: ReactNode;
  /** The connected owner's account, once found. */
  readonly mine: SolanaAddress | null;
  readonly children: ReactNode;
}) {
  const i18n = useI18n();
  const { connected } = useWallet();
  const header = useRef<HTMLElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const bottom = useRef<HTMLElement>(null);
  useBarHeight(header, "--header-height");
  // With a wallet connected the top bar takes two lines on a phone: it scrolls away whole.
  useBarHeight(top, "--topbar-height");
  useBarHeight(bottom, "--bottom-bar-height");
  const account =
    route.screen === "account" && (route.account === EXAMPLE || isAddress(route.account))
      ? route.account
      : null;
  const ownership = useOwnership(account === EXAMPLE ? null : account, connected?.address ?? null);
  const viewOnly = ownership === "viewer";
  const whose = { mine, viewOnly, owned: ownership === "owner" };
  const shown = sections(route, whose);
  const aside = asides(route, whose);
  // The phone's bar has room for five: a visitor's three sections of an account leave room for
  // the help (and their own account), which the top bar keeps on a wide screen.
  const tabs = [...shown, ...aside].slice(0, 5);
  const label = i18n.t(account === null ? "nav.site.label" : "nav.main.label");
  const site = sections({ screen: "help" }, whose).map((section) => ({
    ...section,
    current: false,
  }));
  return (
    <>
      <SkipLink />
      <header className="site-header" ref={header}>
        <div className="topbar" ref={top}>
          <div className="topbar-inner">
            <div className="brand">
              <RouteLink className="logo" to={{ screen: "home" }} go={go}>
                <LogoMark />
                <span>{PRODUCT}</span>
              </RouteLink>
            </div>
            <nav className="nav-top" aria-label={label}>
              <ul>
                {shown.map((section) => (
                  <TopLink key={section.label} section={section} go={go} />
                ))}
                {aside.length === 0 ? null : <li className="nav-top-gap" aria-hidden="true" />}
                {aside.map((section) => (
                  <TopLink key={section.label} section={section} go={go} />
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
            viewOnly={viewOnly}
            go={go}
          />
        )}
      </header>
      <main id="main" tabIndex={-1}>
        {children}
      </main>
      <SiteFooter go={go} site={site} />
      <nav className="nav-bottom" aria-label={label} ref={bottom}>
        <ul style={{ gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` }}>
          {tabs.map((section) => (
            <li key={section.label}>
              <RouteLink to={section.to} go={go} current={section.current}>
                <Icon name={section.icon} size={24} />
                <span className="nav-bottom-label">{i18n.t(section.tab ?? section.label)}</span>
              </RouteLink>
            </li>
          ))}
        </ul>
      </nav>
    </>
  );
}
