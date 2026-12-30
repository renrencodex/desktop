import { create } from "qrcode";

const WIDTH = 1080;
const HEIGHT = 1920;
const CENTER = WIDTH / 2;
const FONT = '"PingFang SC", "Microsoft YaHei", "Noto Sans SC", system-ui, sans-serif';
const INTRO = [
  "给 AI 智能体一台独立的 Linux 云电脑。",
  "和 AI 一起写代码、设计关卡、创造属于自己的游戏。",
  "即使关掉浏览器，任务依然持续运行，",
  "电脑、平板、手机随时接续。",
];

// 部分内嵌浏览器没有 Canvas 圆角矩形，保留直角边框和二维码白底。
function roundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
) {
  ctx.beginPath();
  if (typeof ctx.roundRect === "function") ctx.roundRect(x, y, width, height, radius);
  else ctx.rect(x, y, width, height);
}

function drawArtwork(ctx: CanvasRenderingContext2D, art: HTMLImageElement) {
  ctx.drawImage(art, 0, 0, WIDTH, WIDTH);
  const shade = ctx.createLinearGradient(0, 892, 0, HEIGHT);
  shade.addColorStop(0, "rgba(4, 29, 23, 0)");
  shade.addColorStop(0.18, "#041d17");
  shade.addColorStop(0.65, "#0a2b23");
  shade.addColorStop(1, "#031912");
  ctx.fillStyle = shade;
  ctx.fillRect(0, 892, WIDTH, HEIGHT - 892);

  ctx.strokeStyle = "rgba(247, 207, 125, 0.54)";
  ctx.lineWidth = 2;
  roundedRect(ctx, 16, 16, WIDTH - 32, HEIGHT - 32, 26);
  ctx.stroke();

  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `bold 60px ${FONT}`;
  ctx.fillStyle = "#ffe099";
  ctx.fillText("人人Codex 专属电脑", CENTER, 1065, 640);
  for (const direction of [-1, 1]) {
    ctx.save();
    ctx.translate(CENTER + direction * 340, 1065);
    ctx.scale(direction, 1);
    ctx.fillRect(19, -1, 120, 2);
    ctx.rotate(Math.PI / 4);
    ctx.fillRect(-7, -7, 14, 14);
    ctx.restore();
  }
  ctx.font = `38px ${FONT}`;
  ctx.fillStyle = "#fff7e5";
  INTRO.forEach((line, index) => ctx.fillText(line, CENTER, 1142 + 54 * index, 950));
  ctx.font = `bold 39px ${FONT}`;
  ctx.fillText("长按识别二维码，注册人人Codex", CENTER, 1811, 940);
  ctx.font = "31px system-ui, sans-serif";
  ctx.fillStyle = "#e5c88d";
  ctx.fillText("renrencodex.com", CENTER, 1864);
}

function drawQr(ctx: CanvasRenderingContext2D, shareUrl: string) {
  const { modules } = create(shareUrl, { errorCorrectionLevel: "Q" });
  const side = 400;
  const top = 1358;
  // 每个模块使用整数像素，四周至少留出四个模块的白边，避免缩放二维码造成模糊。
  const cell = Math.floor(side / (modules.size + 8));
  const offset = Math.floor((side - modules.size * cell) / 2);
  ctx.fillStyle = "#fff";
  roundedRect(ctx, CENTER - side / 2, top, side, side, 18);
  ctx.fill();
  ctx.fillStyle = "#000";
  for (let row = 0; row < modules.size; row++) {
    for (let col = 0; col < modules.size; col++) {
      if (modules.get(row, col)) {
        ctx.fillRect(
          CENTER - side / 2 + offset + col * cell,
          top + offset + row * cell,
          cell,
          cell,
        );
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
  art.src = new URL("./invitation-hero.webp", import.meta.url).href;
  await art.decode();
  if (signal.aborted) throw signal.reason;
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  try {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("无法创建海报画布");
    drawArtwork(ctx, art);
    drawQr(ctx, shareUrl);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("无法导出海报");
    return blob;
  } finally {
    canvas.width = canvas.height = 0;
  }
}
