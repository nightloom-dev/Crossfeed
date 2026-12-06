/**
 * "What if" (docs/ux/risk-visualization.md, "Что если"): a slider for the hand and a field
 * for the exact move, and the answer in words. Arrows move 1%, Page Up and Page Down 10%;
 * dragging is never required (WCAG 2.5.7). The field answers as it is typed. A screen reader
 * hears the slider's value in words, and the answer once the value has stopped changing.
 */

import type { Mode } from "@ballast/math";
import type { WhatIf as WhatIfPoint } from "@ballast/sdk/risk";
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { useAnnounce } from "../components/Announcer.js";
import { Icon } from "../components/Icon.js";
import { StatusLine } from "../components/Status.js";
import { type I18n, useI18n } from "../i18n.js";
import type { Today } from "../view/headroom.js";
import {
  moveValueText,
  parseMove,
  WHAT_IF_MAX,
  WHAT_IF_MIN,
  WHAT_IF_PAGE,
  WHAT_IF_STEP,
  type WhatIfAnswer,
  whatIfAnswer,
  whatIfAt,
} from "../view/whatIf.js";

/** How long the value must stay still before the answer is read. */
const SETTLE = 700;
/** How long the field must stay still before what is typed is answered. */
const TYPED = 300;

/** The move in the field: whole percent, signed, without "%" (the field shows it after). */
function fieldText(move: number): string {
  const percent = Math.abs(move / 100);
  return move > 0 ? `+${percent}` : move < 0 ? `−${percent}` : "0";
}

function answerText(answer: WhatIfAnswer): string {
  return [
    answer.held ?? "",
    answer.netValue,
    answer.actions.lead,
    ...answer.actions.items,
    ...answer.venues,
    answer.beyond?.text ?? "",
  ]
    .filter((part) => part !== "")
    .join(" ");
}

export function WhatIf({
  points,
  mode,
  move,
  onMove,
  today = null,
}: {
  readonly points: readonly WhatIfPoint[];
  readonly mode: Mode;
  readonly move: number;
  readonly onMove: (move: number) => void;
  /**
   * The reader's own position today, where it liquidates (the wallet check): the answer sets
   * the portfolio against it, not against the venues of a portfolio the reader doesn't hold.
   */
  readonly today?: Today | null;
}) {
  const i18n = useI18n();
  const announce = useAnnounce();
  const labelId = useId();
  const fieldId = useId();
  const errorId = useId();
  const [text, setText] = useState(() => fieldText(move));
  const [invalid, setInvalid] = useState(false);

  const answer = whatIfAnswer(
    whatIfAt(points, move),
    mode,
    i18n,
    whatIfAt(points, 0).netValue,
    today,
  );
  const spoken = answerText(answer);

  // The answer is read once the value stops changing, and not when the block opens.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return undefined;
    }
    const timer = window.setTimeout(() => announce(spoken), SETTLE);
    return () => window.clearTimeout(timer);
  }, [spoken, announce]);

  const choose = (next: number) => {
    const clamped = Math.min(WHAT_IF_MAX, Math.max(WHAT_IF_MIN, next));
    onMove(clamped);
    setText(fieldText(clamped));
    setInvalid(false);
  };

  const commit = () => {
    const parsed = parseMove(text);
    if (parsed === null) {
      setText(fieldText(move));
      setInvalid(false);
    } else if (parsed === "invalid") {
      setInvalid(true);
    } else {
      choose(parsed);
    }
  };

  // What is typed is answered as it is typed, once the typing pauses; leaving the field or
  // Enter tidies the text.
  useEffect(() => {
    if (text === fieldText(move)) {
      return undefined;
    }
    const timer = window.setTimeout(() => {
      const parsed = parseMove(text);
      if (parsed === "invalid") {
        setInvalid(true);
      } else if (parsed !== null) {
        setInvalid(false);
        onMove(parsed);
      }
    }, TYPED);
    return () => window.clearTimeout(timer);
  }, [text, move, onMove]);

  const onSliderKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "PageUp" || event.key === "PageDown") {
      event.preventDefault();
      choose(move + (event.key === "PageUp" ? WHAT_IF_PAGE : -WHAT_IF_PAGE));
    }
  };

  return (
    <div className="whatif">
      <p className="whatif-label" id={labelId}>
        {i18n.t("headroom.whatIf.label")}
      </p>
      <div className="whatif-controls">
        <input
          type="range"
          className="whatif-slider"
          min={WHAT_IF_MIN}
          max={WHAT_IF_MAX}
          step={WHAT_IF_STEP}
          value={move}
          aria-labelledby={labelId}
          aria-valuetext={moveValueText(move, i18n)}
          onChange={(event) => choose(Number(event.target.value))}
          onKeyDown={onSliderKey}
        />
        <span className="whatif-field">
          <input
            id={fieldId}
            type="text"
            inputMode="text"
            pattern="[+\-\u2212]?[0-9]*"
            autoComplete="off"
            className={`field${invalid ? " is-invalid" : ""}`}
            value={text}
            size={4}
            aria-labelledby={labelId}
            aria-invalid={invalid || undefined}
            aria-describedby={errorId}
            onChange={(event) => setText(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                commit();
              }
            }}
          />
          <span className="whatif-unit" aria-hidden="true">
            %
          </span>
        </span>
      </div>
      <p id={errorId} className="field-error tone-critical" aria-live="polite">
        {invalid ? (
          <>
            <Icon name="critical" />
            <span>
              {i18n.t("headroom.whatIf.invalid", {
                min: i18n.move(WHAT_IF_MIN),
                max: i18n.move(WHAT_IF_MAX),
              })}
            </span>
          </>
        ) : null}
      </p>
      {/* An answer for the value before is no answer for what was typed. */}
      {invalid ? null : <Answer answer={answer} i18n={i18n} />}
    </div>
  );
}

function Answer({ answer, i18n }: { readonly answer: WhatIfAnswer; readonly i18n: I18n }) {
  return (
    <div className="whatif-answer">
      {answer.held === null ? null : <p className="whatif-held">{answer.held}</p>}
      <p className="whatif-net">{answer.netValue}</p>
      <p>{answer.actions.lead}</p>
      {answer.actions.items.length === 0 ? null : (
        <ul className="whatif-actions">
          {answer.actions.items.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      )}
      {answer.venues.map((line) => (
        <p key={line}>{line}</p>
      ))}
      {answer.beyond === null ? null : answer.beyond.serious ? (
        <StatusLine tone="serious">
          <span className="visually-hidden">{`${i18n.t("health.danger")}. `}</span>
          {answer.beyond.text}
        </StatusLine>
      ) : (
        <StatusLine tone="info">{answer.beyond.text}</StatusLine>
      )}
    </div>
  );
}
