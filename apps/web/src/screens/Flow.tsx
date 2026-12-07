/**
 * How money moves between the two venues, on the home page: a field of streamlines a visitor
 * operates (docs/ux/design-system.md, «Поле линий»). A price move pushes the venues opposite
 * ways; the lines run from the venue that gains room to the venue that runs short. Each venue
 * says what it holds and which of the two it is now, and the words over the drawing say what
 * Crossfeed does, so the first screen explains itself. Until a visitor takes the price it
 * moves by itself, from a fall to a rise and back, so the drawing shows both before anything
 * is touched. A drawing, not numbers of any account.
 */
import { Button, moveValueText, useI18n } from "@ballast/ui";
import { type PointerEvent, type RefObject, useEffect, useId, useRef, useState } from "react";
import { buildField, type Field, swing, swingFrom, type Venue } from "../flowField.js";
import { createPainter } from "../flowPaint.js";

/** The largest move the slider shows, in percent, either way. */
const MAX_MOVE = 30;
/**
 * The move the page opens with: a fall, which is what a holder fears first. The price
 * moving by itself goes this far either way.
 */
const OPENING_MOVE = -18;
/** A drag across the stage reaches the largest move a little before the stage's edge: this many percent at the edge itself. */
const DRAG_REACH = 34;
/** How far a finger goes sideways before it holds the price: less than that, it may be scrolling the page. */
const DRAG_SLACK = 8;

const VENUES = ["kamino", "phoenix"] as const;
const NAMES: Readonly<Record<Venue, string>> = { kamino: "Kamino", phoenix: "Phoenix" };

export function Flow() {
  const i18n = useI18n();
  const [percent, setPercent] = useState(OPENING_MOVE);
  // The price moves by itself until a visitor takes it, and the drawing moves until they pause it.
  const [free, setFree] = useState(true);
  const [playing, setPlaying] = useState(true);
  const canvas = useRef<HTMLCanvasElement>(null);
  const live = useField(canvas, percent, playing, free ? setPercent : null);
  const titleId = useId();
  const sliderId = useId();
  const labelId = useId();
  const move = percent < 0 ? "fall" : percent > 0 ? "rise" : null;
  const short: Venue | null = move === "fall" ? "kamino" : move === "rise" ? "phoenix" : null;

  const take = (value: number) => {
    setFree(false);
    setPercent(Math.max(-MAX_MOVE, Math.min(MAX_MOVE, value)));
  };
  // A drag across the drawing sets the price: toward a venue, and money flows to it.
  const grip = useRef<{ x: number; holds: boolean } | null>(null);
  const follow = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    take(Math.round((((event.clientX - box.left) / box.width) * 2 - 1) * DRAG_REACH));
  };
  const release = () => {
    grip.current = null;
  };

  return (
    <section className="flow" aria-labelledby={titleId}>
      <div className="flow-scene">
        {/* The drawing says what the words beside it say: hidden from a screen reader. The
          slider under it does all a drag does. */}
        <div
          className="flow-stage"
          aria-hidden="true"
          onPointerDown={(event) => {
            if (event.button !== 0) {
              return;
            }
            const touch = event.pointerType === "touch";
            grip.current = { x: event.clientX, holds: !touch };
            event.currentTarget.setPointerCapture(event.pointerId);
            if (!touch) {
              follow(event);
            }
          }}
          onPointerMove={(event) => {
            const held = grip.current;
            if (held === null || (!held.holds && Math.abs(event.clientX - held.x) < DRAG_SLACK)) {
              return;
            }
            held.holds = true;
            follow(event);
          }}
          onPointerUp={release}
          onPointerCancel={release}
        >
          <canvas ref={canvas} className="flow-canvas" />
          {/* Each venue is a small circle with its name, what it holds and how it stands at this
            move; the one money flows to is in the blue. */}
          {VENUES.map((venue) => (
            <p key={venue} className={`flow-pole is-${venue}${short === venue ? " is-short" : ""}`}>
              <span className="flow-pole-mark" />
              <span className="flow-pole-name">
                <span>{NAMES[venue]}</span>
                <span className="flow-pole-role">{i18n.t(`home.flow.${venue}.role`)}</span>
                {short === null ? null : (
                  <span className="flow-pole-state">
                    {i18n.t(short === venue ? "home.flow.short.label" : "home.flow.spare.label")}
                  </span>
                )}
              </span>
            </p>
          ))}
        </div>
        {/* What Crossfeed does at this move: over the drawing where there is room, under it on
          a phone. A drag goes through it to the drawing. */}
        <div className="flow-caption">
          <p className="label" aria-hidden="true">
            {i18n.t("home.flow.move.label")}{" "}
            <span className="number">{i18n.move(percent * 100)}</span>
          </p>
          {/* Said when a visitor's move changes its direction, not while the price moves by itself. */}
          <p className="flow-action" aria-live={live && free ? "off" : "polite"}>
            {i18n.t(move === null ? "home.flow.flat.action" : `home.flow.${move}.action`)}
          </p>
        </div>
      </div>
      <div className="flow-panel">
        {/* The title first, for a phone and a screen reader: what the slider under it moves.
            Side by side, the title and the slider make one column, what happens the other. */}
        <div className="flow-side">
          <div className="flow-head">
            <h2 id={titleId} className="section-title">
              {i18n.t("home.flow.title")}
            </h2>
            <p className="flow-lead">{i18n.t("home.flow.lead")}</p>
          </div>
          <div className={`flow-control${live ? " has-pause" : ""}`}>
            <div className="flow-control-head">
              <label id={labelId} className="label" htmlFor={sliderId}>
                {i18n.t("home.flow.move.label")}
              </label>
              {/* The slider says its own value, in words. */}
              <span className="flow-value" aria-hidden="true">
                {i18n.move(percent * 100)}
              </span>
            </div>
            {/* Where the drawing moves, it can be stopped (WCAG 2.2.2), and started again. */}
            {live ? (
              <Button
                className="button-small flow-pause"
                describedBy={labelId}
                onClick={() => {
                  // Played again, the price moves by itself again, from where it stands.
                  setFree(free || !playing);
                  setPlaying(!playing);
                }}
              >
                {i18n.t(playing ? "home.flow.pause.button" : "home.flow.play.button")}
              </Button>
            ) : null}
            <input
              id={sliderId}
              type="range"
              className="flow-slider"
              min={-MAX_MOVE}
              max={MAX_MOVE}
              step={1}
              value={percent}
              aria-valuetext={moveValueText(percent * 100, i18n)}
              // A value that changes under the keyboard can't be set: it stops where it is.
              onFocus={() => setFree(false)}
              onChange={(event) => take(Number(event.target.value))}
            />
            <div className="flow-ends" aria-hidden="true">
              <span>{i18n.t("home.flow.move.fall")}</span>
              <span>{i18n.t("home.flow.move.rise")}</span>
            </div>
          </div>
        </div>
        <div className="flow-side">
          <div className="flow-detail">
            <div className="flow-venues">
              {VENUES.map((venue) => (
                <article key={venue} className={`flow-venue${short === venue ? " is-short" : ""}`}>
                  <p className="label">{i18n.t(`home.flow.${venue}.role`)}</p>
                  <h3 className="flow-venue-name">{NAMES[venue]}</h3>
                  {move === null ? null : (
                    <p className="flow-venue-text">{i18n.t(`home.flow.${move}.${venue}`)}</p>
                  )}
                </article>
              ))}
            </div>
            <p className="note">{i18n.t("home.flow.note")}</p>
          </div>
        </div>
      </div>
    </section>
  );
}

/** The share of the way to the chosen move the field glides in a frame. */
const GLIDE = 0.14;
/** How fast a comet runs, in pixels a second: with no move, and how much faster at the largest. */
const COMET_SPEED = { slow: 90, gain: 130 };
/** How fast the haze on the gray lines drifts at the largest move, in pixels a second. */
const DRIFT = 70;

/**
 * Draws the field on the canvas for a price move of `percent`, and keeps it drawn while the
 * canvas is on the screen: the lines glide to a new move instead of jumping, comets run along
 * the lines that carry money, and the gray lines sway. While `playing` with `onSwing` given,
 * the price moves by itself and `onSwing` is told each whole percent it passes. With less
 * motion asked for, and where the drawing can't move (`flowPaint.ts`), the field stands still
 * at the chosen move. Says whether the drawing moves.
 */
function useField(
  ref: RefObject<HTMLCanvasElement | null>,
  percent: number,
  playing: boolean,
  onSwing: ((percent: number) => void) | null,
): boolean {
  const [live, setLive] = useState(false);
  const asked = useRef({ percent, playing, onSwing });
  const wake = useRef(() => {});
  useEffect(() => {
    asked.current = { percent, playing, onSwing };
    wake.current();
  }, [percent, playing, onSwing]);

  useEffect(() => {
    const canvas = ref.current;
    if (canvas === null) {
      return undefined;
    }
    const still = window.matchMedia("(prefers-reduced-motion: reduce)");
    let width = 0;
    let height = 0;
    // The move the field is drawn for: it starts from none, so the lines gather as the page opens.
    let shown = 0;
    let drawn: number | null = null;
    let field: Field | null = null;
    let visible = false;
    let frame = 0;
    let last = 0;
    // How long the drawing has moved, and the price by itself, in seconds; how far the
    // comets and the haze have gone, in pixels.
    let clock = 0;
    let swung = 0;
    let swings = true;
    let run = 0;
    let drift = 0;

    const tick = (now: number) => {
      frame = 0;
      const wanted = asked.current;
      const moves = painter.live && !still.matches;
      const runs = moves && wanted.playing;
      // A frame after a rest counts as a frame, not as the rest.
      const passed = runs ? Math.min(now - last, 100) / 1000 : 0;
      last = now;
      let goal = wanted.percent / MAX_MOVE;
      if (runs && wanted.onSwing !== null) {
        // Left by a visitor and let go again: on from where it stands, not from where it was.
        swung = swings ? swung + passed : swingFrom((shown * MAX_MOVE) / -OPENING_MOVE);
        swings = true;
        const own = -OPENING_MOVE * swing(swung);
        goal = own / MAX_MOVE;
        // Never a whole zero on the way through: the words under the drawing would blink.
        const whole = Math.round(own) || Math.sign(own) || 1;
        if (whole !== wanted.percent) {
          wanted.onSwing(whole);
        }
      } else if (wanted.onSwing === null) {
        swings = false;
      }
      shown = !moves || Math.abs(goal - shown) < 0.004 ? goal : shown + (goal - shown) * GLIDE;
      if (field === null || drawn !== shown) {
        field = buildField(width, height, shown);
        drawn = shown;
      }
      clock += passed;
      run += passed * (COMET_SPEED.slow + COMET_SPEED.gain * Math.abs(shown));
      drift += passed * DRIFT * shown;
      painter.paint(field, moves ? { clock, run, drift } : null);
      // Off the screen the drawing rests. On it, it moves until it is paused, and even then
      // glides to a move a visitor chooses.
      if (visible && (runs || (moves && shown !== goal))) {
        frame = requestAnimationFrame(tick);
      }
    };
    const start = () => {
      if (frame === 0 && width > 0) {
        frame = requestAnimationFrame(tick);
      }
    };
    const painter = createPainter(canvas, () => {
      field = null;
      start();
    });
    wake.current = start;
    const sense = () => {
      setLive(painter.live && !still.matches);
      start();
    };
    sense();
    still.addEventListener("change", sense);

    const sized = new ResizeObserver(() => {
      const box = canvas.getBoundingClientRect();
      width = box.width;
      height = box.height;
      // Two device pixels a pixel at most: a sharper field costs more than it shows. A
      // drawing that can't move is drawn for one, or a drag of the slider would wait for it.
      painter.resize(width, height, painter.live ? Math.min(window.devicePixelRatio || 1, 2) : 1);
      field = null;
      start();
    });
    sized.observe(canvas);
    const seen = new IntersectionObserver((entries) => {
      visible = entries.at(-1)?.isIntersecting ?? false;
      start();
    });
    seen.observe(canvas);
    return () => {
      wake.current = () => {};
      still.removeEventListener("change", sense);
      sized.disconnect();
      seen.disconnect();
      cancelAnimationFrame(frame);
      painter.dispose();
    };
  }, [ref]);
  return live;
}
