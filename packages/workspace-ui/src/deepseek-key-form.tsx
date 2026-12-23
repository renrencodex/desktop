import { useId, useRef, useState, type FormEvent } from "react";
import { cliStoreSetDeepseekKeyParamsSchema } from "@cloud-machine/client-contracts";

export function DeepSeekKeyForm(props: {
  saving: boolean;
  connected: boolean;
  onCancel: () => void;
  saveKey: (params: { apiKey: string }) => Promise<void>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const [error, setError] = useState<string | null>(null);

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (props.saving || !props.connected) return;
    const params = cliStoreSetDeepseekKeyParamsSchema.safeParse({
      apiKey: input.current?.value.trim(),
    });
    if (!params.success) {
      setError("请输入有效的 DeepSeek API Key");
      input.current?.focus();
      return;
    }
    setError(null);
    try {
      await props.saveKey(params.data);
    } catch {
      setError("保存失败，请检查电脑连接后重试");
    }
  };

  return (
    <form noValidate onSubmit={(event) => void save(event)}>
      <label className="block text-xs font-medium" htmlFor={inputId}>
        API Key
      </label>
      <input
        ref={input}
        id={inputId}
        autoFocus
        type="password"
        autoComplete="off"
        spellCheck={false}
        required
        disabled={props.saving}
        onChange={() => setError(null)}
        className="cm-input mt-1.5 w-full"
      />
      {(!props.connected || error) && (
        <p role="alert" className="mt-2 text-xs text-red-400">
          {props.connected ? error : "电脑连接已断开，恢复后可重试"}
        </p>
      )}
      <div className="mt-5 flex justify-end gap-2">
        <button
          type="button"
          className="cm-button"
          disabled={props.saving}
          onClick={props.onCancel}
        >
          取消
        </button>
        <button
          type="submit"
          className="cm-button-primary"
          disabled={props.saving || !props.connected}
        >
          {props.saving ? "保存中…" : "保存"}
        </button>
      </div>
    </form>
  );
}
