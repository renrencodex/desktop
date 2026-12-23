import { useId, useRef, useState, type FormEvent } from "react";

export function DeepSeekKeyButton(props: {
  enabled: boolean;
  saveKey: (key: string) => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving) return;
    const value = input.current?.value.trim() ?? "";
    if (!/^[\x21-\x7e]{16,512}$/.test(value)) {
      setError("请输入有效的 DeepSeek API Key");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await props.saveKey(value);
      dialog.current?.close();
    } catch {
      setError("保存失败，请检查电脑连接后重试");
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <button
        type="button"
        className="min-h-8 shrink-0 rounded border border-zinc-700 bg-zinc-900 px-2 text-[10px] text-zinc-200 hover:bg-zinc-800 disabled:opacity-45"
        aria-label="设置 Claude Code for DeepSeek API Key"
        title="设置 DeepSeek API Key"
        disabled={!props.enabled}
        onClick={() => dialog.current?.showModal()}
      >
        设置 Key
      </button>
      <dialog
        ref={dialog}
        className="w-[min(24rem,calc(100vw-2rem))] rounded border border-zinc-700 bg-zinc-900 p-4 text-left text-zinc-100 shadow-xl backdrop:bg-black/70"
        onCancel={(event) => {
          if (saving) event.preventDefault();
        }}
        onClose={() => {
          if (input.current) input.current.value = "";
          setError(null);
        }}
      >
        <form onSubmit={(event) => void save(event)}>
          <h2 className="text-sm font-medium">设置 DeepSeek API Key</h2>
          <p className="mt-2 text-xs text-zinc-400">
            密钥只保存在这台电脑中。更换密钥时重新填写，已保存的密钥不会回显。
          </p>
          <label className="mt-4 block text-xs" htmlFor={inputId}>
            API Key
          </label>
          <input
            ref={input}
            id={inputId}
            type="password"
            autoComplete="off"
            spellCheck={false}
            minLength={16}
            maxLength={512}
            required
            disabled={saving}
            className="mt-1 w-full rounded border border-zinc-700 bg-zinc-950 p-2 text-sm outline-none focus:border-[var(--cm-accent)]"
          />
          {error && (
            <p role="alert" className="mt-2 text-xs text-red-400">
              {error}
            </p>
          )}
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              className="cm-button"
              disabled={saving}
              onClick={() => dialog.current?.close()}
            >
              取消
            </button>
            <button type="submit" className="cm-button-primary" disabled={saving}>
              {saving ? "保存中…" : "保存"}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}
