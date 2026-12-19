import { NodeResizer, type NodeProps } from "@xyflow/react";
import { BoxSelect, Trash2 } from "lucide-react";
import { memo } from "react";
import { cn } from "@/lib/utils";
import { useCanvasStore } from "@/stores/canvas";
import type { MonaNode } from "@/types/canvas";

type GroupProps = NodeProps<Extract<MonaNode, { type: "group" }>>;

export const GroupNode = memo(function GroupNode({ id, data, selected }: GroupProps) {
  const beginNodeEdit = useCanvasStore((s) => s.beginNodeEdit);
  const updateNodeData = useCanvasStore((s) => s.updateNodeData);
  const commitNodeEdit = useCanvasStore((s) => s.commitNodeEdit);
  const deleteNodeById = useCanvasStore((s) => s.deleteNodeById);
  const onNodeResizeStart = useCanvasStore((s) => s.onNodeResizeStart);
  const onNodeResizeEnd = useCanvasStore((s) => s.onNodeResizeEnd);

  return (
    <div
      style={{
        backgroundColor: "var(--group-bg)",
        borderColor: selected ? "var(--ring)" : "var(--group-border)",
      }}
      className={cn(
        "group relative h-full w-full rounded-3xl border border-dashed transition-colors",
      )}
    >
      <NodeResizer
        isVisible={Boolean(selected)}
        minWidth={240}
        minHeight={160}
        onResizeStart={() => onNodeResizeStart(id)}
        onResizeEnd={() => onNodeResizeEnd(id)}
      />
      <div className="group-header flex cursor-grab items-center justify-between gap-2 px-4 py-2.5">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 text-muted-foreground">
          <BoxSelect className="size-3.5 shrink-0" />
          <input
            type="text"
            value={data.title ?? ""}
            placeholder="分组"
            onFocus={() => beginNodeEdit(id)}
            onChange={(e) => updateNodeData(id, { title: e.target.value })}
            onBlur={(e) => {
              if (e.currentTarget.value.trim() === "") updateNodeData(id, { title: "分组" });
              commitNodeEdit(id);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
            }}
            aria-label="分组名称"
            className="nodrag min-w-0 w-1/2 bg-transparent text-xs font-medium text-foreground/85 outline-none focus:rounded focus:bg-card/80 focus:px-1.5"
          />
        </div>
        <button
          type="button"
          onClick={() => deleteNodeById(id)}
          title="删除分组"
          aria-label="删除分组"
          className="nodrag flex size-6 items-center justify-center rounded-full text-muted-foreground opacity-0 transition-opacity hover:bg-destructive/10 hover:text-destructive group-hover:opacity-100"
        >
          <Trash2 className="size-3" />
        </button>
      </div>
    </div>
  );
});
