import { BaseEdge, getBezierPath, type EdgeProps } from "@xyflow/react";
import { memo } from "react";
import { useMediaVisibility } from "@/hooks/useMediaVisibility";
import { GENERATION_FLOW } from "@/lib/motion";
import { useTasks } from "@/stores/tasks";
import { getEdgeColorVar, handleOffset } from "@/lib/ports";
import type { MonaEdge } from "@/types/canvas";

function RunningEdge({ path, color }: { path: string; color: string }) {
  const { ref, visible } = useMediaVisibility<SVGPathElement>();
  return <path ref={ref} d={path} fill="none" stroke={color} strokeWidth={3} pointerEvents="none"
    className="running-edge" style={{ animationDuration: GENERATION_FLOW.edge, animationPlayState: visible ? "running" : "paused" }} />;
}

export const TypedEdge = memo(function TypedEdge({
  id,
  target,
  sourceX,
  sourceY,
  targetX,
  targetY,
  targetHandleId,
  sourcePosition,
  targetPosition,
  data,
  selected,
}: EdgeProps<MonaEdge>) {
  const [edgePath] = getBezierPath({
    sourceX: sourceX - 27,
    sourceY,
    targetX: targetX + 27,
    targetY: targetY - handleOffset(targetHandleId),
    sourcePosition,
    targetPosition,
  });

  const color = selected ? "var(--foreground)" : getEdgeColorVar(data?.portType);
  const running = useTasks(s => s.tasks.some(t => t.nodeId === target && !t.finishedAt && t.status !== "pending"));

  return (
    <><BaseEdge
      id={id}
      path={edgePath}
      style={{
        stroke: color,
        strokeWidth: selected ? 2.4 : 1.75,
        transition: "stroke 140ms ease, stroke-width 140ms ease",
      }}
    />
    {running && <RunningEdge path={edgePath} color={color} />}</>
  );
});

export const edgeTypes = {
  typed: TypedEdge,
} as const;
