import type { InvitationLink, ModelSummary } from "@cloud-machine/client-contracts";
import type { ClipboardWriteRequest, InvitationPosterRequest } from "@cloud-machine/platform-api";
import { chromium, expect, type Page } from "@playwright/test";
import { resolve, sep } from "node:path";

// 使用 Vite 构建产物，确保标题栏、动态导入及海报素材都已打包。所有网络和原生调用均被拦截。
const dist = resolve(import.meta.dir, "../dist");
const origin = "https://desktop.test";
const campaign = {
  id: "campaign",
  tokens: 1000000,
  days: 30,
  endsAt: "2099-01-01T00:00:00.000Z",
} as const;
const rates = { input: 90, cached: 2, output: 360 };
const summary: ModelSummary = {
  enabled: true,
  rates,
  peakRates: rates,
  offPeakRates: rates,
  ratePeriod: "offPeak",
  ratePeriodRemainingMs: 300000,
  availableCents: 500,
  todayNano: 0,
  monthNano: 0,
  remainderNano: 0,
  pendingCents: 0,
  availableTokens: 2000000,
  reservedTokens: 0,
  nextExpiry: null,
  grantedMachineIds: [],
  dailyLimitCents: null,
};
type Scenario = InvitationLink["kind"] | "paused";
type NativeTest = { copied: string; images: InvitationPosterRequest[]; fail: boolean };
declare global {
  interface Window {
    invitationTest: NativeTest;
  }
}

async function mockDesktop(page: Page) {
  await page.addInitScript(() => {
    let id = 0;
    window.invitationTest = { copied: "", images: [], fail: false };
    Object.defineProperty(navigator, "clipboard", { value: undefined });
    Object.defineProperty(window, "ClipboardItem", { value: undefined });
    Object.assign(window, {
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
      __TAURI_INTERNALS__: {
        metadata: {
          currentWindow: { label: "main" },
          currentWebview: { label: "main", windowLabel: "main" },
        },
        transformCallback: () => ++id,
        unregisterCallback() {},
        async invoke(
          command: string,
          args: { request: InvitationPosterRequest | ClipboardWriteRequest },
        ) {
          switch (command) {
            case "secure_storage_get":
              return "mock-session";
            case "plugin:event|listen":
              return ++id;
            case "plugin:window|inner_size":
              return {
                width: innerWidth * devicePixelRatio,
                height: innerHeight * devicePixelRatio,
              };
            case "plugin:window|scale_factor":
              return devicePixelRatio;
            case "plugin:window|is_minimized":
              return false;
            case "clipboard_write":
              if ("text" in args.request) window.invitationTest.copied = args.request.text;
              return;
            case "export_invitation_poster":
              if (window.invitationTest.fail) throw new Error("clipboard unavailable");
              if ("action" in args.request) window.invitationTest.images.push(args.request);
              return;
            default:
              return null;
          }
        },
      },
    });
  });
}

async function check(page: Page, scenario: Scenario) {
  const shareUrl =
    scenario === "domain"
      ? "https://member.example.test/register"
      : "https://example.test/invite/" + "A".repeat(22);
  const errors: string[] = [];
  const requests: string[] = [];
  let claimed = false;
  page.on("pageerror", (error) => errors.push(error.message));
  await mockDesktop(page);
  await page.routeWebSocket("**/*", (socket) => socket.close());
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin) {
      const path = resolve(dist, "." + url.pathname);
      if (!path.startsWith(dist + sep)) return route.abort();
      return route.fulfill({
        path: (await Bun.file(path).exists()) ? path : resolve(dist, "index.html"),
      });
    }
    if (url.origin !== "https://renrencodex.com" || !url.pathname.startsWith("/api/v1/")) {
      errors.push("Unexpected request to " + url.origin);
      return route.abort();
    }
    const headers = {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "GET,PUT,POST,OPTIONS",
      "Access-Control-Allow-Headers": "authorization,content-type,idempotency-key,x-requested-with",
    };
    if (request.method() === "OPTIONS") return route.fulfill({ headers, status: 204 });
    const respond = (json: unknown) => route.fulfill({ headers, json });
    const path = url.pathname.slice("/api/v1".length);
    if (path.startsWith("/registration-invitations") || path === "/compute-coupons/daily-claim") {
      if (request.headers().authorization !== "Bearer mock-user") errors.push("Missing session");
      if (request.method() === "PUT" && request.headers()["x-requested-with"] !== "fetch")
        errors.push("Missing CSRF header");
      if (path.startsWith("/registration-invitations"))
        requests.push(request.method() + " " + path);
    }
    switch (path) {
      case "/auth/desktop/refresh":
        return respond({
          accessToken: "mock-user",
          refreshToken: "mock-session",
          tokenType: "Bearer",
          expiresInSeconds: 7200,
        });
      case "/auth/me":
        return respond({
          id: "user",
          email: "user@example.test",
          displayName: "测试",
          status: "active",
          referralEnabled: scenario === "domain",
        });
      case "/registration-invitations":
        return respond({ campaign: scenario === "paused" ? null : campaign });
      case "/compute-coupons/daily-claim": {
        const day = "2026-12-31";
        if (request.method() === "PUT") {
          expect(request.postDataJSON()).toEqual({ day, campaignId: "01KC3PGAZ8QTSS4DRT1BNXJ005" });
          expect(claimed).toBe(false);
          claimed = true;
          return respond({
            day,
            couponId: "gift",
            tokens: 100000,
            days: 7,
            expiresAt: "2027-01-07T01:00:00.000Z",
            created: true,
          });
        }
        return respond({
          day,
          claimed,
          serverTime: "2026-12-31T01:00:00.000Z",
          resetsAt: "2026-12-31T16:00:00.000Z",
          campaign:
            scenario === "paused"
              ? null
              : {
                  id: "01KC3PGAZ8QTSS4DRT1BNXJ005",
                  tokens: 100000,
                  days: 7,
                  endsAt: campaign.endsAt,
                },
        });
      }
      case "/registration-invitations/link":
        if (scenario === "paused") return route.abort();
        return respond({
          campaign,
          kind: scenario,
          shareUrl,
          rewardedCount: 2,
          totalTokens: 2000000,
        } satisfies InvitationLink);
      case "/machines":
      case "/plans":
      case "/regions":
      case "/cli-store":
        return respond([]);
      case "/compute-coupons":
        return respond(
          claimed
            ? [
                {
                  id: "gift",
                  name: "今日福利",
                  source: "daily_claim",
                  tokens: 100000,
                  available: 100000,
                  used: 0,
                  reserved: 0,
                  status: "available",
                  issuedAt: "2026-12-31T01:00:00.000Z",
                  expiresAt: "2027-01-07T01:00:00.000Z",
                  revokedAt: null,
                },
              ]
            : [],
        );
      case "/model/summary":
        return respond({
          ...summary,
          availableTokens: summary.availableTokens + (claimed ? 100000 : 0),
        });
      default:
        return respond({ items: [], count: 0, unreadCount: 0 });
    }
  });
  await page.goto(origin + "/machines", { waitUntil: "networkidle" });
  const trigger = page.getByRole("button", { name: "邀请注册" });
  const daily = page.getByRole("button", { name: "每日领取", exact: true });
  expect(requests).toEqual(["GET /registration-invitations"]);
  if (scenario === "paused") {
    await expect(trigger).toHaveCount(0);
    await expect(daily).toHaveCount(0);
    expect(errors).toEqual([]);
    return;
  }
  await expect(trigger).toBeVisible();
  await expect(daily).toBeVisible();
  const header = page.locator(".cm-titlebar");
  expect(
    await header.evaluate((bar) => {
      const rect = (selector: string) => bar.querySelector(selector)!.getBoundingClientRect();
      const invite = rect("[data-invitation-trigger]");
      const claim = rect("[data-daily-claim-trigger]");
      const controls = rect(".desktop-window-controls");
      return (
        rect(".cm-command-trigger").right <= claim.left &&
        claim.right <= invite.left &&
        invite.right <= rect('[aria-label="打开帮助文档"]').left &&
        rect('[aria-label="打开用户中心"]').right <= controls.left &&
        controls.right <= innerWidth &&
        bar.scrollWidth <= bar.clientWidth
      );
    }),
  ).toBe(true);

  // 记录打开前的页面状态，等放大窗口触发的异步历史回退完成再检查弹窗。
  const initialState = await page.evaluate(() => history.state);
  const resize = async (wide: boolean) => {
    await page.setViewportSize(wide ? { width: 1280, height: 800 } : { width: 960, height: 600 });
    await expect(page.locator(".cm-app-shell")).toHaveAttribute(
      "data-viewport",
      wide ? "desktop" : "tablet",
    );
    const state = expect.poll(() => page.evaluate(() => history.state));
    if (wide) await state.toEqual(initialState);
    else await state.not.toEqual(initialState);
  };
  await trigger.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("img", { name: "邀请注册二维码" })).toHaveAttribute("width", "306");
  await expect(dialog.getByRole("textbox")).toHaveValue(shareUrl);
  await expect(dialog).toContainText(scenario === "domain" ? "专属推广链接" : "我的邀请链接");
  await expect(dialog.getByRole("button", { name: "查看我的算力券" })).toBeInViewport({ ratio: 1 });
  if (scenario === "domain") {
    await resize(true);
    await expect(dialog.getByRole("textbox")).toHaveValue(shareUrl);
    await resize(false);
  }
  await dialog.getByRole("button", { name: "复制链接" }).click();
  await expect(dialog.getByText("已复制")).toBeVisible();
  expect(await page.evaluate(() => window.invitationTest.copied)).toBe(shareUrl);
  await dialog.getByRole("button", { name: "生成手机海报" }).click();
  const poster = dialog.locator("[data-invitation-poster]");
  await expect(poster).toBeVisible();
  await expect(dialog.getByRole("radio", { name: "游戏创作" })).toBeChecked();
  const initialPoster = await poster.getAttribute("src");
  const template = scenario === "domain" ? "云端开发" : "手机编程";
  if (scenario === "domain") {
    // 模拟繁忙窗口迟迟没有空闲时间，切换模板仍能生成、复制和保存 JPG。
    await page.evaluate(() => {
      const encode = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (callback, type, quality) {
        if (type !== "image/jpeg") encode.call(this, callback, type, quality);
      };
    });
  }
  await dialog.getByRole("radio", { name: template }).check();
  await expect(poster).toBeInViewport({ ratio: 0.99 });
  await expect(poster).not.toHaveAttribute("src", initialPoster!);
  await expect(dialog.getByRole("button", { name: "保存图片" })).toBeInViewport({ ratio: 1 });
  if (scenario === "domain") {
    const original = await poster.getAttribute("src");
    await resize(true);
    await expect(poster).toHaveAttribute("src", original!);
    await resize(false);
  }
  expect(requests.slice(1)).toEqual(Array(3).fill("PUT /registration-invitations/link"));
  const copy = dialog.getByRole("button", { name: "复制图片" });
  await page.evaluate(() => {
    window.invitationTest.fail = true;
  });
  await copy.click();
  await expect(dialog).toContainText("当前无法复制图片，请保存图片。");
  await page.evaluate(() => {
    window.invitationTest.fail = false;
  });
  await copy.click();
  await expect(dialog.getByText("已复制")).toBeVisible();
  await dialog.getByRole("button", { name: "保存图片" }).click();
  await expect(dialog.getByText("已保存", { exact: true })).toBeVisible();
  const result = await poster.evaluate(async (image: HTMLImageElement) => {
    const blob = await (await fetch(image.src)).blob();
    const jpeg = new Uint8Array(await blob.arrayBuffer());
    const actions = window.invitationTest.images.map(({ action, jpegBase64 }) => {
      const data = atob(jpegBase64);
      return data.length === jpeg.length && jpeg.every((b, i) => b === data.charCodeAt(i))
        ? action
        : "mismatch";
    });
    return {
      type: blob.type,
      bytes: blob.size,
      signature: Array.from(jpeg.subarray(0, 3)),
      size: [image.naturalWidth, image.naturalHeight],
      actions,
    };
  });
  expect(result.type).toBe("image/jpeg");
  expect(result.bytes).toBeLessThan(1_000_000);
  expect(result.signature).toEqual([0xff, 0xd8, 0xff]);
  expect(result.size).toEqual([1080, 1920]);
  expect(result.actions).toEqual(["copy", "save"]);
  if (scenario === "domain") await page.goBack();
  else await page.keyboard.press("Escape");
  await expect(dialog.getByRole("button", { name: "生成手机海报" })).toBeFocused();
  await dialog.getByRole("button", { name: "查看我的算力券" }).click();
  await expect(page.getByRole("heading", { name: "我的算力券" })).toBeVisible();
  await expect(page.getByText("剩余算力 · Token")).toBeVisible();
  expect(new URL(page.url()).searchParams.get("returnTo")).toBe("/machines");
  if (scenario === "domain") {
    await page.getByRole("button", { name: "历史券", exact: true }).click();
    await expect(page.getByText("还没有历史券")).toBeVisible();
  } else {
    await page.goBack();
    await expect(page).toHaveURL(origin + "/machines");
  }
  await expect(dialog).not.toBeVisible();
  await daily.click();
  const reward = page.getByRole("dialog", { name: "领取成功" });
  await expect(reward).toContainText("+100,000 Token");
  await reward.getByRole("button", { name: "查看我的算力券" }).click();
  await expect(page.getByRole("button", { name: "可使用", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByRole("article").filter({ hasText: "今日福利" })).toBeFocused();
  expect(new URL(page.url()).searchParams.get("returnTo")).toBe("/machines");
  await expect(page.getByText("2,100,000", { exact: true })).toBeVisible();
  await expect(header.getByRole("button", { name: "今日已领取" })).toBeDisabled();
  await expect(
    page.getByRole("region", { name: "每日领取" }).getByRole("button", { name: "今日已领取" }),
  ).toBeDisabled();
  await page.goBack();
  await expect(page).toHaveURL(origin + "/machines");
  await expect(reward).not.toBeVisible();
  expect(errors).toEqual([]);
}

const browser = await chromium.launch();
try {
  for (const scenario of ["personal", "domain", "paused"] as const) {
    const viewport =
      scenario === "personal" ? { width: 1280, height: 800 } : { width: 960, height: 600 };
    const page = await browser.newPage({
      viewport,
      reducedMotion: "reduce",
      serviceWorkers: "block",
    });
    try {
      await check(page, scenario);
      console.log("PASS Desktop invitation", scenario);
    } finally {
      await page.close();
    }
  }
} finally {
  await browser.close();
}
