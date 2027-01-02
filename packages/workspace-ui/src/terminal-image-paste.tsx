import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { ImageUp, X } from "lucide-react";
import {
  clipboardImages,
  readTerminalClipboard,
  TerminalImageError,
  type NativeImageReader,
  type TerminalClipboard,
} from "./terminal-clipboard";
import {
  imageUploadError,
  uploadTerminalImages,
  type TerminalImageHost,
} from "./terminal-image-upload";
import { guardTerminalClipboardRead } from "./terminal-keyboard";

interface PasteTarget {
  container: HTMLElement;
  valid(): boolean;
  paste(text: string): void;
}

interface PasteOptions extends TerminalImageHost {
  enabled: boolean;
  target(): PasteTarget | null;
  nativeImage?: NativeImageReader;
  hideMenu(): void;
  manualPaste(): void;
  setError(message: string | null): void;
}

interface Progress {
  index: number;
  count: number;
  percent: number;
  sendBlocked: boolean;
}

interface PasteQueue {
  controller: AbortController;
  tail: Promise<void>;
  delivering: boolean;
}

interface PasteShortcut {
  dispose(): void;
  finish(): void;
}

/** Keep clipboard reads in the user gesture, but serialize delivery to this pane's PTY. */
export function useTerminalPaste(options: PasteOptions) {
  const queue = useRef<PasteQueue | null>(null);
  const shortcut = useRef<PasteShortcut | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const abortPending = useCallback(() => {
    const current = queue.current;
    if (!current) return;
    queue.current = null;
    current.controller.abort();
    setProgress(null);
  }, []);

  const cancel = useCallback(() => {
    shortcut.current?.dispose();
    abortPending();
  }, [abortPending]);

  useLayoutEffect(() => {
    if (options.enabled) return cancel;
  }, [options.enabled, cancel]);

  // A premature Enter must not submit a partial prompt and leave the image
  // attached to the next one. Never buffer or replay that Enter.
  const allowInput = useCallback(
    (data: string) => {
      if (queue.current?.delivering) return true;
      if (data === "\x03" || data === "\x04" || data === "\x1a") abortPending();
      if (!queue.current) return true;
      if (data === "\x1b") {
        abortPending();
        return false;
      }
      if (data !== "\r") return true;
      setProgress((value) => ({
        ...(value ?? { index: 0, count: 0, percent: 0 }),
        sendBlocked: true,
      }));
      return false;
    },
    [abortPending],
  );

  function enqueue(read: (signal: AbortSignal, target: PasteTarget) => Promise<TerminalClipboard>) {
    const target = options.target();
    if (!options.enabled || !target?.valid()) return;
    const guard = guardTerminalClipboardRead(target.container, cancel);
    if (!guard.valid()) {
      guard.dispose();
      return;
    }
    const batch = (queue.current ??= {
      controller: new AbortController(),
      tail: Promise.resolve(),
      delivering: false,
    });
    const { signal } = batch.controller;
    const valid = () => !signal.aborted && guard.valid() && target.valid();
    const dispose = () => {
      guard.dispose();
      signal.removeEventListener("abort", dispose);
    };
    signal.addEventListener("abort", dispose, { once: true });
    const content = read(signal, target).then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    const run = async () => {
      const result = await content;
      if (!valid()) return;
      if ("error" in result) {
        if (result.error instanceof TerminalImageError) options.setError(result.error.message);
        else options.manualPaste();
        return;
      }
      const value = result.value;
      if ("images" in value && !value.images.length) return;
      options.setError(null);
      if ("text" in value) {
        if (value.text) {
          // The renderer can synchronously echo pasted text (including a lone CR)
          // through onData. It is clipboard content, not an early submit key.
          batch.delivering = true;
          try {
            target.paste(value.text);
          } finally {
            batch.delivering = false;
          }
          options.hideMenu();
        } else options.manualPaste();
        return;
      }
      options.hideMenu();
      await uploadTerminalImages(
        options,
        value.images,
        signal,
        (index, percent) => {
          if (valid())
            setProgress((prev) => ({
              index,
              count: value.images.length,
              percent,
              sendBlocked: prev?.sendBlocked ?? false,
            }));
          else if (queue.current === batch) cancel();
        },
        (path) => {
          if (valid()) target.paste(path);
          else if (queue.current === batch) cancel();
        },
      );
    };
    const pending = batch.tail
      .then(run)
      .catch((error: unknown) => {
        if (valid()) options.setError(imageUploadError(error));
      })
      .finally(() => {
        dispose();
        if (queue.current === batch && batch.tail === pending) {
          queue.current = null;
          setProgress(null);
        }
      });
    batch.tail = pending;
    return pending;
  }

  function paste(images?: Blob[], imagesOnly = false) {
    return enqueue((signal) =>
      images?.length
        ? Promise.resolve({ images })
        : readTerminalClipboard(navigator.clipboard, {
            imagesOnly,
            nativeImage: options.nativeImage,
            signal,
          }),
    );
  }

  // Reserve an input slot immediately, before the WebView's paste event arrives.
  // Another intentional shortcut owns a new slot, even for identical bitmaps.
  function watchNativeShortcut(plainText = false) {
    shortcut.current?.finish();
    const { nativeImage } = options;
    if (!nativeImage && !plainText) return;
    void enqueue((signal, target) =>
      readShortcut(shortcut, target, signal, plainText, nativeImage),
    );
  }
  return { paste, watchNativeShortcut, progress, cancel, allowInput };
}

// DOM and native IPC compete to settle a single promise. Keep observing the
// gesture after IPC wins so a delayed WebView event cannot start a second upload.
function readShortcut(
  shortcut: { current: PasteShortcut | null },
  target: PasteTarget,
  signal: AbortSignal,
  plainText: boolean,
  nativeImage?: NativeImageReader,
) {
  return new Promise<TerminalClipboard>((resolve, reject) => {
    const doc = target.container.ownerDocument;
    const guard = guardTerminalClipboardRead(target.container, dispose);
    let state: "waiting" | "reading" | "empty" | "consumed" = "waiting";
    let text = "";

    function readImage() {
      if (state !== "waiting" || signal.aborted || !guard.valid() || !target.valid()) return;
      state = "reading";
      readTerminalClipboard(navigator.clipboard, { imagesOnly: true, nativeImage, signal }).then(
        (value) => {
          state = "images" in value && !value.images.length ? "empty" : "consumed";
          resolve(state === "empty" && text ? { text } : value);
        },
        (error: unknown) => {
          state = "consumed";
          reject(error);
        },
      );
    }
    const timer = setTimeout(() => {
      if (nativeImage) readImage();
      if (state === "waiting") dispose();
    }, 150);

    function onPaste(event: ClipboardEvent) {
      if (!target.container.contains(event.target as Node) || !guard.valid() || !target.valid()) {
        dispose();
        return;
      }
      if (signal.aborted || state === "consumed") {
        event.preventDefault();
        event.stopImmediatePropagation();
        dispose();
        return;
      }

      const data = event.clipboardData;
      // Timely events normally go straight to the renderer. Chromium can hide a
      // bitmap behind text on Ctrl+Shift+V, so check within that trusted gesture.
      if (state === "waiting" && !(plainText && event.isTrusted && data)) return dispose();
      const images = data ? clipboardImages(data) : [];
      if (state === "waiting" && images.length) return dispose();
      text = images.length ? "" : (data?.getData("text/plain") ?? "");
      // A late file or text is still usable when native IPC found nothing.
      if (state === "empty" && (images.length || text)) return dispose();

      event.preventDefault();
      event.stopImmediatePropagation();
      if (images.length) resolve({ images });
      else if (text && !plainText) resolve({ text });
      else readImage();
      dispose();
    }
    function abort() {
      // A cancelled shortcut must still absorb its delayed WebView event.
      clearTimeout(timer);
      resolve({ images: [] });
    }
    function dispose() {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      doc.removeEventListener("paste", onPaste, true);
      doc.removeEventListener("pointerdown", dispose, true);
      if (shortcut.current?.dispose === dispose) shortcut.current = null;
      guard.dispose();
      if (state === "waiting") resolve({ images: [] });
    }

    signal.addEventListener("abort", abort, { once: true });
    shortcut.current = {
      dispose,
      finish() {
        if (nativeImage) readImage();
        dispose();
      },
    };
    doc.addEventListener("paste", onPaste, true);
    doc.addEventListener("pointerdown", dispose, true);
  });
}

export function TerminalImageProgress({
  progress,
  onCancel,
}: {
  progress: Progress;
  onCancel(): void;
}) {
  return (
    <div className="absolute right-3 top-2 z-20 flex items-center gap-2 rounded-md border border-border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-sm">
      <ImageUp size={14} aria-hidden="true" />
      <span role="status">
        {progress.count ? (
          <>
            正在上传图片{progress.count > 1 ? ` ${progress.index + 1}/${progress.count}` : ""} ·{" "}
            {progress.percent}%{progress.sendBlocked && "，请在上传完成后回车发送"}
          </>
        ) : (
          "正在读取剪贴板，请稍后按回车发送"
        )}
      </span>
      <button
        type="button"
        className="cm-icon-button"
        aria-label="取消图片上传"
        title="取消图片上传"
        onMouseDown={(event) => event.preventDefault()}
        onClick={onCancel}
      >
        <X size={14} />
      </button>
    </div>
  );
}
