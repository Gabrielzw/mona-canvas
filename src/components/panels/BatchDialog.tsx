import { Dialog } from "radix-ui";
import { X } from "lucide-react";
import { useState } from "react";
import { ai } from "@/lib/ai";
import { batchRows, batchTasks } from "@/lib/batch";
import { cardReferences } from "@/lib/cards";
import { flushCanvasWithImports } from "@/lib/import-media";
import { useCanvasStore } from "@/stores/canvas";
import { useDefaultModel, useTasks } from "@/stores/tasks";

export function BatchDialog({ projectId, scope }: { projectId: string; scope: string[] }) {
  const nodes = useCanvasStore((s) => s.nodes);
  const edges = useCanvasStore((s) => s.edges);
  const outputs = useTasks((s) => s.outputs);
  const running = useTasks((s) => s.tasks);
  const cards = useTasks((s) => s.cards);
  useDefaultModel("image");
  const sites = useTasks((s) => s.sites);
  const paused = useTasks((s) => s.paused);
  const [all, setAll] = useState(!scope.length);
  const rows = batchRows(nodes, all ? [] : scope);
  const [chosen, choose] = useState(() => rows.map((r) => r.id));
  const [skip, setSkip] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [prompt, setPrompt] = useState("");
  const [editing, setEditing] = useState(false);
  const completed = new Set(outputs.filter((o) => o.active).map((o) => o.nodeId));
  const { tasks, count } = batchTasks(rows, chosen, completed, skip);
  const blocked = new Set(running.filter((t) => !t.finishedAt).map((t) => t.nodeId));
  const editable = tasks.filter((n) => n.type !== "frame");
  const close = () => useTasks.setState({ batchScope: undefined });
  let warning = "";
  for (const n of tasks) {
    if (blocked.has(n.id)) warning = "节点正在运行，请等待完成或取消选择";
    else if (n.type === "image" || n.type === "video" || n.type === "llm")
      warning = cardReferences(n, nodes, edges, cards, sites.find(s=>s.id===(n.data.providerId||"primary"))).warning;
    if (warning) {
      warning = `${n.data.title}：${warning}`;
      break;
    }
  }
  async function submit() {
    setBusy(true);
    setError("");
    try {
      const state = useCanvasStore.getState;
      if (!(await flushCanvasWithImports()) || state().projectId !== projectId)
        throw new Error("画布未保存，未提交任务");
      const result = await ai.group(
        projectId,
        tasks.map((n) => n.id),
        skip,
      );
      state().showToast(`已加入 ${result} 个任务${paused ? "，项目已暂停提交" : ""}`);
      close();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-background/70" />
        <Dialog.Content
          data-canvas-dialog
          className="surface-glass fixed top-1/2 left-1/2 z-50 flex max-h-[90vh] w-[min(620px,94vw)] -translate-1/2 flex-col gap-3 overflow-auto rounded-2xl p-5 text-xs"
        >
          <div className="flex items-center gap-3">
            <Dialog.Title className="mr-auto font-display text-base font-semibold">批量运行</Dialog.Title>
            <Dialog.Close className="version-action" title="关闭" disabled={busy}>
              <X size={16} />
            </Dialog.Close>
          </div>
          <Dialog.Description className="text-muted-foreground">
            按连线顺序运行，已有结果使用当前选定版本。可在任务队列暂停后续提交。
          </Dialog.Description>
          <div className="flex items-center gap-2">
            {!!scope.length && !all && (
              <button
                disabled={busy}
                className="version-action"
                onClick={() => {
                  setAll(true);
                  choose(batchRows(nodes, []).map((r) => r.id));
                }}
              >
                显示全画布
              </button>
            )}
            <button disabled={busy} className="version-action" onClick={() => choose(rows.map((r) => r.id))}>
              全选
            </button>
            <button disabled={busy} className="version-action" onClick={() => choose([])}>
              清空
            </button>
            {!!rows.length && (
              <button disabled={busy} className="version-action" onClick={() => choose([rows[0].id])}>
                只选第一镜
              </button>
            )}
            <label className="ml-auto flex items-center gap-2">
              <input type="checkbox" checked={skip} disabled={busy} onChange={(e) => setSkip(e.target.checked)} />
              跳过已有结果
            </label>
          </div>
          <div className="min-h-20 divide-y overflow-auto rounded-lg border bg-card">
            {!rows.length && (
              <p className="p-4 text-muted-foreground">没有可运行节点。可从素材库多选后使用「批量处理」。</p>
            )}
            {rows.map((r) => {
              const done = r.nodes.filter((n) => completed.has(n.id)).length;
              const total = batchTasks([r], [r.id], completed, skip).count;
              return (
                <label key={r.id} className="flex cursor-pointer items-center gap-3 p-3 hover:bg-muted">
                  <input
                    type="checkbox"
                    checked={chosen.includes(r.id)}
                    disabled={busy}
                    onChange={(e) =>
                      choose(e.target.checked ? [...chosen, r.id] : chosen.filter((id) => id !== r.id))
                    }
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{r.title}</span>
                    <span className="mt-1 block break-all text-muted-foreground">
                      {r.nodes.map((n) => {
                        const site=sites.find(s=>s.id===(n.data.providerId||"primary"));
                        const model=n.type==="image"||n.type==="video"||n.type==="llm" ? `${site?.name??"未配置"} · ${n.data.model || site?.[n.type] || "未选模型"}`:"本地";
                        return `${n.data.title}（${model}）${completed.has(n.id)?" ✓":""}`;
                      }).join(" / ")}
                    </span>
                  </span>
                  <span className="font-mono tabular-nums">
                    已有 {done}/{r.nodes.length} · {total} 任务
                  </span>
                </label>
              );
            })}
          </div>
          {editing && (
            <div className="space-y-2">
              <textarea
                autoFocus
                className="node-field w-full"
                placeholder="替换勾选且待运行节点的提示词，可用 {{input}} 引用上游"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
              />
              <button
                className="node-primary"
                disabled={!editable.length || !prompt.trim()}
                onClick={() => {
                  useCanvasStore.getState().applyPrompts(
                    editable.map((n) => n.id),
                    prompt,
                  );
                  setEditing(false);
                  setError("");
                }}
              >
                替换 {editable.length} 个提示词
              </button>
            </div>
          )}
          {(warning || error || paused) && (
            <p role="alert" className="text-warning">
              {warning || error || "已暂停，恢复后开始提交"}
            </p>
          )}
          <div className="flex items-center gap-3">
            <button className="version-action" disabled={busy} onClick={() => setEditing(!editing)}>
              {editing ? "取消编辑" : "统一提示词"}
            </button>
            <span className="ml-auto font-mono tabular-nums">
              {chosen.length} 项 · {count} 个任务 · {count - tasks.filter((n) => n.type === "frame").length}{" "}
              次模型请求
            </span>
            <button
              className="node-primary"
              disabled={busy || !count || !!warning || editing}
              onClick={() => void submit()}
            >
              确认运行
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
