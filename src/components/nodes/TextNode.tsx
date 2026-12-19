import type { NodeProps } from "@xyflow/react";
import { Type } from "lucide-react";
import { memo, useMemo } from "react";
import { NodeShell } from "@/components/nodes/NodeShell";
import { NODE_PORTS } from "@/lib/ports";
import { useCanvasStore } from "@/stores/canvas";
import type { MonaNode } from "@/types/canvas";

type TextProps = NodeProps<Extract<MonaNode, { type: "text" }>>;

const TEXT_INPUTS = NODE_PORTS.text.filter((p) => p.direction === "input");
const TEXT_OUTPUTS = NODE_PORTS.text.filter((p) => p.direction === "output");

function extractVars(text: string): string[] {
  const matches = text.match(/\{\{\s*[\w.-]+\s*\}\}/g);
  if (!matches) return [];
  return Array.from(new Set(matches.map((m) => m.replace(/\s+/g, ""))));
}

export const TextNode = memo(function TextNode({ id, data, selected }: TextProps) {
  const beginNodeEdit = useCanvasStore((s) => s.beginNodeEdit);
  const updateNodeData = useCanvasStore((s) => s.updateNodeData);
  const commitNodeEdit = useCanvasStore((s) => s.commitNodeEdit);

  const variables = useMemo(() => extractVars(data.text || ""), [data.text]);

  return (
    <NodeShell
      id={id}
      title={data.title ?? ""}
      defaultTitle="文本 / 提示词"
      icon={<Type className="size-3" />}
      selected={selected}
      inputs={TEXT_INPUTS}
      outputs={TEXT_OUTPUTS}
      badge="text"
    >
      <textarea
        value={data.text || ""}
        placeholder="输入提示词或脚本文本，支持 {{input}} 变量拼接..."
        rows={4}
        onFocus={() => beginNodeEdit(id)}
        onChange={(e) => updateNodeData(id, { text: e.target.value })}
        onBlur={() => commitNodeEdit(id)}
        className="nodrag nowheel min-h-[84px] w-full resize-y rounded-lg border border-border bg-[var(--card-subtle)] p-2 text-xs leading-relaxed text-foreground outline-none placeholder:text-muted-foreground/70 focus:border-border-strong"
      />
      <div className="flex flex-wrap items-center justify-between gap-1.5 text-[10.5px] text-muted-foreground">
        <div className="flex flex-wrap items-center gap-1">
          {variables.length > 0 ? (
            variables.map((v) => (
              <span
                key={v}
                className="rounded border border-border-strong bg-accent px-1.5 py-0 font-mono text-[10px] text-foreground"
              >
                {v}
              </span>
            ))
          ) : (
            <span>支持 {"{{input}}"}</span>
          )}
        </div>
        <span className="font-mono tabular-nums">{(data.text || "").length} 字</span>
      </div>
    </NodeShell>
  );
});
