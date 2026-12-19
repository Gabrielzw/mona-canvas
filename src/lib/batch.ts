import { bounds, groupMembers, wrapGroup } from "./canvas-geometry";
import { createNode } from "./node-factory";
import { link } from "./story-plan";
import type { MonaNode, MonaEdge } from "@/types/canvas";

export function batchRows(nodes: MonaNode[], scope?: string[]) {
  const selected = new Set(scope ?? nodes.filter((n) => n.selected).map((n) => n.id));
  const parents = groupMembers(nodes, new Set(nodes.filter((n) => n.type === "group").map((n) => n.id)));
  const groups = new Map<string, { id: string; title: string; nodes: MonaNode[] }>();
  for (const node of nodes) {
    if (!["image", "video", "llm", "frame"].includes(node.type!)) continue;
    const parent = parents.get(node.id) ?? node;
    if (selected.size && !selected.has(node.id) && !selected.has(parent.id)) continue;
    if (!groups.has(parent.id)) groups.set(parent.id, { id: parent.id, title: parent.data.title, nodes: [] });
    groups.get(parent.id)!.nodes.push(node);
  }
  return [...groups.values()];
}

export function batchTasks(
  rows: ReturnType<typeof batchRows>,
  selected: string[],
  completed: Set<string>,
  skip: boolean,
) {
  const tasks = rows
    .flatMap((row) => (selected.includes(row.id) ? row.nodes : []))
    .filter((n) => !skip || !completed.has(n.id));
  const count = tasks.reduce((sum, n) => sum + (n.type === "image" ? (n.data.count ?? 1) : 1), 0);
  return { tasks, count };
}

export function materialGraph(existing: MonaNode[], sources: MonaNode[], kind: "image" | "video", prompt: string) {
  const nodes: MonaNode[] = [],
    edges: MonaEdge[] = [];
  const x = Math.max(0, ...existing.map(bounds).map((b) => b.x + b.width)) + 160;
  let y = 120;
  for (const source of sources) {
    const input = { ...source, position: { x, y } };
    const out = createNode(kind, { x: x + bounds(input).width + 120, y });
    out.data.prompt = prompt;
    out.data.title = `${source.data.title} · ${kind === "video" ? "视频" : "画面"}`;
    const group = createNode("group", { x, y });
    group.data.title = `素材 · ${source.data.title}`;
    const box = wrapGroup(group, [input, out]);
    nodes.push(box, input, out);
    link(
      [input, out],
      edges,
      input,
      out,
      input.type === "text"
        ? "in"
        : input.type === "videoInput"
          ? "referenceVideo"
          : input.type === "audioInput"
            ? "referenceAudio"
            : kind === "video"
              ? "first"
              : "reference",
    );
    y += bounds(box).height + 96;
  }
  return { nodes, edges };
}
