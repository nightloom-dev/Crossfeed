/**
 * Crossfeed's mark (docs/ux/design-system.md, «Знак»): two circles, the venues, and their
 * shared part in blue, the one account that lives in both. Always beside the name, so it is
 * hidden from screen readers.
 *
 * The same drawing is `apps/web/public/favicon.svg` and the prototype's icon
 * (`apps/prototype/index.html`): change them together.
 */
export function LogoMark() {
  return (
    <svg className="logo-mark" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path className="logo-mark-account" d="M12 6.8a6 6 0 0 1 0 10.4 6 6 0 0 1 0-10.4Z" />
      <circle className="logo-mark-venue" cx="9" cy="12" r="6" />
      <circle className="logo-mark-venue" cx="15" cy="12" r="6" />
    </svg>
  );
}
