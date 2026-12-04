/**
 * The page: the header, the screen the address names, and the live regions screen readers
 * hear. Navigation moves focus to the new screen's heading (docs/ux/accessibility.md,
 * «Фокус»).
 */
import { AnnouncerProvider, LiveRegions, useI18n } from "@ballast/ui";
import { type Address, isAddress } from "@solana/kit";
import { useEffect, useRef } from "react";
import { type AccountPage, formatRoute, useRoute } from "./route.js";
import { EXAMPLE } from "./rpc.js";
import { AccountOverview } from "./screens/Account.js";
import { Autopilot } from "./screens/Autopilot.js";
import { CheckResult, Home } from "./screens/Check.js";
import { Connect, WalletCorner } from "./screens/Connect.js";
import { CrashTestScreen } from "./screens/CrashTest.js";
import { Create } from "./screens/Create.js";
import { Deposit } from "./screens/Deposit.js";
import { AccountHistory } from "./screens/History.js";
import { Loan } from "./screens/Loan.js";
import { SCREEN_TITLE_ID } from "./screens/parts.js";
import { Withdraw } from "./screens/Withdraw.js";

/** The product's name, which is not translated. */
const PRODUCT = "Crossfeed";

/** Whether `name` is an address or the example in its place. */
const named = (name: string): name is Address | typeof EXAMPLE =>
  name === EXAMPLE || isAddress(name);

/** An account's screens its owner acts on: they need the account's address, not the example. */
const OWNER_PAGES = { deposit: Deposit, withdraw: Withdraw, loan: Loan, autopilot: Autopilot };

const PAGE_TITLE = {
  history: "history.title",
  deposit: "funds.deposit.title",
  withdraw: "funds.withdraw.title",
  loan: "loan.title",
  autopilot: "autopilot.title",
} as const satisfies Record<AccountPage, string>;

export function App() {
  const i18n = useI18n();
  const [route, go] = useRoute();
  const OwnerPage =
    route.screen === "account" && route.page !== undefined && route.page !== "history"
      ? OWNER_PAGES[route.page]
      : null;
  const shown = useRef<string | null>(null);

  useEffect(() => {
    const title =
      route.screen === "check"
        ? i18n.t("check.result.title")
        : route.screen === "account"
          ? i18n.t(route.page === undefined ? "nav.overview" : PAGE_TITLE[route.page])
          : route.screen === "connect"
            ? i18n.t("wallet.connect.title")
            : route.screen === "new"
              ? i18n.t("create.title")
              : route.screen === "crash-test"
                ? i18n.t("crashTest.title")
                : null;
    document.title = title === null ? PRODUCT : `${title} — ${PRODUCT}`;
    const place = formatRoute(route);
    if (shown.current !== null && shown.current !== place) {
      document.getElementById(SCREEN_TITLE_ID)?.focus();
    }
    shown.current = place;
  }, [route, i18n]);

  return (
    <AnnouncerProvider>
      <header className="site-header web-header">
        <a
          className="web-brand"
          href="/"
          onClick={(event) => {
            event.preventDefault();
            go({ screen: "home" });
          }}
        >
          {PRODUCT}
        </a>
        {route.screen === "connect" ? null : <WalletCorner go={go} />}
      </header>
      <main id="main" tabIndex={-1}>
        <div className="screen">
          {route.screen === "check" && named(route.wallet) ? (
            <CheckResult key={route.wallet} wallet={route.wallet} go={go} />
          ) : route.screen === "account" && named(route.account) && route.page === "history" ? (
            <AccountHistory key={route.account} account={route.account} go={go} />
          ) : route.screen === "account" && OwnerPage !== null && isAddress(route.account) ? (
            <OwnerPage key={route.account} account={route.account} go={go} />
          ) : route.screen === "account" && named(route.account) ? (
            <AccountOverview key={route.account} account={route.account} go={go} />
          ) : route.screen === "connect" ? (
            <Connect go={go} />
          ) : route.screen === "new" ? (
            <Create go={go} />
          ) : route.screen === "crash-test" ? (
            <CrashTestScreen />
          ) : (
            <Home go={go} />
          )}
        </div>
        <LiveRegions />
      </main>
    </AnnouncerProvider>
  );
}
