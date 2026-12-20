import { useEffect, useState } from "react";
import type { FsEntryType, FsStatResult } from "@cloud-machine/client-contracts";

import { statFile } from "../lib/fs-client";
import { baseName, formatBytes } from "../lib/fs-utils";
import type { MachineRpcClient } from "../lib/machine-rpc";
import { userErrorMessage } from "../lib/user-error";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";

const FILE_TYPES: Record<FsEntryType, string> = {
  file: "文件",
  directory: "文件夹",
  symlink: "符号链接",
  other: "其他",
};

export function FilePropertiesDialog({
  rpc,
  path,
  onClose,
}: {
  rpc: MachineRpcClient;
  path: string;
  onClose: () => void;
}) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{
    rpc: MachineRpcClient;
    path: string;
    revision: number;
    stat?: FsStatResult;
    error?: string;
  } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void statFile(rpc, path, controller.signal).then(
      (stat) => {
        if (!controller.signal.aborted) setResult({ rpc, path, revision, stat });
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setResult({
            rpc,
            path,
            revision,
            error: userErrorMessage(error, "无法读取属性，请重试"),
          });
      },
    );
    return () => controller.abort();
  }, [rpc, path, revision]);

  const current =
    result?.rpc === rpc && result.path === path && result.revision === revision ? result : null;
  const stat = current?.stat;
  const error =
    current?.error ?? (stat?.exists === false ? "文件或文件夹不存在，可能已被移动或删除" : null);
  const details: [string, string][] = stat?.exists
    ? [
        ["名称", baseName(path) || "/"],
        ["类型", stat.type ? FILE_TYPES[stat.type] : "未知"],
        [
          "大小",
          stat.type === "directory"
            ? "未统计子项合计"
            : stat.size === undefined
              ? "未知"
              : `${formatBytes(stat.size)}（${stat.size.toLocaleString("zh-CN")} 字节）`,
        ],
        [
          "修改时间",
          stat.mtime === undefined
            ? "未知"
            : new Date(stat.mtime).toLocaleString("zh-CN", { hour12: false }),
        ],
        [
          "权限（八进制）",
          stat.mode === undefined ? "未知" : stat.mode.toString(8).padStart(4, "0"),
        ],
      ]
    : [];

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-h-[80dvh] overflow-y-auto border-zinc-800 bg-zinc-900 text-xs text-zinc-100 sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="text-xs">属性</DialogTitle>
          <DialogDescription className="break-all text-xs text-zinc-500 select-text">
            {path}
          </DialogDescription>
        </DialogHeader>
        {!current && (
          <p role="status" className="text-zinc-400">
            正在读取属性…
          </p>
        )}
        {error && (
          <p role="alert" className="break-words text-red-400">
            {error}
          </p>
        )}
        {stat?.exists && (
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-3 select-text">
            {details.map(([label, value]) => (
              <PropertyRow key={label} label={label} value={value} />
            ))}
          </dl>
        )}
        <DialogFooter className="border-zinc-800 bg-zinc-950/40">
          <button
            type="button"
            className="cm-button"
            disabled={!current}
            onClick={() => setRevision((value) => value + 1)}
          >
            {error ? "重试" : "刷新"}
          </button>
          <button type="button" className="cm-button" onClick={onClose}>
            关闭
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PropertyRow({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt className="text-zinc-500">{label}</dt>
      <dd className="min-w-0 break-all">{value}</dd>
    </>
  );
}
