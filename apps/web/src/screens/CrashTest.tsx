/**
 * `/crash-test` (`docs/ux/information-architecture.md`, «Crash test»): two accounts opened
 * alike on one history of prices, played minute by minute. The model plays it here; a
 * recording from the fork will fill the same frames.
 */
import { loadBallastMath } from "@ballast/math";
import {
  type Account,
  type CrashEvent,
  type CrashFrame,
  type CrashScenario,
  type CrashTest,
  crashTest,
  hedgeRatio,
  levelsOf,
  netValue,
  portfolio,
  type Rule,
} from "@ballast/sdk/risk";
import { Button, Card, Choice, type I18n, useI18n } from "@ballast/ui";
import { useEffect, useId, useMemo, useState } from "react";
import { ReadError, Reading, Title } from "./parts.js";

/** How long playing a whole scenario takes, and how often the moment moves. */
const PLAY_FOR = 30_000;
const TICK = 100;

export function CrashTestScreen() {
  const i18n = useI18n();
  const [scenario, setScenario] = useState<CrashScenario>("feb2026");
  const [rule, setRule] = useState<Rule | "failed" | null>(null);
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a retry loads again.
  useEffect(() => {
    let live = true;
    loadBallastMath().then(
      (math) => live && setRule(math),
      () => live && setRule("failed"),
    );
    return () => {
      live = false;
    };
  }, [attempt]);
  const test = useMemo(
    () => (rule === null || rule === "failed" ? null : crashTest(scenario, rule)),
    [scenario, rule],
  );
  return (
    <>
      <Title>{i18n.t("crashTest.title")}</Title>
      <p>{i18n.t("crashTest.lead")}</p>
      <Choice
        legend={i18n.t("crashTest.scenario.label")}
        options={(["feb2026", "rally"] as const).map((value) => ({
          value,
          label: i18n.t(`crashTest.scenario.${value}`),
        }))}
        value={scenario}
        onChange={setScenario}
      />
      {rule === "failed" ? (
        <ReadError
          retry={() => {
            setRule(null);
            setAttempt((n) => n + 1);
          }}
        />
      ) : test === null ? (
        <Reading>{i18n.t("crashTest.loading")}</Reading>
      ) : (
        <Playback key={scenario} test={test} />
      )}
    </>
  );
}

function Playback({ test }: { readonly test: CrashTest }) {
  const i18n = useI18n();
  const last = test.frames.length - 1;
  const [minute, setMinute] = useState(0);
  const [playing, setPlaying] = useState(false);
  const sliderId = useId();

  useEffect(() => {
    if (!playing) {
      return undefined;
    }
    const stride = Math.max(1, Math.round(last / (PLAY_FOR / TICK)));
    const timer = window.setInterval(() => setMinute((at) => Math.min(last, at + stride)), TICK);
    return () => window.clearInterval(timer);
  }, [playing, last]);
  useEffect(() => {
    if (minute >= last) {
      setPlaying(false);
    }
  }, [minute, last]);

  const frame = test.frames[minute] ?? (test.frames[0] as CrashFrame);
  const events = test.events.filter((event) => event.minute <= minute);
  const moment = when(test, minute, i18n);
  const move = (asset: "sol" | "eth" | "btc") =>
    i18n.move(
      Number(((frame.prices[asset] - opening(test)[asset]) * 10_000n) / opening(test)[asset]),
    );
  return (
    <div className="check-found">
      <Card title={moment}>
        <Chart test={test} minute={minute} />
        <Legend />
        <div className="crash-controls">
          <Button
            variant="primary"
            onClick={() => {
              if (!playing && minute >= last) {
                setMinute(0);
              }
              setPlaying(!playing);
            }}
          >
            {i18n.t(playing ? "crashTest.pause.button" : "crashTest.play.button")}
          </Button>
          <label htmlFor={sliderId} className="visually-hidden">
            {i18n.t("crashTest.time.label")}
          </label>
          <input
            id={sliderId}
            className="crash-slider"
            type="range"
            min={0}
            max={last}
            value={minute}
            aria-valuetext={moment}
            onChange={(event) => {
              setPlaying(false);
              setMinute(Number(event.target.value));
            }}
          />
        </div>
        <p>
          {i18n.t("crashTest.prices", { sol: move("sol"), eth: move("eth"), btc: move("btc") })}
        </p>
        <table className="data-table">
          <caption className="visually-hidden">{i18n.t("crashTest.table.caption")}</caption>
          <thead>
            <tr>
              <td />
              <th scope="col">{i18n.t("crashTest.plain.title")}</th>
              <th scope="col">{i18n.t("crashTest.guarded.title")}</th>
            </tr>
          </thead>
          <tbody>
            {rows(test, frame, events, i18n).map(([label, plain, guarded]) => (
              <tr key={label}>
                <th scope="row">{label}</th>
                <td>{plain}</td>
                <td>{guarded}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {unhedged(test, frame.plain, frame) && !unhedged(test, frame.guarded, frame) ? (
          <p className="note">{i18n.t("crashTest.unhedged.note")}</p>
        ) : null}
      </Card>
      <Card title={i18n.t("crashTest.events.title")}>
        {events.length === 0 ? (
          <p>{i18n.t("crashTest.events.empty")}</p>
        ) : (
          <ol className="crash-events">
            {events.map((event, index) => (
              <li
                // biome-ignore lint/suspicious/noArrayIndexKey: the list only grows at its end.
                key={index}
                className={event.event.kind === "acted" ? undefined : "tone-critical"}
              >
                <span className="secondary">
                  {when(test, event.minute, i18n)}
                  {". "}
                  {i18n.t(`crashTest.${event.account}.title`)}
                  {". "}
                </span>
                {told(event, i18n)}
              </li>
            ))}
          </ol>
        )}
      </Card>
    </div>
  );
}

const opening = (test: CrashTest) => (test.frames[0] as CrashFrame).prices;

/** Whether `account` holds crypto in JLP and no short against it. */
function unhedged(test: CrashTest, account: Account, frame: CrashFrame): boolean {
  const hedge = hedgeRatio(account, test.jlp, frame.prices);
  return hedge !== null && hedge <= 0n;
}

/** The moment of `minute`: its time for a scenario from history, the time elapsed for an invented one. */
function when(test: CrashTest, minute: number, i18n: I18n): string {
  return test.start === null
    ? i18n.t("crashTest.elapsed", { period: i18n.duration(minute * 60_000) })
    : i18n.dateTime(new Date((test.start + minute * 60) * 1_000));
}

/** The table's rows: a label, then the plain and the guarded account's cells. */
function rows(
  test: CrashTest,
  frame: CrashFrame,
  events: readonly CrashEvent[],
  i18n: I18n,
): readonly (readonly [string, string, string])[] {
  const both = (cell: (account: Account, name: CrashEvent["account"]) => string) =>
    [cell(frame.plain, "plain"), cell(frame.guarded, "guarded")] as const;
  const levels = (account: Account) => levelsOf(portfolio(account, test.jlp, frame.prices));
  return [
    [
      i18n.t("account.netValue.title"),
      ...both((account) => i18n.usd(netValue(account, test.jlp, frame.prices))),
    ],
    [
      `${i18n.t("venue.debtLoad.label")}, ${i18n.t("venue.kamino")}`,
      ...both((account) => i18n.bps(levels(account).debtLoad)),
    ],
    [
      `${i18n.t("venue.marginLevel.label")}, ${i18n.t("venue.phoenix")}`,
      ...both((account) => {
        const level = levels(account).marginLevel;
        return level === null ? "—" : i18n.bps(level);
      }),
    ],
    [
      i18n.t("crashTest.row.hedge"),
      ...both((account) => {
        const hedge = hedgeRatio(account, test.jlp, frame.prices);
        return hedge === null || hedge <= 0n
          ? i18n.t("crashTest.hedge.none")
          : i18n.t("crashTest.hedge.share", { share: i18n.bps(Number(hedge)) });
      }),
    ],
    [
      i18n.t("crashTest.row.liquidations"),
      ...both((_, name) => {
        const count = events.filter(
          (event) => event.account === name && event.event.kind.endsWith("Liquidation"),
        ).length;
        return count === 0
          ? i18n.t("crashTest.liquidations.none")
          : i18n.t("crashTest.liquidations.count", { count });
      }),
    ],
  ];
}

/** What happened, in the words the overview's crash line uses for the autopilot's actions. */
function told({ event }: CrashEvent, i18n: I18n): string {
  switch (event.kind) {
    case "phoenixLiquidation":
      return i18n.t("crashTest.event.phoenixLiquidation", {
        notional: i18n.usd(event.closed.notional),
        cost: i18n.usd(event.closed.cost),
      });
    case "kaminoLiquidation":
      return i18n.t("crashTest.event.kaminoLiquidation", {
        seized: i18n.usd(event.liquidation.seized),
        repaid: i18n.usd(event.liquidation.repaid),
      });
    case "alert":
      return i18n.t("crashTest.event.alert");
    case "acted": {
      const { action } = event;
      switch (action.kind) {
        case "topUpTrading":
        case "repayLending":
        case "returnExcess":
          return i18n.t(`crash.done.${action.kind}`, { amount: i18n.usd(action.amount) });
        case "reduceTrading":
          return i18n.t("crash.done.reduceTrading", { fraction: i18n.bps(action.fraction) });
        case "reduceLending":
          return i18n.t("crash.done.reduceLending", { amount: i18n.usd(action.collateral) });
        default:
          return i18n.t("crashTest.event.alert");
      }
    }
  }
}

const WIDTH = 1_000;
const HEIGHT = 160;

/**
 * SOL's price over the scenario, the moment shown, and a mark for everything that happened:
 * the plain account's along the top, the guarded one's along the bottom. The table and the
 * list say the same in words.
 */
function Chart({ test, minute }: { readonly test: CrashTest; readonly minute: number }) {
  const i18n = useI18n();
  const clipId = useId();
  const last = test.frames.length - 1;
  const { line, area, start } = useMemo(() => {
    const prices = test.frames.map((frame) => Number(frame.prices.sol));
    const low = Math.min(...prices);
    const span = Math.max(...prices) - low || 1;
    // Room above and below the line for the two rows of marks.
    const y = (price: number) => 30 + (1 - (price - low) / span) * (HEIGHT - 60);
    const stride = Math.max(1, Math.floor(prices.length / 500));
    const points = prices
      .filter((_, at) => at % stride === 0 || at === last)
      .map((price, at) => `${(Math.min(at * stride, last) / last) * WIDTH},${y(price)}`)
      .join(" ");
    return {
      line: points,
      area: `0,${HEIGHT - 24} ${points} ${WIDTH},${HEIGHT - 24}`,
      start: y(prices[0] ?? low),
    };
  }, [test, last]);
  const x = (at: number) => (at / last) * WIDTH;
  return (
    <div className="crash-plot">
      {/* The rows of marks, named where they are; the legend says the same in words. */}
      <p className="label" aria-hidden="true">
        {i18n.t("crashTest.plain.title")}
      </p>
      <svg
        className="crash-chart"
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={i18n.t("crashTest.chart.label")}
      >
        <clipPath id={clipId}>
          <rect x={0} y={0} width={x(minute)} height={HEIGHT} />
        </clipPath>
        <line className="crash-start" x1={0} x2={WIDTH} y1={start} y2={start} />
        <polyline className="crash-line" points={line} />
        {/* What has played: the price so far, over its ground. */}
        <g clipPath={`url(#${clipId})`}>
          <polygon className="crash-area" points={area} />
          <polyline className="crash-line is-played" points={line} />
        </g>
        {test.events.map((event, index) => (
          <line
            // biome-ignore lint/suspicious/noArrayIndexKey: the events never change.
            key={index}
            className={[
              "crash-mark",
              event.event.kind === "acted" ? null : "is-liquidation",
              event.minute > minute ? "is-ahead" : null,
            ]
              .filter(Boolean)
              .join(" ")}
            x1={x(event.minute)}
            x2={x(event.minute)}
            y1={event.account === "plain" ? 2 : HEIGHT - 18}
            y2={event.account === "plain" ? 18 : HEIGHT - 2}
          />
        ))}
        <line className="crash-cursor" x1={x(minute)} x2={x(minute)} y1={0} y2={HEIGHT} />
      </svg>
      <p className="label" aria-hidden="true">
        {i18n.t("crashTest.guarded.title")}
      </p>
    </div>
  );
}

/** What the chart's line and marks are; the marks' colors are the chart's own classes. */
function Legend() {
  const i18n = useI18n();
  return (
    <div className="crash-legend note">
      <ul>
        {(["price", "acted", "liquidation"] as const).map((key) => (
          <li key={key}>
            <span className={`crash-key crash-key-${key}`} aria-hidden="true" />
            {i18n.t(`crashTest.legend.${key}`)}
          </li>
        ))}
      </ul>
      <p className="visually-hidden">{i18n.t("crashTest.legend.rows")}</p>
    </div>
  );
}
