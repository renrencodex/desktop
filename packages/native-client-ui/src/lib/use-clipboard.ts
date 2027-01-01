import { useClientHost } from "../host";

export function useClipboard() {
  return useClientHost().platform.clipboard;
}
