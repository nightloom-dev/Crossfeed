/**
 * An account's overview (docs/ux/information-architecture.md, «Обзор счёта»): headroom, net
 * value and yield, the autopilot, where the money is and the venues' health, from the
 * account as the chain has it. View only: an account's data is public, and acting on it
 * needs its owner's wallet.
 */
import type { Settings } from "@ballast/math";
import type { State } from "@ballast/sdk/risk";
import {
  AutopilotActing,
  actingLine,
  Button,
  Card,
  FigureCards,
  HeadroomCard,
  MoneyCard,
  resultLine,
  StatusLine,
  suggestionLine,
  useI18n,
  VenuesCard,
  whyLine,
} from "@ballast/ui";
import type { Address as SolanaAddress } from "@solana/kit";
import {
  type AccountShown,
  type AccountState,
  EXAMPLE_CAPITAL,
  forgetAccounts,
  useAccount,
} from "../account.js";
import { EXAMPLE } from "../rpc.js";
import { type Go, ReadError, Reading, Title } from "./parts.js";

type Named = SolanaAddress | typeof EXAMPLE;

export function AccountOverview({ account, go }: { readonly account: Named; readonly go: Go }) {
  const i18n = useI18n();
  const state = useAccount(account);
  return (
    <>
      <div className="screen-head">
        <Title>{i18n.t("nav.overview")}</Title>
        {account !== EXAMPLE && state.status === "done" ? (
          <div className="actions">
            <Button
              variant="primary"
              onClick={() => go({ screen: "account", account, page: "deposit" })}
            >
              {i18n.t("funds.deposit.button")}
            </Button>
            <Button onClick={() => go({ screen: "account", account, page: "withdraw" })}>
              {i18n.t("funds.withdraw.button")}
            </Button>
          </div>
        ) : null}
      </div>
      {account === EXAMPLE ? (
        <p>
          {i18n.t("account.demo.note", {
            strategy: i18n.t("strategy.hedgedJlp.name"),
            capital: i18n.usd(EXAMPLE_CAPITAL),
          })}
        </p>
      ) : null}
      <Read state={state} account={account} go={go} />
    </>
  );
}

function Read({
  state,
  account,
  go,
}: {
  readonly state: AccountState;
  readonly account: Named;
  readonly go: Go;
}) {
  const i18n = useI18n();
  switch (state.status) {
    case "loading":
      return <Reading>{i18n.t("account.loading")}</Reading>;
    case "error":
      return <ReadError retry={forgetAccounts} />;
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
        <Overview
          shown={state.account}
          openStrategy={
            account === EXAMPLE ? null : () => go({ screen: "account", account, page: "strategy" })
          }
        />
      );
  }
}

/**
 * What the rule makes of the account as it is read now: the action the autopilot takes, or
 * the one it suggests in the warn-only mode, with the reason and what it changes. Off, it
 * says nothing: that mode warns of nothing.
 */
function AutopilotNow({ state, settings }: { readonly state: State; readonly settings: Settings }) {
  const i18n = useI18n();
  if (settings.mode === "off") {
    return null;
  }
  if (state.decision.kind === "noRemedy") {
    return <StatusLine tone="critical">{i18n.t("autopilot.action.noRemedy.title")}</StatusLine>;
  }
  // What the protect mode would do is what the warn-only mode suggests.
  const records = state.protect.acting;
  if (records.length === 0) {
    return <p className="secondary">{i18n.t("autopilot.idle.body")}</p>;
  }
  const protecting = settings.mode === "protect";
  return (
    <div className="acting-box">
      {protecting ? (
        <AutopilotActing />
      ) : (
        <p className="pair-label">{i18n.t("autopilot.warn.title")}</p>
      )}
      <ul>
        {records.map((record) => (
          <li key={record.action.kind}>
            {(protecting ? actingLine : suggestionLine)(record.action, i18n)}
            <p className="secondary">{whyLine(record, settings, i18n)}</p>
            <p className="secondary">{resultLine(record.result, i18n)}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Overview({
  shown,
  openStrategy,
}: {
  readonly shown: AccountShown;
  /** Where an empty account opens a strategy; `null` for the example. */
  readonly openStrategy: (() => void) | null;
}) {
  const i18n = useI18n();
  const { state, settings } = shown;
  const waits = shown.pendingAt === null ? 0 : shown.pendingAt - Date.now();
  const view =
    state === null ? null : settings.mode === "protect" ? state.protect : state.notActing;
  return (
    <div className="screen overview">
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
          {openStrategy === null ? null : (
            <div className="actions">
              <Button onClick={openStrategy}>{i18n.t("account.openStrategy.button")}</Button>
            </div>
          )}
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
            <AutopilotNow state={state} settings={settings} />
          </Card>
          <MoneyCard state={state} />
          <VenuesCard state={state} settings={settings} />
        </div>
      )}
    </div>
  );
}
