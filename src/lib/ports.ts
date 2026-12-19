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

export function sharedInput(target: MonaNodeType | undefined, source?: PortType) {
  return target && NODE_PORTS[target].find(p => isReference(p.id) && p.type === source);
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
  return sharedInput(dst?.type, getPortDef(src?.type, "out", "output")?.type)?.id ?? handle;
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
