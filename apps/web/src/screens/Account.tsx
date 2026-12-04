/**
 * An account's overview (docs/ux/information-architecture.md, «Обзор счёта»): headroom, net
 * value and yield, the autopilot, where the money is and the venues' health, from the
 * account as the chain has it. View only: an account's data is public, and acting on it
 * needs its owner's wallet.
 */
import {
  Address,
  AutopilotActing,
  Button,
  Card,
  FigureCards,
  HeadroomCard,
  MoneyCard,
  StatusLine,
  useI18n,
  VenuesCard,
} from "@ballast/ui";
import type { Address as SolanaAddress } from "@solana/kit";
import { useState } from "react";
import { type AccountShown, EXAMPLE_CAPITAL, useAccount } from "../account.js";
import { EXAMPLE } from "../rpc.js";
import { type Go, ReadError, Reading, Title } from "./parts.js";

type Named = SolanaAddress | typeof EXAMPLE;

export function AccountOverview({ account, go }: { readonly account: Named; readonly go: Go }) {
  const i18n = useI18n();
  const [attempt, setAttempt] = useState(0);
  return (
    <>
      <Title>{i18n.t("nav.overview")}</Title>
      {account === EXAMPLE ? (
        <p>
          {i18n.t("account.demo.note", {
            strategy: i18n.t("strategy.hedgedJlp.name"),
            capital: i18n.usd(EXAMPLE_CAPITAL),
          })}
        </p>
      ) : (
        <Address address={account} label={i18n.t("header.address.label")} />
      )}
      <Read key={attempt} account={account} go={go} retry={() => setAttempt((n) => n + 1)} />
    </>
  );
}

function Read({
  account,
  go,
  retry,
}: {
  readonly account: Named;
  readonly go: Go;
  readonly retry: () => void;
}) {
  const i18n = useI18n();
  const state = useAccount(account);
  switch (state.status) {
    case "loading":
      return <Reading>{i18n.t("account.loading")}</Reading>;
    case "error":
      return <ReadError retry={retry} />;
    case "none":
      return (
        <Card title={i18n.t("account.notFound.title")}>
          <p>{i18n.t("account.notFound.body")}</p>
          <div className="actions">
            <Button onClick={() => go({ screen: "check", wallet: account })}>
              {i18n.t("check.submit.button")}
            </Button>
          </div>
        </Card>
      );
    case "done":
      return (
        <>
          <Overview shown={state.account} viewOnly={account !== EXAMPLE} />
          <div className="actions">
            {account === EXAMPLE ? null : (
              <>
                <Button onClick={() => go({ screen: "account", account, page: "deposit" })}>
                  {i18n.t("funds.deposit.button")}
                </Button>
                <Button onClick={() => go({ screen: "account", account, page: "withdraw" })}>
                  {i18n.t("funds.withdraw.button")}
                </Button>
                <Button onClick={() => go({ screen: "account", account, page: "loan" })}>
                  {i18n.t("loan.button")}
                </Button>
                <Button onClick={() => go({ screen: "account", account, page: "autopilot" })}>
                  {i18n.t("autopilot.manage.button")}
                </Button>
              </>
            )}
            <Button onClick={() => go({ screen: "account", account, page: "history" })}>
              {i18n.t("history.title")}
            </Button>
          </div>
        </>
      );
  }
}

function Overview({
  shown,
  viewOnly,
}: {
  readonly shown: AccountShown;
  readonly viewOnly: boolean;
}) {
  const i18n = useI18n();
  const { state, settings } = shown;
  const waits = shown.pendingAt === null ? 0 : shown.pendingAt - Date.now();
  const view =
    state === null ? null : settings.mode === "protect" ? state.protect : state.notActing;
  return (
    <div className="screen overview">
      {viewOnly ? <StatusLine tone="info">{i18n.t("banner.readOnly.title")}</StatusLine> : null}
      {waits > 0 ? (
        <StatusLine tone="info">
          {i18n.t("banner.pending.title", { remaining: i18n.duration(waits) })}
        </StatusLine>
      ) : null}
      {shown.unsupported.length > 0 ? (
        <p className="note">{i18n.t("check.phoenix.unsupported")}</p>
      ) : null}
      {state === null || view === null ? (
        <Card title={i18n.t("account.empty.title")} className="card-empty">
          <p>{i18n.t("account.empty.body")}</p>
        </Card>
      ) : (
        <div className="overview-grid">
          <HeadroomCard
            risk={view.risk}
            mode={settings.mode}
            stale={false}
            acting={view.acting.length > 0}
          />
          <FigureCards state={state} />
          <Card title={i18n.t("autopilot.title")} className="card-autopilot">
            <p className="pair">
              <span className="pair-label">{i18n.t("autopilot.mode.label")}</span>
              <span className="pair-value">{i18n.t(`autopilot.mode.${settings.mode}`)}</span>
            </p>
            {view.acting.length > 0 ? <AutopilotActing /> : null}
          </Card>
          <MoneyCard state={state} />
          <VenuesCard state={state} settings={settings} />
        </div>
      )}
    </div>
  );
}
