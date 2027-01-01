import { useState, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { FileTree } from "@cloud-machine/native-client-ui/components/FileTree";
import type { MachineRpcClient } from "@cloud-machine/native-client-ui/lib/machine-rpc";
import { WorkspaceDiffPatch } from "@cloud-machine/workspace-ui/workspace-diff-patch";
import { workspaceDiffFileResultSchema } from "@cloud-machine/client-contracts";

const file = (name: string) => ({ name, type: "file", size: 1, mtime: 1 });
const entries = Array.from({ length: 5000 }, (_, index) =>
  file("file" + String(index).padStart(4, "0") + ".ts"),
);
const patch = workspaceDiffFileResultSchema.parse({
  patch:
    "diff --git a/a b/a\n--- /dev/null\n+++ b/a\n@@ -0,0 +1,200000 @@\n" +
    "+123\n".repeat(199999) +
    "+end\n",
  binary: false,
  submodule: false,
  truncated: false,
  additions: 200000,
  deletions: 0,
}).patch;
const fixture = {
  ready: false,
  copied: false,
  opened: "",
  revealed: 0,
  reads: 0,
  maxGap: 0,
  tree() {},
  reveal() {},
  patch() {},
  truncated() {},
  shortPatch() {},
};
declare global {
  interface Window {
    listFixture: typeof fixture;
  }
}
window.listFixture = fixture;
let last = performance.now();
setInterval(() => {
  const now = performance.now();
  fixture.maxGap = Math.max(fixture.maxGap, Math.round(now - last));
  last = now;
}, 10);

const rpc = {
  async call(_method: string, { path }: { path: string }) {
    if (path !== "/project") return { entries: [file("child.txt")] };
    entries[0]!.mtime = ++fixture.reads;
    return { entries: [{ ...file("folder"), type: "directory" }, ...entries] };
  },
} as unknown as MachineRpcClient;

function Fixture() {
  const [view, setView] = useState<"tree" | "patch" | "truncated" | "short" | null>(null);
  const [request, setRequest] = useState<{ id: number; path: string } | null>(null);
  useLayoutEffect(() => {
    const change = (value: typeof view) => {
      fixture.maxGap = 0;
      last = performance.now();
      setView(value);
    };
    fixture.tree = () => change("tree");
    fixture.patch = () => change("patch");
    fixture.truncated = () => change("truncated");
    fixture.shortPatch = () => change("short");
    fixture.reveal = () => setRequest({ id: fixture.revealed + 1, path: "/project/file3500.ts" });
    fixture.ready = true;
  }, []);
  if (!view) return null;
  if (view !== "tree")
    return (
      <WorkspaceDiffPatch
        patch={view === "short" ? "@@ -1 +1 @@\n-old\n+new" : patch}
        truncated={view === "truncated"}
        writeText={async (text) => {
          if (view === "truncated") throw new Error("mock clipboard unavailable");
          fixture.copied = text === patch;
        }}
      />
    );
  return (
    <div style={{ width: "min(320px, 100vw)", height: 360 }} className="flex flex-col">
      <div className="min-h-0 flex-1 overflow-auto">
        <FileTree
          rpc={rpc}
          rootPaths={["/project"]}
          currentDirectoryPath="/project"
          revealRequest={request}
          onRevealed={() => {
            fixture.revealed++;
            setRequest(null);
          }}
          selectedPath={request?.path ?? null}
          fileStatuses={{ "/project/file3500.ts": { dirty: true, saving: false } }}
          gitDecorations={{ "/project/file3500.ts": "modified" }}
          refreshSignal={0}
          onOpenFile={(path) => {
            fixture.opened = path;
          }}
          onNewFile={() => {}}
          onNewFolder={() => {}}
          onRename={() => {}}
          onEnterDir={() => {}}
          onDelete={() => {}}
          onDownload={() => {}}
          onMove={() => {}}
          onMoveRequest={() => {}}
          onProperties={() => {}}
        />
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<Fixture />);
