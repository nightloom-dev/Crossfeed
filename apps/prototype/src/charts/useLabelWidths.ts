/**
 * How wide labels are drawn, in pixels. The chart sets them in a hidden row (the returned
 * ref, one child per label, in order) inside the element whose font they share; they are
 * measured before paint, so the chart lays out its labels by their real widths.
 *
 * `width` is the plot's: while it is 0 the chart is not laid out (in a dialog not yet
 * open, in a folded card), so there is nothing to measure. Each new width measures again.
 */
import { type RefObject, useLayoutEffect, useRef, useState } from "react";

export function useLabelWidths(
  labels: readonly string[],
  width: number,
): readonly [ReadonlyMap<string, number> | null, RefObject<HTMLDivElement | null>] {
  const row = useRef<HTMLDivElement>(null);
  const [widths, setWidths] = useState<ReadonlyMap<string, number> | null>(null);
  const key = labels.join("\n");
  useLayoutEffect(() => {
    const element = row.current;
    if (element === null || width === 0) {
      return;
    }
    const next = new Map(
      key
        .split("\n")
        .map((label, index) => [
          label,
          element.children[index]?.getBoundingClientRect().width ?? 0,
        ]),
    );
    setWidths((previous) => (previous !== null && same(previous, next) ? previous : next));
  }, [key, width]);
  return [widths, row];
}

function same(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): boolean {
  return a.size === b.size && [...a].every(([label, width]) => b.get(label) === width);
}
