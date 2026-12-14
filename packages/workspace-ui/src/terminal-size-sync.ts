interface TerminalGrid {
  readonly cols: number;
  readonly rows: number;
  fit(): void;
}

interface TerminalSizeSyncOptions {
  isActive(): boolean;
  isSelected(): boolean;
  isResizing(): boolean;
  connectedSocket(): WebSocket | null;
  onFit(): void;
  layoutGate?: { isSuspended(): boolean; subscribe(listener: () => void): () => void };
}

/** Sync the measured grid on attach and on entry into the terminal's input focus. */
export function bindTerminalSizeSync(
  container: HTMLElement,
  renderer: TerminalGrid,
  options: TerminalSizeSyncOptions,
) {
  const document = container.ownerDocument;
  const window = document.defaultView!;
  let focused = false;
  let focusRevision = 0;
  let disposed = false;
  let claimFrame: number | undefined;
  let fitFrame: number | undefined;
  let pending: { socket: WebSocket; kind: "opened" | "focus" } | undefined;
  let deferredResize: WebSocket | undefined;

  const containsInputFocus = () =>
    options.isActive() &&
    options.isSelected() &&
    !document.hidden &&
    container.contains(document.activeElement);
  const hasInputFocus = () => document.hasFocus() && containsInputFocus();

  const cancelClaim = () => {
    if (claimFrame !== undefined) window.cancelAnimationFrame(claimFrame);
    claimFrame = undefined;
  };
  const resetConnection = () => {
    cancelClaim();
    pending = undefined;
    deferredResize = undefined;
  };
  // A fit can synchronously emit onResize. Fold an outstanding open/focus claim
  // into that same message, including the first measurement after a drag.
  const sendSize = (cols: number, rows: number, changed: boolean) => {
    if (disposed || !options.isActive() || options.layoutGate?.isSuspended()) return;
    const socket = options.connectedSocket();
    if (!socket) return;
    if (options.isResizing()) {
      if (changed) deferredResize = socket;
      return;
    }
    if (pending?.socket === socket) {
      const claimSize = hasInputFocus();
      if (pending.kind === "opened" || claimSize) {
        resetConnection();
        socket.send(JSON.stringify({ type: "resize", cols, rows, claimSize }));
        return;
      }
    }
    if (changed || deferredResize === socket) {
      deferredResize = undefined;
      socket.send(JSON.stringify({ type: "resize", cols, rows }));
    }
  };
  const fit = () => {
    if (
      disposed ||
      !options.isActive() ||
      options.isResizing() ||
      options.layoutGate?.isSuspended() ||
      !container.clientWidth ||
      !container.clientHeight
    )
      return;
    try {
      renderer.fit();
      options.onFit();
    } catch {
      // A hidden or transitioning surface may not have usable cell measurements yet.
      return;
    }

    if (pending || deferredResize) sendSize(renderer.cols, renderer.rows, false);
  };
  const scheduleFit = () => {
    if (disposed || fitFrame !== undefined || options.isResizing() || !options.isActive()) return;
    fitFrame = window.requestAnimationFrame(() => {
      fitFrame = undefined;
      fit();
    });
  };
  const requestClaim = () => {
    const socket = options.connectedSocket();
    if (!socket) return;
    if (pending?.socket !== socket) {
      cancelClaim();
      pending = { socket, kind: "focus" };
    }
    if (claimFrame !== undefined || options.isResizing()) return;
    claimFrame = window.requestAnimationFrame(() => {
      claimFrame = undefined;
      if (pending?.socket !== socket || options.connectedSocket() !== socket) return;
      if (hasInputFocus()) fit();
    });
  };
  const setFocused = (next: boolean) => {
    if (next === focused) return;
    focused = next;
    if (next) requestClaim();
    else {
      cancelClaim();
      if (pending?.kind === "focus") pending = undefined;
    }
  };
  const syncFocus = () => {
    focusRevision++;
    setFocused(hasInputFocus());
  };
  const onFocusOut = (event: FocusEvent) => {
    const revision = ++focusRevision;
    if (event.relatedTarget instanceof window.Node) {
      if (!container.contains(event.relatedTarget)) setFocused(false);
      return;
    }
    // Ghostty redirects host focus to its textarea inside the same task.
    window.queueMicrotask(() => {
      if (!disposed && revision === focusRevision) setFocused(hasInputFocus());
    });
  };
  const onWindowFocus = () => {
    focusRevision++;
    // The claim's animation frame validates document.hasFocus() after window activation.
    setFocused(containsInputFocus());
  };
  const onWindowBlur = () => {
    focusRevision++;
    setFocused(false);
  };

  container.addEventListener("focusin", syncFocus);
  container.addEventListener("focusout", onFocusOut);
  window.addEventListener("focus", onWindowFocus);
  window.addEventListener("blur", onWindowBlur);
  document.addEventListener("visibilitychange", syncFocus);
  const stopLayout = options.layoutGate?.subscribe(() => {
    if (!options.layoutGate?.isSuspended() && hasInputFocus()) requestClaim();
  });
  const resizeObserver = new ResizeObserver(scheduleFit);
  // Mobile clipping ancestors can change width without resizing the terminal host.
  for (let node: HTMLElement | null = container; node; node = node.parentElement)
    resizeObserver.observe(node);
  const viewport = window.visualViewport;
  viewport?.addEventListener("resize", scheduleFit);
  syncFocus();

  return {
    fit,
    scheduleFit,
    resized({ cols, rows }: { cols: number; rows: number }) {
      sendSize(cols, rows, true);
    },
    syncFocus,
    resetConnection,
    opened() {
      const socket = options.connectedSocket();
      if (!socket) return;
      resetConnection();
      pending = { socket, kind: "opened" };
      fit();
    },
    dispose() {
      disposed = true;
      resetConnection();
      if (fitFrame !== undefined) window.cancelAnimationFrame(fitFrame);
      resizeObserver.disconnect();
      viewport?.removeEventListener("resize", scheduleFit);
      stopLayout?.();
      container.removeEventListener("focusin", syncFocus);
      container.removeEventListener("focusout", onFocusOut);
      window.removeEventListener("focus", onWindowFocus);
      window.removeEventListener("blur", onWindowBlur);
      document.removeEventListener("visibilitychange", syncFocus);
    },
  };
}
