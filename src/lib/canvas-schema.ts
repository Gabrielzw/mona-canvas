import type { CanvasDocument, CanvasViewport, MonaEdge, MonaNode } from "@/types/canvas";
import { wrapGroup } from "./canvas-geometry";

export const CURRENT_CANVAS_SCHEMA_VERSION = 1;

export function stripNodeEphemeral(node: MonaNode): MonaNode {
  const {
    selected: _selected,
    dragging: _dragging,
    measured: _measured,
    resizing: _resizing,
    ...rest
  } = node;
  return {
    ...rest,
    position: { ...node.position },
    data: { ...node.data },
  } as MonaNode;
}

export function stripEdgeEphemeral(edge: MonaEdge): MonaEdge {
  const { selected: _selected, ...rest } = edge;
  return {
    ...rest,
    data: edge.data ? { ...edge.data } : undefined,
  };
}

export function cloneGraphSnapshot(nodes: MonaNode[], edges: MonaEdge[]): {
  nodes: MonaNode[];
  edges: MonaEdge[];
} {
  return {
    nodes: nodes.map(stripNodeEphemeral),
    edges: edges.map(stripEdgeEphemeral),
  };
}

export function serializeCanvasJson(nodes: MonaNode[], edges: MonaEdge[], storyboard?: CanvasDocument["storyboard"], bookmarks?: CanvasDocument["bookmarks"], storyPlan?: CanvasDocument["storyPlan"],cover?:CanvasDocument["cover"]): string {
  if (nodes.some(n => !Number.isFinite(n.position?.x) || !Number.isFinite(n.position?.y))) {
    throw new Error("节点坐标无效，请撤销最近的操作或重新定位节点");
  }
  const doc: CanvasDocument = {
    schema_version: CURRENT_CANVAS_SCHEMA_VERSION,
    nodes: nodes.map(stripNodeEphemeral),
    edges: edges.map(stripEdgeEphemeral),
    storyboard,
    cover,
    storyPlan,
    bookmarks: bookmarks?.length ? bookmarks : undefined,
  };
  return JSON.stringify(doc);
}

export function parseCanvasJson(raw: string, onRepair?: (count: number) => void): CanvasDocument {
  const parsed = JSON.parse(raw) as CanvasDocument;
  if (!Array.isArray(parsed?.nodes) || !Array.isArray(parsed.edges)) {
    throw new Error("画布数据损坏，已停止加载以保护原项目");
  }
  if ((parsed.schema_version ?? 1) !== CURRENT_CANVAS_SCHEMA_VERSION) {
    throw new Error("不支持此画布版本，请升级应用后再打开");
  }
  // Older versions saved non-finite coordinates as null. Keep each valid axis
  // and separate lost positions so the affected nodes can be selected again.
  const repaired = new Set<string>();
  for (const node of parsed.nodes) {
    const { x, y } = node.position ?? {};
    if (Number.isFinite(x) && Number.isFinite(y)) continue;
    node.position = {
      x: Number.isFinite(x) ? x : 72 + (repaired.size % 5) * 480,
      y: Number.isFinite(y) ? y : 112 + Math.floor(repaired.size / 5) * 360,
    };
    repaired.add(node.id);
  }
  if (repaired.size) {
    const byId = new Map(parsed.nodes.map(n => [n.id, n]));
    parsed.nodes = parsed.nodes.map(n => {
      if (n.type !== "group" || !Array.isArray(n.data.members)
        || !(repaired.has(n.id) || n.data.members.some(id => repaired.has(id)))) return n;
      return wrapGroup(n, n.data.members.flatMap(id => byId.get(id) ?? []));
    });
    onRepair?.(repaired.size);
  }
  const { storyboard } = parsed;
  if (storyboard !== undefined && (!storyboard || !Array.isArray(storyboard.shots)
    || typeof storyboard.portrait !== "boolean"
    || (storyboard.narration !== null && typeof storyboard.narration?.assetId !== "string")
    || storyboard.shots.some(s => !s || typeof s.id !== "string" || typeof s.assetId !== "string"
      || !Number.isFinite(s.start) || (s.end !== null && !Number.isFinite(s.end)) || typeof s.muted !== "boolean"))) {
    throw new Error("分镜数据损坏，已停止加载以保护原项目");
  }
  const bookmarks = Array.isArray(parsed.bookmarks) ? parsed.bookmarks.filter(b => b && typeof b.name === "string"
    && [b.x,b.y,b.zoom].every(Number.isFinite) && b.zoom > 0) : undefined;
  const { storyPlan } = parsed;
  if (storyPlan !== undefined && (!storyPlan || typeof storyPlan.story !== "string" || typeof storyPlan.ratio !== "string"
    || !Number.isInteger(storyPlan.seconds) || !Array.isArray(storyPlan.rows) || storyPlan.rows.some(row =>
      !row || ![row.id,row.scale,row.scene,row.motion].every(v => typeof v === "string") ||
      !Array.isArray(row.cards) || row.cards.some(v => typeof v !== "string") || !Number.isInteger(row.duration)))) {
    throw new Error("智能分镜草稿损坏，已停止加载以保护原项目");
  }
  const cover=typeof parsed.cover?.assetId==="string" && typeof parsed.cover.thumbPath==="string" ? parsed.cover : undefined;
  return { schema_version: CURRENT_CANVAS_SCHEMA_VERSION, ...cloneGraphSnapshot(parsed.nodes, parsed.edges), storyboard, bookmarks, storyPlan,cover };
}

export function parseViewportJson(raw: string): CanvasViewport {
  try {
    const parsed = JSON.parse(raw) as Partial<CanvasViewport> | null;
    if (
      parsed &&
      typeof parsed.x === "number" && Number.isFinite(parsed.x) &&
      typeof parsed.y === "number" && Number.isFinite(parsed.y) &&
      typeof parsed.zoom === "number" &&
      Number.isFinite(parsed.zoom) &&
      parsed.zoom > 0
    ) {
      return { x: parsed.x, y: parsed.y, zoom: parsed.zoom };
    }
  } catch {
    // Fall back to default viewport.
  }
  return { x: 0, y: 0, zoom: 1 };
}

/** Pick the first available image/video thumbnail on the canvas as a project cover. */
export function deriveProjectCover(nodes: MonaNode[]): string | null {
  for (const node of nodes) {
    if (node.type === "imageInput" || node.type === "videoInput") {
      const thumb = node.data.thumbPath;
      if (thumb) return thumb;
    }
  }
  return null;
}
