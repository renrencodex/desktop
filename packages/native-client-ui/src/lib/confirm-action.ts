// Navigation and exit handlers must decide synchronously. A WebView plugin can
// replace window.confirm at runtime despite its declared boolean return type.
export function confirmSynchronously(ask: () => boolean): boolean {
  try {
    const answer: unknown = ask();
    if (typeof answer === "boolean") return answer;
    // A rejected IPC promise must neither authorize the action nor go unhandled.
    void Promise.resolve(answer).catch(() => {});
  } catch {
    // The host can also deny a dialog synchronously.
  }
  return false;
}

export function confirmAction(message: string): boolean {
  return confirmSynchronously(() => window.confirm(message));
}
