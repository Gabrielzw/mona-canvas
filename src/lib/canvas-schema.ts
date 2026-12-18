import type { CanvasDocument, CanvasViewport, MonaEdge, MonaNode } from "@/types/canvas";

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

export function serializeCanvasJson(nodes: MonaNode[], edges: MonaEdge[]): string {
  const doc: CanvasDocument = {
    schema_version: CURRENT_CANVAS_SCHEMA_VERSION,
    nodes: nodes.map(stripNodeEphemeral),
    edges: edges.map(stripEdgeEphemeral),
  };
  return JSON.stringify(doc);
}

export function parseCanvasJson(raw: string): CanvasDocument {
  try {
    const parsed = JSON.parse(raw) as Partial<CanvasDocument> | null;
    if (!parsed || typeof parsed !== "object") {
      return { schema_version: CURRENT_CANVAS_SCHEMA_VERSION, nodes: [], edges: [] };
    }
    const version =
      typeof parsed.schema_version === "number" ? parsed.schema_version : 1;
    const nodes = Array.isArray(parsed.nodes) ? (parsed.nodes as MonaNode[]) : [];
    const edges = Array.isArray(parsed.edges) ? (parsed.edges as MonaEdge[]) : [];
    // Future schema migrations hook in here when version < CURRENT_CANVAS_SCHEMA_VERSION.
    return {
      schema_version: Math.max(version, CURRENT_CANVAS_SCHEMA_VERSION),
      nodes,
      edges,
    };
  } catch {
    return { schema_version: CURRENT_CANVAS_SCHEMA_VERSION, nodes: [], edges: [] };
  }
}

export function parseViewportJson(raw: string): CanvasViewport {
  try {
    const parsed = JSON.parse(raw) as Partial<CanvasViewport> | null;
    if (
      parsed &&
      typeof parsed.x === "number" &&
      typeof parsed.y === "number" &&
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
      const thumb = node.data.thumbPath || (node.type === "imageInput" ? node.data.filePath : undefined);
      if (thumb) return thumb;
    }
  }
  return null;
}
