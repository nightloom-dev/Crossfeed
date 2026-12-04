/** An element's width in pixels, followed as it changes: charts lay out labels by it. */
import { useCallback, useEffect, useRef, useState } from "react";

export function useWidth<T extends HTMLElement>(): readonly [number, (element: T | null) => void] {
  const [width, setWidth] = useState(0);
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((element: T | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (element === null) {
      return;
    }
    setWidth(element.getBoundingClientRect().width);
    observer.current = new ResizeObserver(([entry]) => {
      if (entry !== undefined) {
        setWidth(entry.contentRect.width);
      }
    });
    observer.current.observe(element);
  }, []);
  useEffect(() => () => observer.current?.disconnect(), []);
  return [width, ref];
}
