import { AnimatePresence, motion } from "framer-motion";
import { FolderOpen, ListChecks, X } from "lucide-react";
import { useState } from "react";
import { TaskList } from "./TaskList";
import { Button } from "@/components/ui/button";
import { openProjectFolder } from "@/lib/ipc";
import { TRANSITION_PANEL } from "@/lib/motion";
import { useCanvasStore } from "@/stores/canvas";
import { runNode, useTasks } from "@/stores/tasks";
import { StoryboardDialog } from "./StoryboardDialog";
import { SnapshotDialog } from "./SnapshotDialog";
import { BatchDialog } from "./BatchDialog";

export function TaskPanel({ projectId }: { projectId: string }) {
  const [open, setOpen] = useState(false);
  const tasks = useTasks((s) => s.tasks);
  const scope = useTasks((s) => s.batchScope);
  const paused = useTasks((s) => s.paused);
  const pending = tasks.filter((t) => !t.finishedAt).length;
  const source = useCanvasStore(
    (s) => s.nodes.find((n) => n.selected && (n.type === "text" || n.type?.endsWith("Input")))?.id,
  );
  return (
    <>
      {scope && <BatchDialog projectId={projectId} scope={scope} />}
      <div className="absolute top-4 right-4 z-20 flex gap-2">
        <SnapshotDialog projectId={projectId} />
        <Button
          size="sm"
          variant="outline"
          className="surface-glass rounded-full text-xs"
          onClick={() => {
            setOpen(false);
            useTasks.setState({
              batchScope: useCanvasStore
                .getState()
                .nodes.filter((n) => n.selected)
                .map((n) => n.id),
            });
          }}
        >
          批量运行
        </Button>
        <StoryboardDialog key={projectId} projectId={projectId} />
        {source && (
          <Button
            size="sm"
            variant="outline"
            className="surface-glass rounded-full text-xs"
            onClick={() => void runNode(source, true)}
          >
            运行下游
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          className="surface-glass rounded-full text-xs"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <ListChecks />
          {paused ? "已暂停" : "任务队列"} <span className="font-mono tabular-nums">{pending}</span>
        </Button>
      </div>
      <AnimatePresence>
        {open && (
          <motion.aside
            initial={{ opacity: 0, x: 16 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 16 }}
            transition={TRANSITION_PANEL}
            className="surface-glass absolute top-15 right-4 bottom-5 z-20 flex w-80 flex-col gap-3 rounded-2xl p-4"
          >
            <div className="flex items-center gap-2">
              <h2 className="flex-1 font-display text-sm font-semibold">项目任务</h2>
              <Button
                className="rounded-full"
                size="icon-xs"
                variant="ghost"
                title="打开项目文件夹"
                onClick={() =>
                  void openProjectFolder(projectId).catch((e) => useCanvasStore.getState().showToast(String(e)))
                }
              >
                <FolderOpen />
              </Button>
              <Button
                className="rounded-full"
                size="icon-xs"
                variant="ghost"
                title="关闭任务队列"
                onClick={() => setOpen(false)}
              >
                <X />
              </Button>
            </div>
            <TaskList key={projectId} projectId={projectId} />
          </motion.aside>
        )}
      </AnimatePresence>
    </>
  );
}
