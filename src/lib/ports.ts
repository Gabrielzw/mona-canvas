import type { Connection, Edge } from "@xyflow/react";
import type { MediaKind, MonaEdge, MonaNode, MonaNodeType, PortDef, PortType } from "@/types/canvas";

const prompt: PortDef = { id: "in", label: "提示词", type: "text", direction: "input" };
const reference = { id: "reference", label: "参考图", type: "image", direction: "input" } as const;
export const referencePorts: (PortDef & { type: MediaKind })[] = [
  reference,
  { id: "referenceAudio", label: "参考音频", type: "audio", direction: "input" },
  { id: "referenceVideo", label: "参考视频", type: "video", direction: "input" },
];

export function isReference(handle?: string | null) {
  return referencePorts.some(p => p.id === handle);
}

export function isFrame(handle?: string | null) {
  return handle === "first" || handle === "last";
}

type Endpoint = { nodeId: string; type: "source" | "target"; id?: string | null };

// React Flow reports the start of the drag first, including reverse drags.
export function connectionFromHandles(from?: Endpoint | null, to?: Endpoint | null): Connection | null {
  if (!from || !to || from.type === to.type) return null;
  const [output, input] = from.type === "source" ? [from, to] : [to, from];
  return { source: output.nodeId, sourceHandle: output.id ?? null, target: input.nodeId, targetHandle: input.id ?? null };
}

export const videoModes = ["多参考", "文生视频", "首尾帧"] as const;
export type VideoMode = typeof videoModes[number];

export function videoMode(inputs: Pick<MonaEdge, "targetHandle">[]): VideoMode {
  if (inputs.some(e => isReference(e.targetHandle))) return "多参考";
  if (inputs.some(e => isFrame(e.targetHandle))) return "首尾帧";
  return "文生视频";
}

export function sharedInput(target: MonaNodeType | undefined, source?: PortType) {
  return target && NODE_PORTS[target].find(p => isReference(p.id) && p.type === source);
}

export function resolveInput(target: MonaNodeType | undefined, source?: PortType, handle?: string | null) {
  return handle === "in" ? sharedInput(target, source)?.id ?? handle : handle;
}

// Extra drop targets fan out only during connections. Resting edges share the center.
export function handleOffset(id?: string | null) {
  return id ? { first: -34, last: 34 }[id] ?? 0 : 0;
}

// The single visible input accepts either a prompt or a reference. Resolve the
// gesture before validation; the saved graph always uses a concrete typed port.
export function dropPort(nodes: MonaNode[], source: string, target: string, handle?: string | null) {
  if (handle !== "in") return handle;
  const src = nodes.find(n => n.id === source);
  const dst = nodes.find(n => n.id === target);
  return resolveInput(dst?.type, getPortDef(src?.type, "out", "output")?.type, handle);
}

// Project a gesture onto a valid graph before committing it. Never silently
// discard audio/video or excess images to satisfy a first/last-frame request.
export function adaptVideoInputs(edges: MonaEdge[], target: string, port?: string | null) {
  if (isReference(port) && edges.some(e => e.target === target && isFrame(e.targetHandle))) {
    const seen = new Set<string>();
    return edges.flatMap(e => {
      if (e.target !== target || !isFrame(e.targetHandle)) return [e];
      // The same image may have been used as both the first and last frame.
      if (seen.has(e.source)) return [];
      seen.add(e.source);
      return [{ ...e, id: `e_${e.source}_${target}_reference`, targetHandle: "reference" }];
    });
  }
  if (isFrame(port)) {
    const refs = edges.filter(e => e.target === target && isReference(e.targetHandle));
    if (refs.length === 1 && refs[0].targetHandle === "reference") {
      const opposite = port === "first" ? "last" : "first";
      return edges.map(e => e === refs[0] ? { ...e, id: `e_${e.source}_${target}_${opposite}`, targetHandle: opposite } : e);
    }
  }
  return edges;
}

export function planConnection(nodes: MonaNode[], edges: MonaEdge[], link: Connection | Edge) {
  const { source, target, sourceHandle } = link;
  const targetHandle = dropPort(nodes, source, target, link.targetHandle) ?? null;
  const adapted = nodes.some(n => n.id === target && n.type === "video")
    ? adaptVideoInputs(edges, target, targetHandle) : edges;
  const check = validateConnection(nodes, source, sourceHandle, target, targetHandle, adapted);
  return { ...check, targetHandle, edges: adapted };
}

export const NODE_PORTS: Record<MonaNodeType, PortDef[]> = {
  frame: [
    { id: "in", label: "视频", type: "video", direction: "input" },
    { id: "out", label: "抽帧图", type: "image", direction: "output" },
  ],
  llm: [prompt, reference, { id: "out", label: "文本", type: "text", direction: "output" }],
  image: [prompt, reference, { id: "out", label: "图片", type: "image", direction: "output" }],
  video: [
    prompt, ...referencePorts,
    { id: "first", label: "首帧", type: "image", direction: "input" },
    { id: "last", label: "尾帧", type: "image", direction: "input" },
    { id: "out", label: "视频", type: "video", direction: "output" },
  ],
  audio: [
    prompt,
    { id: "out", label: "音频", type: "audio", direction: "output" },
  ],
  text: [
    { id: "in", label: "text", type: "text", direction: "input" },
    { id: "out", label: "text", type: "text", direction: "output" },
  ],
  imageInput: [
    { id: "out", label: "image", type: "image", direction: "output" },
  ],
  videoInput: [
    { id: "out", label: "video", type: "video", direction: "output" },
  ],
  audioInput: [
    { id: "out", label: "音频", type: "audio", direction: "output" },
  ],
  note: [],
  group: [],
};

export function getPortDef(
  nodeType: MonaNodeType | string | undefined,
  handleId: string | null | undefined,
  direction: "input" | "output",
): PortDef | undefined {
  if (!nodeType || !(nodeType in NODE_PORTS)) return undefined;
  const ports = NODE_PORTS[nodeType as MonaNodeType];
  if (handleId) {
    return ports.find((p) => p.id === handleId && p.direction === direction);
  }
  return ports.find((p) => p.direction === direction);
}

export function arePortsCompatible(source: PortType, target: PortType): boolean {
  if (source === "any" || target === "any") return true;
  return source === target;
}

export function validateConnection(
  nodes: MonaNode[],
  sourceId: string | null | undefined,
  sourceHandle: string | null | undefined,
  targetId: string | null | undefined,
  targetHandle: string | null | undefined,
  existingEdges: MonaEdge[] = [],
): { valid: boolean; portType?: PortType; reason?: string } {
  if (!sourceId || !targetId) {
    return { valid: false, reason: "无效的连接端点" };
  }
  if (sourceId === targetId) {
    return { valid: false, reason: "不能连接到节点自身" };
  }

  const sourceNode = nodes.find((n) => n.id === sourceId);
  const targetNode = nodes.find((n) => n.id === targetId);
  if (!sourceNode || !targetNode) {
    return { valid: false, reason: "找不到目标节点" };
  }

  const outPort = getPortDef(sourceNode.type, sourceHandle, "output");
  const inPort = getPortDef(targetNode.type, targetHandle, "input");
  if (!outPort || !inPort) {
    return { valid: false, reason: "该节点没有匹配的输入/输出端口" };
  }

  if (!arePortsCompatible(outPort.type, inPort.type)) {
    return {
      valid: false,
      reason: `端口类型不兼容：${outPort.type} → ${inPort.type}`,
    };
  }

  const connected = existingEdges.filter(edge => edge.target === targetId);
  if (connected.some(edge => edge.source === sourceId && (edge.targetHandle ?? "in") === inPort.id)) {
    return { valid: false, reason: "该连线已存在" };
  }
  if (targetNode.type === "frame" && connected.length) {
    return { valid: false, reason: "抽帧节点只能连接一个视频" };
  }
  const multi = targetNode.type === "video" && isReference(inPort.id);
  if (targetNode.type === "video" && inPort.id !== "in" && connected.some(({ targetHandle }) =>
    targetHandle && targetHandle !== "in" && isReference(targetHandle) !== multi)) {
    return { valid: false, reason: "多参考与首尾帧不能同时使用" };
  }
  if (inPort.type === "image" && !multi) {
    if (connected.some((edge) => edge.targetHandle === inPort.id)) {
      return { valid: false, reason: "此图片端口已有连线，请先断开" };
    }
  }

  const resolvedType: PortType =
    outPort.type === "any" ? inPort.type : outPort.type;

  const adjacency = new Map<string, string[]>();
  for (const edge of existingEdges) {
    const targets = adjacency.get(edge.source) ?? [];
    targets.push(edge.target);
    adjacency.set(edge.source, targets);
  }
  const stack = [targetId];
  const visited = new Set<string>();
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current === sourceId) {
      return { valid: false, reason: "不能创建循环连线" };
    }
    if (visited.has(current)) continue;
    visited.add(current);
    for (const next of adjacency.get(current) ?? []) stack.push(next);
  }

  return { valid: true, portType: resolvedType };
}

export function getPortColorVar(type: PortType | undefined): string {
  switch (type) {
    case "text":
      return "var(--port-text)";
    case "image":
      return "var(--port-image)";
    case "video":
      return "var(--port-video)";
    case "audio":
      return "var(--port-audio)";
    default:
      return "var(--muted-foreground)";
  }
}

export function getEdgeColorVar(type: PortType | undefined): string {
  switch (type) {
    case "image":
      return "var(--edge-image)";
    case "video":
      return "var(--edge-video)";
    case "audio":
      return "var(--edge-audio)";
    case "text":
    default:
      return "var(--edge-default)";
  }
}

export function formatBytes(bytes: number | undefined): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatDuration(seconds: number | undefined): string {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return "";
  const total = Math.round(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return mins > 0 ? `${mins}:${secs.toString().padStart(2, "0")}` : `${secs}s`;
}
