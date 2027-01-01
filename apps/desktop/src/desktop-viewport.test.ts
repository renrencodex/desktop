import { expect, test } from "bun:test";
import {
  createDesktopViewportController,
  type BrowserViewport,
  type NativeViewport,
} from "./desktop-viewport";
import type { DesktopLayoutState } from "@cloud-machine/native-client-ui/lib/desktop-layout-state";

function harness() {
  let browser: BrowserViewport = { width: 1280, height: 800, pixelRatio: 1, visible: true };
  let native: NativeViewport = { width: 1280, height: 800, scaleFactor: 1, minimized: false };
  let read = () => Promise.resolve(native);
  let state: DesktopLayoutState;
  let id = 0;
  let now = 0;
  const frames = new Map<number, () => void>();
  const timers = new Map<number, { at: number; callback: () => void }>();
  const controller = createDesktopViewportController({
    minimum: { width: 960, height: 600 },
    readBrowser: () => browser,
    readNative: () => read(),
    publish: (next) => {
      state = next;
    },
    requestFrame: (callback) => {
      frames.set(++id, callback);
      return id;
    },
    cancelFrame: (key) => {
      frames.delete(key);
    },
    setTimer: (callback, ms) => {
      timers.set(++id, { at: now + ms, callback });
      return id;
    },
    clearTimer: (key) => {
      timers.delete(key);
    },
    now: () => now,
  });
  const flush = async (callbacks: Map<number, () => void>) => {
    const pending = [...callbacks.values()];
    callbacks.clear();
    pending.forEach((callback) => callback());
    await Promise.resolve();
    await Promise.resolve();
  };
  return {
    controller,
    frames,
    timers,
    get state() {
      return state!;
    },
    get now() {
      return now;
    },
    browser(value: Partial<BrowserViewport>) {
      browser = { ...browser, ...value };
    },
    native(value: Partial<NativeViewport>) {
      native = { ...native, ...value };
    },
    reader(value: typeof read) {
      read = value;
    },
    frame: () => flush(frames),
    timer: () => {
      const next = new Map<number, () => void>();
      if (timers.size) now = Math.min(...Array.from(timers.values(), (timer) => timer.at));
      for (const [id, timer] of timers) {
        if (timer.at > now) continue;
        next.set(id, timer.callback);
        timers.delete(id);
      }
      return flush(next);
    },
  };
}

test("early focus cannot accept a tiny WebView; restore needs matching geometry and two frames", async () => {
  const h = harness();
  h.controller.suspend();
  h.browser({ width: 160, height: 60 });
  h.controller.refresh();
  await h.frame();
  expect(h.state.phase).toBe("restoring");
  expect(h.state.size).toEqual({ width: 1280, height: 800 });
  h.browser({ width: 1280, height: 800 });
  await h.timer();
  await h.frame();
  expect(h.state.phase).toBe("restoring");
  await h.frame();
  expect(h.state.phase).toBe("active");
});

test("native minimized state wins even if WebView still reports its old full size", async () => {
  const h = harness();
  h.native({ minimized: true });
  h.controller.refresh();
  await h.frame();
  expect(h.state.phase).toBe("suspended");
  expect(h.frames.size + h.timers.size).toBe(0);
});

test("ordinary focus loss and normal resizing do not suspend the layout", async () => {
  const h = harness();
  h.controller.refresh();
  await h.frame();
  expect(h.state.phase).toBe("active");
  h.browser({ width: 1100 });
  h.native({ width: 1100 });
  h.controller.refresh();
  await h.frame();
  expect(h.state).toEqual({ phase: "active", size: { width: 1100, height: 800 } });
});

test("restoring at the configured narrow width stays valid (not hard-coded to desktop breakpoint)", async () => {
  const h = harness();
  h.controller.suspend();
  h.browser({ width: 960 });
  h.native({ width: 960 });
  h.controller.refresh();
  await h.frame();
  await h.frame();
  await h.frame();
  expect(h.state).toEqual({ phase: "active", size: { width: 960, height: 800 } });
});

test("DPI changes compare physical native dimensions with scaled CSS pixels", async () => {
  const h = harness();
  h.controller.suspend();
  h.browser({ pixelRatio: 2 });
  h.native({ scaleFactor: 2, width: 2560, height: 1600 });
  h.controller.refresh();
  await h.frame();
  await h.frame();
  await h.frame();
  expect(h.state.phase).toBe("active");
  expect(h.state.size).toEqual({ width: 1280, height: 800 });
});

for (const fault of ["stale scale", "timeout"] as const) {
  test(`recovery after moving from 200% to 100% reads the new DPI despite ${fault}`, async () => {
    const h = harness();
    h.browser({ pixelRatio: 2 });
    h.native({ width: 2560, height: 1600, scaleFactor: 2 });
    h.controller.refresh();
    await h.frame();
    h.controller.suspend();
    h.browser({ pixelRatio: 1 });
    const late = Promise.withResolvers<NativeViewport>();
    if (fault === "timeout") h.reader(() => late.promise);
    h.controller.refresh();
    await h.frame();
    for (let i = 0; i < 30 && h.timers.size; i++) await h.timer();
    expect(h.now).toBeGreaterThanOrEqual(1200);
    expect(h.state.phase).not.toBe("active");
    expect(h.frames.size + h.timers.size).toBe(0);

    // No more native focus, resize or scale events arrive. Only the periodic check runs.
    let reads = 0;
    h.reader(async () => {
      reads++;
      return { width: 1280, height: 800, scaleFactor: 1, minimized: false, visible: true };
    });
    h.controller.recoverIfStalled();
    h.controller.recoverIfStalled();
    await h.frame();
    expect(reads).toBe(1);
    await h.frame();
    expect(h.state.phase).toBe("restoring");
    await h.frame();
    expect(h.state).toEqual({ phase: "active", size: { width: 1280, height: 800 } });
    late.resolve({ width: 0, height: 0, minimized: true, scaleFactor: 2 });
    await h.frame();
    expect(h.state.phase).toBe("active");
    expect(h.frames.size + h.timers.size).toBe(0);
  });
}

test("a zoomed WebView can trigger a DPI check without bypassing native minimums", async () => {
  const h = harness();
  h.browser({ pixelRatio: 2 });
  h.native({ width: 2560, height: 1600, scaleFactor: 2 });
  h.controller.refresh();
  await h.frame();
  h.controller.suspend();
  h.browser({ width: 800, height: 500, pixelRatio: 1.25 });
  h.native({ width: 1000, height: 625, scaleFactor: 1.25 });
  h.controller.recoverIfStalled();
  await h.frame();
  for (let i = 0; i < 30 && h.timers.size; i++) await h.timer();
  expect(h.state.phase).toBe("restoring");
  expect(h.frames.size + h.timers.size).toBe(0);
  h.native({ scaleFactor: 1 });
  h.controller.recoverIfStalled();
  await h.frame();
  await h.frame();
  await h.frame();
  expect(h.state).toEqual({ phase: "active", size: { width: 800, height: 500 } });
});

test("a stale native query cannot resume a newer minimize", async () => {
  const h = harness();
  const pending = Promise.withResolvers<NativeViewport>();
  h.reader(() => pending.promise);
  h.controller.refresh();
  await h.frame();
  h.controller.suspend();
  pending.resolve({ width: 1280, height: 800, minimized: false, scaleFactor: 1 });
  await h.frame();
  await h.frame();
  expect(h.state.phase).toBe("suspended");
});

test("a second minimize cancels a partially settled restore", async () => {
  const h = harness();
  h.controller.suspend();
  h.controller.refresh();
  await h.frame();
  await h.frame();
  h.controller.suspend();
  await h.frame();
  expect(h.state.phase).toBe("suspended");
  expect(h.frames.size).toBe(0);
});

test("a failed minimize can reconcile the still-visible window", async () => {
  const h = harness();
  h.controller.suspend();
  h.controller.refresh();
  await h.frame();
  await h.frame();
  await h.frame();
  expect(h.state.phase).toBe("active");
});

test("native read failure falls back to stable usable DOM geometry, never tiny dimensions", async () => {
  const h = harness();
  h.reader(async () => {
    throw Error("IPC");
  });
  h.controller.suspend();
  h.browser({ width: 100 });
  h.controller.refresh();
  await h.frame();
  expect(h.state.phase).toBe("restoring");
  h.browser({ width: 1280 });
  await h.timer();
  await h.frame();
  await h.frame();
  expect(h.state.phase).toBe("active");
});

test("hidden documents and disposal cancel recovery without publishing late results", async () => {
  const h = harness();
  h.browser({ visible: false });
  h.controller.refresh();
  await h.frame();
  expect(h.state.phase).toBe("suspended");
  expect(h.frames.size + h.timers.size).toBe(0);
  h.browser({ visible: true });
  h.controller.refresh();
  await h.frame();
  h.controller.dispose();
  const before = h.state;
  await h.frame();
  h.controller.refresh();
  h.controller.suspend();
  expect(h.state).toBe(before);
  expect(h.frames.size + h.timers.size).toBe(0);
});

test("inconsistent dimensions stop polling at the deadline and require a fresh event", async () => {
  const h = harness();
  h.controller.suspend();
  h.browser({ width: 100 });
  h.controller.refresh();
  await h.frame();
  for (let i = 0; i < 30; i++) await h.timer();
  expect(h.state.phase).not.toBe("active");
  expect(h.frames.size + h.timers.size).toBe(0);
  h.browser({ width: 1280 });
  h.controller.refresh();
  await h.frame();
  await h.frame();
  await h.frame();
  expect(h.state.phase).toBe("active");
});

test("a persistent three-pixel mismatch settles on a visible stable WebView without another event", async () => {
  const h = harness();
  h.controller.suspend();
  h.native({ width: 1283 });
  h.controller.refresh();
  await h.frame();
  for (let i = 0; i < 24; i++) await h.timer();
  expect(h.now).toBe(1200);
  expect(h.state.phase).toBe("restoring");
  await h.frame();
  expect(h.state.phase).toBe("restoring");
  await h.frame();
  expect(h.state).toEqual({ phase: "active", size: { width: 1280, height: 800 } });
  expect(h.frames.size + h.timers.size).toBe(0);
});

test("a stuck native read times out and a late result cannot undo recovery", async () => {
  const h = harness();
  const pending = Promise.withResolvers<NativeViewport>();
  h.reader(() => pending.promise);
  h.controller.suspend();
  h.controller.refresh();
  await h.frame();
  expect(h.timers.size).toBe(1);
  await h.timer();
  expect(h.now).toBe(400);
  await h.frame();
  await h.frame();
  expect(h.state.phase).toBe("active");
  pending.resolve({ width: 0, height: 0, minimized: true, scaleFactor: 1 });
  await h.frame();
  expect(h.state.phase).toBe("active");
  expect(h.timers.size).toBe(0);
});

test("recovery checks respect hidden native windows and resume after a missed restore event", async () => {
  const h = harness();
  h.native({ visible: false });
  h.controller.refresh();
  await h.frame();
  expect(h.state.phase).toBe("suspended");
  h.controller.recoverIfStalled();
  await h.frame();
  expect(h.state.phase).toBe("suspended");
  h.native({ visible: true });
  h.controller.recoverIfStalled();
  await h.frame();
  await h.frame();
  await h.frame();
  expect(h.state.phase).toBe("active");
  h.controller.recoverIfStalled();
  expect(h.frames.size + h.timers.size).toBe(0);
});

test("DOM fallback never accepts a tiny or hidden viewport during settling", async () => {
  for (const view of [{ width: 180 }, { visible: false }]) {
    const h = harness();
    h.controller.suspend();
    h.native({ width: 1283 });
    h.controller.refresh();
    await h.frame();
    for (let i = 0; i < 24; i++) await h.timer();
    await h.frame();
    h.browser(view);
    await h.frame();
    h.controller.recoverIfStalled();
    expect(h.state.phase).not.toBe("active");
    expect(h.frames.size + h.timers.size).toBe(0);
  }
});

test("a stable stale WebView cannot resume when the native window is still tiny", async () => {
  const h = harness();
  h.controller.suspend();
  h.native({ width: 160, height: 60 });
  h.controller.refresh();
  await h.frame();
  for (let i = 0; i < 25; i++) await h.timer();
  await h.frame();
  await h.frame();
  expect(h.state.phase).not.toBe("active");
  h.native({ width: 1280, height: 800 });
  h.controller.recoverIfStalled();
  await h.frame();
  await h.frame();
  await h.frame();
  expect(h.state.phase).toBe("active");
});
