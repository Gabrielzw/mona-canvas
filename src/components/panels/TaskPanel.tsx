import { AnimatePresence, motion } from "framer-motion";
import { FolderOpen, ListChecks, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { statusLabels, type Task } from "@/lib/ai";
import { openProjectFolder } from "@/lib/ipc";
import { TRANSITION_PANEL } from "@/lib/motion";
import { useCanvasStore } from "@/stores/canvas";
import { runNode, taskAction, useTasks } from "@/stores/tasks";

function Row({ task, now }: { task: Task; now: number }) {
  const end = task.finishedAt ? Date.parse(task.finishedAt) : now;
  const elapsed = Math.max(0, Math.floor((end - Date.parse(task.createdAt)) / 1000));
  const active = !task.finishedAt;
  return (
    <li className="space-y-2 rounded-lg border bg-card p-3 text-xs">
      <div className="flex items-center justify-between gap-3">
        <span className="truncate font-medium">{task.title}</span>
        <span className={`shrink-0 ${active ? "text-warning" : task.status === "failed" ? "text-destructive" : task.status === "succeeded" ? "text-success" : "text-muted-foreground"}`}>
          {statusLabels[task.status]} {active && `${task.progress}%`}
        </span>
      </div>
      <div className="flex justify-between gap-2 font-mono text-[11px] text-muted-foreground tabular-nums">
        <span className="truncate" title={task.model}>{task.model}</span>
        <span className="shrink-0">{elapsed}s</span>
      </div>
      {active && <progress className="block h-1 w-full accent-foreground" value={task.progress} max={100} />}
      {task.error && <p className="select-text break-all text-destructive">{task.error}</p>}
      <div className="flex items-center justify-between text-[11px] text-muted-foreground">
        {new Date(task.createdAt).toLocaleString()}
        {task.status !== "succeeded" &&
          <Button size="xs" className="rounded-full" variant="secondary" onClick={() => taskAction(task)}
            title={active ? "停止本地处理，远端任务可能继续计费" : task.resumable ? "查询原任务，不会再次提交" : "按原参数重新提交，可能产生费用"}>
            {active ? "取消" : task.resumable ? "继续查询" : "重新提交"}
          </Button>}
      </div>
    </li>
  );
}

export function TaskPanel({ projectId }: { projectId: string }) {
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(Date.now);
  const tasks = useTasks((s) => s.tasks);
  const models = useTasks((s) => s.models);
  const chat = useTasks((s) => s.defaults?.chatUrl ? s.chatModels : s.models);
  const pending = tasks.filter((t) => !t.finishedAt).length;
  const source = useCanvasStore((s) => s.nodes.find((n) => n.selected && (n.type === "text" || n.type === "imageInput"))?.id);
  useEffect(() => {
    if (!open || !pending) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [open, pending]);
  return (
    <>
      <datalist id="ratios">{["16:9","9:16","1:1","4:3","3:4","21:9"].map((r) => <option key={r}>{r}</option>)}</datalist>
      <datalist id="media-models">{models.map((m) => <option key={m}>{m}</option>)}</datalist>
      <datalist id="chat-models">{chat.map((m) => <option key={m}>{m}</option>)}</datalist>
      <div className="absolute top-4 right-4 z-20 flex gap-2">
        {source && <Button size="sm" variant="outline" className="surface-glass rounded-full text-xs" onClick={() => void runNode(source, true)}>运行下游</Button>}
        <Button size="sm" variant="outline" className="surface-glass rounded-full text-xs" aria-expanded={open} onClick={() => setOpen(!open)}>
          <ListChecks />任务队列 <span className="font-mono tabular-nums">{pending}</span>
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
          <ul className="min-h-0 flex-1 space-y-2 overflow-auto">
            {!tasks.length && <li className="mt-12 text-center text-xs text-muted-foreground">运行节点后，可在这里查看进度</li>}
            {tasks.map((task) => <Row key={task.id} task={task} now={now} />)}
          </ul>
          <p className="text-[11px] text-muted-foreground">取消将停止本地处理。已提交的远端任务可能继续计费。</p>
        </motion.aside>}
      </AnimatePresence>
    </>
  );
}
