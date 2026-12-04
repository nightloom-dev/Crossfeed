/**
 * A screen's heading. Navigation brings focus here, so a screen reader starts reading the
 * new screen from its name (docs/ux/accessibility.md, "Фокус").
 */
import type { ReactNode } from "react";

export const SCREEN_TITLE_ID = "screen-title";

export function ScreenTitle({ children }: { readonly children: ReactNode }) {
  return (
    <h1 id={SCREEN_TITLE_ID} className="screen-title" tabIndex={-1}>
      {children}
    </h1>
  );
}
