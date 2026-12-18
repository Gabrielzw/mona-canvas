import { BaseEdge, getBezierPath, type EdgeProps } from "@xyflow/react";
import { memo } from "react";
import { getEdgeColorVar } from "@/lib/ports";
import type { MonaEdge } from "@/types/canvas";

export const TypedEdge = memo(function TypedEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
  selected,
}: EdgeProps<MonaEdge>) {
  const [edgePath] = getBezierPath({
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
  });

  const color = selected ? "var(--foreground)" : getEdgeColorVar(data?.portType);

  return (
    <BaseEdge
      id={id}
      path={edgePath}
      style={{
        stroke: color,
        strokeWidth: selected ? 2.4 : 1.75,
        transition: "stroke 140ms ease, stroke-width 140ms ease",
      }}
    />
  );
});

export const edgeTypes = {
  typed: TypedEdge,
} as const;
