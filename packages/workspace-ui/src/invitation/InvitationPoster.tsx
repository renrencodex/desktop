"use client";

import {
  ArrowLeft,
  Check,
  Cloud,
  Copy,
  Download,
  Gamepad2,
  LoaderCircle,
  type LucideIcon,
  RotateCw,
  Smartphone,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import type { InvitationPosterAction } from "@cloud-machine/platform-api";
import type { InvitationButtonProps } from "./InvitationButton";
import type { PosterTemplate } from "./invitation-poster";
import { encodePosterNow } from "./poster-canvas";
import styles from "./InvitationButton.module.css";

const templateOptions: Record<
  PosterTemplate,
  { label: string; icon: LucideIcon; description: string }
> = {
  game: { label: "游戏创作", icon: Gamepad2, description: "玩儿游戏不如做游戏，双倍快乐。" },
  mobile: {
    label: "手机编程",
    icon: Smartphone,
    description: "独立 Linux 云电脑，手机也能接着用。",
  },
  cloud: {
    label: "云端开发",
    icon: Cloud,
    description: "给智能体一台专属电脑，让 AI 全天候为你工作。",
  },
};
const templateIds = Object.keys(templateOptions) as PosterTemplate[];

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
    const png = encodePosterNow(canvas, "image/png");
    if (!png) throw new Error("无法复制海报");
    return png;
  } finally {
    canvas.width = canvas.height = 0;
  }
}

export function InvitationPoster({
  dialog: { DialogDescription, DialogTitle },
  desktop,
  canShare,
  request,
  fallback,
  onGenerate,
  onBack,
}: Pick<InvitationButtonProps, "dialog" | "desktop"> & {
  canShare: () => boolean;
  request: { url: string | null; template: PosterTemplate };
  fallback: boolean;
  onGenerate: (template: PosterTemplate) => void;
  onBack: () => void;
}) {
  const group = useId();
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
  }, []);

  useEffect(() => {
    const { url: shareUrl, template } = request;
    if (!shareUrl) return;
    const controller = new AbortController();
    const { signal } = controller;
    let url: string | undefined;
    void import("./invitation-poster")
      .then(({ generateInvitationPoster }) => generateInvitationPoster(shareUrl, signal, template))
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
  }, [request]);

  useEffect(() => {
    if (state !== "copied" && state !== "saved") return;
    const timer = window.setTimeout(() => setState("idle"), 2000);
    return () => window.clearTimeout(timer);
  }, [state]);

  const generate = (template: PosterTemplate) => {
    if (busy || !canShare()) return;
    // 先移除旧图及下载地址，切换时保留模板选择器的键盘焦点。
    setResult("loading");
    setPreviewReady(false);
    setState("idle");
    onGenerate(template);
  };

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
      <div className={styles.posterTemplates} role="radiogroup" aria-label="海报模板">
        {templateIds.map((id) => {
          const { label, icon: Icon } = templateOptions[id];
          return (
            <label key={id}>
              <input
                type="radio"
                name={group}
                value={id}
                checked={request.template === id}
                disabled={busy}
                onChange={() => generate(id)}
              />
              <span>
                <Icon size={15} aria-hidden="true" />
                {label}
              </span>
            </label>
          );
        })}
      </div>
      <div className={styles.posterPreview}>
        {result === "loading" ? (
          <div role="status">
            <LoaderCircle className="motion-safe:animate-spin" size={18} />
            {request.url ? "正在生成海报…" : "正在确认邀请链接…"}
          </div>
        ) : result === "error" ? (
          <div role="alert">
            海报生成失败
            <button type="button" className="cm-link" onClick={() => generate(request.template)}>
              <RotateCw size={14} /> 重试
            </button>
          </div>
        ) : (
          <img
            ref={preview}
            data-invitation-poster
            src={result.url}
            alt={`人人Codex 邀请海报，${templateOptions[request.template].description}`}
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
