import { expect, mock, test } from "bun:test";

import {
  clipboardImages,
  prepareClipboardImage,
  readTerminalClipboard,
  TerminalImageError,
} from "./terminal-clipboard";
import {
  imageUploadError,
  uploadTerminalImages,
  type TerminalImageHost,
} from "./terminal-image-upload";

function png() {
  return Uint8Array.from(
    atob(
      "iVBORw0KGgoAAAANSUhEUgAAABgAAAAKCAYAAACuaZ5oAAAALElEQVR4AeyQoQ0AAAzCFj6Z2v8XMoOfQg0SUtmk6CEdLw2iDRGcaZPoQaIFAAD//4LaiVQAAAAGSURBVAMA45QyGQGpaSUAAAAASUVORK5CYII=",
    ),
    (ch) => ch.charCodeAt(0),
  );
}

function options() {
  return { imagesOnly: false, signal: new AbortController().signal };
}

test("剪贴板事件从 items 获取文件，不解析 HTML、URL 或本机文字路径", () => {
  const file = new File([png()], "file.png");
  const foreign = mock(() => {
    throw new Error("unexpected file read");
  });
  const data = {
    items: [
      { kind: "string", type: "text/html", getAsFile: foreign },
      { kind: "file", getAsFile: () => file },
      { kind: "file", getAsFile: () => null },
    ],
  } as unknown as DataTransfer;
  expect(clipboardImages(data)).toEqual([file]);
  expect(foreign).not.toHaveBeenCalled();
});

test("菜单粘贴同一项只取一种图片，多项依次保留，不混入伴随的文字", async () => {
  const readText = mock(async () => "wrong");
  const getType = mock(async (type: string) => new Blob(["image"], { type }));
  const clipboard = {
    read: async () => [
      { types: ["text/plain", "image/webp", "image/png"], getType },
      { types: ["image/jpeg"], getType },
    ],
    readText,
  } as unknown as Clipboard;
  const result = await readTerminalClipboard(clipboard, options());
  expect("images" in result && result.images.map((image) => image.type)).toEqual([
    "image/png",
    "image/jpeg",
  ]);
  expect(getType).toHaveBeenCalledTimes(2);
  getType.mockRejectedValueOnce(new Error("private clipboard data"));
  await expect(readTerminalClipboard(clipboard, options())).rejects.toThrow(
    "无法读取剪贴板中的图片",
  );
  expect(readText).not.toHaveBeenCalled();
});

test("原生补读只读取位图，保留只支持 readText 的菜单粘贴", async () => {
  const readText = mock(async () => "hello\n");
  const clipboard = {
    read: async () => {
      throw new Error("denied");
    },
    readText,
  } as unknown as Clipboard;
  expect(await readTerminalClipboard(clipboard, { ...options(), imagesOnly: true })).toEqual({
    images: [],
  });
  expect(readText).not.toHaveBeenCalled();
  const nativeImage = mock(async () => png());
  const result = await readTerminalClipboard(clipboard, { ...options(), nativeImage });
  expect("images" in result && result.images[0]?.type).toBe("image/png");
  expect(readText).not.toHaveBeenCalled();
  await expect(
    readTerminalClipboard(clipboard, {
      ...options(),
      nativeImage: async () => {
        throw { code: "invalid_value" };
      },
    }),
  ).rejects.toThrow("7 MiB");
  expect(await readTerminalClipboard(clipboard, options())).toEqual({ text: "hello\n" });
  expect(readText).toHaveBeenCalledTimes(1);
});

test("取消后不再使用备用接口读取系统剪贴板", async () => {
  const controller = new AbortController();
  const readText = mock(async () => "wrong");
  const nativeImage = mock(async () => png());
  const clipboard = {
    read: async () => {
      controller.abort();
      throw new Error("cancelled");
    },
    readText,
  } as unknown as Clipboard;
  await expect(
    readTerminalClipboard(clipboard, { imagesOnly: false, signal: controller.signal, nativeImage }),
  ).rejects.toThrow();
  expect(readText).not.toHaveBeenCalled();
  expect(nativeImage).not.toHaveBeenCalled();
});

test("损坏、伪造、动画、超出限制的图片不会进入上传", async () => {
  const animated = png();
  animated.set(new TextEncoder().encode("acTL"), 37);
  const huge = png();
  new DataView(huge.buffer).setUint32(16, 4_000_000);
  const webp = new Uint8Array(30);
  webp.set(new TextEncoder().encode("RIFF....WEBPVP8X"));
  webp[20] = 2;
  const decode = mock(async () => {
    throw new Error("corrupt");
  });
  await withDecoder(decode, async () => {
    for (const bytes of [
      new Uint8Array(),
      new TextEncoder().encode("<svg/>"),
      animated,
      webp,
      huge,
      new Uint8Array(7 * 1024 * 1024 + 1),
    ]) {
      await expect(
        prepareClipboardImage(new Blob([bytes], { type: "image/png" })),
      ).rejects.toBeInstanceOf(TerminalImageError);
    }
    expect(decode).not.toHaveBeenCalled();
    await expect(prepareClipboardImage(new Blob([png()]))).rejects.toThrow("有效的静态");
    expect(decode).toHaveBeenCalledTimes(1);
  });
});

async function withDecoder(decode: () => Promise<unknown>, run: () => Promise<void>) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "createImageBitmap");
  Object.defineProperty(globalThis, "createImageBitmap", { value: decode, configurable: true });
  try {
    await run();
  } finally {
    if (original) Object.defineProperty(globalThis, "createImageBitmap", original);
    else Reflect.deleteProperty(globalThis, "createImageBitmap");
  }
}

const cache = "/root/.cache/renrencodex/clipboard";
const day = 24 * 60 * 60 * 1000;
const filename = () => `rr-paste-v1-${crypto.randomUUID()}.png`;

function fixture() {
  const entries: { name: string; size: number; mtime: number; type: string }[] = [];
  const removed: string[] = [];
  const sent: string[] = [];
  const controller = new AbortController();
  const state = {
    redirect: false,
    collision: false,
    abort: false,
    started: false,
    replaced: "",
    deny: false,
  };
  let finish!: () => void;
  const closed = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const mkdir = mock(() => {});
  const committed = mock(() => {});
  const host: TerminalImageHost = {
    createRpc: () => ({
      connect: async () => {},
      call: async (method, params) => {
        const { path, recursive } = params as { path: string; recursive?: boolean };
        const file = entries.find((entry) => path === cache + "/" + entry.name);
        switch (method) {
          case "fs.resolve":
            if (state.deny) throw new Error("private");
            if (state.redirect) return { canonicalPath: "/etc", exists: true, type: "directory" };
            return file || (state.started && state.collision)
              ? { canonicalPath: path, exists: true, type: "file" }
              : { canonicalPath: path, exists: false };
          case "fs.mkdir":
            expect({ path, recursive }).toEqual({ path: cache, recursive: true });
            return mkdir();
          case "fs.list":
            return { entries };
          case "fs.stat":
            return {
              exists: true,
              type: "file",
              size: file?.size ?? 10,
              mtime: file && state.replaced !== file.name ? file.mtime : 2 * day,
            };
          case "fs.remove":
            if (recursive !== false) throw new Error("unexpected recursive delete");
            removed.push(path);
            return {};
          default:
            throw new Error(method);
        }
      },
      close: finish,
    }),
    createUpload: async () => ({
      upload: async ({ beforeCommit, blob }) => {
        state.started = true;
        await beforeCommit?.();
        committed();
        if (state.abort) controller.abort();
        return blob.size;
      },
      close: () => {},
    }),
  };
  const run = () =>
    withDecoder(
      async () => ({ width: 24, height: 10, close() {} }),
      () =>
        uploadTerminalImages(
          host,
          [new Blob([png()])],
          controller.signal,
          () => {},
          (path) => sent.push(path),
        ),
    );
  return { run, entries, removed, sent, state, closed, mkdir, committed };
}

test("缓存清理仅移除已过期且未变动的专用文件，不按客户端时间清理", async () => {
  const f = fixture();
  const old = { name: filename(), type: "file", mtime: day - 1, size: 123 };
  f.state.replaced = filename();
  f.entries.push(
    old,
    { ...old, name: "my-image.png" },
    { ...old, name: filename(), type: "symlink" },
    { ...old, name: filename(), mtime: day },
    { ...old, name: filename(), mtime: 0 },
    { ...old, name: "../" + filename() },
    { ...old, name: f.state.replaced },
  );
  await f.run();
  await f.closed;
  expect(f.mkdir).toHaveBeenCalledTimes(1);
  expect(f.sent).toHaveLength(1);
  expect(f.removed).toEqual([cache + "/" + old.name]);
});

for (const failure of ["redirect", "collision", "deny", "abort"] as const) {
  test(`缓存路径重定向、提交冲突、沙箱拒绝或取消不回填路径 · ${failure}`, async () => {
    const f = fixture();
    f.state[failure] = true;
    await expect(f.run()).rejects.toThrow();
    await f.closed;
    expect(f.committed).toHaveBeenCalledTimes(failure === "abort" ? 1 : 0);
    expect(f.sent).toEqual([]);
    expect(f.removed).toEqual([]);
  });
}

test("只输出受控错误文案", () => {
  expect(imageUploadError({ code: "FS_FORBIDDEN" })).toContain("资源管理器");
  expect(imageUploadError(new Error("secret"))).not.toContain("secret");
  expect(imageUploadError({ code: "FS_NO_SPACE", message: "private" })).toContain("磁盘空间不足");
});
