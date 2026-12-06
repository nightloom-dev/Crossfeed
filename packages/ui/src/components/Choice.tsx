/**
 * Choosing one of a few options (docs/ux/design-system.md, "Переключатель вариантов"):
 * native radio buttons in a fieldset, so arrows move the choice and the group has a name.
 * The chosen option has a tint, the accent's text and a check: never color alone.
 *
 * Choosing only chooses. Whatever the choice starts, such as signing a new mode, waits
 * for a button (WCAG 3.2.2).
 */
import { useId } from "react";
import { Icon } from "./Icon.js";

export interface Option<T extends string> {
  readonly value: T;
  readonly label: string;
  /** Read after the name, as the option's description. */
  readonly description?: string | undefined;
  /** A short mark after the name, such as "in force": part of the option's name. */
  readonly tag?: string | undefined;
}

interface ChoiceProps<T extends string> {
  readonly legend: string;
  /** Shown to a screen reader only, when the screen already says what is chosen. */
  readonly legendHidden?: boolean | undefined;
  readonly options: readonly Option<T>[];
  readonly value: T;
  readonly onChange: (value: T) => void;
  /** `row` for a few short words, `stack` for options with descriptions. */
  readonly layout?: "row" | "stack" | undefined;
  readonly className?: string | undefined;
  /** While what was chosen is being signed: the choice can't change under the signature. */
  readonly disabled?: boolean | undefined;
}

export function Choice<T extends string>({
  legend,
  legendHidden = false,
  options,
  value,
  onChange,
  layout = "row",
  className,
  disabled = false,
}: ChoiceProps<T>) {
  const name = useId();
  return (
    <fieldset
      className={["choice", `choice-${layout}`, className].filter(Boolean).join(" ")}
      disabled={disabled}
    >
      <legend className={legendHidden ? "visually-hidden" : "choice-legend"}>{legend}</legend>
      <div className="choice-options">
        {options.map((option) => {
          const id = `${name}-${option.value}`;
          const checked = option.value === value;
          return (
            <label key={option.value} className={`choice-option${checked ? " is-checked" : ""}`}>
              <input
                type="radio"
                name={name}
                value={option.value}
                checked={checked}
                aria-labelledby={`${id}-label`}
                aria-describedby={
                  option.description === undefined ? undefined : `${id}-description`
                }
                onChange={() => onChange(option.value)}
              />
              <span className="choice-mark">{checked ? <Icon name="check" /> : null}</span>
              <span className="choice-text">
                <span id={`${id}-label`} className="choice-label">
                  {option.label}
                  {/* A comma in the name read aloud, "Protect, in force": none on the screen. */}
                  {option.tag === undefined ? null : (
                    <>
                      <span className="visually-hidden">, </span>
                      <span className="tag choice-tag">{option.tag}</span>
                    </>
                  )}
                </span>
                {option.description === undefined ? null : (
                  <span id={`${id}-description`} className="choice-description">
                    {option.description}
                  </span>
                )}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
