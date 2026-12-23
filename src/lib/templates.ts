import { invoke } from "@tauri-apps/api/core";
import { message, open, save } from "@tauri-apps/plugin-dialog";
import type { AiNodeData, ImportedMedia, MonaEdge, MonaNode, MonaNodeType } from "@/types/canvas";
import { bounds, groupMembers } from "./canvas-geometry";
import { CURRENT_CANVAS_SCHEMA_VERSION } from "./canvas-schema";
import { createMediaNode, createNode } from "./node-factory";
import { validateConnection } from "./ports";
import { promptTokens } from "./video-references";

export interface TemplateInfo {
  name: string;
  description: string;
  recommended: string;
}
export interface TemplateSummary extends TemplateInfo {
  id: string;
  count: number;
  images: number;
  missing: number;
  warning?: string;
}
type PortableData = {
  [key: string]: string | AiNodeData["cardUses"] | Record<string, number>;
  promptBindings?: Record<string, number>;
  providerId?: string;
  cardUses?: AiNodeData["cardUses"];
  color?: string;
};
interface Workflow extends TemplateInfo {
  schema_version: number;
  nodes: { type: MonaNodeType; x: number; y: number; width?: number; height?: number; data: PortableData }[];
  edges: { source: number; target: number; port: string }[];
}

function cardOptions(uses: NonNullable<AiNodeData["cardUses"]>) {
  return Object.fromEntries(Object.entries(uses).map(([id, { image, outfit }]) => [
    id, { ...(image !== undefined && { image }), ...(outfit !== undefined && { outfit }) },
  ]));
}

export function portableGraph(nodes: MonaNode[], edges: MonaEdge[], selected: boolean, pack: boolean, info: TemplateInfo) {
  const ids = new Set(nodes.filter(n => !selected || n.selected).map(n => n.id));
  if (selected) for (const id of groupMembers(nodes, ids).keys()) ids.add(id);
  const subset = nodes.filter(n => ids.has(n.id));
  if (!subset.length) throw new Error("请先添加或选择节点");
  const indices = new Map(subset.map((n, i) => [n.id, i]));
  const refs: Record<number, string> = {};
  const graph: Workflow = {
    ...info, schema_version: CURRENT_CANVAS_SCHEMA_VERSION,
    nodes: subset.map((n, i) => {
      if (pack && n.type === "imageInput" && n.data.assetId) refs[i] = n.data.assetId;
      const data: PortableData = {};
      for (const key of Object.keys(createNode(n.type!, n.position).data)) {
        if (typeof n.data[key] === "string") data[key] = n.data[key];
      }
      if (n.type === "llm" || n.type === "image" || n.type === "video") {
        if (n.data.providerId) data.providerId = n.data.providerId;
        if (n.data.cardUses) data.cardUses = cardOptions(n.data.cardUses);
      }
      if (n.type === "group" && n.data.color) data.color = n.data.color;
      if (n.type === "video" && n.data.promptBindings) {
        const uses = n.data.promptBindings;
        data.promptBindings = Object.fromEntries(promptTokens(n.data.prompt).flatMap(({ key }) => {
          const index = indices.get(uses[key]);
          return index === undefined ? [] : [[key, index]];
        }));
      }
      if (n.type === "image" && n.data.count) data.count = String(n.data.count);
      const resizable = n.type === "group" || n.type === "note" || n.type === "text";
      return { type: n.type!, ...n.position, data, width: bounds(n).width,
        height: resizable ? bounds(n).height : undefined };
    }),
    edges: edges.filter(e => ids.has(e.source) && ids.has(e.target)).map(e => ({
      source: indices.get(e.source)!, target: indices.get(e.target)!, port: e.targetHandle ?? "in",
    })),
  };
  return { graph, refs };
}

export function instantiate(graph: Workflow, images: Record<number, ImportedMedia>, existing: MonaNode[] = []) {
  if (graph.schema_version !== CURRENT_CANVAS_SCHEMA_VERSION || !graph.nodes.length) throw new Error("不支持此模板版本");
  const left = existing.length ? Math.max(...existing.map(bounds).map(b => b.x + b.width)) + 128 : 72;
  const dx = left - Math.min(...graph.nodes.map(n => n.x));
  const dy = 112 - Math.min(...graph.nodes.map(n => n.y));
  const nodes = graph.nodes.map((n, i) => {
    const position = { x: n.x + dx, y: n.y + dy };
    const fresh = createNode(n.type, position);
    const node = images[i] ? createMediaNode(images[i], position) : fresh;
    for (const key of Object.keys(fresh.data)) {
      if (typeof n.data[key] === "string") node.data[key] = n.data[key];
    }
    if (node.type === "llm" || node.type === "image" || node.type === "video") {
      if (n.data.providerId) node.data.providerId = n.data.providerId;
      if (n.data.cardUses) node.data.cardUses = cardOptions(n.data.cardUses);
    }
    if (node.type === "group" && n.data.color) node.data.color = n.data.color;
    if (node.type === "image" && [1,2,4,8].includes(Number(n.data.count))) node.data.count = Number(n.data.count);
    if (n.width) node.style = { ...node.style, width: n.width };
    if (n.height && ["group", "note", "text"].includes(n.type)) node.style = { ...node.style, height: n.height };
    return node;
  });
  const edges: MonaEdge[] = [];
  nodes.forEach((node, i) => {
    const uses = graph.nodes[i].data.promptBindings;
    if (node.type === "video" && uses) {
      node.data.promptBindings = Object.fromEntries(promptTokens(node.data.prompt).flatMap(({ key }) => {
        const source = nodes[uses[key]];
        return source ? [[key, source.id]] : [];
      }));
    }
  });
  for (const link of graph.edges) {
    const source = nodes[link.source]?.id;
    const target = nodes[link.target]?.id;
    const check = validateConnection(nodes, source, "out", target, link.port, edges);
    if (!check.valid) throw new Error(check.reason);
    edges.push({ id: `e_${source}_${target}_${link.port}`, source, target, type: "typed",
      sourceHandle: "out", targetHandle: link.port, data: { portType: check.portType } });
  }
  return { nodes, edges };
}

const filters = [{ name: "Mona Canvas 工作流", extensions: ["json"] }];
export const templates = {
  list: () => invoke<TemplateSummary[]>("list_templates"),
  async importFile() {
    const path = await open({ title: "导入 .monacanvas.json 模板", filters, multiple: false });
    return path ? invoke<TemplateSummary>("import_template", { path }) : null;
  },
  async exportFile(projectId: string, payload: ReturnType<typeof portableGraph>) {
    const path = await save({ filters, defaultPath: "工作流.monacanvas.json", title: "导出工作流模板" });
    if (!path) return null;
    if (!path.toLowerCase().endsWith(".monacanvas.json")) throw new Error("请保留 .monacanvas.json 文件后缀");
    return invoke<TemplateSummary>("export_template", { projectId, path, ...payload });
  },
  async unpack(projectId: string, id: string, existing?: MonaNode[]) {
    const [graph, images, warning] = await invoke<[Workflow, Record<number, ImportedMedia>, string | null]>("unpack_template", { projectId, id });
    if (warning) await message(warning, { title: "请检查模板配置", kind: "warning" });
    return instantiate(graph, images, existing);
  },
};
