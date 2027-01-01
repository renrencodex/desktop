/**
 * 文件树（15 节 tree）：根目录默认展开，当前目录的祖先按需展开；其余子目录
 * 点击展开才 fs.list；目录优先排序、
 * 每行内联操作（重命名 / 删除 / 下载）。
 *
 * 已指定当前目录时，父组件已用 fs.resolve 验证过目录，这里直接以 rootPaths
 * 为树根，避免重复探测并把瞬时 RPC 错误误判为“根目录不可用”。只有未传
 * rootPaths 的通用模式才探测 agentd 默认沙箱根。
 *
 * 展开状态与目录轮询独立于可见行；refreshSignal 变化时
 * 已展开的目录自动重载（新建 / 重命名 / 删除 / 上传后由父组件 bump）；
 * 可见时定期检查外部变更，保留展开状态及未变化的目录数据。
 */
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  FilePlus2,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Info,
  MoreHorizontal,
  Pencil,
  Trash2,
} from "lucide-react";

import { DEFAULT_WORKSPACE_ROOT, LEGACY_WORKSPACE_PATH } from "@cloud-machine/client-contracts";
import { hasLocalFileItems } from "@cloud-machine/workspace-ui/local-file-drop";
import type { WorkspaceGitDecoration } from "@cloud-machine/workspace-ui/workspace-diff-tree";

import { statFile } from "../lib/fs-client";
import { requestDirectoryListing } from "../lib/directory-listing";
import { breadcrumbs } from "../lib/fs-utils";
import { COARSE_POINTER_QUERY, useMediaQuery } from "../lib/responsive";
import {
  useFileTreeRows,
  type TreeListingResult,
} from "@cloud-machine/workspace-ui/file-tree-model";
import { useVirtualRows } from "@cloud-machine/workspace-ui/virtual-rows";
import type { MachineRpcClient } from "../lib/machine-rpc";
import { userErrorMessage } from "../lib/user-error";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "./ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";

/** 未绑定开发目录时与 agentd 默认 AGENTD_FS_SANDBOX_ROOTS 对齐。 */
const DEFAULT_ROOTS = [DEFAULT_WORKSPACE_ROOT, "/home/developer", LEGACY_WORKSPACE_PATH];
const FILE_TREE_DRAG_TYPE = "application/x-cloud-machine-file-tree";
const GIT_DECORATIONS: Record<
  WorkspaceGitDecoration,
  { code: string; label: string; className: string }
> = {
  added: { code: "A", label: "新增", className: "text-emerald-400" },
  modified: { code: "M", label: "修改", className: "text-amber-400" },
  renamed: { code: "R", label: "重命名", className: "text-sky-400" },
  conflicted: { code: "!", label: "冲突", className: "text-red-400" },
};

interface FileTreeDragPayload {
  path: string;
  isDir: boolean;
}

export interface FileTreeProps {
  revealRequest?: { id: number; path: string } | null;
  onRevealed?: () => void;
  rpc: MachineRpcClient;
  rootPaths?: string[];
  /** 目录树当前是否可见；隐藏面板不轮询。 */
  active?: boolean;
  /** bump 触发已展开目录重载。 */
  refreshSignal: number;
  /** 路径栏与文件操作当前指向的目录；与固定树根独立。 */
  currentDirectoryPath: string;
  selectedPath: string | null;
  fileStatuses?: Record<string, { dirty: boolean; saving: boolean }>;
  gitDecorations?: Readonly<Record<string, WorkspaceGitDecoration>>;
  onOpenFile: (path: string) => void;
  onEnterDir: (dir: string) => void;
  onNewFile: (dir: string) => void;
  onNewFolder: (dir: string) => void;
  onRename: (path: string, isDir: boolean) => void;
  onDelete: (path: string, name: string, isDir: boolean) => void;
  onDownload: (path: string, kind: "file" | "directory") => void;
  onMove: (path: string, targetDir: string, isDir: boolean) => void;
  onMoveRequest: (path: string, isDir: boolean) => void;
  onProperties: (path: string) => void;
  localDropDisabled?: boolean;
  onLocalDrop?: (targetDir: string, items: DataTransferItemList) => void;
}

export function FileTree(props: FileTreeProps) {
  const boundRoots = props.rootPaths ? [...new Set(props.rootPaths)] : null;
  const [discoveredRoots, setDiscoveredRoots] = useState<string[] | null>(null);
  const [localDropTarget, setLocalDropTarget] = useState<string | null>(null);

  useEffect(() => {
    if (props.rootPaths) return;
    let cancelled = false;
    void (async () => {
      const existing: string[] = [];
      for (const root of DEFAULT_ROOTS) {
        try {
          const st = await statFile(props.rpc, root);
          if (st.exists) existing.push(root);
        } catch {
          // 连接未就绪等：下一轮 refresh 再试
        }
      }
      if (!cancelled) setDiscoveredRoots(existing);
    })();
    return () => {
      cancelled = true;
    };
  }, [props.rpc, props.refreshSignal, props.rootPaths]);

  const roots = boundRoots ?? discoveredRoots;

  if (roots === null) {
    return null;
  }
  if (roots.length === 0) {
    return <div className="p-3 text-xs text-zinc-500">沙箱根目录均不可用</div>;
  }
  const localDropEnabled =
    roots.length === 1 && Boolean(props.onLocalDrop) && !props.localDropDisabled;
  const fallbackDropDirectory = props.currentDirectoryPath;
  const visibleLocalDropTarget = localDropEnabled ? localDropTarget : null;
  return (
    <div
      className="relative h-full text-sm"
      onDragOver={(event) => {
        if (!localDropEnabled || !hasLocalFileItems(event.dataTransfer)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        setLocalDropTarget(
          localDropDirectoryAt(event.target, event.currentTarget, fallbackDropDirectory),
        );
      }}
      onDragLeave={(event) => {
        if (
          event.relatedTarget instanceof Node &&
          event.currentTarget.contains(event.relatedTarget)
        )
          return;
        setLocalDropTarget(null);
      }}
      onDrop={(event) => {
        if (!localDropEnabled || !hasLocalFileItems(event.dataTransfer)) return;
        event.preventDefault();
        event.stopPropagation();
        const target = localDropDirectoryAt(
          event.target,
          event.currentTarget,
          fallbackDropDirectory,
        );
        setLocalDropTarget(null);
        props.onLocalDrop?.(target, event.dataTransfer.items);
      }}
    >
      {visibleLocalDropTarget && (
        <div
          role="status"
          className="pointer-events-none sticky top-1 z-10 h-0 px-1"
          title={visibleLocalDropTarget}
        >
          <div className="truncate rounded border px-2 py-1 text-[10px] cm-banner-warning">
            上传到 {visibleLocalDropTarget}
          </div>
        </div>
      )}
      <TreeRows
        key={JSON.stringify(roots)}
        roots={roots}
        localDropTarget={visibleLocalDropTarget}
        ctx={props}
      />
    </div>
  );
}

export function localDropDirectoryAt(
  target: EventTarget | null,
  container: HTMLElement,
  fallback: string,
): string {
  const element = target instanceof Element ? target : null;
  const row = element?.closest<HTMLElement>("[data-local-drop-directory]");
  return row && container.contains(row) ? (row.dataset.localDropDirectory ?? fallback) : fallback;
}

function TreeRows({
  roots,
  localDropTarget,
  ctx,
}: {
  roots: string[];
  localDropTarget: string | null;
  ctx: FileTreeProps;
}) {
  const { rows, open, toggle, publish } = useFileTreeRows(
    ctx.rpc,
    roots,
    ctx.currentDirectoryPath,
    ctx.selectedPath,
    ctx.revealRequest,
  );
  const rowHeight = useMediaQuery(COARSE_POINTER_QUERY) ? 40 : 24;
  const { ref, start, end, before, after, reveal } = useVirtualRows<HTMLDivElement>(
    rows.length,
    rowHeight,
    rows.length > 80,
  );
  const active = ctx.active !== false;
  const { currentDirectoryPath, revealRequest: request, onRevealed } = ctx;
  // Wait for each ancestor to load, then scroll before mounting the requested file.
  // Do not keep snapping back to the current directory on subsequent polls or scrolls.
  const located = useRef<{ directory: string; request?: number } | null>(null);
  useLayoutEffect(() => {
    if (!active) {
      located.current = null;
      return;
    }
    if (
      request
        ? located.current?.request === request.id
        : located.current?.directory === currentDirectoryPath
    )
      return;
    const target = request?.path ?? currentDirectoryPath;
    const index = rows.findIndex((row) => row.path === target && row.kind !== "error");
    if (index < 0) return;
    return reveal(index, 4, () => {
      located.current = { directory: currentDirectoryPath, request: request?.id };
      if (request) onRevealed?.();
    });
  }, [active, currentDirectoryPath, request, onRevealed, rows, reveal]);

  return (
    <>
      {Array.from(open, (path) => (
        <DirectoryReader
          key={path}
          rpc={ctx.rpc}
          path={path}
          active={active}
          refreshSignal={ctx.refreshSignal}
          publish={publish}
        />
      ))}
      <div
        ref={ref}
        className="h-full overflow-auto"
        data-file-tree-rows={rows.length}
        style={{ overflowAnchor: "none" }}
      >
        <div style={{ paddingTop: before + 4, paddingBottom: after + 4 }}>
          {rows.slice(start, end).map(({ root, path, name, depth, kind }) => {
            const key = root + ":" + kind + ":" + path;
            if (kind === "error") {
              return (
                <div
                  key={key}
                  role="alert"
                  className="truncate py-0.5 text-xs text-red-400"
                  style={{ height: rowHeight, paddingLeft: depth * 14 + 8 }}
                  title={name}
                >
                  {name}
                </div>
              );
            }
            return kind === "directory" ? (
              <TreeDir
                key={key}
                path={path}
                name={name}
                depth={depth}
                rowHeight={rowHeight}
                expanded={open.has(path)}
                onToggle={toggle}
                localDropTarget={localDropTarget}
                ctx={ctx}
              />
            ) : (
              <TreeFile
                key={key}
                name={name}
                path={path}
                depth={depth}
                rowHeight={rowHeight}
                ctx={ctx}
              />
            );
          })}
        </div>
      </div>
    </>
  );
}

const DirectoryReader = memo(function DirectoryReader({
  rpc,
  path,
  active,
  refreshSignal,
  publish,
}: {
  rpc: MachineRpcClient;
  path: string;
  active: boolean;
  refreshSignal: number;
  publish: (path: string, result: TreeListingResult) => void;
}) {
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    let request: ReturnType<typeof requestDirectoryListing> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const isVisible = () => document.visibilityState !== "hidden";
    const reload = () => {
      if (cancelled || !isVisible()) return;
      clearTimeout(timer);
      if (request) {
        request.refresh();
        return;
      }
      request = requestDirectoryListing(rpc, path, {
        isActive: () => !cancelled && isVisible(),
        complete: (result) => {
          request = undefined;
          if (cancelled) return;
          publish(path, result.ok ? result.entries : userErrorMessage(result.error, "加载失败"));
          if (isVisible()) timer = setTimeout(reload, 2000);
        },
      });
    };
    const resume = () => {
      clearTimeout(timer);
      void reload();
    };
    void reload();
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("focus", resume);
    return () => {
      cancelled = true;
      request?.cancel();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("focus", resume);
    };
  }, [rpc, path, refreshSignal, active, publish]);

  return null;
});

interface TreeDirProps {
  path: string;
  name: string;
  depth: number;
  rowHeight: number;
  expanded: boolean;
  onToggle: (path: string) => void;
  localDropTarget: string | null;
  ctx: FileTreeProps;
}

const TreeDir = memo(function TreeDir({
  path,
  name,
  depth,
  rowHeight,
  expanded,
  onToggle,
  localDropTarget,
  ctx,
}: TreeDirProps) {
  const [dragOver, setDragOver] = useState(false);
  const currentDirectory = ctx.currentDirectoryPath === path;
  const gitDecoration = ctx.gitDecorations?.[path];
  const gitVisual = gitDecoration ? GIT_DECORATIONS[gitDecoration] : null;
  const toggle = () => onToggle(path);

  return (
    <ContextMenu>
      <ContextMenuTrigger
        role="button"
        tabIndex={0}
        aria-expanded={expanded}
        aria-current={currentDirectory ? "location" : undefined}
        data-local-drop-directory={path}
        data-git-descendant-status={gitDecoration}
        draggable={depth > 0}
        onDragStart={(event) => writeDragPayload(event, path, true)}
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes(FILE_TREE_DRAG_TYPE)) {
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            setDragOver(true);
          }
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(event) => {
          if (!event.dataTransfer.types.includes(FILE_TREE_DRAG_TYPE)) return;
          event.preventDefault();
          event.stopPropagation();
          setDragOver(false);
          const payload = readDragPayload(event);
          if (!payload || payload.path === path) return;
          if (payload.isDir && path.startsWith(`${payload.path}/`)) return;
          ctx.onMove(payload.path, path, payload.isDir);
        }}
        onClick={toggle}
        onDoubleClick={(event) => {
          event.preventDefault();
          ctx.onEnterDir(path);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          toggle();
        }}
        className={`cm-file-tree-item group flex cursor-pointer items-center gap-1 py-0.5 pr-1 text-zinc-300 hover:bg-zinc-800/60 ${
          currentDirectory ? "bg-[var(--cm-accent-muted)] text-zinc-100" : ""
        } ${
          dragOver || localDropTarget === path
            ? "bg-[var(--cm-accent-muted)] ring-1 ring-inset ring-[var(--cm-accent)]"
            : ""
        }`}
        style={{ height: rowHeight, paddingLeft: `${depth * 14 + 8}px` }}
      >
        <span className="flex w-3 shrink-0 items-center justify-center text-zinc-500">
          {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        </span>
        {depth === 0 ? (
          <RootDirectoryPath
            path={path}
            gitDecoration={gitDecoration}
            onEnterDir={ctx.onEnterDir}
          />
        ) : (
          <span
            className={`min-w-0 flex-1 truncate ${gitVisual?.className ?? ""}`}
            title={gitVisual ? `${name} · 包含 Git 变动：${gitVisual.label}` : name}
          >
            {name}
          </span>
        )}
        <TreeItemMenu name={name} actions={directoryActions(path, name, depth > 0, ctx)} />
      </ContextMenuTrigger>
      <DirectoryContextMenu path={path} name={name} movable={depth > 0} ctx={ctx} />
    </ContextMenu>
  );
});

/** 根行显示完整路径，每段进入对应目录；子目录行仍保留原来的展开/进入行为。 */
function RootDirectoryPath({
  path,
  gitDecoration,
  onEnterDir,
}: {
  path: string;
  gitDecoration?: WorkspaceGitDecoration;
  onEnterDir: (path: string) => void;
}) {
  const segments = [{ name: "/", path: "/" }, ...breadcrumbs(path)];
  const gitVisual = gitDecoration ? GIT_DECORATIONS[gitDecoration] : null;
  return (
    <span
      className={`min-w-0 flex-1 truncate select-none ${gitVisual?.className ?? ""}`}
      title={gitVisual ? `${path} · 包含 Git 变动：${gitVisual.label}` : path}
    >
      {segments.map((segment, index) => (
        <span key={segment.path}>
          {index > 1 && <span aria-hidden="true">/</span>}
          <button
            type="button"
            aria-label={`打开目录 ${segment.path}`}
            title={`双击打开目录：${segment.path}`}
            className="cursor-pointer border-0 bg-transparent p-0 text-inherit hover:text-zinc-100 hover:underline focus-visible:rounded-sm focus-visible:outline focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-zinc-500"
            onClick={(event) => {
              // 单击只聚焦，不折叠根行；键盘/辅助技术的 click 直接进入目录。
              event.stopPropagation();
              if (event.detail === 0) onEnterDir(segment.path);
            }}
            onDoubleClick={(event) => {
              event.preventDefault();
              // 不能冒泡到根行，否则会再次进入完整路径，覆盖本段的导航。
              event.stopPropagation();
              onEnterDir(segment.path);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") event.stopPropagation();
            }}
          >
            {segment.name}
          </button>
        </span>
      ))}
    </span>
  );
}

const TreeFile = memo(function TreeFile({
  name,
  rowHeight,
  path,
  depth,
  ctx,
}: {
  name: string;
  rowHeight: number;
  path: string;
  depth: number;
  ctx: FileTreeProps;
}) {
  const selected = ctx.selectedPath === path;
  const status = ctx.fileStatuses?.[path];
  const gitDecoration = ctx.gitDecorations?.[path];
  const gitVisual = gitDecoration ? GIT_DECORATIONS[gitDecoration] : null;
  return (
    <ContextMenu>
      <ContextMenuTrigger
        role="button"
        tabIndex={0}
        draggable
        onDragStart={(event) => writeDragPayload(event, path, false)}
        onClick={() => ctx.onOpenFile(path)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          ctx.onOpenFile(path);
        }}
        data-git-status={gitDecoration}
        className={`cm-file-tree-item group flex cursor-pointer items-center gap-1 py-0.5 pr-1 hover:bg-zinc-800/60 ${
          selected ? "bg-zinc-800 text-zinc-100" : "text-zinc-400"
        }`}
        style={{ height: rowHeight, paddingLeft: `${depth * 14 + 8 + 12}px` }}
      >
        <span
          className={`min-w-0 flex-1 truncate ${gitVisual?.className ?? ""}`}
          title={gitVisual ? `${name} · Git：${gitVisual.label}` : name}
        >
          {name}
        </span>
        {gitVisual && (
          <span
            className={`w-3 shrink-0 text-center font-mono text-[10px] font-medium ${gitVisual.className}`}
            title={`Git：${gitVisual.label}`}
            aria-label={`Git：${gitVisual.label}`}
          >
            {gitVisual.code}
          </span>
        )}
        {status?.dirty && (
          <span
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
              status.saving ? "animate-pulse bg-sky-400" : "bg-amber-400"
            }`}
            title={status.saving ? "保存中" : "未保存"}
          />
        )}
        <TreeItemMenu name={name} actions={fileActions(path, name, ctx)} />
      </ContextMenuTrigger>
      <FileContextMenu path={path} name={name} ctx={ctx} />
    </ContextMenu>
  );
});

function writeDragPayload(event: React.DragEvent<HTMLElement>, path: string, isDir: boolean): void {
  event.stopPropagation();
  event.dataTransfer.effectAllowed = "move";
  event.dataTransfer.setData(FILE_TREE_DRAG_TYPE, JSON.stringify({ path, isDir }));
}

function readDragPayload(event: React.DragEvent<HTMLElement>): FileTreeDragPayload | null {
  try {
    const value = JSON.parse(
      event.dataTransfer.getData(FILE_TREE_DRAG_TYPE),
    ) as Partial<FileTreeDragPayload>;
    return typeof value.path === "string" && typeof value.isDir === "boolean"
      ? { path: value.path, isDir: value.isDir }
      : null;
  } catch {
    return null;
  }
}

function copyPath(path: string): void {
  void navigator.clipboard?.writeText(path);
}

type TreeAction = {
  key: string;
  label: string;
  icon: React.ReactNode;
  destructive?: boolean;
  onSelect: () => void;
};

function directoryActions(
  path: string,
  name: string,
  movable: boolean,
  ctx: FileTreeProps,
): Array<TreeAction | "separator"> {
  const actions: Array<TreeAction | "separator"> = [
    {
      key: "open-directory",
      label: "进入目录",
      icon: <FolderOpen size={13} />,
      onSelect: () => ctx.onEnterDir(path),
    },
    {
      key: "download-directory",
      label: "下载目录",
      icon: <Download size={13} />,
      onSelect: () => ctx.onDownload(path, "directory"),
    },
    {
      key: "new-file",
      label: "新建文件",
      icon: <FilePlus2 size={13} />,
      onSelect: () => ctx.onNewFile(path),
    },
    {
      key: "new-folder",
      label: "新建文件夹",
      icon: <FolderPlus size={13} />,
      onSelect: () => ctx.onNewFolder(path),
    },
    "separator",
  ];
  if (movable)
    actions.push({
      key: "rename",
      label: "重命名",
      icon: <Pencil size={13} />,
      onSelect: () => ctx.onRename(path, true),
    });
  actions.push({
    key: "copy-path",
    label: "复制路径",
    icon: <Copy size={13} />,
    onSelect: () => copyPath(path),
  });
  if (movable)
    actions.push({
      key: "move",
      label: "移动到…",
      icon: <FolderInput size={13} />,
      onSelect: () => ctx.onMoveRequest(path, true),
    });
  if (movable)
    actions.push("separator", {
      key: "delete",
      label: "删除",
      icon: <Trash2 size={13} />,
      destructive: true,
      onSelect: () => ctx.onDelete(path, name, true),
    });
  actions.push("separator", propertiesAction(path, ctx));
  return actions;
}

function fileActions(
  path: string,
  name: string,
  ctx: FileTreeProps,
): Array<TreeAction | "separator"> {
  return [
    {
      key: "open",
      label: "打开",
      icon: <FilePlus2 size={13} />,
      onSelect: () => ctx.onOpenFile(path),
    },
    {
      key: "download",
      label: "下载",
      icon: <Download size={13} />,
      onSelect: () => ctx.onDownload(path, "file"),
    },
    "separator",
    {
      key: "rename",
      label: "重命名",
      icon: <Pencil size={13} />,
      onSelect: () => ctx.onRename(path, false),
    },
    {
      key: "copy-path",
      label: "复制路径",
      icon: <Copy size={13} />,
      onSelect: () => copyPath(path),
    },
    {
      key: "move",
      label: "移动到…",
      icon: <FolderInput size={13} />,
      onSelect: () => ctx.onMoveRequest(path, false),
    },
    "separator",
    {
      key: "delete",
      label: "删除",
      icon: <Trash2 size={13} />,
      destructive: true,
      onSelect: () => ctx.onDelete(path, name, false),
    },
    "separator",
    propertiesAction(path, ctx),
  ];
}

function propertiesAction(path: string, ctx: FileTreeProps): TreeAction {
  return {
    key: "properties",
    label: "属性",
    icon: <Info size={13} />,
    onSelect: () => ctx.onProperties(path),
  };
}

function ContextActionItems({ actions }: { actions: Array<TreeAction | "separator"> }) {
  return actions.map((action, index) =>
    action === "separator" ? (
      <ContextMenuSeparator key={`separator-${index}`} />
    ) : (
      <ContextMenuItem key={action.key} destructive={action.destructive} onClick={action.onSelect}>
        {action.icon} {action.label}
      </ContextMenuItem>
    ),
  );
}

/**
 * 触屏没有 contextmenu（iOS 长按不触发），树项提供 ⋯ 按钮走 DropdownMenu；
 * 桌面端在行悬停、聚焦或菜单打开时显示，两份菜单共用动作定义。
 * 按钮始终保留布局尺寸：移入 Portal 菜单后行会失去 hover，不能隐藏定位锚点。
 * Portal 事件仍沿 React 树冒泡，菜单需隔离行上的打开文件、展开目录等操作。
 */
function TreeItemMenu({
  name,
  actions,
}: {
  name: string;
  actions: Array<TreeAction | "separator">;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            aria-label={`${name} 的更多操作`}
            className="-my-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded text-zinc-500 opacity-0 hover:bg-zinc-700 hover:text-zinc-100 group-hover:opacity-100 group-focus-within:opacity-100 data-popup-open:opacity-100 [@media(pointer:coarse)]:h-8 [@media(pointer:coarse)]:w-8 [@media(pointer:coarse)]:opacity-100"
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
          />
        }
      >
        <MoreHorizontal size={13} />
      </DropdownMenuTrigger>
      {/* 目录树固定贴在工作区右侧；菜单从按钮左边展开，避免盖住下方子项。 */}
      <DropdownMenuContent
        side="left"
        align="start"
        sideOffset={4}
        onClick={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
      >
        {actions.map((action, index) =>
          action === "separator" ? (
            <div key={`separator-${index}`} className="my-1 border-t border-zinc-800" />
          ) : (
            <DropdownMenuItem
              key={action.key}
              variant={action.destructive ? "destructive" : "default"}
              onClick={action.onSelect}
            >
              {action.icon} {action.label}
            </DropdownMenuItem>
          ),
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function DirectoryContextMenu({
  path,
  name,
  movable,
  ctx,
}: {
  path: string;
  name: string;
  movable: boolean;
  ctx: FileTreeProps;
}) {
  return (
    <ContextMenuContent>
      <ContextActionItems actions={directoryActions(path, name, movable, ctx)} />
    </ContextMenuContent>
  );
}

function FileContextMenu({ path, name, ctx }: { path: string; name: string; ctx: FileTreeProps }) {
  return (
    <ContextMenuContent>
      <ContextActionItems actions={fileActions(path, name, ctx)} />
    </ContextMenuContent>
  );
}
