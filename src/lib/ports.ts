import type { MonaNode, MonaNodeType, PortDef, PortType } from "@/types/canvas";

export const NODE_PORTS: Record<MonaNodeType, PortDef[]> = {
  text: [
    { id: "in", label: "text", type: "text", direction: "input" },
    { id: "out", label: "text", type: "text", direction: "output" },
  ],
  imageInput: [
    { id: "in", label: "image", type: "image", direction: "input" },
    { id: "out", label: "image", type: "image", direction: "output" },
  ],
  videoInput: [
    { id: "in", label: "video", type: "video", direction: "input" },
    { id: "out", label: "video", type: "video", direction: "output" },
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

  const resolvedType: PortType =
    outPort.type === "any" ? inPort.type : outPort.type;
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
