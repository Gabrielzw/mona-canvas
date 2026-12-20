import { Dialog } from "radix-ui";
import { X } from "lucide-react";
import { TaskList } from "./TaskList";

export default function TaskCenter({
  close,
  openProject,
}: {
  close: () => void;
  openProject: (id: string) => void;
}) {
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-background/70" />
        <Dialog.Content
          data-canvas-dialog
          className="surface-glass fixed top-1/2 left-1/2 z-50 flex h-[min(760px,90vh)] w-[min(680px,94vw)] -translate-1/2 flex-col gap-3 rounded-2xl p-5 text-xs"
        >
          <div className="flex items-center justify-between">
            <Dialog.Title className="font-display text-base font-semibold">任务中心</Dialog.Title>
            <Dialog.Close className="version-action" title="关闭">
              <X size={16} />
            </Dialog.Close>
          </div>
          <Dialog.Description className="text-muted-foreground">
            查看所有项目的生成进度和历史记录。点击项目名可进入画布。
          </Dialog.Description>
          <TaskList
            close={close}
            openProject={(id) => {
              close();
              openProject(id);
            }}
          />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
