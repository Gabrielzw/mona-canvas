import { useConnection } from "@xyflow/react";
import { useShallow } from "zustand/react/shallow";
import { adaptVideoInputs, connectionFromHandles, getPortDef, resolveInput, videoMode } from "@/lib/ports";
import { useCanvasStore } from "@/stores/canvas";

// Only the target reacts to a valid snap. Hover never writes to the graph.
export function useVideoInputs(id: string, video = true) {
  const incoming = useCanvasStore(useShallow(s => s.edges.filter(e => e.target === id)));
  const pending = useConnection(c => {
    if (!video || !c.isValid) return null;
    const link = connectionFromHandles(c.fromHandle, c.toHandle);
    if (!link || link.target !== id) return null;
    const source = c.fromHandle?.type === "source" ? c.fromNode : c.toNode;
    const kind = getPortDef(source?.type, link.sourceHandle, "output")?.type;
    const targetHandle = resolveInput("video", kind, link.targetHandle);
    return { ...link, id: "pending", targetHandle };
  });
  const inputs = pending ? [...adaptVideoInputs(incoming, id, pending.targetHandle), pending] : incoming;
  const savedMode = videoMode(incoming);
  return { incoming, inputs, preview: !!pending, savedMode, mode: pending ? videoMode(inputs) : savedMode };
}
