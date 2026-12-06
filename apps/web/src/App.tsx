/**
 * The page: the shell, the screen the address names, and the live regions screen readers
 * hear. Navigation moves focus to the new screen's heading (docs/ux/accessibility.md,
 * «Фокус»).
 */
import { shortAddress } from "@ballast/copy";
import { AnnouncerProvider, LiveRegions, useI18n } from "@ballast/ui";
import { type Address, isAddress } from "@solana/kit";
import { lazy, Suspense, useEffect, useRef } from "react";
import { useMine } from "./mine.js";
import { type AccountPage, formatRoute, useRoute } from "./route.js";
import { EXAMPLE } from "./rpc.js";
import { CheckResult, CheckStart, Home } from "./screens/Check.js";
import { focusScreenTitle, NotFound, Reading } from "./screens/parts.js";
import { PRODUCT, Shell } from "./shell.js";
import { WalletCorner } from "./WalletCorner.js";
import { useWallet } from "./wallet.js";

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
const Connect = lazy(async () => ({ default: (await import("./screens/Connect.js")).Connect }));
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
const Hedge = lazy(async () => ({
  default: (await import("./screens/Strategy.js")).Hedge,
}));
const Withdraw = lazy(async () => ({ default: (await import("./screens/Withdraw.js")).Withdraw }));

/** An account's sections' code, so that opening one doesn't wait for it. */
function preloadScreens(): void {
  for (const load of [
    () => import("./screens/Account.js"),
    () => import("./screens/Autopilot.js"),
    () => import("./screens/History.js"),
    () => import("./screens/Close.js"),
    () => import("./screens/Deposit.js"),
    () => import("./screens/Withdraw.js"),
    () => import("./screens/Loan.js"),
    () => import("./screens/Strategy.js"),
  ]) {
    void load().catch(() => undefined);
  }
}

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
  hedge: Hedge,
};

const PAGE_TITLE = {
  history: "history.title",
  deposit: "funds.deposit.title",
  withdraw: "funds.withdraw.title",
  loan: "loan.title",
  autopilot: "autopilot.title",
  strategy: "strategy.hedgedJlp.name",
  hedge: "strategy.rebalance.title",
  close: "closeAll.title",
} as const satisfies Record<AccountPage, string>;

export function App() {
  const i18n = useI18n();
  const [route, go] = useRoute();
  const { connected } = useWallet();
  const mine = useMine(connected?.address ?? null);
  const OwnerPage =
    route.screen === "account" &&
    route.page !== undefined &&
    route.page !== "history" &&
    route.page !== "close"
      ? OWNER_PAGES[route.page]
      : null;
  const shown = useRef<string | null>(null);
  // Within an account its sections are a tap apart: their code comes once the first is up.
  const inAccount = route.screen === "account";
  useEffect(() => {
    if (!inAccount) {
      return;
    }
    const idle = window.requestIdleCallback ?? ((run: () => void) => window.setTimeout(run, 1_000));
    idle(preloadScreens);
  }, [inAccount]);

  // The example has nothing to act on: its owner's screens are its overview.
  const exampleOwnerPage =
    route.screen === "account" &&
    route.account === EXAMPLE &&
    OwnerPage !== null &&
    route.page !== "autopilot";
  useEffect(() => {
    if (exampleOwnerPage) {
      go({ screen: "account", account: EXAMPLE }, true);
    }
  }, [exampleOwnerPage, go]);

  const invalid =
    (route.screen === "check" && !named(route.wallet)) ||
    (route.screen === "account" && !named(route.account));
  useEffect(() => {
    const title = invalid
      ? i18n.t("notFound.address.title")
      : route.screen === "check"
        ? i18n.t("check.result.title")
        : route.screen === "wallet-check"
          ? i18n.t("nav.check")
          : route.screen === "account"
            ? // Whose too: two accounts in two tabs are told apart.
              `${i18n.t(route.page === undefined ? "nav.overview" : PAGE_TITLE[route.page])} · ${
                route.account === EXAMPLE ? i18n.t("nav.example") : shortAddress(route.account)
              }`
            : route.screen === "connect"
              ? i18n.t("wallet.connect.title")
              : route.screen === "new"
                ? i18n.t("create.title")
                : route.screen === "crash-test"
                  ? i18n.t("crashTest.title")
                  : route.screen === "help"
                    ? i18n.t("help.title")
                    : route.screen === "missing"
                      ? i18n.t("notFound.title")
                      : null;
    document.title = title === null ? PRODUCT : `${title} — ${PRODUCT}`;
    const place = formatRoute(route);
    if (shown.current !== null && shown.current !== place) {
      focusScreenTitle();
    }
    shown.current = place;
  }, [route, i18n, invalid]);

  return (
    <AnnouncerProvider>
      <Shell
        route={route}
        go={go}
        mine={mine}
        wallet={
          route.screen === "connect" ? null : (
            <WalletCorner go={go} mine={mine} helpInMenu={route.screen === "account"} />
          )
        }
      >
        <div className={OwnerPage === null ? "screen" : "screen screen-form"}>
          <Suspense fallback={<Reading>{i18n.t("common.loading")}</Reading>}>
            {route.screen === "check" && named(route.wallet) ? (
              <CheckResult key={route.wallet} wallet={route.wallet} go={go} />
            ) : route.screen === "account" && named(route.account) && route.page === "history" ? (
              <AccountHistory key={route.account} account={route.account} show={route.show} />
            ) : route.screen === "account" && named(route.account) && route.page === "close" ? (
              <CloseAll key={route.account} account={route.account} go={go} />
            ) : route.screen === "account" &&
              route.account === EXAMPLE &&
              route.page === "autopilot" ? (
              <ExampleAutopilot go={go} />
            ) : route.screen === "account" &&
              route.page === "deposit" &&
              isAddress(route.account) ? (
              <Deposit
                key={route.account}
                account={route.account}
                go={go}
                initial={route.amount}
                fromFree={route.fromFree === true}
              />
            ) : route.screen === "account" && OwnerPage !== null && isAddress(route.account) ? (
              <OwnerPage key={route.account} account={route.account} go={go} />
            ) : route.screen === "account" && named(route.account) ? (
              <AccountOverview key={route.account} account={route.account} go={go} />
            ) : route.screen === "connect" ? (
              <Connect go={go} />
            ) : route.screen === "new" ? (
              <Create go={go} />
            ) : route.screen === "crash-test" ? (
              <CrashTestScreen go={go} />
            ) : route.screen === "help" ? (
              <Help />
            ) : route.screen === "wallet-check" ? (
              <CheckStart go={go} />
            ) : route.screen === "check" ? (
              <NotFound go={go} name={route.wallet} />
            ) : route.screen === "account" ? (
              <NotFound go={go} name={route.account} />
            ) : route.screen === "missing" ? (
              <NotFound go={go} />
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
