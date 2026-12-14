"use client";

import { createContext, useLayoutEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";
import type { ApplicationPane } from "@cloud-machine/client-contracts";

export const ApplicationPaneResizingContext = createContext(false);

const clampSize = (size: number) => Math.max(20, Math.min(70, size));

// Keep the drag draft local to the split. A layout save can replace the pane object
// mid-gesture, and pointer moves should not render the contents of either pane.
export function ApplicationPaneSplit(props: {
  active: boolean;
  machineId: string;
  workspaceId: string;
  pane: ApplicationPane;
  isCompact: boolean;
  showConversation: boolean;
  onChange: (update: (current: ApplicationPane) => ApplicationPane) => void;
  applications: ReactNode;
  children: ReactNode;
}) {
  const { pane, isCompact, showConversation } = props;
  const mobileView = pane.compactView;
  const showSeparator = !isCompact && showConversation;
  const enabled = props.active && showSeparator;
  const containerRef = useRef<HTMLDivElement>(null);
  const stopResizeRef = useRef<(() => void) | null>(null);
  const [draftSize, setDraftSize] = useState<number | null>(null);
  const dragging = draftSize !== null;
  const displayedSize = draftSize ?? pane.size;

  useLayoutEffect(
    () => () => stopResizeRef.current?.(),
    [enabled, props.machineId, props.workspaceId, pane.activeInstanceId],
  );

  const beginResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!enabled || event.button !== 0 || !event.isPrimary) return;
    const bounds = containerRef.current?.getBoundingClientRect();
    if (!bounds?.width) return;
    event.preventDefault();
    event.stopPropagation();
    stopResizeRef.current?.();

    const { currentTarget: separator, pointerId, clientX: startX } = event;
    const initialSize = pane.size;
    const sizeAt = (x: number) =>
      x === startX ? initialSize : clampSize(((x - bounds.left) / bounds.width) * 100);
    const listeners = new AbortController();
    const { signal } = listeners;
    let frame: number | undefined;
    let latestX = startX;

    const stopResize = () => {
      listeners.abort();
      if (frame !== undefined) cancelAnimationFrame(frame);
      if (separator.hasPointerCapture(pointerId)) separator.releasePointerCapture(pointerId);
      stopResizeRef.current = null;
      setDraftSize(null);
    };
    const onMove = (move: PointerEvent) => {
      if (move.pointerId !== pointerId) return;
      move.preventDefault();
      latestX = move.clientX;
      if (frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        setDraftSize(sizeAt(latestX));
      });
    };
    const onUp = (up: PointerEvent) => {
      if (up.pointerId !== pointerId) return;
      const finalSize = sizeAt(up.clientX);
      stopResize();
      if (Math.abs(finalSize - initialSize) > 0.001) {
        props.onChange((current) => ({ ...current, size: finalSize }));
      }
    };
    const onCancel = (cancel: PointerEvent) => {
      if (cancel.pointerId === pointerId) stopResize();
    };

    separator.setPointerCapture(pointerId);
    stopResizeRef.current = stopResize;
    setDraftSize(initialSize);
    window.addEventListener("pointermove", onMove, { signal, passive: false });
    window.addEventListener("pointerup", onUp, { signal });
    window.addEventListener("pointercancel", onCancel, { signal });
    window.addEventListener("blur", stopResize, { signal });
    window.addEventListener("resize", stopResize, { signal });
    separator.addEventListener("lostpointercapture", onCancel, { signal });
  };

  return (
    <ApplicationPaneResizingContext.Provider value={dragging}>
      <div ref={containerRef} className="flex min-h-0 flex-1">
        <div
          className="min-h-0 min-w-0 shrink-0"
          style={{
            width: isCompact ? "100%" : `${displayedSize}%`,
            display: isCompact
              ? mobileView === "applications"
                ? undefined
                : "none"
              : showConversation
                ? undefined
                : "none",
          }}
        >
          {props.applications}
        </div>
        <div
          role="separator"
          aria-label="调整应用对话面板宽度"
          aria-orientation="vertical"
          aria-valuemin={20}
          aria-valuemax={70}
          aria-valuenow={displayedSize}
          tabIndex={showSeparator ? 0 : -1}
          className="relative z-10 -mx-px w-[3px] shrink-0 cursor-col-resize touch-none outline-none before:pointer-events-none before:absolute before:inset-y-0 before:left-1/2 before:w-[2px] before:-translate-x-1/2 before:bg-[var(--cm-border)] before:content-[''] before:opacity-40 before:transition-[width,background-color,opacity] before:duration-150 hover:before:w-[3px] hover:before:bg-[var(--cm-accent)] hover:before:opacity-100 focus-visible:before:w-[3px] focus-visible:before:bg-[var(--cm-accent)] focus-visible:before:opacity-100 active:before:w-[3px] active:before:bg-[var(--cm-accent)] active:before:opacity-100 [@media(pointer:coarse)]:-mx-[12px] [@media(pointer:coarse)]:w-[25px]"
          style={{ display: showSeparator ? undefined : "none" }}
          onKeyDown={(event) => {
            if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
              event.preventDefault();
              if (dragging) return;
              const delta = event.key === "ArrowLeft" ? -2 : 2;
              props.onChange((current) => ({
                ...current,
                size: clampSize(current.size + delta),
              }));
            }
          }}
          onPointerDown={beginResize}
        />
        <div
          className="min-h-0 min-w-0 flex-1"
          style={{ display: isCompact && mobileView !== "workspace" ? "none" : undefined }}
        >
          {props.children}
        </div>
      </div>
    </ApplicationPaneResizingContext.Provider>
  );
}
