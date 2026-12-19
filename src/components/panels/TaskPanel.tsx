import { AnimatePresence, motion } from "framer-motion";
import { FolderOpen, ListChecks, X } from "lucide-react";
import { useEffect, useState } from "react";
import { ask } from "@tauri-apps/plugin-dialog";
import { Button } from "@/components/ui/button";
import { ai, elapsedTime, statusLabels, type Task } from "@/lib/ai";
import { TaskFeedback } from "@/components/nodes/TaskFeedback";
import { openProjectFolder } from "@/lib/ipc";
import { TRANSITION_PANEL } from "@/lib/motion";
import { useCanvasStore } from "@/stores/canvas";
import { runNode, taskAction, useTasks } from "@/stores/tasks";
import { StoryboardDialog } from "./StoryboardDialog";
import { SnapshotDialog } from "./SnapshotDialog";
import { BatchDialog } from "./BatchDialog";

function Row({ task, now, superseded, check }: { task: Task; now: number; superseded: boolean; check?: React.ReactNode }) {
  const active = !task.finishedAt;
  return (
    <li className="space-y-2 rounded-lg border bg-card p-3 text-xs">
      <div className="flex items-center justify-between gap-3">
        {check}
        <span className="truncate font-medium">{task.title}{task.batch && ` · 第 ${task.batch.slot+1}/${task.batch.count} ${task.batch.comparison?"项":"张"}`}</span>
        <span className={`shrink-0 ${active ? "text-warning" : task.status === "failed" ? "text-destructive" : task.status === "succeeded" ? "text-success" : "text-muted-foreground"}`}>
          {statusLabels[task.status]} {active && task.progress !== null && `${task.progress}%`}
        </span>
      </div>
      <div className="flex justify-between gap-2 font-mono text-[11px] text-muted-foreground tabular-nums">
        <span className="truncate" title={task.model}>{task.model}</span>
        <span className="shrink-0">{elapsedTime(task,now)}</span>
      </div>
      {active && task.progress !== null && <progress className="block h-1 w-full accent-foreground" value={task.progress} max={100} />}
      {!active && task.status !== "succeeded" && <TaskFeedback task={task} superseded={superseded} />}
      <div className="flex items-center justify-between text-[11px] text-muted-foreground">
        {new Date(task.createdAt).toLocaleString()}
        {active &&
          <Button size="xs" className="rounded-full" variant="secondary" onClick={() => taskAction(task)}
            title="停止本地处理，远端任务可能继续计费">
            取消
          </Button>}
      </div>
    </li>
  );
}

export function TaskPanel({ projectId }: { projectId: string }) {
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(Date.now);
  const tasks = useTasks((s) => s.tasks);
  const scope = useTasks(s=>s.batchScope);
  const paused = useTasks(s=>s.paused);
  const [failed,setFailed] = useState(false);
  const [checked,setChecked] = useState<string[]>([]);
  const [busy,setBusy] = useState(false);
  const pending = tasks.filter((t) => !t.finishedAt).length;
  const retried = new Set(tasks.map(t => t.retryOf));
  const failures = tasks.filter(t=>t.status==="failed" && !retried.has(t.id));
  const selected = failures.filter(t=>checked.includes(t.id));
  async function changeQueue(retry: boolean) {
    setBusy(true);
    try {
      if(retry) {
        const count=selected.filter(t=>t.kind!=="frame").length;
        if(count && !await ask(`将重新提交 ${count} 次模型请求，可能再次收费。如有原任务编号，可先单独查询。`,{
          title:"重试选中任务",kind:"warning",okLabel:"重新提交",cancelLabel:"取消"
        })) return;
        await ai.retrySelected(projectId,selected.map(t=>t.id));
        setChecked([]);setFailed(false);
      } else {
        await ai.pause(projectId,!paused);
        if(useCanvasStore.getState().projectId===projectId) useTasks.setState({paused:!paused});
      }
    } catch(e){useCanvasStore.getState().showToast(String(e));}
    finally {setBusy(false);}
  }
  const source = useCanvasStore((s) => s.nodes.find((n) => n.selected && (n.type === "text" || n.type?.endsWith("Input")))?.id);
  useEffect(() => {
    if (!open || !pending) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [open, pending]);
  return (
    <>
      {scope && <BatchDialog projectId={projectId} scope={scope}/>}
      <div className="absolute top-4 right-4 z-20 flex gap-2">
        <SnapshotDialog projectId={projectId}/>
        <Button size="sm" variant="outline" className="surface-glass rounded-full text-xs" onClick={()=>{
          setOpen(false);
          useTasks.setState({batchScope:useCanvasStore.getState().nodes.filter(n=>n.selected).map(n=>n.id)});
        }}>批量运行</Button>
        <StoryboardDialog key={projectId} projectId={projectId} />
        {source && <Button size="sm" variant="outline" className="surface-glass rounded-full text-xs" onClick={() => void runNode(source, true)}>运行下游</Button>}
        <Button size="sm" variant="outline" className="surface-glass rounded-full text-xs" aria-expanded={open} onClick={() => setOpen(!open)}>
          <ListChecks />{paused?"已暂停":"任务队列"} <span className="font-mono tabular-nums">{pending}</span>
        </Button>
      </div>
      <AnimatePresence>
        {open && <motion.aside initial={{ opacity: 0, x: 16 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 16 }}
          transition={TRANSITION_PANEL} className="surface-glass absolute top-15 right-4 bottom-5 z-20 flex w-80 flex-col gap-3 rounded-2xl p-4">
          <div className="flex items-center gap-2">
            <h2 className="flex-1 font-display text-sm font-semibold">项目任务</h2>
            <Button className="rounded-full" size="icon-xs" variant="ghost" title="打开项目文件夹"
              onClick={() => void openProjectFolder(projectId).catch((e) => useCanvasStore.getState().showToast(String(e)))}><FolderOpen /></Button>
            <Button className="rounded-full" size="icon-xs" variant="ghost" title="关闭任务队列" onClick={() => setOpen(false)}><X /></Button>
          </div>
          <div className="flex items-center gap-1 text-xs">
            <button className="version-action" aria-pressed={!failed} onClick={()=>setFailed(false)}>全部</button>
            <button className="version-action" aria-pressed={failed} onClick={()=>setFailed(true)}>失败 {failures.length}</button>
            <button className="node-primary ml-auto" disabled={busy} onClick={()=>void changeQueue(false)}>{paused?"恢复提交":"暂停后续提交"}</button>
          </div>
          {paused && <p className="text-xs text-warning">本项目已暂停。已发出的请求仍会查询和保存。</p>}
          {failed && <div className="flex items-center justify-between text-xs">
            <span className="text-muted-foreground">勾选需要重试的失败项</span>
            <button className="version-action border" disabled={busy || !selected.length} onClick={()=>void changeQueue(true)}>重试选中 · {selected.length}</button>
          </div>}
          <ul className="min-h-0 flex-1 space-y-2 overflow-auto">
            {!tasks.length && <li className="mt-12 text-center text-xs text-muted-foreground">运行节点后，可在这里查看进度</li>}
            {failed && !!tasks.length && !failures.length && <li className="text-center text-xs">暂无待重试的失败项</li>}
            {(failed?failures:tasks).map((task) => <Row key={task.id} task={task} now={now} superseded={retried.has(task.id)}
              check={failed && <input type="checkbox" disabled={busy} aria-label={`重试 ${task.title}`} checked={checked.includes(task.id)}
                onChange={e=>setChecked(e.target.checked?[...checked,task.id]:checked.filter(id=>id!==task.id))}/>}/>)}
          </ul>
          <p className="text-[11px] text-muted-foreground">取消将停止本地处理。已提交的远端任务可能继续计费。</p>
        </motion.aside>}
      </AnimatePresence>
    </>
  );
}
