import { chromium, expect } from "@playwright/test";
import { createServer } from "vite";
import tailwindcss from "@tailwindcss/vite";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type {} from "./large-lists.fixture";

// The standalone Desktop snapshot does not include the Web client.
const webRoot = resolve(import.meta.dir, "../../web");
const clients = [
  ...(existsSync(webRoot) ? [{ name: "Web", root: webRoot }] : []),
  { name: "Desktop", root: resolve(import.meta.dir, "..") },
];
const browser = await chromium.launch({ headless: true });
try {
  for (const client of clients) {
    const bundle = await Bun.build({
      entrypoints: [resolve(import.meta.dir, "./large-lists.fixture.tsx")],
      target: "browser",
      format: "iife",
      write: false,
      define: { "process.env.NODE_ENV": JSON.stringify("production") },
      plugins: [
        {
          name: "client-file-tree",
          setup(build) {
            if (client.name === "Web") {
              build.onResolve(
                { filter: /^@cloud-machine\/native-client-ui\/components\/FileTree$/ },
                () => ({ path: resolve(client.root, "src/components/FileTree.tsx") }),
              );
            }
          },
        },
      ],
    });
    if (!bundle.success) throw Error(bundle.logs.join("\n"));
    const script = await bundle.outputs[0]!.text();
    const server = await createServer({
      configFile: false,
      root: client.root,
      plugins: [tailwindcss()],
      appType: "custom",
      optimizeDeps: { noDiscovery: true, include: [] },
      server: { middlewareMode: true, hmr: false, watch: null },
    });
    let css: string;
    try {
      css = (await server.transformRequest("/src/app.css?direct"))!.code;
    } finally {
      await server.close();
    }
    for (const touch of [false, true]) {
      const page = await browser.newPage({
        viewport: { width: touch ? 390 : 1280, height: 800 },
        hasTouch: touch,
        isMobile: touch,
      });
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      try {
        await page.route("**/*", (route) =>
          route.request().isNavigationRequest()
            ? route.fulfill({
                contentType: "text/html",
                body: '<meta name="viewport" content="width=device-width"><div id="root"></div>',
              })
            : route.abort(),
        );
        await page.goto("https://large-lists.local/");
        await page.addStyleTag({ content: css });
        await page.addScriptTag({ content: script });
        await page.waitForFunction(() => window.listFixture.ready);
        await page.evaluate(() => window.listFixture.tree());
        const scroller = page.locator("[data-file-tree-rows]");
        const rows = page.locator(".cm-file-tree-item");
        await expect(page.getByTitle("file0000.ts")).toBeVisible();
        await expect(scroller).toHaveAttribute("data-file-tree-rows", "5002");
        expect(await rows.count()).toBeLessThan(80);
        await expect(rows.first()).toHaveCSS("height", touch ? "40px" : "24px");
        const firstGap = await page.evaluate(() => window.listFixture.maxGap);
        await page.getByTitle("folder", { exact: true }).click();
        await expect(page.getByTitle("child.txt")).toBeVisible();
        await page.evaluate(() => {
          window.listFixture.maxGap = 0;
        });
        for (let i = 0; i < 4; i++) {
          const before = await page.evaluate(() => window.listFixture.reads);
          await page.evaluate(() => window.dispatchEvent(new Event("focus")));
          await page.waitForFunction((n) => window.listFixture.reads > n, before);
        }
        const refreshGap = await page.evaluate(() => window.listFixture.maxGap);
        await scroller.evaluate((el) => {
          el.scrollTop = el.scrollHeight;
        });
        const last = page.getByTitle("file4999.ts");
        await expect(last).toBeInViewport();
        await last.click();
        expect(await page.evaluate(() => window.listFixture.opened)).toBe("/project/file4999.ts");
        await page.evaluate(() => window.listFixture.reveal());
        const result = page.locator('[data-git-status="modified"]');
        await expect(result).toBeInViewport();
        await expect(result.getByTitle("未保存")).toHaveCount(1);
        expect(await page.evaluate(() => window.listFixture.revealed)).toBe(1);
        await result.click({ button: "right" });
        await expect(page.getByRole("menuitem", { name: "复制路径" })).toBeVisible();
        await page.keyboard.press("Escape");
        await scroller.evaluate((el) => {
          el.scrollTop = 0;
        });
        await expect(page.getByTitle("child.txt")).toBeInViewport();
        await page.getByTitle("folder", { exact: true }).click();
        await expect(page.getByTitle("child.txt")).toHaveCount(0);
        // The panel can have zero height while switching from search back to the tree.
        await scroller.evaluate(async (el) => {
          el.style.display = "none";
          window.listFixture.reveal();
          await new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          );
        });
        expect(await page.evaluate(() => window.listFixture.revealed)).toBe(1);
        await scroller.evaluate((el) => {
          el.style.display = "";
        });
        await expect(result).toBeInViewport();
        expect(await page.evaluate(() => window.listFixture.revealed)).toBe(2);
        await page.evaluate(() => window.listFixture.patch());
        const pre = page.locator("pre");
        await expect(pre).toContainText("--- /dev/null");
        const patchGap = await page.evaluate(() => window.listFixture.maxGap);
        expect(await pre.locator("span").count()).toBeLessThan(100);
        await pre.evaluate((el) => {
          el.scrollTop = el.scrollHeight;
        });
        await expect(pre.getByText("+end", { exact: true })).toBeInViewport();
        await expect(pre.getByText("+end", { exact: true })).toHaveClass(/text-emerald-500/);
        await page.getByRole("button", { name: "复制全部差异" }).click();
        expect(await page.evaluate(() => window.listFixture.copied)).toBe(true);
        await page.evaluate(() => window.listFixture.shortPatch());
        await expect(pre.getByText("-old", { exact: true })).toBeInViewport();
        await expect(pre.getByText("-old", { exact: true })).toHaveClass(/text-red-400/);
        await page.evaluate(() => window.listFixture.truncated());
        await page.getByRole("button", { name: "复制已加载的差异" }).click();
        await expect(page.getByText("复制失败，请检查剪贴板权限")).toBeVisible();
        expect(errors).toEqual([]);
        console.log(client.name, touch ? "touch" : "mouse", { firstGap, refreshGap, patchGap });
      } finally {
        await page.close();
      }
    }
  }
} finally {
  await browser.close();
}
