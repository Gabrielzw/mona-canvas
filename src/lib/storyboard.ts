import { Channel, invoke } from "@tauri-apps/api/core";
import type { Output } from "@/lib/ai";
import type { Asset } from "@/lib/library";
import type { MonaNode, Shot, Storyboard } from "@/types/canvas";

export interface Movie {
  name: string;
  filePath: string;
  assetId: string;
}

export const composition = {
  duration: (projectId: string, assetId: string) => invoke<number>("video_duration", { projectId, assetId }),
  export: (projectId: string, board: Storyboard, onProgress: (stage: string) => void) => {
    const progress = new Channel<string>();
    progress.onmessage = onProgress;
    return invoke<Movie>("export_storyboard", { projectId, board, progress });
  },
  cancel: () => invoke<void>("cancel_export"),
};

export function newShot(assetId: string): Shot {
  return { id: crypto.randomUUID(), assetId, start: 0, end: null, muted: false };
}

// Project copies can assign different IDs to the output and its library record.
export function canvasShots(nodes: MonaNode[], outputs: Output[], videos: Asset[]) {
  const byPath = new Map(videos.map(v => [v.filePath, v.id]));
  const current = new Map(outputs.filter(o => o.active).map(o => [o.nodeId, o.filePath]));
  const sources = nodes.flatMap(n => {
    const assetId = n.type === "videoInput" ? n.data.assetId
      : n.type === "video" ? byPath.get(current.get(n.id) ?? "") : undefined;
    return assetId ? [{ node: n, assetId }] : [];
  });
  const selected = sources.filter(s => s.node.selected);
  return (selected.length ? selected : sources)
    .sort((a,b) => a.node.position.x - b.node.position.x || a.node.position.y - b.node.position.y)
    .map(s => newShot(s.assetId));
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
