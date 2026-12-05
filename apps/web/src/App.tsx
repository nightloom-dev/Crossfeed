/**
 * The page: the shell, the screen the address names, and the live regions screen readers
 * hear. Navigation moves focus to the new screen's heading (docs/ux/accessibility.md,
 * «Фокус»).
 */
import { AnnouncerProvider, LiveRegions, useI18n } from "@ballast/ui";
import { type Address, isAddress } from "@solana/kit";
import { lazy, Suspense, useEffect, useRef } from "react";
import { type AccountPage, formatRoute, useRoute } from "./route.js";
import { EXAMPLE } from "./rpc.js";
import { CheckResult, Home } from "./screens/Check.js";
import { Connect, WalletCorner } from "./screens/Connect.js";
import { focusScreenTitle, Reading } from "./screens/parts.js";
import { PRODUCT, Shell } from "./shell.js";

// The first screen is the home page's: every other screen's code is fetched when it is opened.
const AccountOverview = lazy(async () => ({
  default: (await import("./screens/Account.js")).AccountOverview,
}));
const Autopilot = lazy(async () => ({
  default: (await import("./screens/Autopilot.js")).Autopilot,
}));
const ExampleAutopilot = lazy(async () => ({
  default: (await import("./screens/Autopilot.js")).ExampleAutopilot,
}));
const CloseAll = lazy(async () => ({ default: (await import("./screens/Close.js")).CloseAll }));
const CrashTestScreen = lazy(async () => ({
  default: (await import("./screens/CrashTest.js")).CrashTestScreen,
}));
const Create = lazy(async () => ({ default: (await import("./screens/Create.js")).Create }));
const Deposit = lazy(async () => ({ default: (await import("./screens/Deposit.js")).Deposit }));
const AccountHistory = lazy(async () => ({
  default: (await import("./screens/History.js")).AccountHistory,
}));
const Help = lazy(async () => ({ default: (await import("./screens/Help.js")).Help }));
const Loan = lazy(async () => ({ default: (await import("./screens/Loan.js")).Loan }));
const Strategy = lazy(async () => ({
  default: (await import("./screens/Strategy.js")).Strategy,
}));
const Withdraw = lazy(async () => ({ default: (await import("./screens/Withdraw.js")).Withdraw }));

/** Whether `name` is an address or the example in its place. */
const named = (name: string): name is Address | typeof EXAMPLE =>
  name === EXAMPLE || isAddress(name);

/** An account's screens its owner acts on: they need the account's address, not the example. */
const OWNER_PAGES = {
  deposit: Deposit,
  withdraw: Withdraw,
  loan: Loan,
  autopilot: Autopilot,
  strategy: Strategy,
};

const PAGE_TITLE = {
  history: "history.title",
  deposit: "funds.deposit.title",
  withdraw: "funds.withdraw.title",
  loan: "loan.title",
  autopilot: "autopilot.title",
  strategy: "strategy.hedgedJlp.name",
  close: "closeAll.title",
} as const satisfies Record<AccountPage, string>;

export function App() {
  const i18n = useI18n();
  const [route, go] = useRoute();
  const OwnerPage =
    route.screen === "account" &&
    route.page !== undefined &&
    route.page !== "history" &&
    route.page !== "close"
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
                : route.screen === "help"
                  ? i18n.t("help.title")
                  : null;
    document.title = title === null ? PRODUCT : `${title} — ${PRODUCT}`;
    const place = formatRoute(route);
    if (shown.current !== null && shown.current !== place) {
      focusScreenTitle();
    }
    shown.current = place;
  }, [route, i18n]);

  return (
    <AnnouncerProvider>
      <Shell
        route={route}
        go={go}
        wallet={route.screen === "connect" ? null : <WalletCorner go={go} />}
      >
        <div className={OwnerPage === null ? "screen" : "screen screen-form"}>
          <Suspense fallback={<Reading>{i18n.t("common.loading")}</Reading>}>
            {route.screen === "check" && named(route.wallet) ? (
              <CheckResult key={route.wallet} wallet={route.wallet} go={go} />
            ) : route.screen === "account" && named(route.account) && route.page === "history" ? (
              <AccountHistory key={route.account} account={route.account} />
            ) : route.screen === "account" && named(route.account) && route.page === "close" ? (
              <CloseAll key={route.account} account={route.account} />
            ) : route.screen === "account" &&
              route.account === EXAMPLE &&
              route.page === "autopilot" ? (
              <ExampleAutopilot />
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
            ) : route.screen === "help" ? (
              <Help />
            ) : (
              <Home go={go} />
            )}
          </Suspense>
        </div>
        <LiveRegions />
      </Shell>
    </AnnouncerProvider>
  );
}
