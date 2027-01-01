import { expect, test } from "bun:test";
import type { FsEntry } from "@cloud-machine/client-contracts";
import { updateTreeListing } from "./file-tree-model";

function entry(name: string, type: FsEntry["type"] = "file"): FsEntry {
  return { name, type, size: 100, mtime: 1000 };
}

test("unseen metadata and incoming order do not invalidate a large directory", () => {
  const entries = Array.from({ length: 5000 }, (_, i) => entry("file-" + i));
  const listing = updateTreeListing(undefined, entries);
  const next = entries.slice().reverse();
  next[0] = { ...next[0]!, size: 200, mtime: 3000 };
  expect(updateTreeListing(listing, next)).toBe(listing);
  const failed = updateTreeListing(listing, "加载失败");
  expect(failed.entries).toBe(listing.entries);
  expect(updateTreeListing(failed, next).entries).toBe(listing.entries);
  expect(updateTreeListing(failed, next).error).toBeUndefined();
});

test("same-size name and type changes replace the directory snapshot", () => {
  const initial = updateTreeListing(undefined, [entry("a"), entry("b")]);
  const renamed = updateTreeListing(initial, [entry("c"), entry("b")]);
  expect(renamed.entries.map(({ name }) => name)).toEqual(["b", "c"]);
  const changed = updateTreeListing(renamed, [entry("b"), entry("c", "directory")]);
  expect(changed.entries.map(({ name }) => name)).toEqual(["c", "b"]);
  expect(changed.types.get("c")).toBe("directory");
});
