/**
 * The autopilot (docs/ux/information-architecture.md, "Автопилот"): what protects me and
 * how to set it. A pending change with its countdown first, then the mode with each mode
 * explained, the advanced settings on request, and the history by day.
 *
 * Changing the mode is signed (docs/ux/flows.md, 6): choosing a mode only chooses, and
 * "Continue" opens "before → after". A change that weakens protection waits for the
 * timelock and can be cancelled (flow 7); one that tightens it takes effect at once and
 * replaces a pending one.
 */
import { useMemo, useState } from "react";
import { lastCheck, timeOf, useCurrent } from "../app/account.js";
import { useI18n, useNow, usePrototype } from "../app/context.js";
import { MINUTE, type PendingChange } from "../app/session.js";
import { type Transaction, useTransaction } from "../app/wallet.js";
import { Button } from "../components/Button.js";
import { Card, CollapsibleCard } from "../components/Card.js";
import { Choice } from "../components/Choice.js";
import { Dialog, SignActions } from "../components/Dialog.js";
import { Preview } from "../components/Preview.js";
import { StatusLine } from "../components/Status.js";
import { ExplorerLink, TxStatus } from "../components/Transaction.js";
import type { Mode } from "../model/data.js";
import { screenTitle } from "../shell/nav.js";
import { type HistoryItem, historyDays, midSentence, modeChangeLine } from "../view/autopilot.js";
import { modeChange } from "../view/preview.js";
import { EmptyAccount } from "./EmptyAccount.js";
import { ScreenTitle } from "./ScreenTitle.js";

const MODES = ["protect", "warnOnly", "off"] as const satisfies readonly Mode[];

/** Where the addresses `#/autopilot/pending` and `#/autopilot/history` lead. */
const PENDING_ID = "section-pending";
const HISTORY_ID = "section-history";

/** Once a change is signed, its button is gone: focus goes to the mode chosen. */
function focusChosenMode() {
  window.setTimeout(
    () => document.querySelector<HTMLInputElement>(".mode-choice input:checked")?.focus(),
    0,
  );
}

export function Autopilot() {
  const { session } = usePrototype();
  const i18n = useI18n();
  const { state } = useCurrent();
  return (
    <div className="screen autopilot">
      <ScreenTitle>{screenTitle("autopilot", i18n)}</ScreenTitle>
      {state === null ? (
        <EmptyAccount />
      ) : (
        <div className="autopilot-grid">
          <div className="autopilot-side">
            {session.pending === null ? null : <PendingCard pending={session.pending} />}
            <ModeCard />
            <SettingsCard />
          </div>
          <History />
        </div>
      )}
    </div>
  );
}

/**
 * The modes, each explained, and "Continue" once another is chosen. The choice shows the
 * mode that will be in force, the pending one if any, and follows the session when a
 * change takes effect or is cancelled.
 */
function ModeCard() {
  const { data, scenario, session, dispatch, route } = usePrototype();
  const i18n = useI18n();
  const now = useNow();
  const tx = useTransaction(route.walletRejects);
  const settled = session.pending?.to ?? session.mode;
  const [draft, setDraft] = useState<Mode>(settled);
  const [seen, setSeen] = useState(settled);
  if (seen !== settled) {
    setSeen(settled);
    setDraft(settled);
  }
  const [open, setOpen] = useState(false);
  const increase = data.riskIncrease[session.mode][draft];
  const changing = draft !== settled && draft !== session.mode;
  const last = scenario.history[0];

  const sign = () => {
    const to = draft;
    const delay = increase ? data.timelock : null;
    tx.send(
      () => {
        dispatch({ type: "modeChanged", to, delay, at: Date.now() });
        if (delay === null) {
          focusChosenMode();
        } else {
          window.setTimeout(() => document.getElementById(PENDING_ID)?.focus(), 0);
        }
      },
      () => setOpen(false),
    );
  };

  return (
    <Card title={i18n.t("autopilot.mode.label")} className="card-mode">
      <Notice />
      <Choice<Mode>
        legend={i18n.t("autopilot.mode.label")}
        legendHidden
        layout="stack"
        className="mode-choice"
        options={MODES.map((mode) => ({
          value: mode,
          label: i18n.t(`autopilot.mode.${mode}`),
          description: i18n.t(`autopilot.mode.${mode}.description`),
        }))}
        value={draft}
        onChange={setDraft}
      />
      {changing ? (
        <div className="actions">
          <Button
            variant="primary"
            // Out-of-date data: nothing that weakens protection (docs/ux/design-system.md).
            unavailable={route.stale && increase ? i18n.t("banner.stale.title") : null}
            onClick={() => {
              tx.reset();
              setOpen(true);
            }}
          >
            {i18n.t("common.continue.button")}
          </Button>
        </div>
      ) : null}
      {/* While the dialog is open, it shows the signature's status itself. */}
      <TxStatus phase={open ? "idle" : tx.phase} />
      {open ? (
        <ModeDialog
          from={session.mode}
          to={draft}
          increase={increase}
          tx={tx}
          onSign={sign}
          onDismiss={() => {
            setOpen(false);
            tx.reset();
          }}
        />
      ) : null}
      <p className="secondary">
        {i18n.t("autopilot.lastCheck", { ago: i18n.ago(lastCheck(session, now), now) })}
      </p>
      <p className="secondary">
        {last === undefined
          ? i18n.t("autopilot.noActions")
          : i18n.t("autopilot.lastAction", {
              ago: i18n.ago(timeOf(session, last.minutesAgo), now),
            })}
      </p>
    </Card>
  );
}

/**
 * What became of the last change. Its region is on the page from the start, so the news
 * is read even when the bot applies the change while the participant reads on.
 */
function Notice() {
  const { session } = usePrototype();
  const i18n = useI18n();
  const { notice } = session;
  return (
    <div className="notice" role="status">
      {notice === null ? null : notice.kind === "applied" ? (
        <StatusLine tone="good">
          {i18n.t("autopilot.pending.applied.body", {
            change: midSentence(modeChangeLine(notice.from, notice.to, i18n), i18n),
          })}
        </StatusLine>
      ) : (
        <StatusLine tone="info">{i18n.t("autopilot.pending.cancelled.body")}</StatusLine>
      )}
    </div>
  );
}

function ModeDialog({
  from,
  to,
  increase,
  tx,
  onSign,
  onDismiss,
}: {
  readonly from: Mode;
  readonly to: Mode;
  readonly increase: boolean;
  readonly tx: Transaction;
  readonly onSign: () => void;
  readonly onDismiss: () => void;
}) {
  const { data } = usePrototype();
  const i18n = useI18n();
  const { state } = useCurrent();
  const change = modeChange(state, from, to, increase, i18n);
  const signing = tx.phase === "awaitingSignature";
  return (
    <Dialog
      title={modeChangeLine(from, to, i18n)}
      dismissible={!signing}
      onDismiss={onDismiss}
      actions={<SignActions signing={signing} onSign={onSign} onDismiss={onDismiss} />}
    >
      {increase ? (
        <>
          <p>
            {i18n.t("autopilot.settings.delayed.body", {
              delay: i18n.period(data.timelock * MINUTE),
            })}
          </p>
          <p className="secondary">{i18n.t("autopilot.settings.whyDelay.body")}</p>
        </>
      ) : (
        <p>{i18n.t("autopilot.settings.immediate.body")}</p>
      )}
      <p>{i18n.t(`autopilot.mode.${to}.description`)}</p>
      <Preview change={change} fees={i18n.usd(data.networkFee)} />
      <TxStatus phase={signing || tx.phase === "rejected" ? tx.phase : "idle"} />
    </Dialog>
  );
}

/**
 * A change waiting for the timelock (docs/ux/flows.md, 7): what, when, the countdown, and
 * "Cancel change". Cancelling only keeps the settings in force, so the card is its own
 * preview and the wallet asks for the signature at once (docs/ux/design-system.md).
 */
function PendingCard({ pending }: { readonly pending: PendingChange }) {
  const { dispatch, route } = usePrototype();
  const i18n = useI18n();
  const now = useNow();
  const tx = useTransaction(route.walletRejects);
  const busy = tx.phase === "awaitingSignature" || tx.phase === "sent";
  return (
    <section className="card card-pending" aria-labelledby={PENDING_ID}>
      <h2 className="card-title" id={PENDING_ID} tabIndex={-1}>
        {i18n.t("autopilot.pending.title")}
      </h2>
      <p>
        {i18n.t("autopilot.pending.body", {
          change: modeChangeLine(pending.from, pending.to, i18n),
          remaining: i18n.duration(Math.max(0, pending.due - now)),
          time: i18n.time(new Date(pending.due)),
        })}
      </p>
      <div className="actions">
        <Button
          busy={busy}
          onClick={() =>
            tx.send(() => {
              dispatch({ type: "pendingCancelled" });
              focusChosenMode();
            })
          }
        >
          {i18n.t("autopilot.pending.cancel.button")}
        </Button>
      </div>
      <TxStatus phase={tx.phase} />
    </section>
  );
}

/** The advanced settings, read only in the prototype: each value and why it is what it is. */
function SettingsCard() {
  const { scenario, data } = usePrototype();
  const i18n = useI18n();
  const { trading, lending, maxSlippage, deleverageOrder, returnThreshold } = scenario.settings;
  const level = (label: string, value: number) => `${label} ${i18n.bps(value)}`;
  const items = [
    {
      id: "marginBand",
      label: i18n.t("autopilot.settings.marginBand.label"),
      value: [
        level(i18n.t("autopilot.settings.min.label"), trading.min),
        level(i18n.t("autopilot.settings.target.label"), trading.target),
        level(i18n.t("autopilot.settings.max.label"), trading.max),
      ].join(" · "),
      hint: i18n.t("autopilot.settings.marginBand.hint"),
    },
    {
      id: "debtBand",
      label: i18n.t("autopilot.settings.debtBand.label"),
      value: [
        level(i18n.t("autopilot.settings.target.label"), lending.target),
        level(i18n.t("autopilot.settings.trigger.label"), lending.trigger),
      ].join(" · "),
      hint: i18n.t("autopilot.settings.debtBand.hint"),
    },
    {
      id: "borrowCap",
      label: i18n.t("autopilot.settings.borrowCap.label"),
      value: i18n.bps(lending.borrowCapLtv),
      hint: i18n.t("autopilot.settings.borrowCap.hint"),
    },
    {
      id: "returnThreshold",
      label: i18n.t("autopilot.settings.returnThreshold.label"),
      value: i18n.usd(returnThreshold),
      hint: i18n.t("autopilot.settings.returnThreshold.hint"),
    },
    {
      id: "slippage",
      label: i18n.t("autopilot.settings.slippage.label"),
      value: i18n.bps(maxSlippage),
      hint: i18n.t("autopilot.settings.slippage.hint", { max: i18n.bps(data.slippageCeiling) }),
    },
    {
      id: "order",
      label: i18n.t("autopilot.settings.order.label"),
      value: i18n.t(
        deleverageOrder === "tradingFirst"
          ? "autopilot.settings.order.hedgeFirst"
          : "autopilot.settings.order.collateralFirst",
      ),
      hint: i18n.t("autopilot.settings.order.hint"),
    },
  ];
  return (
    <CollapsibleCard title={i18n.t("autopilot.settings.advanced.title")} className="card-settings">
      <dl className="settings">
        {items.map((item) => (
          <div key={item.id} className="setting">
            <dt>{item.label}</dt>
            <dd className="setting-value">{item.value}</dd>
            <dd className="setting-hint">{item.hint}</dd>
          </div>
        ))}
      </dl>
      <p className="note">{i18n.t("autopilot.settings.defaults.note")}</p>
    </CollapsibleCard>
  );
}

/** The history by day, newest first (docs/ux/risk-visualization.md, "Таймлайн автопилота"). */
function History() {
  const { scenario, session } = usePrototype();
  const i18n = useI18n();
  // Today's checks grow by one a minute.
  const now = useNow(MINUTE);
  const days = useMemo(
    () => historyDays(scenario.history, scenario.settings, scenario.age, session.start, now, i18n),
    [scenario, session.start, now, i18n],
  );
  return (
    <section className="history" aria-labelledby={HISTORY_ID}>
      <h2 className="section-title" id={HISTORY_ID} tabIndex={-1}>
        {i18n.t("autopilot.history.title")}
      </h2>
      {scenario.history.length === 0 ? <p>{i18n.t("autopilot.history.empty")}</p> : null}
      {/* `role="list"` keeps the lists lists for VoiceOver once their markers are hidden. */}
      {/* biome-ignore lint/a11y/noRedundantRoles: see above */}
      <ol className="days" role="list">
        {days.map((day) => (
          <li key={day.key} className="day">
            <h3 className="day-heading">{day.heading}</h3>
            <p className="secondary">{day.tally}</p>
            {day.items.length === 0 ? null : (
              // biome-ignore lint/a11y/noRedundantRoles: see above
              <ol className="entries" role="list">
                {day.items.map((item) => (
                  <Entry key={item.id} item={item} />
                ))}
              </ol>
            )}
          </li>
        ))}
      </ol>
      {scenario.history.length === 0 ? null : (
        <p className="note">{i18n.t("autopilot.history.by.note")}</p>
      )}
    </section>
  );
}

function Entry({ item }: { readonly item: HistoryItem }) {
  const i18n = useI18n();
  return (
    <li className="entry">
      <p className="entry-time">{item.time}</p>
      <div className="entry-body">
        <p className="entry-title">{item.title}</p>
        <dl className="entry-details">
          <div>
            <dt>{i18n.t("autopilot.history.why.label")}</dt>
            <dd>{item.why}</dd>
          </div>
          <div>
            <dt>{i18n.t("autopilot.history.result.label")}</dt>
            <dd>{item.result}</dd>
          </div>
          <div>
            <dt>{i18n.t("autopilot.history.cost.label")}</dt>
            <dd>{item.costs.join(", ")}</dd>
          </div>
        </dl>
        <p className="secondary">{item.by}</p>
        <ExplorerLink />
      </div>
    </li>
  );
}
