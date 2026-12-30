"use client";

import { ArrowLeft, Check, Copy, Download, LoaderCircle, RotateCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { InvitationPosterAction } from "@cloud-machine/platform-api";
import type { InvitationButtonProps } from "./InvitationButton";
import styles from "./InvitationButton.module.css";

type Poster = { blob: Blob; url: string; signal: AbortSignal };
type ExportState =
  "idle" | "copying" | "copied" | "copy-failed" | "saving" | "saved" | "save-failed";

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
  const [result, setResult] = useState<Poster | "loading" | "error">("loading");
  const poster = typeof result === "object" ? result : null;
  const [state, setState] = useState<ExportState>("idle");
  const busy = state === "saving" || state === "copying";
  const canCopy =
    !!desktop ||
    (typeof ClipboardItem !== "undefined" &&
      typeof navigator.clipboard?.write === "function" &&
      (typeof ClipboardItem.supports !== "function" || ClipboardItem.supports("image/png")));

  useEffect(() => {
    back.current?.focus();
    if (!shareUrl) return;
    const controller = new AbortController();
    const { signal } = controller;
    let url: string | undefined;
    void import("./invitation-poster")
      .then(({ generateInvitationPoster }) => generateInvitationPoster(shareUrl, signal))
      .then((blob) => {
        if (signal.aborted) return;
        url = URL.createObjectURL(blob);
        setResult({ url, blob, signal });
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
        const png = new Uint8Array(await poster.blob.arrayBuffer());
        // 读取大图期间可能已切换账号、离开预览或到达活动截止时间。
        if (poster.signal.aborted || !canShare()) return;
        await desktop.exportInvitationPoster(action, png);
      } else {
        // 直接在点击事件内写入已生成的 PNG，保留 Safari 要求的用户手势。
        await navigator.clipboard.write([new ClipboardItem({ "image/png": poster.blob })]);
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
            data-invitation-poster
            src={result.url}
            alt="人人Codex 邀请海报，玩儿游戏不如做游戏，双倍快乐。"
            onError={() => setResult("error")}
          />
        )}
      </div>
      <div className={styles.posterActions}>
        <button
          type="button"
          onClick={() => void exportPoster("copy")}
          disabled={!poster || !canCopy || busy}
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
            download="人人Codex-邀请海报.png"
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
