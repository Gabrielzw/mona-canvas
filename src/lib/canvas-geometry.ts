import type { MonaNode } from "@/types/canvas";

export function bounds(node: MonaNode) {
  const { x, y } = node.position;
  const width = node.width ?? node.measured?.width ?? Number(node.style?.width ?? 280);
  const imageHeight =
    node.type === "imageInput" && node.data.height && node.data.width
      ? Math.min(460, Math.max(96, ((width - 2) * node.data.height) / node.data.width)) + 2
      : 202;
  const height = node.height ?? node.measured?.height ?? Number(node.style?.height ?? imageHeight);
  return { x, y, width, height };
}

// Membership is determined once at gesture start, so moving a frame over other
// nodes doesn't pick them up mid-drag. A child moves at most once per gesture.
export function groupMembers(nodes: MonaNode[], moving: Set<string>) {
  const groups = nodes.filter((node) => node.type === "group" && moving.has(node.id));
  const members = new Map<string, MonaNode>();
  const byId = new Map(nodes.map(n=>[n.id,n]));
  for (const group of groups) {
    if (group.type==="group" && group.data.members) {
      for (const id of group.data.members) {
        const child = byId.get(id);
        if (child && child.type!=="group" && !moving.has(id) && !members.has(id)) members.set(id,group);
      }
      continue;
    }
    const box = bounds(group);
    for (const node of nodes) {
      if (moving.has(node.id) || members.has(node.id) || node.type === "group") continue;
      const { x, y, width, height } = bounds(node);
      if (
        x >= box.x && y >= box.y && x + width <= box.x + box.width && y + height <= box.y + box.height
      ) {
        members.set(node.id, group);
      }
    }
  }
  return members;
}

export function wrapGroup(group: MonaNode, children: MonaNode[]) {
  if (!children.length || group.type !== "group") return group;
  const boxes = children.map(bounds);
  const x = Math.min(...boxes.map((b) => b.x)) - 52;
  const y = Math.min(...boxes.map((b) => b.y)) - 52;
  const width = Math.max(320, Math.max(...boxes.map((b) => b.x + b.width)) - x + 52);
  const height = Math.max(...boxes.map((b) => b.y + b.height)) - y + 40;
  return {
    ...group,
    position: { x, y },
    width,
    height,
    style: { width, height },
    data: { ...group.data, members: children.map((n) => n.id) },
  } as MonaNode;
}

export function refreshGroups(nodes: MonaNode[]) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  return nodes.map((group) => {
    if (group.type !== "group" || !group.data.members) return group;
    const children = group.data.members.flatMap((id) => byId.get(id) ?? []);
    return children.length ? wrapGroup(group, children) : { ...group, data: { ...group.data, members: [] } };
  });
}

export type Layout = "横排" | "竖排" | "网格" | "水平等距" | "垂直等距" | "避让重叠";

export function arrange(nodes: MonaNode[], mode: Layout, selection: boolean, columns?: number) {
  const targets = nodes.filter((n) => !selection || n.selected);
  const members = groupMembers(nodes, new Set(targets.filter((n) => n.type === "group").map((n) => n.id)));
  const roots = targets.filter((n) => !members.has(n.id));
  if (!roots.length) return nodes;
  const vertical = mode === "垂直等距" || mode === "竖排";
  const axis = vertical ? "y" : "x";
  const size = vertical ? "height" : "width";
  if (mode !== "网格" && mode !== "避让重叠") roots.sort((a, b) => a.position[axis] - b.position[axis]);
  const boxes = roots.map(bounds);
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  const cols = columns ?? Math.ceil(Math.sqrt(roots.length));
  const stepX = Math.max(...boxes.map((b) => b.width)) + 88;
  const stepY = Math.max(...boxes.map((b) => b.height)) + 90;
  const gap =
    mode.endsWith("等距") && boxes.length > 1
      ? Math.max(
          80,
          (Math.max(...boxes.map((b) => b[axis] + b[size])) -
            boxes[0][axis] -
            boxes.reduce((sum, b) => sum + b[size], 0)) /
            (boxes.length - 1),
        )
      : 88;
  const fixed = selection
    ? nodes.filter((n) => !n.selected && !members.has(n.id) && n.type !== "group").map(bounds)
    : [];
  const deltas = new Map<string, { x: number; y: number }>();
  let cursor = vertical ? y : x;
  roots.forEach((node, i) => {
    const b = boxes[i];
    const next = { x, y };
    if (mode === "避让重叠") {
      next.x = b.x;
      next.y = b.y;
      for (const other of fixed.sort((a, b) => a.y - b.y)) {
        if (
          next.x < other.x + other.width + 64 &&
          next.x + b.width + 64 > other.x &&
          next.y < other.y + other.height + 76 &&
          next.y + b.height + 76 > other.y
        )
          next.y = other.y + other.height + 76;
      }
      fixed.push({ ...b, ...next });
    } else if (mode === "网格") {
      next.x += (i % cols) * stepX;
      next.y += Math.floor(i / cols) * stepY;
    } else {
      if (mode.endsWith("等距")) Object.assign(next, node.position);
      next[axis] = cursor;
      cursor += b[size] + gap;
    }
    deltas.set(node.id, { x: next.x - b.x, y: next.y - b.y });
  });
  return nodes.map((node) => {
    const delta = deltas.get(members.get(node.id)?.id ?? node.id);
    return delta && (delta.x || delta.y)
      ? { ...node, position: { x: node.position.x + delta.x, y: node.position.y + delta.y } }
      : node;
  });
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
