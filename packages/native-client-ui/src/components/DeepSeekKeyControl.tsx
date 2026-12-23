"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, KeyRound } from "lucide-react";
import { CMP_METHODS, cliStoreSetDeepseekKeyResultSchema } from "@cloud-machine/client-contracts";
import { DeepSeekKeyForm } from "@cloud-machine/workspace-ui/deepseek-key-form";

import { statFile } from "../lib/fs-client";
import { useMachineRpc } from "../lib/use-machine-rpc";
import { useAuthStore } from "../stores/auth";
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogHeader,
} from "./ui/dialog";

const keyTargets = {
  claude: {
    name: "Claude Code for DeepSeek",
    path: "/root/.claude/deepseek-key",
    method: CMP_METHODS.CLI_STORE_SET_DEEPSEEK_KEY,
  },
  "codex-deepseek": {
    name: "Codex for DeepSeek",
    path: "/root/.codex-deepseek/deepseek-key",
    method: CMP_METHODS.CLI_STORE_SET_CODEX_DEEPSEEK_KEY,
  },
} as const;

export function DeepSeekKeyControl(props: {
  machineId: string;
  enabled: boolean;
  appId: keyof typeof keyTargets;
}) {
  const target = keyTargets[props.appId];
  const { rpc, connState } = useMachineRpc(props.machineId, props.enabled);
  const accountId = useAuthStore((state) => state.user?.id);
  const connected = props.enabled && connState === "connected";
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const client = useQueryClient();
  const queryKey = ["deepseek-key-configured", accountId, props.machineId, props.appId];
  const status = useQuery({
    queryKey,
    enabled: connected,
    staleTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      // 只检查受管 VM 内的文件元数据，缓存中只保留布尔值。
      const stat = await statFile(rpc, target.path, signal);
      return stat.exists && stat.type === "file" && (stat.size ?? 0) > 0;
    },
  });
  const configured = connected && status.isSuccess && status.data;
  const action = configured ? "修改" : "设置";

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!saving) setOpen(next);
      }}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        {configured && (
          <span role="status" className="inline-flex items-center gap-1 text-emerald-300">
            <Check size={14} aria-hidden="true" />
            已设置
          </span>
        )}
        <DialogTrigger
          disabled={!connected}
          className="relative inline-flex min-h-7 items-center gap-1 rounded-md px-1.5 text-[11px] font-medium text-[var(--cm-link)] hover:bg-[var(--cm-accent-muted)] focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-45 pointer-coarse:min-h-9"
          aria-label={`${action} ${target.name} API Key`}
        >
          <KeyRound size={13} aria-hidden="true" />
          {action} Key
        </DialogTrigger>
      </div>
      <DialogContent
        showCloseButton={!saving}
        className="overflow-y-auto sm:max-w-[400px]"
        style={{
          top: "calc(var(--cm-viewport-offset-top, 0px) + var(--cm-viewport-height, 100dvh) / 2)",
          left: "calc(var(--cm-viewport-offset-left, 0px) + var(--cm-viewport-width, 100vw) / 2)",
          width: "min(400px, calc(var(--cm-viewport-width, 100vw) - 2rem))",
          maxHeight: "calc(var(--cm-viewport-height, 100dvh) - 2rem)",
        }}
      >
        <DialogHeader>
          <DialogTitle>{action} DeepSeek API Key</DialogTitle>
          <DialogDescription className="text-xs">
            此密钥仅供这台云电脑上的 {target.name} 使用，与其他应用分开保存。已保存的密钥不会回显。
          </DialogDescription>
        </DialogHeader>
        {open && (
          <DeepSeekKeyForm
            saving={saving}
            connected={connected}
            onCancel={() => setOpen(false)}
            saveKey={async (params) => {
              setSaving(true);
              try {
                cliStoreSetDeepseekKeyResultSchema.parse(await rpc.call(target.method, params));
                // 保存前发出的状态请求可能更晚返回。
                await client.cancelQueries({ queryKey });
                client.setQueryData(queryKey, true);
                setOpen(false);
              } finally {
                setSaving(false);
              }
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
