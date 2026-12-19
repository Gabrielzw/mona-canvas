import type { Node, NodeProps } from "@xyflow/react";
import { Bot } from "lucide-react";
import { memo, type CSSProperties } from "react";
import { useMediaVisibility } from "@/hooks/useMediaVisibility";
import { useVideoInputs } from "@/hooks/useVideoInputs";
import { statusLabels, type Task } from "@/lib/ai";
import { GENERATION_FLOW } from "@/lib/motion";
import { aspectRatio } from "@/lib/node-factory";
import { useCanvasStore } from "@/stores/canvas";
import { useTasks } from "@/stores/tasks";
import type { AiKind, AiNodeData } from "@/types/canvas";
import { EmptyMedia, MediaPreview } from "./MediaPreview";
import { NodeShell } from "./NodeShell";

function GenerationFlow({ task }: { task: Task }) {
  const { ref, visible } = useMediaVisibility();
  const label = statusLabels[task.status];
  // Stagger concurrent nodes without restarting the motion on progress updates.
  const phase = Array.from(task.nodeId).reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % 97;
  return <div ref={ref} className="generation-flow" data-visible={visible}
    role="progressbar" aria-label={label} aria-valuenow={task.progress}
    style={{
      "--drift": GENERATION_FLOW.drift, "--tide": GENERATION_FLOW.tide,
      "--sweep": GENERATION_FLOW.sweep, "--phase": `${-phase / 10}s`,
    } as CSSProperties}>
    <i aria-hidden="true" />
    <span className="relative flex items-baseline gap-1.5 text-[13px] font-medium tracking-wide">
      {label}<span className="font-mono tabular-nums">{task.progress}%</span>
    </span>
  </div>;
}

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
  const status = !running && task?.error ? <span title={task.error} className="text-destructive">{statusLabels[task.status]}</span> : null;
  return <NodeShell id={id} type={type} title={data.title} selected={selected}
    status={<>{type === "video" && <VideoModeBadge id={id} />}{status}</>}>
    {running && type !== "llm" ? (
      <div className={result ? "node-preview" : "node-empty"} style={{ aspectRatio: ratio || (type === "video" ? 16 / 9 : 1) }} />
    ) : type === "llm" ? result ? (
      <div inert={running} className="nodrag nowheel max-h-80 min-h-48 cursor-text overflow-auto p-4 leading-relaxed wrap-anywhere whitespace-pre-wrap select-text">{result.text}</div>
    ) : <div inert={running} className="node-empty h-[202px]">
      <Bot size={21} />
      <span>输入提示词，或连接文本与参考图</span>
      <button className="nodrag node-primary" onClick={() => {
        useCanvasStore.getState().selectNode(id);
        requestAnimationFrame(() => document.getElementById(`prompt-${id}`)?.focus());
      }}>生成文本</button>
    </div> : result ? (
      <MediaPreview key={result.id} id={id} kind={type} selected={selected} generated ratio={ratio}
        data={{ title: data.title, filePath: result.filePath, thumbPath: result.thumbPath ?? undefined, assetId: result.id }} />
    ) : <EmptyMedia id={id} kind={type} ratio={ratio} canUpload={!incoming && !data.prompt} />}
    {running && <GenerationFlow task={task} />}
  </NodeShell>;
});
