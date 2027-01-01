import { useCallback, useState } from "react";
import type { FsEntry } from "@cloud-machine/client-contracts";

const collator = new Intl.Collator(undefined, { sensitivity: "base" });

/** Directories first. Reuse the collator instead of creating one for every comparison. */
export function sortEntries(entries: FsEntry[]): FsEntry[] {
  return [...entries].sort((a, b) => {
    const order = Number(b.type === "directory") - Number(a.type === "directory");
    return order || collator.compare(a.name, b.name);
  });
}

interface Listing {
  types: Map<string, FsEntry["type"]>;
  entries: FsEntry[];
  error?: string;
}

export type TreeListingResult = FsEntry[] | string;

/** Rows never display mtime or size. Status indicators come from the editor and Git separately. */
export function updateTreeListing(
  previous: Listing | undefined,
  result: TreeListingResult,
): Listing {
  if (typeof result === "string") {
    if (previous?.error === result) return previous;
    return { types: previous?.types ?? new Map(), entries: previous?.entries ?? [], error: result };
  }
  if (
    previous &&
    previous.types.size === result.length &&
    result.every(({ name, type }) => previous.types.get(name) === type)
  ) {
    return previous.error ? { types: previous.types, entries: previous.entries } : previous;
  }
  const types = new Map<string, FsEntry["type"]>();
  for (const entry of result) types.set(entry.name, entry.type);
  return { types, entries: sortEntries(result) };
}

interface TreeRow {
  root: number;
  path: string;
  name: string;
  depth: number;
  kind: "directory" | "file" | "error";
}

interface TreeState {
  source: object;
  roots: string[];
  expanded: Set<string>;
  listings: Map<string, Listing>;
  current: string;
  selected: string | null;
  request?: { path: string; id: number } | null;
}

// Only visit ancestors that actually exist in their parent's listing. A path from
// a search result must never issue a series of speculative fs.list requests.
function flatten(state: TreeState) {
  const rows: TreeRow[] = [];
  const open = new Set<string>();
  const listings = new Map<string, Listing>();
  function visit(root: number, path: string, name: string, depth: number) {
    rows.push({ root, path, name, depth, kind: "directory" });
    if (!state.expanded.has(path)) return;
    open.add(path);
    const listing = state.listings.get(path);
    if (!listing) return;
    listings.set(path, listing);
    if (listing.error) {
      rows.push({ root, path, name: listing.error, depth: depth + 1, kind: "error" });
    }
    for (const entry of listing.entries) {
      const child = (path === "/" ? "" : path) + "/" + entry.name;
      if (entry.type === "directory") visit(root, child, entry.name, depth + 1);
      else rows.push({ root, path: child, name: entry.name, depth: depth + 1, kind: "file" });
    }
  }
  state.roots.forEach((path, index) => visit(index, path, path, 0));
  // Drop cached contents of removed/collapsed directories, even if a read just completed.
  return { ...state, listings, rows, open };
}

function expandAncestors(expanded: Set<string>, path: string | null | undefined) {
  if (!path) return;
  expanded.add("/");
  for (let i = path.indexOf("/", 1); i !== -1; i = path.indexOf("/", i + 1)) {
    expanded.add(path.slice(0, i));
  }
}

/** Expansion and polling are independent of the mounted viewport. */
export function useFileTreeRows(
  source: object,
  roots: string[],
  current: string,
  selected: string | null,
  request: TreeState["request"],
) {
  const create = () => {
    const expanded = new Set([...roots, current]);
    expandAncestors(expanded, current);
    expandAncestors(expanded, selected);
    expandAncestors(expanded, request?.path);
    return flatten({ source, roots, expanded, listings: new Map(), current, selected, request });
  };
  const [tree, setTree] = useState(create);
  if (tree.source !== source) {
    setTree(create());
  } else if (
    tree.current !== current ||
    tree.selected !== selected ||
    tree.request?.id !== request?.id ||
    tree.request?.path !== request?.path
  ) {
    const expanded = new Set(tree.expanded);
    if (tree.current !== current) {
      expanded.add(current);
      expandAncestors(expanded, current);
    }
    if (tree.selected !== selected) expandAncestors(expanded, selected);
    if (tree.request?.id !== request?.id || tree.request?.path !== request?.path) {
      expandAncestors(expanded, request?.path);
    }
    const next = { ...tree, current, selected, request };
    setTree(tree.expanded.size === expanded.size ? next : flatten({ ...next, expanded }));
  }

  const toggle = useCallback((path: string) => {
    setTree((old) => {
      const expanded = new Set(old.expanded);
      if (!expanded.delete(path)) expanded.add(path);
      return flatten({ ...old, expanded });
    });
  }, []);
  const publish = useCallback(
    (path: string, result: TreeListingResult) => {
      setTree((old) => {
        if (old.source !== source || !old.open.has(path)) return old;
        const previous = old.listings.get(path);
        const listing = updateTreeListing(previous, result);
        if (listing === previous) return old;
        return flatten({ ...old, listings: new Map(old.listings).set(path, listing) });
      });
    },
    [source],
  );

  return { rows: tree.rows, open: tree.open, toggle, publish };
}
