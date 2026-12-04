/**
 * The heights of the bars that stay on screen — the sticky header, the bottom bar on a
 * phone — as custom properties on the root, for `scroll-padding` and the room under the
 * page: so that neither ever covers what has focus (WCAG 2.4.11). They change with the
 * language, the text size and the banners, so they are measured, not assumed: a word that
 * breaks onto a second line makes the bottom bar taller.
 */
import { type RefObject, useEffect } from "react";

export function useBarHeight(bar: RefObject<HTMLElement | null>, property: string): void {
  useEffect(() => {
    const element = bar.current;
    if (element === null) {
      return undefined;
    }
    const root = document.documentElement;
    const observer = new ResizeObserver(() => {
      root.style.setProperty(property, `${element.offsetHeight}px`);
    });
    observer.observe(element, { box: "border-box" });
    return () => {
      observer.disconnect();
      root.style.removeProperty(property);
    };
  }, [bar, property]);
}
