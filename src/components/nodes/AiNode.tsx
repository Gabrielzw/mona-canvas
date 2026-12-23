import { Thumbnail } from "@/components/common/Thumbnail";
import { useReactFlow, type Node, type NodeProps } from "@xyflow/react";
import { Bot, Check, Grid2X2 } from "lucide-react";
import { memo, useRef, useState, type CSSProperties } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { useMediaVisibility } from "@/hooks/useMediaVisibility";
import { useVideoInputs } from "@/hooks/useVideoInputs";
import { currentBatch, statusLabels, taskHint, type Output, type Task } from "@/lib/ai";
import { GENERATION_FLOW, TRANSITION_PANEL } from "@/lib/motion";
import { toAssetUrl } from "@/lib/ipc";
import { imageAsset, placeImages, previewOf } from "@/lib/versions";
import { openViewer } from "@/stores/preview";
import { aspectRatio } from "@/lib/node-factory";
import { useCanvasStore } from "@/stores/canvas";
import { chooseOutput, taskAction, useTasks, useNodeTasks, useHistory } from "@/stores/tasks";
import { TaskClock } from "./TaskFeedback";
import type { AiKind, AiNodeData } from "@/types/canvas";
import { EmptyMedia, MediaPreview, MediaTools, UploadButton } from "./MediaPreview";
import { NodeShell } from "./NodeShell";

function GenerationFlow({ task }: { task: Task }) {
  const { ref, visible } = useMediaVisibility();
  const label = statusLabels[task.status];
  // Stagger concurrent nodes without restarting the motion on progress updates.
  const phase = Array.from(task.nodeId).reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % 97;
  return <div ref={ref} className="generation-flow" data-visible={visible}
    role="progressbar" aria-label={label} aria-valuenow={task.progress ?? undefined}
    style={{
      "--drift": GENERATION_FLOW.drift, "--tide": GENERATION_FLOW.tide,
      "--sweep": GENERATION_FLOW.sweep, "--phase": `${-phase / 10}s`,
    } as CSSProperties}>
    <i aria-hidden="true" />
    <TaskClock task={task} visible={visible} />
  </div>;
}

function ImageSlot({ task, output, visible }: { task: Task; output?: Output; visible: boolean }) {
  const { screenToFlowPosition } = useReactFlow();
  const start = useRef<{ x: number; y: number } | null>(null);
  const reduced = useReducedMotion();
  const slot = task.batch!.slot + 1;
  if (!task.finishedAt) return <div className="relative overflow-hidden rounded-lg">
    <GenerationFlow task={task} />
    <button className="nodrag absolute top-1 right-1 rounded-full bg-card px-1.5 text-[10px]" onClick={() => void taskAction(task)}>取消 {slot}</button>
  </div>;
  if (!output) return <div className="nodrag flex flex-col items-center justify-center gap-1 rounded-lg bg-muted text-[10px]" title={task.error ? taskHint(task.error) : ""}>
    <span>第 {slot} 张 · {task.status === "succeeded" ? "暂无版本" : statusLabels[task.status]}</span>
    {task.status !== "succeeded" && <button className="rounded-full border bg-card px-2 py-1" onClick={() => void taskAction(task,task.resumable)}>
      {task.resumable ? "查询原任务" : "重新提交"}
    </button>}
  </div>;
  const item = previewOf(output, "image", `${task.title} · ${slot}`);
  const preview = () => openViewer(item);
  return <motion.div initial={reduced ? false : { opacity: 0 }} animate={{ opacity: 1 }} transition={TRANSITION_PANEL}
    className="group/media nodrag relative overflow-hidden rounded-lg bg-media text-media-foreground">
    <button data-preview-target className="absolute inset-0 cursor-grab touch-none active:cursor-grabbing" title={`第 ${slot} 张 · 点击选用，拖到画布创建节点`}
      aria-pressed={output.active} onDoubleClick={e => { e.stopPropagation(); preview(); }}
      onPointerDown={e => {
        if (e.button !== 0) return;
        start.current = { x:e.clientX, y:e.clientY };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerCancel={() => { start.current = null; }}
      onPointerUp={e => {
        const from = start.current;
        start.current = null;
        if (!from) return;
        if (Math.hypot(e.clientX-from.x,e.clientY-from.y) < 6) {
          void chooseOutput(output.id);
          useCanvasStore.getState().selectNode(task.nodeId);
        } else if (document.elementFromPoint(e.clientX,e.clientY)?.closest(".react-flow__pane")) {
          placeImages(task.nodeId,[imageAsset(item,output.thumbPath)],false,screenToFlowPosition({x:e.clientX,y:e.clientY}));
        }
      }} onClick={e => { if (!e.detail) void chooseOutput(output.id); }}>
      {visible && output.thumbPath && <Thumbnail path={output.thumbPath} draggable={false} alt={item.title} className="size-full object-contain"/>}
      <span className="absolute bottom-1 left-1 flex items-center gap-0.5 rounded-full bg-media/80 px-1.5 text-[10px]">{output.active && <Check size={12}/>}{slot}</span>
    </button>
    <MediaTools item={item} />
  </motion.div>;
}

function ImageGrid({ tasks, history }: { tasks: Task[]; history: Output[] }) {
  const { ref, visible } = useMediaVisibility();
  const results = tasks.map(t => history.find(o => o.id === t.id));
  const images = results.flatMap((o,i) => o ? [imageAsset(previewOf(o,"image",`${tasks[i].title} · ${tasks[i].batch!.slot+1}`),o.thumbPath)] : []);
  return <div ref={ref} className="space-y-1 p-1.5">
    <div className="grid grid-cols-2 gap-1" style={{ gridAutoRows: "minmax(94px, 1fr)" }}>
      {tasks.map((t,i) => <ImageSlot key={t.id} task={t} output={results[i]} visible={visible} />)}
    </div>
    <button disabled={!images.length} className="version-action nodrag w-full" onClick={() => placeImages(tasks[0].nodeId,images)}>
      展开到画布 · {images.length} 张
    </button>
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
  const tasks = useNodeTasks(id);
  const task = tasks[0];
  const history = useHistory(id);
  const hover = useTasks(s => s.hoverId ? history.find(o => o.id === s.hoverId) : undefined);
  const active = useTasks(s=>s.activeOutputByNodeId.get(id));
  const result = hover ?? active;
  const [collapsed, collapse] = useState<string>();
  const group = type==="image" ? task?.batch : null;
  const slots=group?currentBatch(tasks,task):[];
  const grid = group && (collapsed === group.id ? !result : collapsed === `grid:${group.id}` || !result || slots.some(t=>t.id===result.id || !t.finishedAt));
  const incoming = useCanvasStore(s => s.edges.some(e => e.target === id));
  const running = task && !task.finishedAt;
  const ratio = aspectRatio(data.size);
  const status = group && result ? <button className="nodrag flex items-center gap-1 rounded-full bg-accent px-2 py-1" onClick={() => collapse(grid ? group.id : `grid:${group.id}`)}>
    <Grid2X2 size={11}/>{grid ? "单图" : "多图"}
  </button> : !running && task?.error ? <span title={taskHint(task.error)} className="text-destructive">{statusLabels[task.status]}</span> : null;
  return <NodeShell id={id} type={type} title={data.title} selected={selected}
    status={<>{type === "video" && <VideoModeBadge id={id} />}{status}</>}>
    {grid ? <>
      <ImageGrid tasks={slots} history={history} />
      {hover && <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-2xl bg-media"><img className="size-full object-contain" alt={data.title} src={toAssetUrl(hover.filePath)}/></div>}
    </> : running && !group && !hover && type !== "llm" ? (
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
      type === "audio" ? <audio className="nodrag nowheel w-full p-3" controls preload="none"
        src={toAssetUrl(result.filePath)} aria-label={data.title} /> :
      <MediaPreview key={result.id} id={id} kind={type as "image" | "video"} selected={selected} generated ratio={ratio} outputId={result.id}
        data={{ title: data.title, filePath: result.filePath, thumbPath: result.thumbPath ?? undefined, assetId: result.assetId ?? result.id }} />
    ) : type === "audio" ? <div className="node-empty min-h-24">
      <span className="text-xs text-muted-foreground">输入文本后生成音频</span>
      {!incoming && <UploadButton id={id} kind="audio" />}
    </div> : <EmptyMedia id={id} kind={type} ratio={ratio} canUpload={!incoming && !data.prompt} />}
    {running && !group && !hover && <GenerationFlow task={task} />}
  </NodeShell>;
});
