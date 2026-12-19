import { NodeResizer, type NodeProps } from "@xyflow/react";
import { memo } from "react";
import { useCanvasStore } from "@/stores/canvas";
import type { MonaNode } from "@/types/canvas";
import { NodeShell } from "./NodeShell";

type TextProps = NodeProps<Extract<MonaNode, { type: "text" | "note" }>>;

export const TextNode = memo(function TextNode({ id, data, type, selected }: TextProps) {
  const state = useCanvasStore.getState;
  const note = type === "note";
  const variables = [...new Set(data.text.match(/\{\{\s*[\w.-]+\s*\}\}/g))];
  return <NodeShell id={id} type={type} title={data.title} selected={selected}>
    <NodeResizer isVisible={selected} minWidth={180} minHeight={120}
      onResizeStart={() => state().onNodeResizeStart(id)} onResizeEnd={() => state().onNodeResizeEnd(id)} />
    <textarea value={data.text} aria-label={note ? "便签内容" : "文本内容"}
      placeholder={note ? "记录镜头备注、灵感或待办…" : "输入文本，使用 {{input}} 引用上游内容…"}
      onFocus={() => { state().selectNode(id); state().beginNodeEdit(id); }}
      onChange={e => state().updateNodeData(id, { text: e.target.value })}
      onBlur={() => state().commitNodeEdit(id)}
      className="nodrag nowheel min-h-0 flex-1 resize-none bg-transparent p-4 leading-relaxed outline-none placeholder:opacity-60" />
    <div className="flex items-center justify-between gap-2 px-4 pb-3 font-mono text-[10px] opacity-60">
      <span className="truncate">{!note && variables.join(" · ")}</span>
      <span className="shrink-0">{data.text.length} 字</span>
    </div>
  </NodeShell>;
});
