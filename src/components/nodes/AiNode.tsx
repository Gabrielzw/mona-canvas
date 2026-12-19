import type { Node, NodeProps } from "@xyflow/react";
import { Bot, Clapperboard, ImagePlus, Play, Workflow } from "lucide-react";
import { memo, useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { NodeShell } from "@/components/nodes/NodeShell";
import { Button } from "@/components/ui/button";
import { statusLabels, type Output } from "@/lib/ai";
import { toAssetUrl } from "@/lib/ipc";
import { NODE_PORTS } from "@/lib/ports";
import { requestVideoPlayback, stopVideoPlayback, useVideoPlayback } from "@/lib/video-playback";
import { queuePoster } from "@/lib/video-thumb";
import { useCanvasStore } from "@/stores/canvas";
import { chooseOutput, runNode, taskAction, useTasks } from "@/stores/tasks";
import type { AiKind, AiNodeData } from "@/types/canvas";

const field = "nodrag nowheel min-w-0 rounded-lg border border-border bg-background/50 px-2 py-1.5 text-xs outline-none focus:border-ring";
const names = { llm: "文本生成", image: "图片生成", video: "视频生成" };
const icons = { llm: Bot, image: ImagePlus, video: Clapperboard };

function Movie({ output }: { output: Output }) {
  const projectId = useCanvasStore((s) => s.projectId);
  const [poster, setPoster] = useState(output.thumbPath);
  const playing = useVideoPlayback(output.id);
  const url = toAssetUrl(output.filePath);
  useEffect(() => {
    let active = true;
    if (projectId && !poster) {
      void queuePoster(projectId, output.id, url, () => active).then((meta) => {
        if (active && meta) setPoster(meta.thumbPath);
      });
    }
    return () => { active = false; };
  }, [projectId, output.id, url, poster]);
  useEffect(() => () => stopVideoPlayback(output.id), [output.id]);
  if (playing) return (
    <video src={url} controls autoPlay playsInline onEnded={() => stopVideoPlayback(output.id)}
      className="nodrag nowheel max-h-60 w-full rounded-lg bg-background" />
  );
  return (
    <button className="nodrag relative flex aspect-video w-full items-center justify-center overflow-hidden rounded-lg bg-background"
      title="播放生成视频" onClick={() => requestVideoPlayback(output.id)}>
      {poster && <img className="absolute size-full object-contain" src={toAssetUrl(poster)} alt="视频封面" />}
      <Play className="relative size-8 rounded-full bg-card/90 p-2" />
    </button>
  );
}

function Result({ type, history, selected }: { type: AiKind; history: Output[]; selected: boolean }) {
  const output = history.find((o) => o.active);
  if (!output) return null;
  return (
    <>
      {type === "llm" ? (
        <div className="nodrag nowheel max-h-44 select-text overflow-auto rounded-lg bg-muted/50 p-2 text-xs leading-relaxed whitespace-pre-wrap">{output.text}</div>
      ) : type === "image" ? (
        <img alt="生成结果" draggable={false} src={toAssetUrl(selected ? output.filePath : output.thumbPath)}
          className="max-h-60 w-full rounded-lg bg-background object-contain" />
      ) : <Movie key={output.id} output={output} />}
      <label className="flex items-center gap-2 text-[11px] text-muted-foreground">
        当前输出
        <select className="nodrag nowheel min-w-0 flex-1 truncate rounded-lg bg-muted px-1 py-1 font-mono text-foreground"
          value={output.id} onChange={(e) => void chooseOutput(e.target.value)}>
          {history.map((o, i) => <option key={o.id} value={o.id}>v{history.length - i} · {new Date(o.createdAt).toLocaleString()} · {o.model}</option>)}
        </select>
      </label>
    </>
  );
}

export const AiNode = memo(function AiNode({ id, type, data, selected }: NodeProps<Node<AiNodeData, AiKind>>) {
  const Icon = icons[type];
  const task = useTasks((s) => s.tasks.find((t) => t.nodeId === id));
  const history = useTasks(useShallow((s) => s.outputs.filter((o) => o.nodeId === id)));
  const model = useTasks((s) => s.defaults?.[type]);
  const begin = useCanvasStore((s) => s.beginNodeEdit);
  const edit = useCanvasStore((s) => s.updateNodeData);
  const commit = useCanvasStore((s) => s.commitNodeEdit);
  const running = task && !task.finishedAt;
  const bind = (key: "prompt" | "temperature" | "model" | "duration" | "size") => ({
    value: data[key],
    onFocus: () => begin(id),
    onBlur: () => commit(id),
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => edit(id, { [key]: event.target.value }),
  });
  return (
    <NodeShell id={id} title={data.title} defaultTitle={names[type]} icon={<Icon className="size-3" />} selected={selected}
      inputs={NODE_PORTS[type].filter((p) => p.direction === "input")} outputs={NODE_PORTS[type].filter((p) => p.direction === "output")}
      badge={task ? statusLabels[task.status] : type}>
      <Result type={type} history={history} selected={selected} />
      <textarea {...bind("prompt")} rows={3} className={`${field} resize-y leading-relaxed`}
        aria-label="提示词" placeholder="输入提示词，或连接上游文本。用 {{input}} 指定插入位置。" />
      <div className="flex gap-1.5 font-mono tabular-nums">
        <input {...bind("model")} list={type === "llm" ? "chat-models" : "media-models"}
          aria-label="模型" title="留空使用默认模型" placeholder={model || "模型名"} className={`${field} flex-1`} />
        {type === "llm" ? (
          <input {...bind("temperature")} type="number" step="0.1" min="0" max="2" title="温度" aria-label="温度" className={`${field} w-16`} />
        ) : (
          <input {...bind("size")} list="ratios" title={type === "video" ? "画面比例 · 首帧模式跟随图片" : "比例或像素尺寸，如 1024x1024"}
            aria-label="比例或尺寸" placeholder="自动尺寸" className={`${field} w-24`} />
        )}
        {type === "video" && <input {...bind("duration")} type="number" min="1" max="60" title="时长（秒）" aria-label="时长（秒）" className={`${field} w-14`} />}
      </div>
      {running && <progress className="h-1 w-full accent-foreground" max={100} value={task.progress} />}
      {task?.error && <p className="nodrag nowheel max-h-20 select-text overflow-auto text-[11px] break-all text-destructive">{task.error}</p>}
      <div className="nodrag flex items-center justify-between gap-1">
        <Button size="xs" className="rounded-full" variant="ghost" disabled={!!running} onClick={() => void runNode(id, true)}>
          <Workflow />运行含下游
        </Button>
        {running ? (
          <Button size="xs" className="rounded-full" variant="secondary" onClick={() => taskAction(task)}>取消 · {task.progress}%</Button>
        ) : (
          <Button size="xs" className="rounded-full" onClick={() => void runNode(id)} title="运行当前节点 (Ctrl+Enter)"><Play />运行</Button>
        )}
      </div>
    </NodeShell>
  );
});
