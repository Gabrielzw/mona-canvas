import { useReactFlow } from "@xyflow/react";
import { History, X } from "lucide-react";
import { Dialog } from "radix-ui";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { flushCanvasWithImports } from "@/lib/import-media";
import { snapshots, type Snapshot } from "@/lib/snapshots";
import { useCanvasStore } from "@/stores/canvas";
import { loadOutputs } from "@/stores/tasks";

export function SnapshotDialog({ projectId }: { projectId: string }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [rows, setRows] = useState<Snapshot[]>([]);
  const [pending, setPending] = useState<{ row: Snapshot; action: "恢复" | "删除" }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { setViewport } = useReactFlow();
  const state = useCanvasStore.getState;
  useEffect(() => {
    const save = () => void snapshots.save(projectId).catch((e) => state().showToast(`自动快照失败：${e}`));
    save();
    const timer = window.setInterval(save, 300000);
    return () => window.clearInterval(timer);
  }, [projectId, state]);

  async function perform(action: "读取" | "保存" | "恢复" | "删除") {
    setBusy(true);
    setError("");
    try {
      if (action === "保存" || action === "恢复") {
        if (!(await flushCanvasWithImports()) || state().projectId !== projectId)
          throw Error("请先完成画布保存");
        if (action === "保存") {
          await snapshots.save(projectId, name.trim());
          setName("");
        } else {
          const detail = await snapshots.restore(projectId, pending!.row.id);
          state().loadProject(detail);
          await setViewport(state().viewport);
          await loadOutputs(projectId);
          setOpen(false);
          state().showToast("已恢复快照，调整前的画布已另存");
          return;
        }
      }
      if (action === "删除") await snapshots.remove(projectId, pending!.row.id);
      setRows(await snapshots.list(projectId));
    } catch (e) {
      setError(String(e));
    } finally {
      setPending(undefined);
      setBusy(false);
    }
  }
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(v) => {
        if (busy) return;
        setOpen(v);
        setPending(undefined);
        if (v) void perform("读取");
      }}
    >
      <Dialog.Trigger asChild>
        <Button size="sm" variant="outline" className="surface-glass rounded-full text-xs" title="项目快照">
          <History />
          快照
        </Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-background/65" />
        <Dialog.Content
          data-canvas-dialog
          className="surface-glass fixed top-1/2 left-1/2 z-50 flex max-h-[85vh] w-[min(540px,92vw)] -translate-1/2 flex-col gap-4 rounded-2xl p-5 text-xs"
        >
          <Dialog.Title className="flex items-center justify-between font-display text-base font-semibold">
            项目快照
            <Dialog.Close disabled={busy}>
              <X size={16} />
            </Dialog.Close>
          </Dialog.Title>
          <Dialog.Description className="leading-5 text-muted-foreground">
            每 5 分钟记录已保存的变化，保留最近 30
            份自动快照。快照保存画布、分镜和版本选择，不备份素材文件，无法找回已删除的原件。
          </Dialog.Description>
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (name.trim()) void perform("保存");
            }}
          >
            <input
              className="node-field flex-1"
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="快照名称，例如：第一版分镜"
            />
            <Button size="sm" className="rounded-full" disabled={busy || !!pending || !name.trim()}>
              保存快照
            </Button>
          </form>
          <div className="min-h-0 space-y-2 overflow-auto">
            {!rows.length && (
              <p className="py-6 text-center text-muted-foreground">{busy ? "读取中…" : "暂无快照"}</p>
            )}
            {rows.map((row) => (
              <div key={row.id} className="rounded-lg border bg-card p-3">
                <div className="flex items-center gap-2">
                  <strong className="flex-1 truncate" title={row.name}>
                    {row.name}
                  </strong>
                  {(["恢复", "删除"] as const).map((action) => (
                    <button
                      className="version-action"
                      key={action}
                      disabled={busy}
                      onClick={() => setPending({ row, action })}
                    >
                      {action}
                    </button>
                  ))}
                </div>
                <div className="font-mono text-muted-foreground tabular-nums">
                  {new Date(row.createdAt).toLocaleString()} · {row.nodes} 个节点 ·{" "}
                  {row.missing.length ? `缺失 ${row.missing.length} 项` : "素材完整"}
                </div>
                {!!row.missing.length && (
                  <details className="mt-2 break-all text-warning">
                    <summary>查看缺失素材</summary>
                    {row.missing.map((p) => (
                      <p key={p}>{p}</p>
                    ))}
                  </details>
                )}
              </div>
            ))}
          </div>
          {pending && (
            <div className="space-y-2 border-t pt-3">
              <p className="break-all">
                {pending.action}「{pending.row.name}」？
                {pending.action === "恢复"
                  ? `将先另存当前画布。缺失 ${pending.row.missing.length} 项。`
                  : "删除后无法撤销，原文件保留。"}
              </p>
              <div className="flex justify-end gap-2">
                <button className="version-action" disabled={busy} onClick={() => setPending(undefined)}>
                  取消
                </button>
                <Button
                  size="sm"
                  className="rounded-full"
                  disabled={busy}
                  onClick={() => void perform(pending.action)}
                >
                  确认{pending.action}
                </Button>
              </div>
            </div>
          )}
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
