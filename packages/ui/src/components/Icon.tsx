/**
 * Icons, always beside a word that says the same: hidden from screen readers.
 *
 * Status icons have a shape each (docs/ux/design-system.md, "Значки статусов"), so they
 * read without color, in grayscale and in forced colors: a circle with a check, a
 * triangle with "!", a diamond with "!", an octagon with "×", a circle with "i".
 */
import type { Tone } from "@ballast/tokens";

export type IconName =
  | Tone
  | "overview"
  | "strategies"
  | "trade"
  | "autopilot"
  | "history"
  | "funds"
  | "loan"
  | "more"
  | "check"
  | "search"
  | "copy"
  | "chevron"
  | "external"
  | "close"
  | "pending"
  | "spinner";

const PATHS: Record<IconName, string> = {
  good: "M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1Zm3.3 5.2-4 4.1a.8.8 0 0 1-1.1 0L4.7 8.8a.8.8 0 1 1 1.1-1.1l1 1 3.4-3.6a.8.8 0 0 1 1.1 1.1Z",
  warning:
    "M7.1 1.6a1 1 0 0 1 1.8 0l6.6 11.9a1 1 0 0 1-.9 1.5H1.4a1 1 0 0 1-.9-1.5ZM7.2 6v3.6a.8.8 0 0 0 1.6 0V6a.8.8 0 0 0-1.6 0ZM8 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z",
  serious:
    "M7.3.7a1 1 0 0 1 1.4 0l6.6 6.6a1 1 0 0 1 0 1.4l-6.6 6.6a1 1 0 0 1-1.4 0L.7 8.7a1 1 0 0 1 0-1.4ZM7.2 4.6v3.8a.8.8 0 0 0 1.6 0V4.6a.8.8 0 0 0-1.6 0ZM8 10a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z",
  critical:
    "M5.1.8h5.8a1 1 0 0 1 .7.3l3.3 3.3a1 1 0 0 1 .3.7v5.8a1 1 0 0 1-.3.7l-3.3 3.3a1 1 0 0 1-.7.3H5.1a1 1 0 0 1-.7-.3L1.1 11.6a1 1 0 0 1-.3-.7V5.1a1 1 0 0 1 .3-.7L4.4 1.1a1 1 0 0 1 .7-.3Zm.6 4.1a.8.8 0 0 0-1.1 1.1L6.9 8l-2.3 2.3a.8.8 0 1 0 1.1 1.1L8 9.1l2.3 2.3a.8.8 0 0 0 1.1-1.1L9.1 8l2.3-2.3a.8.8 0 1 0-1.1-1.1L8 6.9Z",
  info: "M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1Zm0 3a1 1 0 1 1 0 2 1 1 0 0 1 0-2Zm.8 3.2v4.2a.8.8 0 0 1-1.6 0V7.2a.8.8 0 0 1 1.6 0Z",
  overview: "M2 2h5v5H2Zm7 0h5v5H9ZM2 9h5v5H2Zm7 0h5v5H9Z",
  strategies:
    "M8 1 1.5 4.5 8 8l6.5-3.5Zm-5.3 6.1L1.5 7.8 8 11.3l6.5-3.5-1.2-.7L8 9.9Zm0 3.2-1.2.7L8 14.5l6.5-3.5-1.2-.7L8 13.1Z",
  trade: "M1.5 12.5 6 8l3 3 5.5-5.5v2.5H16V3h-5.5v1.5H13L9 8.5l-3-3-5.5 5.5Z",
  autopilot:
    "M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1Zm0 1.6a5.4 5.4 0 0 1 5.3 4.6H10.4a2.5 2.5 0 0 0-4.8 0H2.7A5.4 5.4 0 0 1 8 2.6ZM2.8 8.8h2.8a2.5 2.5 0 0 0 1.6 1.7v2.8a5.4 5.4 0 0 1-4.4-4.5Zm6 4.5v-2.8a2.5 2.5 0 0 0 1.6-1.7h2.8a5.4 5.4 0 0 1-4.4 4.5Z",
  history:
    "M8 1.5A6.5 6.5 0 1 1 1.6 9.3h1.6A4.9 4.9 0 1 0 4.5 4.6l1.4 1.3H1.5V1.6L3.4 3.4A6.5 6.5 0 0 1 8 1.5Zm-.8 3h1.6v3.2l2.3 1.4-.8 1.4-3.1-1.8Z",
  funds: "M5 1.5 8.2 5.2H5.75V13h-1.5V5.2H1.8Zm5.25 1.5h1.5v7.8h2.45L11 14.5 7.8 10.8h2.45Z",
  loan: "M4.5 2a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5Zm0 1.5a1 1 0 1 0 0 2 1 1 0 0 0 0-2Zm7 5.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5Zm0 1.5a1 1 0 1 0 0 2 1 1 0 0 0 0-2Zm.7-8.3 1.1 1.1-9.5 10.5-1.1-1.1Z",
  more: "M3 6.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Zm5 0a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Zm5 0a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Z",
  check:
    "M13.3 4.3a1 1 0 0 1 0 1.4l-6 6a1 1 0 0 1-1.4 0l-3-3a1 1 0 0 1 1.4-1.4L6.6 9.6l5.3-5.3a1 1 0 0 1 1.4 0Z",
  search:
    "M7 1.5a5.5 5.5 0 0 1 4.4 8.8l3.1 3.1-1.1 1.1-3.1-3.1A5.5 5.5 0 1 1 7 1.5Zm0 1.5a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z",
  copy: "M5 1.5h7A1.5 1.5 0 0 1 13.5 3v8H12V3H5Zm-2 3h6.5A1.5 1.5 0 0 1 11 6v7.5A1.5 1.5 0 0 1 9.5 15H3a1.5 1.5 0 0 1-1.5-1.5V6A1.5 1.5 0 0 1 3 4.5Zm0 1.5v7.5h6.5V6Z",
  chevron:
    "M3.5 5.8a.8.8 0 0 1 1.1 0L8 9.2l3.4-3.4a.8.8 0 1 1 1.1 1.1l-4 4a.8.8 0 0 1-1.1 0l-4-4a.8.8 0 0 1 0-1.1Z",
  external:
    "M9 1.5h5.5V7H13V4.1L7.5 9.6 6.4 8.5 11.9 3H9ZM2.5 3.5H7V5H3v8h8V9h1.5v4.5A1 1 0 0 1 11.5 14.5h-9a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1Z",
  close:
    "M4.3 3.2 8 6.9l3.7-3.7a.8.8 0 1 1 1.1 1.1L9.1 8l3.7 3.7a.8.8 0 1 1-1.1 1.1L8 9.1l-3.7 3.7a.8.8 0 1 1-1.1-1.1L6.9 8 3.2 4.3a.8.8 0 0 1 1.1-1.1Z",
  pending: "M3 7h2v2H3Zm4 0h2v2H7Zm4 0h2v2h-2Z",
  spinner: "M8 1.5A6.5 6.5 0 1 1 1.5 8H3a5 5 0 1 0 5-5Z",
};

/** Status icons sit on their tone's color; the others take the text's color. */
const TONES = new Set<IconName>(["good", "warning", "serious", "critical", "info"]);

export function Icon({
  name,
  size = 16,
}: {
  readonly name: IconName;
  readonly size?: 16 | 20 | 24;
}) {
  return (
    <svg
      className={`icon icon-${name}${TONES.has(name) ? " icon-status" : ""}`}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
    >
      <path d={PATHS[name]} fill="currentColor" fillRule="evenodd" />
    </svg>
  );
}
