import { Channel, invoke } from "@tauri-apps/api/core";
import type { Output } from "@/lib/ai";
import type { Asset } from "@/lib/library";
import type { MonaNode, Shot, Storyboard, StoryRow } from "@/types/canvas";

export interface Movie {
  name: string;
  filePath: string;
  assetId: string;
}

export const composition = {
  duration: (projectId: string, assetId: string) => invoke<number>("video_duration", { projectId, assetId }),
  release: (id: string) => invoke<void>("release_preview", { id }),
  export: (projectId: string, board: Storyboard, onProgress: (stage: string) => void, preview = false) => {
    const progress = new Channel<string>();
    progress.onmessage = onProgress;
    return invoke<Movie>("export_storyboard", { projectId, board: { ...board, preview }, progress });
  },
  cancel: () => invoke<void>("cancel_export"),
};

export function newShot(assetId: string): Shot {
  return { id: crypto.randomUUID(), assetId, start: 0, end: null, muted: false };
}

// Project copies can assign different IDs to the output and its library record.
export function canvasShots(
  nodes: MonaNode[],
  outputs: Output[],
  videos: Asset[],
  rows: StoryRow[] = [],
  all = false,
) {
  const byPath = new Map(videos.map((v) => [v.filePath, v.id]));
  const current = new Map(outputs.filter((o) => o.active).map((o) => [o.nodeId, o.filePath]));
  const order = new Map(rows.map((r, i) => [r.id, i]));
  const rank = new Map<string, number>();
  const members = new Set<string>();
  for (const n of nodes)
    if (n.type === "group") {
      const index = order.get(n.data.storyRowId ?? "");
      for (const id of n.data.members ?? []) {
        if (n.selected) members.add(id);
        if (index !== undefined) rank.set(id, index);
      }
    }
  const sources = nodes.flatMap((n) => {
    const assetId =
      n.type === "videoInput"
        ? n.data.assetId
        : n.type === "video"
          ? byPath.get(current.get(n.id) ?? "")
          : undefined;
    return assetId ? [{ node: n, assetId }] : [];
  });
  const selected = sources.filter((s) => s.node.selected || members.has(s.node.id));
  const ordered = (!all && selected.length ? selected : sources).sort(
    (a, b) => a.node.position.x - b.node.position.x || a.node.position.y - b.node.position.y,
  );
  // Preserve the position of unrelated video inputs when a plan was created in several passes.
  const planned = ordered
    .filter((s) => rank.has(s.node.id))
    .sort((a, b) => rank.get(a.node.id)! - rank.get(b.node.id)!);
  let index = 0;
  return ordered.map((item) => {
    const s = rank.has(item.node.id) ? planned[index++] : item;
    return { ...newShot(s.assetId), nodeId: s.node.id };
  });
}

export function compareShots(shots: Shot[], current: Shot[], assets: Map<string, Asset>) {
  const byNode = new Map(current.filter((s) => s.nodeId).map((s) => [s.nodeId!, s.assetId]));
  const used = new Set<string>();
  const unbound = new Set<string>();
  const outdated = new Set<string>();
  const updated = shots.map((s) => {
    const node = s.nodeId ?? assets.get(s.assetId)?.meta.nodeId;
    if (!node) {
      unbound.add(s.assetId);
      return s;
    }
    used.add(node);
    const assetId = byNode.get(node);
    if (!assetId || assetId === s.assetId) return s;
    outdated.add(s.id);
    return { ...s, nodeId: node, assetId };
  });
  const additions = current.filter((s) => s.nodeId && !used.has(s.nodeId) && !unbound.has(s.assetId));
  return { updated, additions, outdated };
}

export function shotAt(frames: number[], seconds: number) {
  let boundary = 0;
  const frame = Math.floor(seconds * 24 + 1e-6);
  const index = frames.findIndex((n) => (boundary += n) > frame);
  return index < 0 ? frames.length - 1 : index;
}

export function shotSource(shot: Shot, nodes: MonaNode[], outputs: Output[]) {
  const source = outputs.find((o) => (o.assetId ?? o.id) === shot.assetId)?.nodeId;
  return (
    nodes.find((n) => n.id === shot.nodeId && (n.type === "video" || n.type === "videoInput")) ??
    nodes.find((n) => n.type === "video" && n.id === source) ??
    nodes.find((n) => n.type === "videoInput" && n.data.assetId === shot.assetId)
  );
}

export function moveShot(shots: Shot[], from: number, to: number) {
  if (from === to || from < 0 || from >= shots.length || to < 0 || to >= shots.length) return shots;
  const next = shots.slice();
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

export function shotFrames(shot: Shot, duration: number | undefined) {
  if (!duration) return 0;
  const end = shot.end ?? duration;
  if (shot.start < 0 || end > duration || end - shot.start < 1 / 24) return 0;
  return Math.round((end - shot.start) * 24);
}
