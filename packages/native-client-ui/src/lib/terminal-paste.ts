import { clipboardImages } from "@cloud-machine/workspace-ui/terminal-clipboard";

/** Normalize clipboard line endings to the single carriage return expected by a PTY. */
export function normalizeTerminalPaste(data: string): string {
  return data.replace(/\r?\n/g, "\r");
}

/**
 * Ghostty 0.4 forwards native clipboard text without normalizing line endings.
 * Capture paste before Ghostty's own listeners so CRLF is not sent as two enters.
 */
export function bindNormalizedTerminalPaste(
  host: HTMLElement,
  options: {
    isReadOnly(): boolean;
    paste(data: string): void;
    pasteImages?(images: Blob[]): void;
    onEmptyPaste?(): void;
  },
) {
  const onPaste = (event: ClipboardEvent) => {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (options.isReadOnly()) return;
    const data = event.clipboardData;
    if (data && options.pasteImages) {
      const images = clipboardImages(data);
      if (images.length) {
        options.pasteImages(images);
        return;
      }
    }
    const text = data?.getData("text/plain");
    if (text) options.paste(normalizeTerminalPaste(text));
    else if (event.isTrusted) options.onEmptyPaste?.();
  };

  host.addEventListener("paste", onPaste, true);
  return {
    dispose() {
      host.removeEventListener("paste", onPaste, true);
    },
  };
}
