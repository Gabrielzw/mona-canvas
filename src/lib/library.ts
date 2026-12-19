import { invoke } from "@tauri-apps/api/core";
import type { ImportedMedia } from "@/types/canvas";

export interface Asset {
  id: string;
  name: string;
  kind: ImportedMedia["kind"] | "text";
  filePath: string | null;
  thumbPath: string | null;
  content: string | null;
  tags: string[];
  meta: { nodeId?: string; width?: number; height?: number; durationSec?: number; sizeBytes?: number };
  createdAt: string;
}

export const library = {
  list: (projectId: string | null) => invoke<Asset[]>("list_library", { projectId }),
  edit: (projectId: string | null, id: string, name: string, tags: string[]) =>
    invoke<void>("edit_asset", { projectId, id, name, tags }),
  snippet: (id: string | null, name: string, tags: string[], content: string) =>
    invoke<void>("save_snippet", { id, name, content, tags }),
  global: (sourcePath: string) => invoke<ImportedMedia>("import_global", { sourcePath }),
  transfer: (projectId: string, id: string, toGlobal: boolean) =>
    invoke<ImportedMedia>("transfer_asset", { projectId, id, toGlobal }),
  reveal: (projectId: string | null, id: string) => invoke<void>("reveal_asset", { projectId, id }),
};

export function matchesAsset(asset: Asset, query: string, source: string) {
  const text = [asset.name, ...asset.tags, asset.content, asset.meta.nodeId, source].join(" ").toLowerCase();
  return query.toLowerCase().split(/\s+/).every(word =>
    word.startsWith("#") ? asset.tags.some(t => t.toLowerCase() === word.slice(1)) : text.includes(word));
}
