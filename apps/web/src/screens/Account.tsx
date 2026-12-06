/**
 * An account's overview (docs/ux/information-architecture.md, «Обзор счёта»): headroom, net
 * value and yield, the autopilot, where the money is and the venues' health, from the
 * account as the chain has it. View only: an account's data is public, and acting on it
 * needs its owner's wallet.
 */
import type { Settings } from "@ballast/math";
import type { ActionRecord, State } from "@ballast/sdk/risk";
import {
  AutopilotActing,
  actingLine,
  Button,
  Card,
  FigureCards,
  HeadroomCard,
  type I18n,
  MoneyCard,
  StatusLine,
  suggestionLine,
  told,
  useI18n,
  VenuesCard,
  whyLine,
} from "@ballast/ui";
import type { Address as SolanaAddress } from "@solana/kit";
import type { ReactNode } from "react";
import {
  type AccountShown,
  type AccountState,
  EXAMPLE_CAPITAL,
  forgetAccounts,
  HEDGE_WARN_BPS,
  hedgeWarns,
  useAccount,
} from "../account.js";
import { useHistory } from "../history.js";
import { EXAMPLE } from "../rpc.js";
import { RouteLink } from "../shell.js";
import { useWallet } from "../wallet.js";
import { type Go, ReadError, ReadingCards, Title } from "./parts.js";

type Named = SolanaAddress | typeof EXAMPLE;

export function AccountOverview({ account, go }: { readonly account: Named; readonly go: Go }) {
  const i18n = useI18n();
  const state = useAccount(account);
  const { connected } = useWallet();
  // Only the owner acts, and an empty account's first step is in its own card.
  const owns =
    account !== EXAMPLE &&
    state.status === "done" &&
    state.account.owner === connected?.address &&
    state.account.state !== null;
  return (
    <>
      <div className="screen-head">
        <Title>{i18n.t("nav.overview")}</Title>
        {owns ? (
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
        ) : account === EXAMPLE ? (
          // The example's way forward: an account of one's own (`/new` asks for a wallet first).
          <div className="actions">
            <Button variant="primary" onClick={() => go({ screen: "new" })}>
              {i18n.t("account.demo.create.button")}
            </Button>
          </div>
        ) : null}
      </div>
      {account === EXAMPLE ? (
        <div className="demo-lead">
          <p>
            {i18n.t("account.demo.note", {
              strategy: i18n.t("strategy.hedgedJlp.name"),
              capital: i18n.usd(EXAMPLE_CAPITAL),
            })}
          </p>
          {state.status === "done" &&
          state.account.atOne !== undefined &&
          state.account.state !== null ? (
            <StatusLine tone="info">
              {i18n.t("account.demo.atOne.note", {
                atOne: i18n.bps(Math.round(state.account.atOne / 100) * 100, {
                  fractionDigits: 0,
                }),
                atTwo: i18n.bps(Math.round(state.account.state.yield.rate / 100) * 100, {
                  fractionDigits: 0,
                }),
              })}
            </StatusLine>
          ) : null}
        </div>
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
  const { connected } = useWallet();
  switch (state.status) {
    case "loading":
      return <ReadingCards>{i18n.t("account.loading")}</ReadingCards>;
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
          addFunds={
            account === EXAMPLE ? null : () => go({ screen: "account", account, page: "deposit" })
          }
          closeLink={
            <RouteLink
              className="button button-quiet"
              to={{ screen: "account", account, page: "close" }}
              go={go}
            >
              {i18n.t("account.netValue.close.link")}
            </RouteLink>
          }
          since={null}
          rebalanceLink={
            account === EXAMPLE ? null : (
              <RouteLink
                className="button button-regular"
                to={{ screen: "account", account, page: "hedge" }}
                go={go}
              >
                {i18n.t("strategy.rebalance.button")}
              </RouteLink>
            )
          }
          evenOutLink={
            account === EXAMPLE || state.account.hedge.toEven === 0n ? null : (
              <RouteLink
                className="button button-regular"
                to={{
                  screen: "account",
                  account,
                  page: "deposit",
                  amount: String(state.account.hedge.toEven),
                }}
                go={go}
              >
                {i18n.t("strategy.rebalance.over.link", {
                  jlp: i18n.token(state.account.hedge.toEven * 1_000_000n, 6, {
                    symbol: "JLP",
                    maxFractionDigits: 0,
                  }),
                })}
              </RouteLink>
            )
          }
          lastAction={<LastAction account={account} />}
          finish={
            account !== EXAMPLE && state.account.owner === connected?.address
              ? () => go({ screen: "new" })
              : null
          }
          autopilotLinks={
            <>
              <RouteLink
                className="button button-quiet"
                to={{ screen: "account", account, page: "autopilot" }}
                go={go}
              >
                {i18n.t("autopilot.card.settings.button")}
              </RouteLink>
              <RouteLink
                className="button button-quiet"
                to={{ screen: "account", account, page: "history", show: "autopilot" }}
                go={go}
              >
                {i18n.t("autopilot.card.history.button")}
              </RouteLink>
            </>
          }
        />
      );
  }
}

/**
 * The autopilot's last action, read from the account's history: one line on the overview,
 * so that one sees it is alive without leaving. Nothing while the history is read or can't be.
 */
function LastAction({ account }: { readonly account: Named }) {
  const i18n = useI18n();
  const [history] = useHistory(account);
  if (history.status !== "done") {
    return null;
  }
  const last = history.transactions.find(
    (transaction) =>
      transaction.events[0] !== undefined &&
      told(transaction.events[0], i18n, history.lots).by === "autopilot",
  );
  const first = last?.events[0];
  if (last === undefined || first === undefined) {
    // Only the latest page is read: past it, an older action may still be there.
    return history.more ? null : <p className="secondary">{i18n.t("autopilot.card.last.none")}</p>;
  }
  const time = last.time === null ? null : new Date(Number(last.time) * 1_000);
  return (
    <p className="pair">
      <span className="pair-label">{i18n.t("autopilot.card.last.label")}</span>
      <span>
        {time === null
          ? told(first, i18n, history.lots).title
          : i18n.t("autopilot.card.last.value", {
              day: i18n.day(time, new Date()),
              time: i18n.time(time),
              action: told(first, i18n, history.lots).title,
            })}
      </span>
    </p>
  );
}

/**
 * What the rule makes of the account as it is read now, at the top of the overview whenever
 * there is something to say: the action the autopilot takes, or the one it suggests in the
 * warn-only mode, with the reason and what it changes, and whether the owner has anything to
 * do. Nothing when all is calm.
 */
function Attention({ state, settings }: { readonly state: State; readonly settings: Settings }) {
  const i18n = useI18n();
  const records = state.protect.acting;
  if (state.decision.kind === "noRemedy" && settings.mode !== "off") {
    return (
      <section className="attention tone-critical" aria-labelledby="attention-title">
        <h2 id="attention-title" className="attention-title">
          <StatusLine tone="critical">{i18n.t("autopilot.action.noRemedy.title")}</StatusLine>
        </h2>
        <p>{i18n.t("attention.noRemedy.body")}</p>
      </section>
    );
  }
  if (settings.mode === "off") {
    return state.health === "ok" ? null : (
      <section className="attention tone-warning" aria-labelledby="attention-title">
        <h2 id="attention-title" className="attention-title">
          <StatusLine tone="warning">{i18n.t("attention.off.title")}</StatusLine>
        </h2>
        <p>{i18n.t("attention.off.body")}</p>
      </section>
    );
  }
  if (records.length === 0) {
    return null;
  }
  // What the protect mode would do is what the warn-only mode suggests.
  const protecting = settings.mode === "protect";
  return (
    // Acting is handled: the calm tone of its badge. A suggestion waits for the owner: a warning.
    <section
      className={`attention ${protecting ? "tone-info" : "tone-warning"}`}
      aria-labelledby="attention-title"
    >
      <h2 id="attention-title" className="attention-title">
        {protecting ? (
          <AutopilotActing label={i18n.t("attention.acting.title")} />
        ) : (
          <StatusLine tone="warning">{i18n.t("autopilot.warn.title")}</StatusLine>
        )}
      </h2>
      <ul className="attention-list">
        {records.map((record) => (
          <li key={record.action.kind}>
            <p className="attention-action">
              {(protecting ? actingLine : suggestionLine)(record.action, i18n)}
            </p>
            <p className="secondary">{whyLine(record, settings, i18n)}</p>
            <p className="secondary">{outcomeLine(record.result, protecting, i18n)}</p>
          </li>
        ))}
      </ul>
      <p className="attention-next">
        {i18n.t(protecting ? "attention.acting.body" : "attention.suggest.body")}
      </p>
    </section>
  );
}

/** Where the action leaves the account, as a sentence: what it brings the level or debt to. */
function outcomeLine(result: ActionRecord["result"], acting: boolean, i18n: I18n): string {
  const metric = i18n.t(
    result.metric === "marginLevel"
      ? "preview.row.marginLevel"
      : result.metric === "debtLoad"
        ? "preview.row.debtLoad"
        : "preview.row.debt",
  );
  const after = result.metric === "debt" ? i18n.usd(result.after) : i18n.bps(result.after);
  return i18n.t(acting ? "attention.result.acting.body" : "attention.result.suggest.body", {
    metric,
    after,
  });
}

function Overview({
  shown,
  openStrategy,
  addFunds,
  closeLink,
  since,
  rebalanceLink,
  evenOutLink,
  autopilotLinks,
  lastAction,
  finish,
}: {
  readonly shown: AccountShown;
  /** Where an empty account opens a strategy; `null` for the example. */
  readonly openStrategy: (() => void) | null;
  /** Where an empty account is added to; `null` for the example. */
  readonly addFunds: (() => void) | null;
  /** Where the net value's note on closing leads: the steps. */
  readonly closeLink: ReactNode;
  /** What the net value can't say yet: how it changed since the account opened. */
  readonly since: ReactNode;
  /** Where a hedge that drifted from JLP's crypto is brought back; `null` for the example. */
  readonly rebalanceLink: ReactNode;
  /** Where the owner of an account left half-created finishes it; `null` for anyone else. */
  readonly finish: (() => void) | null;
  /** Where an oversized short is evened out: the JLP to add, in the deposit form; `null` if none. */
  readonly evenOutLink: ReactNode;
  /** Where the autopilot card leads: its settings and what it has done. */
  readonly autopilotLinks: ReactNode;
  /** The autopilot's last action, from the history: that it is alive and what it did. */
  readonly lastAction: ReactNode;
}) {
  const i18n = useI18n();
  const { state, settings } = shown;
  const waits = shown.pendingAt === null ? 0 : shown.pendingAt - Date.now();
  const view =
    state === null ? null : settings.mode === "protect" ? state.protect : state.notActing;
  // JLP added first, then one rebalance: the other way round, more JLP calls for a second.
  const hedgeLinks =
    shown.hedge.rebalance && rebalanceLink !== null ? (
      <>
        {evenOutLink}
        {rebalanceLink}
      </>
    ) : (
      evenOutLink
    );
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
      {shown.unfinished && finish !== null ? (
        // Kamino without Phoenix: nothing can be hedged or moved until Phoenix is opened.
        <Card title={i18n.t("account.unfinished.title")} className="card-empty">
          <p>{i18n.t("account.unfinished.body")}</p>
          <div className="actions">
            <Button variant="primary" onClick={finish}>
              {i18n.t("create.resume.button")}
            </Button>
          </div>
        </Card>
      ) : state === null || view === null ? (
        <Card title={i18n.t("account.empty.title")} className="card-empty">
          <p>{i18n.t("account.empty.body")}</p>
          {openStrategy === null || addFunds === null ? null : (
            <div className="actions">
              <Button variant="primary" onClick={openStrategy}>
                {i18n.t("account.openStrategy.button")}
              </Button>
              <Button onClick={addFunds}>{i18n.t("account.deposit.button")}</Button>
            </div>
          )}
        </Card>
      ) : (
        <>
          <Attention state={state} settings={settings} />
          {hedgeWarns(state, shown.hedge) ? (
            <HedgeAttention
              state={state}
              links={hedgeLinks}
              order={evenOutLink !== null && shown.hedge.rebalance && rebalanceLink !== null}
            />
          ) : null}
          {/*
            On a wide screen two columns: the risk and the money (headroom, the venues, where the
            money is) and the figures, the hedge and the autopilot.
          */}
          <div className="overview-grid overview-split">
            <div className="overview-main">
              <HeadroomCard
                risk={view.risk}
                mode={settings.mode}
                stale={false}
                acting={view.acting.length > 0}
              />
            </div>
            <div className="overview-side">
              {/*
                At today's rates the yield is the account's figure; when they couldn't be read,
                an owner's yield folds into an example. The example's own yield is its figure.
              */}
              <FigureCards
                state={state}
                closeLink={closeLink}
                since={since}
                {...(shown.rates !== null
                  ? {
                      today: i18n.t("account.yield.live.note", {
                        jlp: i18n.rate(Number(shown.rates.jlp)),
                        borrow: i18n.rate(Number(shown.rates.borrow)),
                        funding: i18n.rate(Number(shown.rates.funding)),
                      }),
                    }
                  : openStrategy === null
                    ? // The example's rates beside what real prices gave: the home page's 6.6%.
                      {
                        past: {
                          label: i18n.t("account.yield.past.atOne.label"),
                          value: i18n.t("strategy.glance.past.value"),
                        },
                      }
                    : {
                        yieldAs: "example" as const,
                        past: {
                          label: i18n.t("strategy.glance.past.label"),
                          value: i18n.t("strategy.glance.past.value"),
                        },
                      })}
              />
              <Card title={i18n.t("autopilot.title")} className="card-autopilot">
                <p className="pair">
                  <span className="pair-label">{i18n.t("autopilot.mode.label")}</span>
                  <span className="pair-value">{i18n.t(`autopilot.mode.${settings.mode}`)}</span>
                </p>
                {settings.mode === "protect" && state.protect.acting[0] !== undefined ? (
                  // Where one looks for what the autopilot does: what it does now.
                  <p className="pair">
                    <span className="pair-label">{i18n.t("autopilot.actingNow.label")}</span>
                    <span>{actingLine(state.protect.acting[0].action, i18n)}</span>
                  </p>
                ) : settings.mode !== "off" &&
                  state.protect.acting.length === 0 &&
                  state.decision.kind !== "noRemedy" ? (
                  <p className="secondary">{i18n.t("autopilot.idle.body")}</p>
                ) : null}
                {lastAction}
                <div className="card-links">{autopilotLinks}</div>
              </Card>
              <HedgeCard
                state={state}
                hedge={shown.hedge}
                rebalanceLink={rebalanceLink}
                evenOutLink={evenOutLink}
              />
            </div>
            {/*
              The details under both: on a phone after the figures, the hedge and the autopilot,
              as the overview reads top to bottom.
            */}
            <div className="overview-more">
              <VenuesCard state={state} settings={settings} openWhenWide />
              <MoneyCard state={state} openWhenWide />
            </div>
          </div>
        </>
      )}
    </div>
  );
}

/**
 * A hedge that drifted from JLP's mix, at the top of the overview: the one thing on it that
 * waits for the owner, with what to do about it (principle 12). The hedge's card has the detail.
 */
function HedgeAttention({
  state,
  links,
  order,
}: {
  readonly state: State;
  readonly links: ReactNode;
  /** Whether both ways are offered, so the order they go in is said. */
  readonly order: boolean;
}) {
  const i18n = useI18n();
  return (
    <section className="attention tone-warning" aria-labelledby="hedge-attention-title">
      <h2 id="hedge-attention-title" className="attention-title">
        <StatusLine tone="warning">
          {i18n.t("attention.hedge.title", {
            share: i18n.bps(state.account.hedge ?? 0, { fractionDigits: 0 }),
          })}
        </StatusLine>
      </h2>
      <p>
        {i18n.t("attention.hedge.body")}
        {order ? ` ${i18n.t("attention.hedge.order.body")}` : null}
      </p>
      {links === null ? null : <p className="card-links">{links}</p>}
    </section>
  );
}

/**
 * The hedge beside JLP's crypto: the share its shorts cover, each asset apart (one share
 * hides which is off), and what drifted. JLP's mix changes, so the shorts lag it; the
 * hedge's screen grows them back.
 */
function HedgeCard({
  state,
  hedge,
  rebalanceLink,
  evenOutLink,
}: {
  readonly state: State;
  readonly hedge: AccountShown["hedge"];
  readonly rebalanceLink: ReactNode;
  readonly evenOutLink: ReactNode;
}) {
  const i18n = useI18n();
  const share = state.account.hedge;
  if (share === null || share === undefined) {
    return null;
  }
  const usd = (amount: bigint) => i18n.usd(amount, { precision: "whole" });
  const ratio = (short: bigint, held: bigint) =>
    held === 0n ? "" : i18n.bps(Number((short * 10_000n) / held), { fractionDigits: 0 });
  return (
    <Card title={i18n.t("money.hedge.title")} className="card-hedge">
      <p className="pair">
        <span className="pair-label">{i18n.t("money.hedge.label")}</span>
        <span className="pair-value">{i18n.bps(share, { fractionDigits: 0 })}</span>
      </p>
      <p className="secondary">{i18n.t("money.hedge.hint")}</p>
      {/* Each asset apart: an oversized short can make up the share of an unhedged one. */}
      <dl className="rows hedge-assets">
        {hedge.assets.map(({ asset, held, short, market }) => (
          <div className="row" key={asset}>
            <dt>{asset.toUpperCase()}</dt>
            <dd>
              {!market
                ? i18n.t("money.hedge.asset.noMarket", { held: usd(held) })
                : short === 0n
                  ? i18n.t("money.hedge.asset.none", { held: usd(held) })
                  : i18n.t("money.hedge.asset.short", {
                      short: usd(short),
                      held: usd(held),
                      share: ratio(short, held),
                    })}
            </dd>
          </div>
        ))}
      </dl>
      {hedge.rebalance ? (
        <StatusLine tone={share < HEDGE_WARN_BPS ? "warning" : "info"}>
          {i18n.t("money.hedge.off.note")}
        </StatusLine>
      ) : null}
      {hedge.assets
        .filter(({ asset }) => hedge.over.includes(asset))
        .map(({ asset, held, short }) => (
          <StatusLine key={asset} tone="warning">
            {i18n.t("money.hedge.over.note", {
              asset: asset.toUpperCase(),
              extra: usd(short - held),
            })}
          </StatusLine>
        ))}
      {(hedge.rebalance && rebalanceLink !== null) || evenOutLink !== null ? (
        <p className="card-links">
          {evenOutLink}
          {hedge.rebalance ? rebalanceLink : null}
        </p>
      ) : null}
    </Card>
  );
}
