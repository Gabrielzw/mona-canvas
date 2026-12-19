import type { Node, NodeProps } from "@xyflow/react";
import { Bot } from "lucide-react";
import { memo } from "react";
import { useVideoInputs } from "@/hooks/useVideoInputs";
import { statusLabels } from "@/lib/ai";
import { aspectRatio } from "@/lib/node-factory";
import { useCanvasStore } from "@/stores/canvas";
import { useTasks } from "@/stores/tasks";
import type { AiKind, AiNodeData } from "@/types/canvas";
import { EmptyMedia, MediaPreview } from "./MediaPreview";
import { NodeShell } from "./NodeShell";

function VideoModeBadge({ id }: { id: string }) {
  const { mode, preview, savedMode } = useVideoInputs(id);
  if (!preview && mode === "文生视频") return null;
  const label = savedMode === "首尾帧" && mode === "多参考" ? "多参考 · 首尾帧转为参考图"
    : savedMode === "多参考" && mode === "首尾帧" ? "首尾帧 · 参考图补为另一帧" : mode;
  return <span className={`pointer-events-none whitespace-nowrap rounded-full px-2 py-0.5 ${
    preview ? "bg-primary text-primary-foreground" : "bg-accent text-foreground"
  }`}>{label}</span>;
}

export const AiNode = memo(function AiNode({ id, type, data, selected }: NodeProps<Node<AiNodeData, AiKind>>) {
  const task = useTasks(s => s.tasks.find(t => t.nodeId === id));
  const result = useTasks(s => s.outputs.find(o => o.nodeId === id && o.active));
  const incoming = useCanvasStore(s => s.edges.some(e => e.target === id));
  const running = task && !task.finishedAt;
  const ratio = aspectRatio(data.size);
  const status = running ? <span className="font-mono">{statusLabels[task.status]} {task.progress}%</span>
    : task?.error ? <span title={task.error} className="text-destructive">{statusLabels[task.status]}</span> : null;
  return <NodeShell id={id} type={type} title={data.title} selected={selected}
    status={<>{type === "video" && <VideoModeBadge id={id} />}{status}</>}>
    {type === "llm" ? result ? (
      <div className="nodrag nowheel max-h-80 min-h-48 cursor-text overflow-auto p-4 leading-relaxed wrap-anywhere whitespace-pre-wrap select-text">{result.text}</div>
    ) : <div className="node-empty h-[202px]">
      <Bot size={21} />
      <span>输入提示词，或连接文本与参考图</span>
      <button className="nodrag node-primary" onClick={() => {
        useCanvasStore.getState().selectNode(id);
        requestAnimationFrame(() => document.getElementById(`prompt-${id}`)?.focus());
      }}>生成文本</button>
    </div> : result ? (
      <MediaPreview key={result.id} id={id} kind={type} selected={selected} generated ratio={ratio}
        data={{ title: data.title, filePath: result.filePath, thumbPath: result.thumbPath ?? undefined, assetId: result.id }} />
    ) : <EmptyMedia id={id} kind={type} ratio={ratio} canUpload={!running && !incoming && !data.prompt} />}
    {running && <progress className="absolute inset-x-3 bottom-1 h-1 w-[calc(100%-24px)] accent-foreground" max={100} value={task.progress} />}
  </NodeShell>;
});
