import type {
  WorkspaceDiffEntry,
  WorkspaceDiffRepository,
  WorkspaceDiffResult,
} from "@cloud-machine/client-contracts";

export function workspaceDiffEmptyMessage(result: WorkspaceDiffResult | undefined): string | null {
  if (!result || result.files.length > 0 || result.truncated) return null;
  if (result.scanTruncated) return "当前范围内暂无文件变更";
  return result.isGit ? "暂无文件变更" : "当前项目及扫描范围内未发现 Git 仓库";
}

export const workspaceDiffGroupOrder = ["staged", "unstaged", "untracked"] as const;

export type WorkspaceDiffGroup = (typeof workspaceDiffGroupOrder)[number];

export interface WorkspaceDiffTreeFile {
  readonly kind: "file";
  readonly name: string;
  readonly path: string;
  readonly oldPath?: string;
  readonly entry: WorkspaceDiffEntry;
}

export interface WorkspaceDiffTreeDirectory {
  readonly kind: "directory";
  readonly name: string;
  readonly path: string;
  readonly children: readonly WorkspaceDiffTreeNode[];
}

export type WorkspaceDiffTreeNode = WorkspaceDiffTreeDirectory | WorkspaceDiffTreeFile;

export interface WorkspaceDiffTreeGroup {
  readonly group: WorkspaceDiffGroup;
  readonly count: number;
  readonly children: readonly WorkspaceDiffTreeNode[];
}

export interface WorkspaceDiffRepositoryTree {
  readonly repositoryPath: string;
  /** undefined means that the connected Agent predates repository metadata. */
  readonly currentBranch?: string;
  readonly defaultBranch?: WorkspaceDiffRepository["defaultBranch"];
  readonly remoteUrl?: string | null;
  readonly workingTree?: WorkspaceDiffRepository["workingTree"];
  readonly sync?: WorkspaceDiffRepository["sync"];
  readonly count: number;
  readonly groups: readonly WorkspaceDiffTreeGroup[];
}

export function workspaceRepositoryStatus(repository: WorkspaceDiffRepositoryTree): string {
  const workingTree =
    repository.workingTree === "clean"
      ? "当前项目范围干净"
      : repository.workingTree === "dirty"
        ? "存在未提交变动"
        : "工作区状态暂不可用";
  const sync = repository.sync;
  let tracking = "同步状态暂不可用";
  if (sync?.state === "tracked") {
    const { ahead, behind } = sync;
    tracking =
      ahead && behind
        ? `领先上游 ${ahead} 个提交，落后 ${behind} 个提交`
        : ahead
          ? `已提交未推送 ${ahead} 个提交`
          : behind
            ? `落后上游 ${behind} 个提交`
            : "与本地上游引用一致";
  } else if (sync?.state === "no-upstream") tracking = "未设置远程上游";
  else if (sync?.state === "unborn") tracking = "尚无提交";
  else if (sync?.state === "detached") tracking = "无法判断推送状态";
  return `${workingTree} · ${tracking}`;
}

export type WorkspaceGitDecoration = "added" | "modified" | "renamed" | "conflicted";

const decorationPriority: Record<WorkspaceGitDecoration, number> = {
  modified: 0,
  added: 1,
  renamed: 2,
  conflicted: 3,
};

function decorationForEntry(status: WorkspaceDiffEntry["status"]): WorkspaceGitDecoration | null {
  switch (status) {
    case "added":
    case "copied":
    case "untracked":
      return "added";
    case "modified":
      return "modified";
    case "renamed":
      return "renamed";
    case "conflicted":
      return "conflicted";
    case "deleted":
      return null;
  }
}

/** Collapse entries into absolute-path decorations for visible files and all ancestor directories. */
export function buildWorkspaceGitDecorations(
  workspaceRoot: string,
  files: readonly WorkspaceDiffEntry[],
): Readonly<Record<string, WorkspaceGitDecoration>> {
  if (!workspaceRoot.startsWith("/")) return {};
  const root = workspaceRoot === "/" ? "/" : workspaceRoot.replace(/\/+$/, "");
  const decorations: Record<string, WorkspaceGitDecoration> = {};
  const decorate = (path: string, decoration: WorkspaceGitDecoration) => {
    const current = decorations[path];
    if (!current || decorationPriority[decoration] > decorationPriority[current])
      decorations[path] = decoration;
  };
  for (const file of files) {
    const decoration = decorationForEntry(file.status);
    if (!decoration) continue;
    // Nested-repository entries are already prefixed relative to the Workspace root by agentd.
    const path = `${root === "/" ? "" : root}/${file.path}`;
    decorate(path, decoration);
    decorate(root, decoration);
    let parent = root;
    for (const segment of file.path.split("/").slice(0, -1)) {
      parent = parent === "/" ? `/${segment}` : `${parent}/${segment}`;
      decorate(parent, decoration);
    }
  }
  return decorations;
}

interface MutableDirectory {
  name: string;
  path: string;
  directories: Map<string, MutableDirectory>;
  files: WorkspaceDiffTreeFile[];
}

function repositoryRelativePath(path: string, repositoryPath: string): string {
  if (!repositoryPath) return path;
  const prefix = `${repositoryPath}/`;
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

function buildGroupTree(
  entries: readonly WorkspaceDiffEntry[],
  repositoryPath: string,
): readonly WorkspaceDiffTreeNode[] {
  const root: MutableDirectory = {
    name: "",
    path: "",
    directories: new Map(),
    files: [],
  };
  for (const entry of entries) {
    const path = repositoryRelativePath(entry.path, repositoryPath);
    const parts = path.split("/");
    const name = parts.pop()!;
    let parent = root;
    for (const part of parts) {
      const childPath = parent.path ? `${parent.path}/${part}` : part;
      let child = parent.directories.get(part);
      if (!child) {
        child = { name: part, path: childPath, directories: new Map(), files: [] };
        parent.directories.set(part, child);
      }
      parent = child;
    }
    parent.files.push({
      kind: "file",
      name,
      path,
      ...(entry.oldPath ? { oldPath: repositoryRelativePath(entry.oldPath, repositoryPath) } : {}),
      entry,
    });
  }

  const finish = (directory: MutableDirectory): readonly WorkspaceDiffTreeNode[] => [
    ...[...directory.directories.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((child): WorkspaceDiffTreeDirectory => ({
        kind: "directory",
        name: child.name,
        path: child.path,
        children: finish(child),
      })),
    ...directory.files.sort((a, b) => a.name.localeCompare(b.name)),
  ];
  return finish(root);
}

export function buildWorkspaceDiffTree(
  files: readonly WorkspaceDiffEntry[],
  repositoryMetadata: readonly WorkspaceDiffRepository[] = [],
): readonly WorkspaceDiffRepositoryTree[] {
  const repositories = new Map<
    string,
    {
      entries: WorkspaceDiffEntry[];
      currentBranch?: string;
      defaultBranch?: WorkspaceDiffRepository["defaultBranch"];
      remoteUrl?: string | null;
      workingTree?: WorkspaceDiffRepository["workingTree"];
      sync?: WorkspaceDiffRepository["sync"];
    }
  >();
  for (const repository of repositoryMetadata) {
    repositories.set(repository.repositoryPath ?? "", {
      entries: [],
      currentBranch: repository.currentBranch,
      defaultBranch: repository.defaultBranch,
      remoteUrl: repository.remoteUrl,
      workingTree: repository.workingTree,
      sync: repository.sync,
    });
  }
  for (const file of files) {
    const repositoryPath = file.repositoryPath ?? "";
    const repository = repositories.get(repositoryPath) ?? { entries: [] };
    repository.entries.push(file);
    repositories.set(repositoryPath, repository);
  }
  return [...repositories.entries()]
    .sort(([left], [right]) => {
      if (!left) return -1;
      if (!right) return 1;
      return left.localeCompare(right);
    })
    .map(([repositoryPath, repository]) => ({
      repositoryPath,
      ...(repository.currentBranch ? { currentBranch: repository.currentBranch } : {}),
      ...(repository.defaultBranch ? { defaultBranch: repository.defaultBranch } : {}),
      ...(repository.remoteUrl !== undefined ? { remoteUrl: repository.remoteUrl } : {}),
      ...(repository.workingTree !== undefined ? { workingTree: repository.workingTree } : {}),
      ...(repository.sync !== undefined ? { sync: repository.sync } : {}),
      count: repository.entries.length,
      groups: workspaceDiffGroupOrder.flatMap((group) => {
        const grouped = repository.entries.filter((entry) => entry.group === group);
        return grouped.length
          ? [{ group, count: grouped.length, children: buildGroupTree(grouped, repositoryPath) }]
          : [];
      }),
    }));
}
