import type { Node, NodeProps } from "@xyflow/react";
import { ScanLine, Workflow } from "lucide-react";
import { memo } from "react";
import { useShallow } from "zustand/react/shallow";
import { useCanvasStore } from "@/stores/canvas";
import { runNode, taskAction, useTasks } from "@/stores/tasks";
import { VersionStrip } from "./VersionStrip";
import { TaskClock, TaskFeedback } from "./TaskFeedback";
import type { FrameData } from "@/types/canvas";
import { MediaPreview } from "./MediaPreview";
import { NodeShell } from "./NodeShell";

const modes = { first: "首帧", last: "尾帧", at: "指定秒" };

export const FrameNode = memo(function FrameNode({ id, data, selected }: NodeProps<Node<FrameData, "frame">>) {
  const state = useCanvasStore.getState;
  const connected = useCanvasStore(s => s.edges.some(e => e.target === id));
  const history = useTasks(useShallow(s => s.outputs.filter(o => o.nodeId === id)));
  const task = useTasks(s => s.tasks.find(t => t.nodeId === id));
  const hoverId = useTasks(s => s.hoverId);
  const output = history.find(o => o.id === hoverId) ?? history.find(o => o.active);
  const running = task && !task.finishedAt;
  const invalid = data.mode === "at" && (!data.seconds.trim() || !(Number(data.seconds) >= 0));
  return <NodeShell id={id} type="frame" title={data.title} selected={selected} status="FFmpeg">
    {output ? <MediaPreview key={output.id} id={id} selected={selected} generated kind="image" ratio={16/9}
      outputId={output.id} data={{ title: data.title, filePath: output.filePath, assetId: output.assetId ?? output.id, thumbPath: output.thumbPath ?? undefined }} />
      : <div className="node-empty aspect-video"><ScanLine size={20} />
        {connected ? "将画面提取为 PNG" : "从左侧连接视频输入或视频生成节点"}</div>}
    <div className="nodrag nowheel space-y-2 p-3 text-xs">
      <div className="node-segments">
        {Object.entries(modes).map(([mode, label]) => <button key={mode} aria-pressed={mode === data.mode}
          onClick={() => { if (mode !== data.mode) state().updateNodeData(id, { mode }, { recordHistory: true }); }}>{label}</button>)}
      </div>
      {data.mode === "at" && <label className="flex items-center gap-2">时间（秒）
        <input type="number" min="0" step="0.01" className="node-field w-32 font-mono tabular-nums" value={data.seconds}
          onFocus={() => state().beginNodeEdit(id)} onBlur={() => state().commitNodeEdit(id)}
          onChange={e => state().updateNodeData(id, { seconds: e.target.value })} />
      </label>}
      {selected && <VersionStrip history={history} kind="image" title={data.title} />}
      {task?.error && <TaskFeedback task={task} />}
      <div className="flex items-center gap-2">
        {running && <TaskClock task={task} visible={selected} />}
        <button className="composer-trigger ml-auto" title="抽帧并运行下游" disabled={!connected || invalid || running}
          onClick={() => void runNode(id, true)}><Workflow size={14} /></button>
        {running ? <button className="node-primary" onClick={() => taskAction(task)}>取消抽帧</button>
          : <button className="node-primary" disabled={!connected || invalid} onClick={() => void runNode(id)}>{output ? "重新抽帧" : "抽帧"}</button>}
      </div>
    </div>
  </NodeShell>;
});
