import type { DesktopLayoutState } from "@cloud-machine/native-client-ui/lib/desktop-layout-state";

export interface BrowserViewport {
  width: number;
  height: number;
  pixelRatio: number;
  visible: boolean;
}
export interface NativeViewport {
  width: number;
  height: number;
  scaleFactor: number;
  minimized: boolean;
  visible?: boolean;
}

/** Native queries and browser frames can complete in either order during restore. */
export function createDesktopViewportController(options: {
  minimum: { width: number; height: number };
  readBrowser(): BrowserViewport;
  readNative(): Promise<NativeViewport>;
  publish(state: DesktopLayoutState): void;
  requestFrame(callback: () => void): number;
  cancelFrame(id: number): void;
  setTimer(callback: () => void, ms: number): number;
  clearTimer(id: number): void;
  now(): number;
}) {
  let state: DesktopLayoutState = { phase: "active", size: null };
  let scaleFactor = options.readBrowser().pixelRatio;
  let generation = 0;
  let frame = 0;
  let timer = 0;
  let disposed = false;
  const measurable = (view: BrowserViewport) =>
    view.visible &&
    [view.width, view.height, view.pixelRatio].every((n) => Number.isFinite(n) && n > 0);
  const meetsMinimum = (width: number, height: number) =>
    width >= options.minimum.width - 1 && height >= options.minimum.height - 1;
  const usable = (view: BrowserViewport) =>
    measurable(view) &&
    Number.isFinite(scaleFactor) &&
    scaleFactor > 0 &&
    meetsMinimum(
      (view.width * view.pixelRatio) / scaleFactor,
      (view.height * view.pixelRatio) / scaleFactor,
    );
  const publish = (phase: DesktopLayoutState["phase"], size = state.size) => {
    state = { phase, size };
    options.publish(state);
  };
  const cancel = () => {
    generation++;
    options.cancelFrame(frame);
    options.clearTimer(timer);
    frame = timer = 0;
  };
  const suspend = () => {
    if (disposed) return;
    cancel();
    publish("suspended");
  };
  const refresh = () => {
    if (disposed) return;
    cancel();
    const epoch = generation;
    const deadline = options.now() + 1_200;
    if (!usable(options.readBrowser())) publish("suspended");
    const current = () => !disposed && epoch === generation;
    const nextFrame = (callback: () => void) => {
      frame = options.requestFrame(() => {
        frame = 0;
        callback();
      });
    };
    const retry = () => {
      if (current() && options.readBrowser().visible && options.now() < deadline)
        timer = options.setTimer(verify, 50);
    };
    const verify = () => {
      if (!current()) return;
      timer = 0;
      if (!options.readBrowser().visible) {
        publish("suspended");
        return;
      }
      // Neither a missing IPC response nor a late one may override a newer transition.
      let settled = false;
      const finish = (native: NativeViewport | null) => {
        if (settled || !current()) return;
        settled = true;
        options.clearTimer(timer);
        timer = 0;
        reconcile(native);
      };
      timer = options.setTimer(() => finish(null), 400);
      void options.readNative().then(finish, () => finish(null));
    };
    const reconcile = (native: NativeViewport | null) => {
      if (native?.minimized || native?.visible === false || !options.readBrowser().visible) {
        publish("suspended");
        return;
      }
      if (native && Number.isFinite(native.scaleFactor) && native.scaleFactor > 0)
        scaleFactor = native.scaleFactor;
      // Fractional DPI and window decorations can leave a permanent size discrepancy.
      // After the grace period trust the stable, visible WebView, still enforcing minimums.
      const allowDom =
        !native ||
        (options.now() >= deadline &&
          meetsMinimum(native.width / scaleFactor, native.height / scaleFactor));
      const matches = (view: BrowserViewport) =>
        usable(view) &&
        (allowDom ||
          (Math.abs(view.width * view.pixelRatio - native.width) <= view.pixelRatio &&
            Math.abs(view.height * view.pixelRatio - native.height) <= view.pixelRatio));
      const initial = options.readBrowser();
      if (!matches(initial)) {
        if (state.phase !== "active" || !usable(initial)) publish("restoring");
        retry();
        return;
      }
      if (state.phase === "active") {
        publish("active", { width: initial.width, height: initial.height });
        return;
      }
      publish("restoring");
      let stableFrames = 0;
      const settle = () => {
        if (!current()) return;
        const view = options.readBrowser();
        if (
          !matches(view) ||
          view.width !== initial.width ||
          view.height !== initial.height ||
          view.pixelRatio !== initial.pixelRatio
        ) {
          retry();
          return;
        }
        if (++stableFrames < 2) {
          nextFrame(settle);
          return;
        }
        publish("active", { width: view.width, height: view.height });
      };
      nextFrame(settle);
    };
    nextFrame(verify);
  };
  const initial = options.readBrowser();
  if (usable(initial)) publish("active", { width: initial.width, height: initial.height });
  else publish("suspended");
  return {
    refresh,
    suspend,
    recoverIfStalled() {
      if (disposed || state.phase === "active" || frame || timer) return;
      // The old monitor's scale can make a restored WebView look too small.
      // Either CSS or physical size can trigger a probe. Only reconcile may resume.
      const view = options.readBrowser();
      if (
        measurable(view) &&
        (meetsMinimum(view.width, view.height) ||
          meetsMinimum(view.width * view.pixelRatio, view.height * view.pixelRatio))
      )
        refresh();
    },
    dispose() {
      disposed = true;
      cancel();
    },
  };
}
