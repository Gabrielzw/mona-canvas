import { invoke } from "@tauri-apps/api/core";
import type { ImportedMedia } from "@/types/canvas";

export interface ReferenceCard {
  id: string;
  kind: "角色" | "场景" | "道具" | "画风";
  name: string;
  description: string;
  outfit: string;
  images: (string | null)[];
}

export interface Asset {
  id: string;
  name: string;
  kind: ImportedMedia["kind"] | "text";
  filePath: string | null;
  thumbPath: string | null;
  content: string | null;
  tags: string[];
  meta: { favorite?: number; nodeId?: string; width?: number; height?: number; durationSec?: number; sizeBytes?: number };
  createdAt: string;
}

export const library = {
  cards: () => invoke<ReferenceCard[]>("list_cards"),
  saveCard: (card: ReferenceCard) => invoke<void>("save_card", { card }),
  favorites: (projectId: string) => invoke<string[]>("favorite_assets", { projectId }),
  favorite: (projectId: string, id: string, favorite: boolean) => invoke<void>("set_favorite", { projectId, id, favorite }),
  saveAs: (projectId: string, id: string) => invoke<boolean>("save_asset_as", { projectId, id }),
  frames: (projectId: string, assetId: string) => invoke<number[]>("video_frames", { projectId, assetId }),
  still: (projectId: string, assetId: string, seconds: number) => invoke<ImportedMedia>("extract_still", { projectId, assetId, seconds }),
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
