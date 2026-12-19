import type { MonaNode } from "@/types/canvas";

export function bounds(node: MonaNode) {
  const { x, y } = node.position;
  const width = node.width ?? node.measured?.width ?? Number(node.style?.width ?? 280);
  const height = node.height ?? node.measured?.height ?? Number(node.style?.height ?? 180);
  return { x, y, width, height };
}

// Membership is determined once at gesture start, so moving a frame over other
// nodes doesn't pick them up mid-drag. A child moves at most once per gesture.
export function groupMembers(nodes: MonaNode[], moving: Set<string>) {
  const groups = nodes.filter((node) => node.type === "group" && moving.has(node.id));
  const members = new Map<string, MonaNode>();
  for (const group of groups) {
    const box = bounds(group);
    for (const node of nodes) {
      if (moving.has(node.id) || members.has(node.id) || node.type === "group") continue;
      const { x, y, width, height } = bounds(node);
      if (x >= box.x && y >= box.y && x + width <= box.x + box.width && y + height <= box.y + box.height) {
        members.set(node.id, group);
      }
    }
  }
  return members;
}

export function alignmentGuides(active: MonaNode, nodes: MonaNode[], zoom: number) {
  const guides: { x?: number; y?: number } = {};
  const rect = bounds(active);
  const distance = { x: 4 / zoom, y: 4 / zoom };
  for (const node of nodes) {
    if (node.selected || node.dragging || node.hidden || node.id === active.id || node.type === "group") continue;
    const box = bounds(node);
    for (const axis of ["x", "y"] as const) {
      const size = axis === "x" ? "width" : "height";
      for (const factor of [0, 0.5, 1]) {
        const line = box[axis] + factor * box[size];
        const delta = Math.abs(rect[axis] + factor * rect[size] - line);
        if (delta <= distance[axis]) {
          distance[axis] = delta;
          guides[axis] = line;
        }
      }
    }
  }
  return guides;
}
