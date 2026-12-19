import { NodeResizer, type NodeProps } from "@xyflow/react";
import { memo } from "react";
import { useCanvasStore } from "@/stores/canvas";
import type { MonaNode } from "@/types/canvas";
import { NodeHeading } from "./NodeShell";

type GroupProps = NodeProps<Extract<MonaNode, { type: "group" }>>;

export const GroupNode = memo(function GroupNode({ id, data, selected }: GroupProps) {
  const state = useCanvasStore.getState;
  return <div className="canvas-node h-full" data-selected={selected}>
    <NodeResizer isVisible={selected} minWidth={240} minHeight={160}
      onResizeStart={() => state().onNodeResizeStart(id)} onResizeEnd={() => state().onNodeResizeEnd(id)} />
    <NodeHeading id={id} type="group" title={data.title} />
  </div>;
});
