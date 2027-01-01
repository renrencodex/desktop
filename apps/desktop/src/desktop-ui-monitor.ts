import type { DesktopUiPhase, DesktopUiPulse } from "@cloud-machine/platform-api";
import {
  desktopLayoutGate,
  getDesktopLayoutState,
} from "@cloud-machine/native-client-ui/lib/desktop-layout-state";

const INTERVAL_MS = 4_000;

function largestList(document: Document, attribute: "data-diff-lines" | "data-file-tree-rows") {
  let largest = 0;
  for (const node of document.querySelectorAll("[" + attribute + "]")) {
    const value = Number(node.getAttribute(attribute));
    if (Number.isSafeInteger(value) && value > largest) largest = Math.min(value, 0xffff_ffff);
  }
  return largest;
}

/** Feed the local watchdog independently of the application React tree. */
export function bindDesktopUiMonitor(
  view: Window,
  send: (pulse: DesktopUiPulse) => Promise<void>,
  recoverLayout: () => void,
) {
  let failed = false;
  let disposed = false;
  let sending = false;
  let previous: DesktopUiPhase | undefined;
  let queued: DesktopUiPulse | null = null;
  let lastTick = view.performance.now();

  const flush = async () => {
    if (sending) return;
    sending = true;
    try {
      while (queued && !disposed) {
        const pulse = queued;
        queued = null;
        try {
          await send(pulse);
        } catch {
          // Diagnostics must never take down the UI or log a native error payload.
        }
      }
    } finally {
      sending = false;
    }
  };

  function report(tick = false) {
    const phase = failed
      ? "failed"
      : view.document.hidden
        ? "hidden"
        : getDesktopLayoutState().phase;
    if (!tick && phase === previous) return;
    const now = view.performance.now();
    const foreground = phase === "active" || phase === "restoring";
    const lag =
      foreground && previous !== "hidden" && previous !== "suspended"
        ? Math.round(now - lastTick - INTERVAL_MS)
        : 0;
    previous = phase;
    lastTick = now;
    queued = {
      phase,
      lagMs: Math.min(0xffff_ffff, Math.max(0, lag)),
      diffLines: foreground ? largestList(view.document, "data-diff-lines") : 0,
      treeRows: foreground ? largestList(view.document, "data-file-tree-rows") : 0,
    };
    void flush();
  }

  const changed = () => report();
  const stop = desktopLayoutGate.subscribe(changed);
  view.document.addEventListener("visibilitychange", changed);
  const interval = view.setInterval(() => {
    if (!view.document.hidden && view.document.hasFocus()) recoverLayout();
    report(true);
  }, INTERVAL_MS);
  report();
  return {
    failed() {
      failed = true;
      report();
    },
    dispose() {
      disposed = true;
      stop();
      view.document.removeEventListener("visibilitychange", changed);
      view.clearInterval(interval);
    },
  };
}
