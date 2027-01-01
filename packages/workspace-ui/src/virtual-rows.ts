"use client";

import { useCallback, useLayoutEffect, useRef, useState } from "react";

const OVERSCAN = 8;

/** A fixed-height viewport. The caller supplies the space before and after the mounted rows. */
export function useVirtualRows<T extends HTMLElement>(
  count: number,
  rowHeight: number,
  virtual: boolean,
) {
  const ref = useRef<T>(null);
  const [viewport, setViewport] = useState({ first: 0, size: 24 });
  const measure = useCallback(() => {
    const element = ref.current;
    if (!element || !element.clientHeight) return;
    const first = Math.max(0, Math.floor(element.scrollTop / rowHeight));
    const size = Math.ceil(element.clientHeight / rowHeight) + 1;
    setViewport((old) => (old.first === first && old.size === size ? old : { first, size }));
  }, [rowHeight]);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!virtual || !element) return;
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(element);
    element.addEventListener("scroll", measure, { passive: true });
    return () => {
      observer?.disconnect();
      element.removeEventListener("scroll", measure);
    };
  }, [virtual, measure]);

  // A refresh can shrink the list while scrolled to its end, before the next scroll event.
  const first = Math.min(viewport.first, Math.max(0, count - viewport.size));
  const start = virtual ? Math.max(0, first - OVERSCAN) : 0;
  const end = virtual ? Math.min(count, first + viewport.size + OVERSCAN) : count;

  const reveal = useCallback(
    (index: number, inset: number, onRevealed: () => void) => {
      const element = ref.current;
      if (!element || index < 0) return;
      const scroll = () => {
        if (!element.clientHeight) return false;
        const top = index * rowHeight;
        const bottom = top + rowHeight + 2 * inset;
        if (top < element.scrollTop) element.scrollTop = top;
        else if (bottom > element.scrollTop + element.clientHeight) {
          element.scrollTop = bottom - element.clientHeight;
        }
        measure();
        onRevealed();
        return true;
      };
      if (scroll() || typeof ResizeObserver === "undefined") return;
      // A layout effect can run before the containing panel becomes visible.
      const observer = new ResizeObserver(() => {
        if (scroll()) observer.disconnect();
      });
      observer.observe(element);
      return () => observer.disconnect();
    },
    [measure, rowHeight],
  );

  return { ref, start, end, before: start * rowHeight, after: (count - end) * rowHeight, reveal };
}
