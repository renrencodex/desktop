import { INVITATION_POSTER_MAX_BYTES } from "@cloud-machine/platform-api";

// 剪贴板写入需要保留点击手势，JPG 异步编码长时间没有响应时也复用此路径。
export function encodePosterNow(
  canvas: HTMLCanvasElement,
  type: "image/jpeg" | "image/png",
  quality?: number,
): Blob | null {
  const url = canvas.toDataURL(type, quality);
  const prefix = `data:${type};base64,`;
  // 不支持 JPEG 的浏览器可能静默返回 PNG。
  if (!url.startsWith(prefix) || url.length === prefix.length) throw new Error("无法编码海报");
  const binary = atob(url.slice(prefix.length));
  if (binary.length > INVITATION_POSTER_MAX_BYTES) return null;
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type });
}
