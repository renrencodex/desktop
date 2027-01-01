import { expect, test } from "bun:test";
import type { DesktopUiPulse } from "@cloud-machine/platform-api";
import { setDesktopLayoutState } from "@cloud-machine/native-client-ui/lib/desktop-layout-state";
import { bindDesktopUiMonitor } from "./desktop-ui-monitor";

function harness(send?: (pulse: DesktopUiPulse) => Promise<void>) {
  const pulses: DesktopUiPulse[] = [];
  let now = 0;
  let recoveries = 0;
  let tick: (() => void) | undefined;
  const document = Object.assign(new EventTarget(), {
    hidden: false,
    hasFocus: () => true,
    querySelectorAll: (selector: string) =>
      (selector === "[data-diff-lines]" ? ["200000", "5", "private"] : ["-1", "5000"]).map(
        (count) => ({ getAttribute: () => count, textContent: "private" }),
      ),
  });
  const view = {
    document,
    performance: { now: () => now },
    setInterval(callback: () => void) {
      tick = callback;
      return 1;
    },
    clearInterval() {
      tick = undefined;
    },
  } as unknown as Window;
  const monitor = bindDesktopUiMonitor(
    view,
    async (pulse) => {
      pulses.push(pulse);
      await send?.(pulse);
    },
    () => recoveries++,
  );
  return {
    monitor,
    pulses,
    get recoveries() {
      return recoveries;
    },
    async hide(hidden: boolean) {
      document.hidden = hidden;
      document.dispatchEvent(new Event("visibilitychange"));
      await Bun.sleep(0);
    },
    async advance(ms: number) {
      now += ms;
      tick?.();
      await Bun.sleep(0);
    },
  };
}

test("UI diagnostics only send counts, state and timer lag, without reporting background delays", async () => {
  const h = harness();
  try {
    await h.advance(6500);
    expect(h.pulses.at(-1)).toEqual({
      phase: "active",
      lagMs: 2500,
      diffLines: 200000,
      treeRows: 5000,
    });
    await h.hide(true);
    await h.advance(60_000);
    expect(h.pulses.at(-1)).toEqual({ phase: "hidden", lagMs: 0, diffLines: 0, treeRows: 0 });
    expect(h.recoveries).toBe(1);
    await h.hide(false);
    expect(h.pulses.at(-1)?.lagMs).toBe(0);
    setDesktopLayoutState({ phase: "suspended", size: null });
    expect(h.pulses.at(-1)?.phase).toBe("suspended");
    await h.advance(20_000);
    expect(h.pulses.at(-1)?.lagMs).toBe(0);
  } finally {
    h.monitor.dispose();
    setDesktopLayoutState({ phase: "active", size: null });
  }
  const count = h.pulses.length;
  await h.advance(5000);
  await h.hide(true);
  expect(h.pulses).toHaveLength(count);
});

test("a stalled native call coalesces pulses and preserves the fatal UI signal", async () => {
  const first = Promise.withResolvers<void>();
  const h = harness(() => first.promise);
  try {
    for (let i = 0; i < 8; i++) await h.advance(4000);
    h.monitor.failed();
    expect(h.pulses).toHaveLength(1);
    first.reject(new Error("unavailable"));
    await Bun.sleep(0);
    expect(h.pulses.map((pulse) => pulse.phase)).toEqual(["active", "failed"]);
  } finally {
    h.monitor.dispose();
  }
});
