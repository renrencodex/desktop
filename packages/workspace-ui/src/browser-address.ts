import type { MachinePort } from "@cloud-machine/api-client";
import { useState } from "react";

interface BrowserPreview {
  previewUrl: string;
  url: string;
  revision: number;
  allowed: boolean;
}

/** 一个标签内的实际预览地址可以包含路径和参数，布局只保存端口基础地址。 */
export function useBrowserAddress(url: string, onUrlChange: (url: string) => void) {
  const [draft, setDraft] = useState<string | null>(null);
  const [preview, setPreview] = useState<BrowserPreview | null>(null);
  const [externalUrl, setExternalUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [previousUrl, setPreviousUrl] = useState(url);

  // 同一标签会常驻。接受本地导航的保存回执时保留完整地址，切换目标时立即撤下旧页面。
  if (previousUrl !== url) {
    setPreviousUrl(url);
    if (url !== preview?.previewUrl && url !== externalUrl) {
      setPreview(null);
      setExternalUrl(null);
      setError(null);
    }
  }

  const showPreview = (
    port: Pick<MachinePort, "visibility"> & { previewUrl: string },
    targetUrl: string,
    revision: number,
    source: "user" | "layout",
  ) => {
    const allowed = port.visibility === "public";
    if (source === "user") setDraft(null);
    setExternalUrl(null);
    setPreview({ previewUrl: port.previewUrl, url: targetUrl, revision, allowed });
    setError(allowed ? null : "端口已禁用，请先在端口页放开");
    if (allowed && url !== port.previewUrl) onUrlChange(port.previewUrl);
    return allowed;
  };

  const showExternal = (next: string | null, message: string | null = null) => {
    setPreview(null);
    setExternalUrl(next);
    setError(message);
  };

  const submitAddress = (next: string) => {
    setDraft(null);
    showExternal(next || null);
    onUrlChange(next);
  };

  const current = preview?.url ?? externalUrl ?? url;
  return {
    address: draft ?? current,
    editAddress: (value: string) => setDraft(value === current ? null : value),
    submitAddress,
    showPreview,
    showExternal,
    preview,
    // 端口暂时禁用时保留本地地址，停止加载和外部打开。
    previewNavigation: preview?.allowed ? preview : null,
    externalUrl,
    error,
    setError,
  };
}
