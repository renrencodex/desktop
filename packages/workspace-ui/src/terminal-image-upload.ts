import {
  CMP_METHODS,
  fsListResultSchema,
  fsResolveResultSchema,
  fsStatResultSchema,
} from "@cloud-machine/client-contracts";
import type { BinaryFileUploadSession } from "./binary-file-upload";
import { FILE_UPLOAD_ERROR_MESSAGES } from "./file-upload-errors";
import { prepareClipboardImage, TerminalImageError } from "./terminal-clipboard";

const CACHE = "/root/.cache/renrencodex/clipboard";
const EXPIRES_MS = 24 * 60 * 60 * 1000;
const GENERATED_IMAGE =
  /^rr-paste-v1-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(png|jpg|webp)$/;

interface ImageRpc {
  connect(): Promise<void>;
  call(method: string, params: unknown, options: { signal: AbortSignal }): Promise<unknown>;
  close(): void;
}

export interface TerminalImageHost {
  createRpc(): ImageRpc;
  createUpload(signal: AbortSignal): Promise<Pick<BinaryFileUploadSession, "upload" | "close">>;
}

export function imageUploadError(error: unknown): string {
  if (error instanceof TerminalImageError) return error.message;
  const code = (error as { code?: string } | null)?.code;
  if (code === "FS_FORBIDDEN" || code === "FS_NOT_DIRECTORY")
    return "无法访问云电脑的图片缓存目录，请用资源管理器上传图片，再粘贴云端文件路径";
  if (code && Object.hasOwn(FILE_UPLOAD_ERROR_MESSAGES, code))
    return FILE_UPLOAD_ERROR_MESSAGES[code as keyof typeof FILE_UPLOAD_ERROR_MESSAGES];
  return "图片上传失败，请检查云电脑的连接和缓存目录权限后重试";
}

async function resolve(rpc: ImageRpc, path: string, signal: AbortSignal) {
  const result = fsResolveResultSchema.parse(
    await rpc.call(CMP_METHODS.FS_RESOLVE, { path }, { signal }),
  );
  if (result.canonicalPath !== path) throw new TerminalImageError("图片缓存路径异常，已停止上传");
  return result;
}

async function cleanExpired(rpc: ImageRpc, fresh: string, signal: AbortSignal) {
  // Compare times on the VM, not the user's potentially skewed local clock.
  const now = fsStatResultSchema.parse(
    await rpc.call(CMP_METHODS.FS_STAT, { path: fresh }, { signal }),
  );
  if (!now.exists || now.type !== "file" || !now.mtime) return;
  const cutoff = now.mtime - EXPIRES_MS;
  const { entries } = fsListResultSchema.parse(
    await rpc.call(CMP_METHODS.FS_LIST, { path: CACHE }, { signal }),
  );
  const expired = entries.filter(
    (entry) =>
      entry.type === "file" &&
      entry.mtime > 0 &&
      entry.mtime < cutoff &&
      GENERATED_IMAGE.test(entry.name),
  );
  // Bounded, non-recursive cleanup. Never follow a redirected cache directory or file.
  for (const entry of expired.slice(0, 16)) {
    signal.throwIfAborted();
    const path = `${CACHE}/${entry.name}`;
    if (path === fresh || (await resolve(rpc, path, signal)).type !== "file") continue;
    const current = fsStatResultSchema.parse(
      await rpc.call(CMP_METHODS.FS_STAT, { path }, { signal }),
    );
    if (current.type !== "file" || current.size !== entry.size || current.mtime !== entry.mtime)
      continue;
    await rpc.call(CMP_METHODS.FS_REMOVE, { path, recursive: false }, { signal });
  }
}

export async function uploadTerminalImages(
  host: TerminalImageHost,
  images: Blob[],
  signal: AbortSignal,
  onProgress: (index: number, percent: number) => void,
  onUploaded: (path: string) => void,
) {
  const rpc = host.createRpc();
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    rpc.close();
  };
  signal.addEventListener("abort", close, { once: true });
  let upload: Awaited<ReturnType<TerminalImageHost["createUpload"]>> | undefined;
  let fresh: string | undefined;
  try {
    for (const [index, source] of images.entries()) {
      signal.throwIfAborted();
      onProgress(index, 0);
      signal.throwIfAborted();
      const { blob, extension } = await prepareClipboardImage(source);
      signal.throwIfAborted();
      if (!upload) {
        await rpc.connect();
        const dir = await resolve(rpc, CACHE, signal);
        if (!dir.exists)
          await rpc.call(CMP_METHODS.FS_MKDIR, { path: CACHE, recursive: true }, { signal });
        else if (dir.type !== "directory") throw new TerminalImageError("图片缓存目录不可用");
        signal.throwIfAborted();
        upload = await host.createUpload(signal);
      }
      const path = `${CACHE}/rr-paste-v1-${crypto.randomUUID()}.${extension}`;
      const ensureUnused = async () => {
        signal.throwIfAborted();
        if ((await resolve(rpc, path, signal)).exists)
          throw new TerminalImageError("图片缓存路径已被占用，请重新粘贴");
      };
      await ensureUnused();
      await upload.upload({
        path,
        blob,
        signal,
        beforeCommit: ensureUnused,
        onProgress: (written, total) =>
          onProgress(index, Math.min(99, Math.floor((100 * written) / total))),
      });
      signal.throwIfAborted();
      onUploaded(path);
      fresh = path;
    }
  } finally {
    upload?.close();
    const finish = () => {
      signal.removeEventListener("abort", close);
      close();
    };
    // Cleanup does not block a subsequent paste or hold the progress indicator open.
    if (fresh && !signal.aborted) void cleanExpired(rpc, fresh, signal).then(finish, finish);
    else finish();
  }
}
