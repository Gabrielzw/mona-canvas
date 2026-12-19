import { invoke } from "@tauri-apps/api/core";
import type { ImportedMedia, MonaNode } from "@/types/canvas";
import { arrange, bounds, wrapGroup } from "./canvas-geometry";
import { createMediaNode, createNode } from "./node-factory";

export type Point = [number, number];
export type Rect = [number, number, number, number];
export type Edit =
  | { type: "centerCrop"; ratio: number }
  | { type: "crop"; rect: Rect }
  | { type: "split"; x: number[]; y: number[] }
  | { type: "join"; vertical: boolean; gap: number; color: number[] }
  | { type: "remove"; seed: Point; tolerance: number }
  | { type: "outline"; points: Point[] };

export function editImages(projectId: string, ids: string[], edit: Edit) {
  return invoke<ImportedMedia[]>("edit_images", { projectId, ids, edit });
}

export function editedNodes(nodes: MonaNode[], anchor: string, assets: ImportedMedia[]) {
  const x = Math.max(0, ...nodes.map(bounds).map((b) => b.x + b.width)) + 150;
  const y = nodes.find((n) => n.id === anchor)?.position.y ?? 100;
  const tiles = assets.map((asset) => createMediaNode(asset, { x, y }));
  if (tiles.length < 2) return tiles;
  const grid = arrange(tiles, "网格", false);
  const group = createNode("group", { x, y });
  let i = 1;
  while (nodes.some((n) => n.data.title === `镜头 ${String(i).padStart(2, "0")}`)) i++;
  group.data.title = `镜头 ${String(i).padStart(2, "0")}`;
  return [wrapGroup(group, grid), ...grid];
}

export function cropFrame(ratio: number, scale: number, x = 0.5, y = 0.5): Rect {
  const w = Math.min(1, ratio) * scale;
  const h = Math.min(1, 1 / ratio) * scale;
  const left = Math.min(1 - w, Math.max(0, x - w / 2));
  const top = Math.min(1 - h, Math.max(0, y - h / 2));
  return [left, top, left + w, top + h];
}
