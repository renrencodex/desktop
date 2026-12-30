"use client";

import { ArrowLeft, Check, Copy, Download, LoaderCircle, RotateCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import {
  INVITATION_POSTER_MAX_BYTES,
  type InvitationPosterAction,
} from "@cloud-machine/platform-api";
import type { InvitationButtonProps } from "./InvitationButton";
import styles from "./InvitationButton.module.css";

type Poster = { jpeg: Blob; url: string; signal: AbortSignal };
type ExportState =
  "idle" | "copying" | "copied" | "copy-failed" | "saving" | "saved" | "save-failed";

function browserClipboardType() {
  if (typeof ClipboardItem === "undefined" || typeof navigator.clipboard?.write !== "function")
    return null;
  if (ClipboardItem.supports?.("image/jpeg")) return "image/jpeg";
  return !ClipboardItem.supports || ClipboardItem.supports("image/png") ? "image/png" : null;
}

// 只在浏览器剪贴板不接受 JPEG 时转换，预览和保存始终使用同一份 JPG。
function clipboardPng(image: HTMLImageElement) {
  if (!image.naturalWidth) throw new Error("海报尚未加载");
  const canvas = document.createElement("canvas");
  canvas.width = 720;
  canvas.height = 1280;
  try {
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("无法创建剪贴板画布");
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    // 繁忙工作区中 toBlob 可能等待数秒才执行，缩小后同步编码可保留点击手势。
    const url = canvas.toDataURL("image/png");
    const binary = atob(url.slice(url.indexOf(",") + 1));
    if (!binary.length || binary.length > INVITATION_POSTER_MAX_BYTES)
      throw new Error("无法复制海报");
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type: "image/png" });
  } finally {
    canvas.width = canvas.height = 0;
  }
}

export function InvitationPoster({
  dialog: { DialogDescription, DialogTitle },
  desktop,
  canShare,
  shareUrl,
  fallback,
  onRetry,
  onBack,
}: Pick<InvitationButtonProps, "dialog" | "desktop"> & {
  canShare: () => boolean;
  shareUrl: string | null;
  fallback: boolean;
  onRetry: () => void;
  onBack: () => void;
}) {
  const back = useRef<HTMLButtonElement>(null);
  const preview = useRef<HTMLImageElement>(null);
  const [previewReady, setPreviewReady] = useState(false);
  const [result, setResult] = useState<Poster | "loading" | "error">("loading");
  const poster = typeof result === "object" ? result : null;
  const [state, setState] = useState<ExportState>("idle");
  const busy = state === "saving" || state === "copying";
  const clipboardType = desktop ? null : browserClipboardType();
  const canCopy = !!desktop || !!clipboardType;

  useEffect(() => {
    back.current?.focus();
    if (!shareUrl) return;
    const controller = new AbortController();
    const { signal } = controller;
    let url: string | undefined;
    void import("./invitation-poster")
      .then(({ generateInvitationPoster }) => generateInvitationPoster(shareUrl, signal))
      .then((jpeg) => {
        if (signal.aborted) return;
        url = URL.createObjectURL(jpeg);
        setResult({ url, jpeg, signal });
      })
      .catch(() => {
        if (!signal.aborted) setResult("error");
      });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [shareUrl]);

  useEffect(() => {
    if (state !== "copied" && state !== "saved") return;
    const timer = window.setTimeout(() => setState("idle"), 2000);
    return () => window.clearTimeout(timer);
  }, [state]);

  const exportPoster = async (action: InvitationPosterAction) => {
    if (!poster || busy || !canShare()) return;
    setState(action === "copy" ? "copying" : "saving");
    try {
      if (desktop) {
        const jpeg = new Uint8Array(await poster.jpeg.arrayBuffer());
        // 读取大图期间可能已切换账号、离开预览或到达活动截止时间。
        if (poster.signal.aborted || !canShare()) return;
        await desktop.exportInvitationPoster(action, jpeg);
      } else {
        if (!clipboardType || !preview.current) throw new Error("无法复制海报");
        const data = clipboardType === "image/jpeg" ? poster.jpeg : clipboardPng(preview.current);
        if (!canShare()) return;
        await navigator.clipboard.write([new ClipboardItem({ [clipboardType]: data })]);
      }
      setState(action === "copy" ? "copied" : "saved");
    } catch {
      setState(action === "copy" ? "copy-failed" : "save-failed");
    }
  };

  function hint() {
    if (result === "error") return "请检查网络后重试，或返回复制邀请链接。";
    if (state === "save-failed") return "保存失败，请检查下载目录或尝试复制图片。";
    if (state === "saved") return "图片已保存到系统下载目录。";
    if (!canCopy || state === "copy-failed")
      return desktop
        ? "当前无法复制图片，请保存图片。"
        : "当前无法复制图片，请保存图片或长按海报保存。";
    return desktop ? "保存图片将写入系统下载目录。" : "手机上可长按海报保存图片";
  }

  return (
    <>
      <div className={styles.posterHeader}>
        <button ref={back} type="button" onClick={onBack}>
          <ArrowLeft size={16} /> 返回
        </button>
        <DialogTitle className="text-[15px] font-semibold">邀请海报</DialogTitle>
      </div>
      <div className={styles.posterPreview}>
        {result === "loading" ? (
          <div role="status">
            <LoaderCircle className="motion-safe:animate-spin" size={18} />
            {shareUrl ? "正在生成海报…" : "正在确认邀请链接…"}
          </div>
        ) : result === "error" ? (
          <div role="alert">
            海报生成失败
            <button type="button" className="cm-link" onClick={onRetry}>
              <RotateCw size={14} /> 重试
            </button>
          </div>
        ) : (
          <img
            ref={preview}
            data-invitation-poster
            src={result.url}
            alt="人人Codex 邀请海报，玩儿游戏不如做游戏，双倍快乐。"
            onLoad={() => setPreviewReady(true)}
            onError={() => setResult("error")}
          />
        )}
      </div>
      <div className={styles.posterActions}>
        <button
          type="button"
          onClick={() => void exportPoster("copy")}
          disabled={!poster || !canCopy || busy || (clipboardType === "image/png" && !previewReady)}
          aria-live="polite"
        >
          {state === "copied" ? <Check size={16} /> : <Copy size={16} />}
          {state === "copied" ? "已复制" : state === "copying" ? "复制中…" : "复制图片"}
        </button>
        {desktop ? (
          <button
            type="button"
            disabled={!poster || busy}
            onClick={() => void exportPoster("save")}
            aria-live="polite"
          >
            {state === "saved" ? <Check size={16} /> : <Download size={16} />}
            {state === "saved" ? "已保存" : state === "saving" ? "保存中…" : "保存图片"}
          </button>
        ) : (
          <a
            href={poster?.url}
            download="人人Codex-邀请海报.jpg"
            onClick={(event) => {
              if (!canShare()) event.preventDefault();
            }}
          >
            <Download size={16} /> 保存图片
          </a>
        )}
      </div>
      <DialogDescription className={styles.posterHint} aria-live="polite">
        {hint()}
        {fallback && <span>普通邀请链接仅奖励算力券，不产生推广分佣。</span>}
      </DialogDescription>
    </>
  );
}
