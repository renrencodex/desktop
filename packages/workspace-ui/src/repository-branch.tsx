import type { WorkspaceDiffRepositoryTree } from "./workspace-diff-tree";

export function RepositoryBranchInfo({ repository }: { repository: WorkspaceDiffRepositoryTree }) {
  const { currentBranch, defaultBranch, sync } = repository;
  if (sync?.state === "detached")
    return (
      <span className="cm-git-role" data-role="detached">
        游离 HEAD
      </span>
    );
  const upstream = sync?.state === "tracked" ? sync.upstream : undefined;
  const main = defaultBranch && `${defaultBranch.remote}/${defaultBranch.name}`;
  const isMain = defaultBranch?.name === currentBranch;
  const inline = upstream && currentBranch && (!main || (isMain && upstream === main));
  return (
    <>
      <span className="cm-git-branch">
        {currentBranch ? (
          <span className="cm-git-current" title={currentBranch}>
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M6 3v12m12-6a9 9 0 0 1-9 9" />
              <circle cx="18" cy="6" r="3" />
              <circle cx="6" cy="18" r="3" />
            </svg>
            <bdi>{currentBranch}</bdi>
          </span>
        ) : (
          <span>分支暂不可用</span>
        )}
        {currentBranch && main && (
          <span
            className="cm-git-role"
            data-role={isMain ? "main" : "other"}
            title={`主线 ${main}`}
          >
            {isMain ? "主线" : "非主线"}
          </span>
        )}
        {inline && (
          <span title="上游分支">
            → <bdi>{upstream}</bdi>
          </span>
        )}
      </span>
      {!inline && (upstream || main) && (
        <span className="cm-git-refs">
          {upstream && (
            <>
              上游 <bdi>{upstream}</bdi>
            </>
          )}
          {upstream && main && " · "}
          {main && (
            <>
              主线 <bdi>{main}</bdi>
            </>
          )}
        </span>
      )}
    </>
  );
}
