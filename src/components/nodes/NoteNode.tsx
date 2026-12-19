import { NodeResizer, type NodeProps } from "@xyflow/react";
import { StickyNote, Trash2 } from "lucide-react";
import { memo } from "react";
import { cn } from "@/lib/utils";
import { useCanvasStore } from "@/stores/canvas";
import type { MonaNode } from "@/types/canvas";

type NoteProps = NodeProps<Extract<MonaNode, { type: "note" }>>;

export const NoteNode = memo(function NoteNode({ id, data, selected }: NoteProps) {
  const beginNodeEdit = useCanvasStore((s) => s.beginNodeEdit);
  const updateNodeData = useCanvasStore((s) => s.updateNodeData);
  const commitNodeEdit = useCanvasStore((s) => s.commitNodeEdit);
  const deleteNodeById = useCanvasStore((s) => s.deleteNodeById);
  const onNodeResizeStart = useCanvasStore((s) => s.onNodeResizeStart);
  const onNodeResizeEnd = useCanvasStore((s) => s.onNodeResizeEnd);

  return (
    <div
      style={{
        backgroundColor: "var(--note-bg)",
        borderColor: "var(--note-border)",
        color: "var(--note-text)",
        boxShadow: selected ? "var(--shadow-node-selected)" : "var(--shadow-node)",
      }}
      className={cn(
        "group flex h-full min-h-[120px] w-full flex-col rounded-2xl border p-3",
      )}
    >
      <NodeResizer
        isVisible={Boolean(selected)}
        minWidth={180}
        minHeight={120}
        onResizeStart={() => onNodeResizeStart(id)}
        onResizeEnd={() => onNodeResizeEnd(id)}
      />
      <div className="mb-1.5 flex items-center gap-1.5">
        <StickyNote className="size-3 shrink-0 opacity-75" />
        <input
          type="text"
          value={data.title ?? ""}
          placeholder="便签"
          onFocus={() => beginNodeEdit(id)}
          onChange={(e) => updateNodeData(id, { title: e.target.value })}
          onBlur={(e) => {
            if (e.currentTarget.value.trim() === "") updateNodeData(id, { title: "便签" });
            commitNodeEdit(id);
          }}
          aria-label="便签标题"
          className="nodrag min-w-0 flex-1 bg-transparent text-[11px] font-semibold outline-none"
        />
        <button
          type="button"
          onClick={() => deleteNodeById(id)}
          title="删除便签"
          aria-label="删除便签"
          className="nodrag flex size-5 items-center justify-center rounded-full opacity-0 transition-opacity hover:bg-accent group-hover:opacity-100"
        >
          <Trash2 className="size-3" />
        </button>
      </div>
      <textarea
        value={data.text || ""}
        placeholder="记录镜头备注、灵感或待办..."
        onFocus={() => beginNodeEdit(id)}
        onChange={(e) => updateNodeData(id, { text: e.target.value })}
        onBlur={() => commitNodeEdit(id)}
        className="nodrag nowheel min-h-[68px] flex-1 resize-none bg-transparent text-xs leading-relaxed outline-none placeholder:opacity-55"
      />
    </div>
  );
});
