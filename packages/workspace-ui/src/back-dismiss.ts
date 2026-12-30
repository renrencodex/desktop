"use client";

import { useCallback, useEffect, useRef } from "react";

const HISTORY_LAYER_STATE_KEY = "__cmDismissibleLayer";
let historyLayerSequence = 0;
const activeHistoryLayers = new Set<string>();

export function hasActiveDismissibleHistoryLayer(): boolean {
  return activeHistoryLayers.size > 0;
}

/**
 * Adds a same-page history entry while a mobile drawer is open. The first browser
 * back gesture consumes that entry and dismisses the drawer instead of leaving
 * the current screen. The returned callback releases the layer for a navigation
 * that will replace the temporary history entry.
 */
export function useBackDismiss(open: boolean, onDismiss: () => void, name: string): () => void {
  const dismissRef = useRef(onDismiss);
  const layerRef = useRef<{ token: string; removing: boolean } | null>(null);

  const releaseForNavigation = useCallback(() => {
    if (layerRef.current) activeHistoryLayers.delete(layerRef.current.token);
    layerRef.current = null;
  }, []);

  useEffect(() => {
    dismissRef.current = onDismiss;
  }, [onDismiss]);

  useEffect(() => {
    const ownsCurrentEntry = (token: string) => {
      const state = window.history.state as Record<string, unknown> | null;
      return state?.[HISTORY_LAYER_STATE_KEY] === token;
    };
    const pushLayer = () => {
      const token = `${name}:${++historyLayerSequence}`;
      const currentState = window.history.state;
      const nextState =
        typeof currentState === "object" && currentState !== null
          ? { ...currentState, [HISTORY_LAYER_STATE_KEY]: token }
          : { [HISTORY_LAYER_STATE_KEY]: token };
      window.history.pushState(nextState, "", window.location.href);
      layerRef.current = { token, removing: false };
      activeHistoryLayers.add(token);
    };

    const onPopState = () => {
      const layer = layerRef.current;
      if (!layer || ownsCurrentEntry(layer.token)) return;
      releaseForNavigation();
      if (!layer.removing) dismissRef.current();
      // 清理历史记录期间可能又缩回窄窗口，恢复返回手势但保留弹窗内容。
      else if (open) pushLayer();
    };
    window.addEventListener("popstate", onPopState);
    const layer = layerRef.current;
    if (layer) activeHistoryLayers.add(layer.token);
    if (open && !layer) pushLayer();
    if (!open && layer && !layer.removing) {
      if (ownsCurrentEntry(layer.token)) {
        // 扩大窗口或主动关闭时仅回收占位，不能把异步 popstate 当成用户按了返回。
        layer.removing = true;
        window.history.back();
      } else {
        releaseForNavigation();
      }
    }
    return () => {
      window.removeEventListener("popstate", onPopState);
      if (layerRef.current) activeHistoryLayers.delete(layerRef.current.token);
    };
  }, [name, open, releaseForNavigation]);

  return releaseForNavigation;
}
