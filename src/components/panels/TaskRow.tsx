import { memo, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { elapsedTime, statusLabels, type Task } from "@/lib/ai";
import { TaskFeedback } from "@/components/nodes/TaskFeedback";
import { taskAction } from "@/stores/tasks";

function Time({ task }: { task: Task }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (task.finishedAt) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [task.finishedAt]);
  return <span className="shrink-0">{elapsedTime(task, now)}</span>;
}

export const TaskRow = memo(function TaskRow({
  task,
  onError,
  onOpen,
  check,
  projectName,
  openProject,
}: {
  task: Task;
  onError: (error: unknown) => void;
  onOpen?: () => void;
  check?: React.ReactNode;
  projectName?: string;
  openProject?: (id: string) => void;
}) {
  const active = !task.finishedAt;
  return (
    <li className="space-y-2 rounded-lg border bg-card p-3 text-xs">
      {projectName && (
        <button
          className="block max-w-full truncate text-muted-foreground hover:text-foreground hover:underline"
          onClick={() => openProject?.(task.projectId)}
          title="进入项目"
        >
          {projectName} ↗
        </button>
      )}
      <div className="flex items-center justify-between gap-3">
        {check}
        <span className="truncate font-medium">
          {task.title}
          {task.batch && ` · 第 ${task.batch.slot + 1}/${task.batch.count} ${task.batch.comparison ? "项" : "张"}`}
        </span>
        <span
          className={`shrink-0 ${active ? "text-warning" : task.status === "failed" ? "text-destructive" : task.status === "succeeded" ? "text-success" : "text-muted-foreground"}`}
        >
          {statusLabels[task.status]} {active && task.progress !== null && `${task.progress}%`}
        </span>
      </div>
      <div className="flex justify-between gap-2 font-mono text-[11px] text-muted-foreground tabular-nums">
        <span className="truncate" title={task.model}>
          {task.model}
        </span>
        <Time task={task} />
      </div>
      {active && task.progress !== null && (
        <progress className="block h-1 w-full accent-foreground" value={task.progress} max={100} />
      )}
      {!active && task.status !== "succeeded" && <TaskFeedback task={task} onError={onError} onOpen={onOpen} />}
      <div className="flex items-center justify-between text-[11px] text-muted-foreground">
        {new Date(task.createdAt).toLocaleString()}
        {active && (
          <Button
            size="xs"
            className="rounded-full"
            variant="secondary"
            onClick={() => taskAction(task, false, onError)}
            title="停止本地处理，远端任务可能继续计费"
          >
            取消
          </Button>
        )}
      </div>
    </li>
  );
});
