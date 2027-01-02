/** Clipboard content only ever comes from a user-initiated paste. Never dereference HTML or URLs. */
const MAX_BYTES = 7 * 1024 * 1024;
const MAX_PIXELS = 16_000_000;
const formats = ["image/png", "image/jpeg", "image/webp"];
const SIZE_ERROR = "每张图片最多 7 MiB、1600 万像素，请缩小后再粘贴";
const FORMAT_ERROR = "请粘贴有效的静态 PNG、JPEG 或 WebP 图片";
const READ_ERROR = "无法读取剪贴板中的图片，请重新复制后粘贴";

export class TerminalImageError extends Error {}

export type NativeImageReader = () => Promise<Uint8Array<ArrayBuffer> | null>;
export type TerminalClipboard = { images: Blob[] } | { text: string };

/** Snapshot the files synchronously, before the paste event's data store is cleared. */
export function clipboardImages(data: DataTransfer): File[] {
  const files = Array.from(data.files ?? []);
  if (!files.length) {
    for (const item of Array.from(data.items ?? [])) {
      if (item.kind !== "file") continue;
      const file = item.getAsFile();
      if (file) files.push(file);
    }
  }
  return files.filter(
    (file) => file.type.startsWith("image/") || /\.(png|jpe?g|webp)$/i.test(file.name),
  );
}

async function readClipboardBitmap(read: NativeImageReader): Promise<Blob | null> {
  try {
    const bytes = await read();
    return bytes ? new Blob([bytes], { type: "image/png" }) : null;
  } catch (error) {
    if ((error as { code?: unknown })?.code === "invalid_value")
      throw new TerminalImageError(SIZE_ERROR);
    return null;
  }
}

/** Pick one representation per item. Never fall back to alternative text for a known image. */
export async function readTerminalClipboard(
  clipboard: Clipboard | undefined,
  options: { nativeImage?: NativeImageReader; imagesOnly: boolean; signal: AbortSignal },
): Promise<TerminalClipboard> {
  const { imagesOnly, nativeImage, signal } = options;
  signal.throwIfAborted();
  // An empty trusted event on WebKit can still have a system bitmap. On
  // Chromium a plain-text paste of an image can also deliver an empty event.
  if (imagesOnly && nativeImage) {
    const image = await readClipboardBitmap(nativeImage);
    return { images: image ? [image] : [] };
  }
  let items: ClipboardItem[] = [];
  if (clipboard?.read) {
    try {
      items = await clipboard.read();
    } catch {
      // Some WebViews only support the older readText API.
    }
  }
  signal.throwIfAborted();
  const images: Blob[] = [];
  for (const item of items) {
    const type =
      formats.find((format) => item.types.includes(format)) ??
      item.types.find((format) => format.startsWith("image/"));
    if (type) {
      signal.throwIfAborted();
      try {
        images.push(await item.getType(type));
      } catch {
        throw new TerminalImageError(READ_ERROR);
      }
    }
  }
  if (images.length || imagesOnly) return { images };
  const text = items.find((item) => item.types.includes("text/plain"));
  if (text) return { text: await (await text.getType("text/plain")).text() };
  if (nativeImage) {
    const image = await readClipboardBitmap(nativeImage);
    if (image) return { images: [image] };
  }
  signal.throwIfAborted();
  return { text: (await clipboard?.readText?.()) ?? "" };
}

function checkPixels(width: number, height: number) {
  if (!width || !height) throw new TerminalImageError(FORMAT_ERROR);
  if (width * height > MAX_PIXELS) throw new TerminalImageError(SIZE_ERROR);
}

// Bound the dimensions before asking the browser to allocate decoded pixels. Reject
// animated containers even when the browser would happily show their first frame.
function inspectImage(view: DataView): "png" | "jpg" | "webp" {
  const end = view.byteLength;
  if (
    end >= 33 &&
    view.getUint32(0) === 0x89504e47 &&
    view.getUint32(4) === 0x0d0a1a0a &&
    view.getUint32(12) === 0x49484452
  ) {
    checkPixels(view.getUint32(16), view.getUint32(20));
    for (let pos = 8; pos + 12 <= end; pos += view.getUint32(pos) + 12) {
      const chunk = view.getUint32(pos + 4);
      if (chunk === 0x6163544c) break; // acTL
      if (chunk === 0x49444154) return "png"; // IDAT
    }
  } else if (end >= 12 && view.getUint16(0) === 0xffd8) {
    let pos = 2;
    while (pos + 9 <= end && view.getUint8(pos) === 0xff) {
      while (pos < end && view.getUint8(pos) === 0xff) pos++;
      if (pos + 8 > end) break;
      const marker = view.getUint8(pos++);
      if (marker === 0xda || marker === 0xd9) break;
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        checkPixels(view.getUint16(pos + 5), view.getUint16(pos + 3));
        return "jpg";
      }
      const length = view.getUint16(pos);
      if (length < 2) break;
      pos += length;
    }
  } else if (end >= 25 && view.getUint32(0) === 0x52494646 && view.getUint32(8) === 0x57454250) {
    const chunk = view.getUint32(12);
    if (chunk === 0x56503858 && end >= 30 && !(view.getUint8(20) & 2)) {
      // VP8X without animation
      checkPixels((view.getUint32(24, true) & 0xffffff) + 1, (view.getUint32(26, true) >>> 8) + 1);
      return "webp";
    }
    if (chunk === 0x5650384c) {
      // VP8L
      const packed = view.getUint32(21, true);
      checkPixels((packed & 0x3fff) + 1, ((packed >>> 14) & 0x3fff) + 1);
      return "webp";
    }
    if (chunk === 0x56503820 && end >= 30) {
      // VP8
      checkPixels(view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff);
      return "webp";
    }
  }
  throw new TerminalImageError(FORMAT_ERROR);
}

/** Read once into an immutable snapshot, even if a clipboard file is later changed. */
export async function prepareClipboardImage(source: Blob) {
  if (source.size > MAX_BYTES) throw new TerminalImageError(SIZE_ERROR);
  const bytes = await source.arrayBuffer().catch(() => {
    throw new TerminalImageError(READ_ERROR);
  });
  if (bytes.byteLength > MAX_BYTES) throw new TerminalImageError(SIZE_ERROR);
  const extension = inspectImage(new DataView(bytes));
  const blob = new Blob([bytes], {
    type: extension === "jpg" ? "image/jpeg" : `image/${extension}`,
  });
  try {
    if (typeof createImageBitmap === "function") {
      const image = await createImageBitmap(blob);
      try {
        checkPixels(image.width, image.height);
      } finally {
        image.close();
      }
    } else {
      const image = new Image();
      image.src = URL.createObjectURL(blob);
      try {
        await image.decode();
        checkPixels(image.naturalWidth, image.naturalHeight);
      } finally {
        URL.revokeObjectURL(image.src);
      }
    }
  } catch (error) {
    if (error instanceof TerminalImageError) throw error;
    throw new TerminalImageError(FORMAT_ERROR);
  }
  return { blob, extension };
}
