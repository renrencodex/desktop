"use client";

import { createWorkspaceDiffLineClassifier } from "@cloud-machine/client-contracts";
import { useEffect, useMemo, useState } from "react";
import { useVirtualRows } from "./virtual-rows";

const LINE_HEIGHT = 16;

function CopyPatch({
  patch,
  truncated,
  writeText,
}: {
  patch: string;
  truncated: boolean;
  writeText: (value: string) => Promise<void>;
}) {
  const [feedback, setFeedback] = useState<string | null>(null);
  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(null), 2500);
    return () => clearTimeout(timer);
  }, [feedback]);
  async function copy() {
    try {
      await writeText(patch);
      setFeedback("已复制");
    } catch {
      setFeedback("复制失败，请检查剪贴板权限");
    }
  }
  return (
    <button
      type="button"
      className="shrink-0 text-xs text-zinc-300 hover:underline"
      onClick={() => void copy()}
      aria-live="polite"
    >
      {feedback ?? (truncated ? "复制已加载的差异" : "复制全部差异")}
    </button>
  );
}

export function WorkspaceDiffPatch({
  patch,
  truncated,
  writeText,
}: {
  patch: string;
  truncated: boolean;
  writeText: (value: string) => Promise<void>;
}) {
  const { lines, kinds } = useMemo(() => {
    const lines = patch.split("\n");
    if (lines[lines.length - 1] === "") lines.pop();
    // Combined diffs are stateful. Preserve hunk boundaries even when scrolling backwards.
    return { lines, kinds: lines.map(createWorkspaceDiffLineClassifier()) };
  }, [patch]);
  const virtual = lines.length > 240;
  const { ref, start, end, before, after } = useVirtualRows<HTMLPreElement>(
    lines.length,
    LINE_HEIGHT,
    virtual,
  );
  return (
    <>
      {virtual && (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400">
          <span>共 {lines.length} 行</span>
          <CopyPatch patch={patch} truncated={truncated} writeText={writeText} />
        </div>
      )}
      <pre
        ref={ref}
        className="overflow-auto text-xs"
        data-diff-lines={lines.length}
        tabIndex={virtual ? 0 : undefined}
        aria-label={virtual ? "文件差异" : undefined}
        style={virtual ? { maxHeight: "min(60vh, 640px)", overflowAnchor: "none" } : undefined}
      >
        <code className="block" style={{ paddingTop: before, paddingBottom: after }}>
          {lines.slice(start, end).map((text, offset) => {
            const index = start + offset;
            const kind = kinds[index];
            return (
              <span
                key={index}
                style={{ height: LINE_HEIGHT, lineHeight: LINE_HEIGHT + "px" }}
                className={`block ${kind === "addition" ? "text-emerald-500" : kind === "deletion" ? "text-red-400" : "text-zinc-400"}`}
              >
                {text || " "}
              </span>
            );
          })}
        </code>
      </pre>
    </>
  );
}
