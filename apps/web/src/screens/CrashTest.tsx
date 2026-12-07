/**
 * `/crash-test` (`docs/ux/information-architecture.md`, «Crash test»): two accounts opened
 * alike on one history of prices, played minute by minute. It starts playing as it opens, so
 * a visitor sees the two part without finding the button first. The model plays it here; a
 * recording from the fork will fill the same frames.
 */
import { loadBallastMath } from "@ballast/math";
import {
  type Account,
  type CrashEvent,
  type CrashFrame,
  type CrashTest,
  crashTest,
  hedgeRatio,
  levelsOf,
  netValue,
  portfolio,
  type Rule,
} from "@ballast/sdk/risk";
import { Button, Card, type I18n, StatusLine, useI18n } from "@ballast/ui";
import { useEffect, useId, useMemo, useState } from "react";
import { EXAMPLE } from "../rpc.js";
import { RouteLink } from "../shell.js";
import { type Go, ReadError, Reading, Title } from "./parts.js";

/** How long playing a whole scenario takes, and how often the moment moves. */
const PLAY_FOR = 30_000;
const TICK = 100;

export function CrashTestScreen({ go }: { readonly go: Go }) {
  const i18n = useI18n();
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
    // The invented move alone: it is where the two accounts part.
    () => (rule === null || rule === "failed" ? null : crashTest("rally", rule)),
    [rule],
  );
  return (
    <>
      <Title>{i18n.t("crashTest.title")}</Title>
      <p>{i18n.t("crashTest.lead")}</p>
      <p className="label">{i18n.t("crashTest.choice.rally")}</p>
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
        <Playback test={test} />
      )}
      {/* What the two accounts are, for whoever checks the numbers: after them, not before. */}
      <p className="note crash-assumptions">{i18n.t("crashTest.assumptions.note")}</p>
      <Card title={i18n.t("crashTest.next.title")} className="crash-next">
        <p>{i18n.t("crashTest.next.body")}</p>
        <div className="actions">
          <RouteLink className="button button-primary" to={{ screen: "wallet-check" }} go={go}>
            {i18n.t("crashTest.next.check.button")}
          </RouteLink>
          <RouteLink
            className="button button-regular"
            to={{ screen: "account", account: EXAMPLE }}
            go={go}
          >
            {i18n.t("crashTest.next.example.button")}
          </RouteLink>
        </div>
      </Card>
    </>
  );
}

function Playback({ test }: { readonly test: CrashTest }) {
  const i18n = useI18n();
  const last = test.frames.length - 1;
  // It plays from the start as it opens. Where less motion is asked for it opens at its end,
  // where the outcome is, and playing starts it over.
  const [still] = useState(
    () =>
      typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  const [minute, setMinute] = useState(still ? last : 0);
  const [playing, setPlaying] = useState(!still);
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
  const table = rows(test, frame, events, i18n);
  const moment = when(test, minute, i18n);
  const move = (asset: "sol" | "eth" | "btc") =>
    i18n.move(
      Number(((frame.prices[asset] - opening(test)[asset]) * 10_000n) / opening(test)[asset]),
    );
  return (
    <div className="check-found">
      <Card
        title={
          minute === 0
            ? i18n.t("crashTest.start.title")
            : i18n.t("crashTest.moment.title", { moment })
        }
        // Beside the moment it stops and starts, where the eye already is.
        action={
          <Button
            variant="primary"
            className="button-small crash-play"
            onClick={() => {
              if (!playing && minute >= last) {
                setMinute(0);
              }
              setPlaying(!playing);
            }}
          >
            {i18n.t(playing ? "crashTest.pause.button" : "crashTest.play.button")}
          </Button>
        }
      >
        {/* What the test is about first, then the prices it ran on. */}
        <Verdict test={test} minute={minute} events={events} />
        <Chart test={test} minute={minute} />
        <Legend alerts={test.events.some((event) => event.event.kind === "alert")} />
        <div className="crash-controls">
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
            // A minute a key is hundreds of presses: ten minutes an arrow, an hour a page.
            onKeyDown={(event) => {
              const by = STRIDES[event.key];
              if (by !== undefined) {
                event.preventDefault();
                setPlaying(false);
                setMinute((at) => Math.max(0, Math.min(last, at + by)));
              }
            }}
          />
        </div>
        <p>
          {i18n.t("crashTest.prices", { sol: move("sol"), eth: move("eth"), btc: move("btc") })}
        </p>
        <table className="data-table wide-only">
          <caption className="visually-hidden">{i18n.t("crashTest.table.caption")}</caption>
          <thead>
            <tr>
              <td />
              <th scope="col">{i18n.t("crashTest.account.plain")}</th>
              <th scope="col">{i18n.t("crashTest.account.guarded")}</th>
            </tr>
          </thead>
          <tbody>
            {table.map(([label, plain, guarded]) => (
              <tr key={label}>
                <th scope="row">{label}</th>
                <td>{plain}</td>
                <td>{guarded}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {/* On a phone, three columns crush: a row a pair of lines, each account named. */}
        <dl className="change-list narrow-only crash-pairs">
          {table.map(([label, plain, guarded]) => (
            <div key={label} className="change">
              <dt>{label}</dt>
              <dd>
                <span className="secondary">{i18n.t("crashTest.pair.plain")}: </span>
                {plain}
              </dd>
              <dd>
                <span className="secondary">{i18n.t("crashTest.pair.guarded")}: </span>
                {guarded}
              </dd>
            </div>
          ))}
        </dl>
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
                <span className="crash-event-when secondary">
                  {when(test, event.minute, i18n)}
                  {" · "}
                  {i18n.t(`crashTest.account.${event.account}`)}
                </span>{" "}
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

/** How far a key moves the moment, in minutes. */
const STRIDES: Readonly<Record<string, number>> = {
  ArrowRight: 10,
  ArrowUp: 10,
  ArrowLeft: -10,
  ArrowDown: -10,
  PageUp: 60,
  PageDown: -60,
};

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
    // The difference first: who was liquidated.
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
    // Once a liquidation has left an account unhedged, what a return to the start would leave,
    // next: its net value now owes to where prices went, not to the account.
    ...(unhedged(test, frame.plain, frame) || unhedged(test, frame.guarded, frame)
      ? [
          [
            i18n.t("crashTest.row.back"),
            ...both((account) => i18n.usd(netValue(account, test.jlp, opening(test)))),
          ] as const,
        ]
      : []),
    [
      i18n.t("account.netValue.title"),
      ...both((account) => {
        const value = i18n.usd(netValue(account, test.jlp, frame.prices));
        return unhedged(test, account, frame)
          ? i18n.t("crashTest.netValue.unhedged", { value })
          : value;
      }),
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
      i18n.t("crashTest.row.closest"),
      ...both((_, name) => {
        const first = events.find(
          (event) => event.account === name && event.event.kind.endsWith("Liquidation"),
        );
        if (first === undefined) {
          return closestText(closest(test, frame.minute, name), i18n);
        }
        const moment = when(test, first.minute, i18n);
        return i18n.t("crashTest.closest.liquidated", {
          moment: test.start === null ? moment : i18n.t("crashTest.at", { moment }),
        });
      }),
    ],
  ];
}

/**
 * How close each venue came to liquidating `name` by `minute`: Kamino's highest debt load and
 * Phoenix's lowest margin level. Their scales don't compare, so neither is called the closer.
 */
function closest(
  test: CrashTest,
  minute: number,
  name: CrashEvent["account"],
): { readonly debtLoad: number; readonly marginLevel: number | null } {
  let debtLoad = 0;
  let marginLevel: number | null = null;
  for (const frame of test.frames.slice(0, minute + 1)) {
    const levels = levelsOf(portfolio(frame[name], test.jlp, frame.prices));
    debtLoad = Math.max(debtLoad, levels.debtLoad);
    if (levels.marginLevel !== null && levels.marginLevel > 0) {
      marginLevel =
        marginLevel === null ? levels.marginLevel : Math.min(marginLevel, levels.marginLevel);
    }
  }
  return { debtLoad, marginLevel };
}

function closestText({ debtLoad, marginLevel }: ReturnType<typeof closest>, i18n: I18n): string {
  const kamino = i18n.t("crashTest.closest.kamino", { level: i18n.bps(debtLoad) });
  return marginLevel === null
    ? kamino
    : `${kamino} · ${i18n.t("crashTest.closest.phoenix", { level: i18n.bps(marginLevel) })}`;
}

/** Each account's outcome by `minute`, in a sentence: liquidated and at what cost, or how close it came. */
function Verdict({
  test,
  minute,
  events,
}: {
  readonly test: CrashTest;
  readonly minute: number;
  readonly events: readonly CrashEvent[];
}) {
  const i18n = useI18n();
  const frame = test.frames[minute] ?? (test.frames[0] as CrashFrame);
  const outcome = (name: CrashEvent["account"]) => {
    const liquidations = events.filter(
      (event) => event.account === name && event.event.kind.endsWith("Liquidation"),
    );
    const first = liquidations[0];
    if (first !== undefined) {
      const cost = liquidations.reduce(
        (sum, { event }) =>
          sum +
          (event.kind === "phoenixLiquidation"
            ? event.closed.cost
            : event.kind === "kaminoLiquidation"
              ? event.liquidation.seized - event.liquidation.repaid
              : 0n),
        0n,
      );
      const moment = when(test, first.minute, i18n);
      return {
        tone: "critical" as const,
        text: i18n.t("crashTest.verdict.liquidated.body", {
          venue: i18n.t(
            first.event.kind === "phoenixLiquidation" ? "venue.phoenix" : "venue.kamino",
          ),
          moment: test.start === null ? moment : i18n.t("crashTest.at", { moment }),
          cost: i18n.usd(cost),
        }),
        unhedged: unhedged(test, frame[name], frame),
      };
    }
    if (name === "guarded") {
      return {
        tone: "good" as const,
        text: i18n.t("crashTest.verdict.guarded.body", {
          count: events.filter((event) => event.account === name && event.event.kind === "acted")
            .length,
        }),
        unhedged: false,
      };
    }
    return {
      tone: "good" as const,
      text: i18n.t("crashTest.verdict.safe.body", {
        closest: closestText(closest(test, minute, name), i18n),
      }),
      unhedged: false,
    };
  };
  const sides = (["plain", "guarded"] as const).map((name) => ({ name, ...outcome(name) }));
  // From history, where neither was liquidated: said, so that a draw doesn't read as no case.
  const draw =
    test.start !== null &&
    minute === test.frames.length - 1 &&
    sides.every((side) => side.tone === "good");
  return (
    <section className="crash-verdict" aria-label={i18n.t("crashTest.verdict.title")}>
      {sides.map(({ name, tone, text, unhedged: bare }) => {
        const now = netValue(frame[name], test.jlp, frame.prices);
        const back = netValue(frame[name], test.jlp, opening(test));
        return (
          <div key={name} className="crash-verdict-side">
            {/* Whose it is, and what it is worth at this moment: the score as it plays. */}
            <p className="crash-verdict-title">
              <span>{i18n.t(`crashTest.account.${name}`)}</span>
              <span className="crash-verdict-value number">
                <span className="visually-hidden">{i18n.t("account.netValue.title")} </span>
                {i18n.usd(now, { precision: "whole" })}
              </span>
            </p>
            <StatusLine tone={tone}>{text}</StatusLine>
            {bare ? (
              <p>
                {/* Above the start it is richer by luck; back at the start, by what it lost. */}
                {now > back
                  ? i18n.t("crashTest.unhedged.body", { now: i18n.usd(now), back: i18n.usd(back) })
                  : i18n.t("crashTest.unhedged.lost.body", {
                      now: i18n.usd(now),
                      start: i18n.usd(
                        netValue((test.frames[0] as CrashFrame)[name], test.jlp, opening(test)),
                      ),
                    })}
              </p>
            ) : null}
          </div>
        );
      })}
      {draw ? <p className="crash-verdict-note">{i18n.t("crashTest.verdict.same.note")}</p> : null}
    </section>
  );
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
  const { line, area, start, low, high } = useMemo(() => {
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
      low,
      high: low + span,
    };
  }, [test, last]);
  const price = (value: number) => i18n.usd(BigInt(Math.round(value)));
  const x = (at: number) => (at / last) * WIDTH;
  return (
    <div className="crash-plot">
      {/* The rows of marks, named where they are; the legend says the same in words. */}
      <p className="crash-lane" aria-hidden="true">
        {i18n.t("crashTest.account.plain")}
      </p>
      <div className="crash-frame">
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
                event.event.kind === "acted"
                  ? null
                  : event.event.kind === "alert"
                    ? "is-alert"
                    : "is-liquidation",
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
        {/* SOL's highest and lowest price: the line's scale, beside it. */}
        <span className="crash-price is-high" aria-hidden="true">
          {i18n.t("crashTest.axis.sol", { price: price(high) })}
        </span>
        <span className="crash-price is-low" aria-hidden="true">
          {i18n.t("crashTest.axis.sol", { price: price(low) })}
        </span>
      </div>
      <p className="crash-lane" aria-hidden="true">
        {i18n.t("crashTest.account.guarded")}
      </p>
      <p className="crash-axis" aria-hidden="true">
        <span>{test.start === null ? i18n.t("crashTest.axis.start") : when(test, 0, i18n)}</span>
        <span>{when(test, Math.round(last / 2), i18n)}</span>
        <span>{when(test, last, i18n)}</span>
      </p>
    </div>
  );
}

/**
 * What the chart's line and marks are; the marks' colors are the chart's own classes. The
 * owner's alert is listed only where the scenario has one.
 */
function Legend({ alerts }: { readonly alerts: boolean }) {
  const i18n = useI18n();
  const keys = ["price", "acted", "liquidation", ...(alerts ? (["alert"] as const) : [])] as const;
  return (
    <div className="crash-legend note">
      <ul>
        {keys.map((key) => (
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
