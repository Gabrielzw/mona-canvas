import { useEffect, useState } from "react";
import { elapsedTime, statusLabels, taskHint, type Task } from "@/lib/ai";
import { flushCanvasWithImports } from "@/lib/import-media";
import { useSettingsStore } from "@/stores/settings";
import { taskAction } from "@/stores/tasks";

export function TaskClock({ task, visible }: { task: Task; visible: boolean }) {
  const [now,setNow] = useState(Date.now);
  useEffect(() => {
    if (!visible || task.finishedAt) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [visible, task.finishedAt]);
  return <span className="relative flex flex-wrap items-center justify-center gap-x-1 text-center text-xs font-medium">
    <span>{statusLabels[task.status]}{task.progress !== null && <span className="font-mono tabular-nums"> {task.progress}%</span>}</span>
    <span>· 已等待 <span className="font-mono tabular-nums">{elapsedTime(task, now)}</span></span>
  </span>;
}

export function OpenSettings({onOpen}: {onOpen?:()=>void}) {
  return <button className="node-primary" onClick={async () => {
    if (await flushCanvasWithImports()) {
      onOpen?.();
      useSettingsStore.getState().setActiveView("settings");
    }
  }}>打开设置</button>;
}

export function TaskFeedback({ task, superseded = task.superseded, onError, onOpen }: {
  task: Task; superseded?: boolean; onError?:(err:unknown)=>void; onOpen?:()=>void
}) {
  if (task.archived) return <span className="text-muted-foreground">备份记录 · 可在画布重新运行</span>;
  const hint = task.error && taskHint(task.error);
  return <div className="nodrag nowheel space-y-1 text-xs">
    {hint && <p className="text-destructive">{hint}</p>}
    <div className="flex flex-wrap items-center gap-1">
      {hint?.includes("设置") && <OpenSettings onOpen={onOpen}/>}
      {superseded ? <span className="text-muted-foreground">已重试</span> : <>
        {task.resumable && <button className="node-primary" onClick={() => void taskAction(task,true,onError)}>查询原任务</button>}
        <button className="rounded-full border px-2 py-1 hover:bg-accent" onClick={() => void taskAction(task,false,onError)}>
          {task.kind === "frame" ? "重新抽帧" : "重新提交 · 可能收费"}
        </button>
      </>}
    </div>
    {task.error && <details className="text-muted-foreground">
      <summary className="cursor-pointer">技术详情</summary>
      <p className="max-h-16 overflow-auto break-all select-text">{task.error}</p>
    </details>}
  </div>;
}
