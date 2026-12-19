import { NodeResizer, useReactFlow, type NodeProps } from "@xyflow/react";
import { ChevronDown, ChevronRight, Copy, Play, Palette } from "lucide-react";
import { Popover } from "radix-ui";
import { TemplateDialog } from "@/components/panels/Templates";
import { groupMembers } from "@/lib/canvas-geometry";
import { runNode } from "@/stores/tasks";
import { memo } from "react";
import { useCanvasStore } from "@/stores/canvas";
import type { MonaNode } from "@/types/canvas";
import { NodeHeading } from "./NodeShell";

type GroupProps = NodeProps<Extract<MonaNode, { type: "group" }>>;
const colors = { default: "默认", image: "蓝色", video: "紫色", audio: "橙色", text: "灰色" };

export const GroupNode = memo(function GroupNode({ id, data, selected }: GroupProps) {
  const state = useCanvasStore.getState;
  const projectId = useCanvasStore((s) => s.projectId);
  const { fitView } = useReactFlow();
  const color =
    data.color && Object.hasOwn(colors, data.color) && data.color !== "default"
      ? `var(--port-${data.color})`
      : undefined;
  const members = () => [...groupMembers(state().nodes, new Set([id])).keys()];
  const actions = (
    <div className="nodrag flex items-center gap-1 [&_button]:cursor-pointer" onClick={(e) => e.stopPropagation()}>
      <button
        className="version-action"
        title={data.collapsed ? "展开分组" : "折叠分组"}
        onClick={() => {
          state().selectNode(id);
          state().updateNodeData(
            id,
            { collapsed: !data.collapsed, members: data.members ?? members() },
            { recordHistory: true },
          );
        }}
      >
        {data.collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
      </button>
      <button className="version-action" title="运行整组" onClick={() => void runNode(id, false, members())}>
        <Play size={13} />
      </button>
      <button
        className="version-action"
        title="复制整组"
        onClick={() => {
          state().selectNode(id);
          state().duplicateSelected();
          const copies = state().nodes.filter((n) => n.selected && n.type === "group");
          if (copies.length) {
            state().selectNode(copies[0].id);
            requestAnimationFrame(() => void fitView({ nodes: copies, padding: 0.22, maxZoom: 1 }));
          }
        }}
      >
        <Copy size={13} />
      </button>
      <Popover.Root>
        <Popover.Trigger className="version-action" title="分组改色">
          <Palette size={14} />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content side="top" className="node-popover nodrag flex">
            {Object.entries(colors).map(([key, label]) => (
              <Popover.Close
                className="version-action"
                key={key}
                title={label}
                onClick={() => state().updateNodeData(id, { color: key }, { recordHistory: true })}
              >
                <span className="size-4 rounded-full border" style={{ background: `var(--port-${key},var(--card))` }} />
              </Popover.Close>
            ))}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      {projectId && <TemplateDialog projectId={projectId} group={{ id, title: data.title }} />}
    </div>
  );
  return (
    <div
      className="canvas-node h-full"
      data-selected={selected}
      style={color ? { borderColor: color, background: `color-mix(in srgb, ${color} 8%, transparent)` } : undefined}
    >
      <NodeResizer
        isVisible={selected && !data.collapsed}
        minWidth={320}
        minHeight={160}
        onResizeStart={() => state().onNodeResizeStart(id)}
        onResizeEnd={() => state().onNodeResizeEnd(id)}
      />
      <NodeHeading id={id} type="group" title={data.title} status={actions} />
      {data.collapsed && (
        <div className="group-header flex h-full items-center justify-center text-xs text-muted-foreground">
          {data.members?.length} 个节点 · 已折叠
        </div>
      )}
    </div>
  );
});
