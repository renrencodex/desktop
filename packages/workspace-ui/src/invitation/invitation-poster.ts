import { INVITATION_POSTER_MAX_BYTES } from "@cloud-machine/platform-api";
import { create } from "qrcode";

const WIDTH = 1080;
const HEIGHT = 1920;

function drawQr(ctx: CanvasRenderingContext2D, shareUrl: string) {
  const { modules } = create(shareUrl, { errorCorrectionLevel: "Q" });
  // 模板已包含白框。按 1080 × 1920 导出坐标居中绘制黑色模块，保留至少四个模块的白边。
  const side = 400;
  const cell = Math.floor(side / (modules.size + 8));
  const offset = Math.floor((side - modules.size * cell) / 2);
  const left = (WIDTH - side) / 2 + offset;
  const top = 1358 + offset;
  ctx.fillStyle = "#000";
  for (let row = 0; row < modules.size; row++) {
    for (let col = 0; col < modules.size; col++) {
      if (modules.get(row, col)) {
        ctx.fillRect(left + col * cell, top + row * cell, cell, cell);
      }
    }
  }
}

export async function generateInvitationPoster(
  shareUrl: string,
  signal: AbortSignal,
): Promise<Blob> {
  if (signal.aborted) throw signal.reason;
  const art = new Image();
  art.src = new URL("./invitation-poster-template.png", import.meta.url).href;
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
    drawQr(ctx, shareUrl);
    for (const quality of [0.9, 0.75]) {
      const jpeg = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", quality),
      );
      if (signal.aborted) throw signal.reason;
      // 不支持指定格式的画布可能回退成 PNG，不能把它当作 JPG 保存。
      if (!jpeg || jpeg.type !== "image/jpeg" || !jpeg.size) throw new Error("无法导出 JPG 海报");
      if (jpeg.size <= INVITATION_POSTER_MAX_BYTES) return jpeg;
    }
    throw new Error("海报超过 3 MB");
  } finally {
    canvas.width = canvas.height = 0;
  }
}
