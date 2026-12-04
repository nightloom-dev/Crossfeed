/**
 * How money moves between the two venues, on the home page: a sketch a visitor operates.
 * A price move pushes the venues opposite ways; alone, one of them nears liquidation while
 * the other has room to spare, and Crossfeed moves the difference. The bars are the
 * headroom chart's language (the subject with Crossfeed, the context alone), not numbers
 * of any account, and the words beside them say the same.
 */
import { Choice, useI18n } from "@ballast/ui";
import { type CSSProperties, useId, useState } from "react";

type Move = "fall" | "rise";
type Venue = "kamino" | "phoenix";

/**
 * How far along the way to liquidation each venue is, in hundredths of the track: alone,
 * and with Crossfeed. The venue a move hurts ends in the track's last part alone.
 */
const LEVELS: Readonly<Record<Move, Readonly<Record<Venue, readonly [number, number]>>>> = {
  fall: { kamino: [90, 58], phoenix: [24, 52] },
  rise: { kamino: [28, 54], phoenix: [92, 56] },
};

/** Where on the track a venue liquidates; `--flow-limit` in web.css is the same. */
const LIMIT = 84;

const NAMES: Readonly<Record<Venue, string>> = { kamino: "Kamino", phoenix: "Phoenix" };

export function Flow() {
  const i18n = useI18n();
  const [move, setMove] = useState<Move>("fall");
  const titleId = useId();
  return (
    <section className="flow" aria-labelledby={titleId}>
      <div className="flow-head">
        <h2 id={titleId} className="section-title">
          {i18n.t("home.flow.title")}
        </h2>
        <p className="flow-lead">{i18n.t("home.flow.lead")}</p>
      </div>
      <div className={`flow-board is-${move}`}>
        <Choice<Move>
          legend={i18n.t("home.flow.move.label")}
          options={[
            { value: "fall", label: i18n.t("home.flow.move.fall") },
            { value: "rise", label: i18n.t("home.flow.move.rise") },
          ]}
          value={move}
          onChange={setMove}
        />
        <div className="flow-venues">
          <VenuePanel venue="kamino" move={move} />
          <div className="flow-pipe" aria-hidden="true">
            <span className="label">USDC</span>
            <svg className="flow-arrow" viewBox="0 0 96 16" focusable="false" aria-hidden="true">
              <path className="flow-arrow-line" d="M2 8h86" />
              <path className="flow-arrow-head" d="M82 2l8 6-8 6" />
            </svg>
          </div>
          <VenuePanel venue="phoenix" move={move} />
        </div>
        {/* Said when the choice changes: it is what the sketch shows. */}
        <p className="flow-action" aria-live="polite">
          {i18n.t(`home.flow.${move}.action`)}
        </p>
        <p className="note">{i18n.t("home.flow.note")}</p>
      </div>
    </section>
  );
}

function VenuePanel({ venue, move }: { readonly venue: Venue; readonly move: Move }) {
  const i18n = useI18n();
  const [alone, guarded] = LEVELS[move][venue];
  return (
    <article className="flow-venue">
      <p className="label">{i18n.t(`home.flow.${venue}.role`)}</p>
      <h3 className="flow-venue-name">{NAMES[venue]}</h3>
      <p className="flow-venue-text">{i18n.t(`home.flow.${move}.${venue}`)}</p>
      <div className="flow-meter" aria-hidden="true">
        <Bar label={i18n.t("home.flow.alone")} kind="alone" level={alone} />
        <Bar label={i18n.t("home.flow.with")} kind="with" level={guarded} />
        <p className="flow-limit">{i18n.t("home.flow.limit")}</p>
      </div>
    </article>
  );
}

function Bar({
  label,
  kind,
  level,
}: {
  readonly label: string;
  readonly kind: "alone" | "with";
  readonly level: number;
}) {
  const short = level > LIMIT;
  return (
    <div className={`flow-bar flow-bar-${kind}`}>
      <span className="flow-bar-label">{label}</span>
      <span className="flow-track">
        <span
          className={`flow-fill${short ? " is-short" : ""}`}
          style={{ "--level": `${level}%`, "--safe": `${(LIMIT / level) * 100}%` } as CSSProperties}
        />
      </span>
    </div>
  );
}
