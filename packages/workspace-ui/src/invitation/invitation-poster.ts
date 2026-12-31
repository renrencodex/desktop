import { INVITATION_POSTER_MAX_BYTES } from "@cloud-machine/platform-api";
import { create } from "qrcode";
import { encodePosterNow } from "./poster-canvas";

const WIDTH = 1080;
const HEIGHT = 1920;
const ASYNC_ENCODE_WAIT_MS = 500;

// 坐标以导出的 1080 × 1920 画布为准，只取模板白框内侧，不覆盖边框。
const templates = {
  game: {
    src: new URL("./invitation-poster-template.png", import.meta.url).href,
    qr: { x: 340, y: 1358, side: 400 },
  },
  mobile: {
    src: new URL("./invitation-poster-template-mobile.png", import.meta.url).href,
    qr: { x: 664, y: 1480, side: 348 },
  },
  cloud: {
    src: new URL("./invitation-poster-template-cloud.png", import.meta.url).href,
    qr: { x: 664, y: 1504, side: 348 },
  },
};
export type PosterTemplate = keyof typeof templates;

function drawQr(
  ctx: CanvasRenderingContext2D,
  shareUrl: string,
  { x, y, side }: { x: number; y: number; side: number },
) {
  const { modules } = create(shareUrl, { errorCorrectionLevel: "Q" });
  // 使用整数像素居中绘制，四周至少留出四个模块的白边。
  const cell = Math.floor(side / (modules.size + 8));
  const offset = Math.floor((side - modules.size * cell) / 2);
  const left = x + offset;
  const top = y + offset;
  ctx.fillStyle = "#000";
  for (let row = 0; row < modules.size; row++) {
    for (let col = 0; col < modules.size; col++) {
      if (modules.get(row, col)) {
        ctx.fillRect(left + col * cell, top + row * cell, cell, cell);
      }
    }
  }
}

async function encodeJpeg(canvas: HTMLCanvasElement, quality: number, signal: AbortSignal) {
  // Chromium 可能将 toBlob 排到数秒后的空闲时段。只在超时时同步编码当前款。
  const encoded = await new Promise<Blob | null | undefined>((resolve) => {
    const timer = window.setTimeout(() => resolve(undefined), ASYNC_ENCODE_WAIT_MS);
    canvas.toBlob(
      (blob) => {
        window.clearTimeout(timer);
        resolve(blob);
      },
      "image/jpeg",
      quality,
    );
  });
  if (signal.aborted) throw signal.reason;
  if (encoded === undefined) return encodePosterNow(canvas, "image/jpeg", quality);
  // 不支持指定格式的画布可能回退成 PNG，不能把它当作 JPG 保存。
  if (!encoded || encoded.type !== "image/jpeg" || !encoded.size)
    throw new Error("无法导出 JPG 海报");
  return encoded.size <= INVITATION_POSTER_MAX_BYTES ? encoded : null;
}

export async function generateInvitationPoster(
  shareUrl: string,
  signal: AbortSignal,
  template: PosterTemplate = "game",
): Promise<Blob> {
  if (signal.aborted) throw signal.reason;
  const { src, qr } = templates[template];
  const art = new Image();
  art.src = src;
  await art.decode();
  if (signal.aborted) throw signal.reason;
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  try {
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("无法创建海报画布");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, WIDTH, HEIGHT);
    ctx.drawImage(art, 0, 0, WIDTH, HEIGHT);
    drawQr(ctx, shareUrl, qr);
    for (const quality of [0.9, 0.75]) {
      const jpeg = await encodeJpeg(canvas, quality, signal);
      if (jpeg) return jpeg;
    }
    throw new Error("海报超过 3 MB");
  } finally {
    canvas.width = canvas.height = 0;
  }
}
