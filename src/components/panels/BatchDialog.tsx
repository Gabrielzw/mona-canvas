import { Dialog } from "radix-ui";
import { X } from "lucide-react";
import { useMemo, useState } from "react";
import { ai, stateLabels } from "@/lib/ai";
import { batchRows, batchTasks, estimate, type BatchStage } from "@/lib/batch";
import { cardReferences } from "@/lib/cards";
import { flushCanvasWithImports } from "@/lib/import-media";
import { useCanvasStore } from "@/stores/canvas";
import { useDefaultModel, useTasks } from "@/stores/tasks";

export function BatchDialog({ projectId, scope }: { projectId: string; scope: string[] }) {
  const nodes = useCanvasStore((s) => s.nodes);
  const edges = useCanvasStore((s) => s.edges);
  const review = useTasks((s) => s.workflow);
  const reviewError = useTasks((s) => s.reviewError);
  const saved = useCanvasStore((s) => s.saveStatus === "saved");
  const running = useTasks((s) => s.tasks);
  const cards = useTasks((s) => s.cards);
  useDefaultModel("image");
  const sites = useTasks((s) => s.sites);
  const paused = useTasks((s) => s.paused);
  const [all, setAll] = useState(!scope.length);
  const [stage, setStage] = useState<BatchStage>("all");
  const [page, setPage] = useState(0);
  const [query, setQuery] = useState("");
  const rows = useMemo(() => batchRows(nodes, all ? [] : scope, stage), [nodes, scope, all, stage]);
  const visible = rows.filter((r) =>
    [r.title, ...r.nodes.map((n) => n.data.title)].join(" ").toLowerCase().includes(query.trim().toLowerCase()),
  );
  const pages = Math.max(1, Math.ceil(visible.length / 20));
  const index = Math.min(page, pages - 1);
  const [chosen, choose] = useState(() => rows.map((r) => r.id));
  const [skip, setSkip] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [prompt, setPrompt] = useState("");
  const [editing, setEditing] = useState(false);
  const byState = (state: string) =>
    new Set(
      Object.entries(review?.states ?? {})
        .filter(([, v]) => v === state)
        .map(([id]) => id),
    );
  const completed = byState("fresh");
  const locked = byState("locked");
  const { tasks, count } = batchTasks(visible, chosen, completed, skip, locked);
  const cost = estimate(tasks, review?.quotes ?? {});
  const blocked = new Set(running.filter((t) => !t.finishedAt).map((t) => t.nodeId));
  const editable = tasks.filter((n) => n.type !== "frame");
  const close = () => useTasks.setState({ batchScope: undefined });
  let warning = "";
  for (const n of tasks) {
    if (blocked.has(n.id)) warning = "节点正在运行，请等待完成或取消选择";
    else if (n.type === "image" || n.type === "video" || n.type === "llm")
      warning = cardReferences(
        n,
        nodes,
        edges,
        cards,
        sites.find((s) => s.id === (n.data.providerId || "primary")),
      ).warning;
    if (warning) {
      warning = `${n.data.title}：${warning}`;
      break;
    }
  }
  async function submit() {
    if (!review) return;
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
        review.revision,
      );
      state().showToast(`已加入 ${result} 个任务${paused ? "，项目已暂停提交" : ""}`);
      close();
    } catch (e) {
      setError(String(e));
      useTasks.setState({ batchScope: [...scope] });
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
            锁定的版本始终保留。旧项目中标为「待核对」的节点将重新生成，可先锁定满意的版本。
          </Dialog.Description>
          <div className="flex flex-wrap items-center gap-2">
            <select
              className="node-field"
              aria-label="运行阶段"
              value={stage}
              disabled={busy}
              onChange={(e) => {
                const next = e.target.value as BatchStage;
                setStage(next);
                setPage(0);
                choose(batchRows(nodes, all ? [] : scope, next).map((r) => r.id));
              }}
            >
              <option value="all">全部阶段</option>
              <option value="image">只生成画面</option>
              <option value="video">只生成视频</option>
              <option value="llm">只生成文本</option>
              <option value="frame">只抽帧</option>
            </select>
            <input
              className="node-field min-w-28 flex-1"
              type="search"
              placeholder="按镜头或节点名称筛选"
              value={query}
              disabled={busy}
              onChange={(e) => {
                setQuery(e.target.value);
                setPage(0);
              }}
            />
            <span className="text-muted-foreground">仅提交筛选内的勾选项</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!!scope.length && !all && (
              <button
                disabled={busy}
                className="version-action"
                onClick={() => {
                  setAll(true);
                  setPage(0);
                  choose(batchRows(nodes, [], stage).map((r) => r.id));
                }}
              >
                显示全画布
              </button>
            )}
            <button disabled={busy} className="version-action" onClick={() => choose(visible.map((r) => r.id))}>
              全选
            </button>
            <button disabled={busy} className="version-action" onClick={() => choose([])}>
              清空
            </button>
            {!!visible.length && (
              <button
                disabled={busy}
                className="version-action"
                onClick={() => {
                  choose([visible[0].id]);
                  setPage(0);
                }}
              >
                只选第一镜
              </button>
            )}
            <button
              disabled={busy || !review}
              className="version-action"
              onClick={() =>
                choose(
                  visible
                    .filter((r) =>
                      r.nodes.some((n) => ["changed", "waiting", "missing"].includes(review!.states[n.id])),
                    )
                    .map((r) => r.id),
                )
              }
            >
              只选有变化的组
            </button>
            <label className="ml-auto flex items-center gap-2">
              <input type="checkbox" checked={skip} disabled={busy} onChange={(e) => setSkip(e.target.checked)} />
              跳过未变化节点
            </label>
          </div>
          <div
            key={`${index}-${stage}-${query}`}
            className="min-h-20 divide-y overflow-auto rounded-lg border bg-card"
          >
            {!visible.length && (
              <p className="p-4 text-muted-foreground">当前范围内没有匹配的节点，请调整阶段或筛选条件。</p>
            )}
            {visible.slice(index * 20, index * 20 + 20).map((r) => {
              const done = r.nodes.filter((n) => completed.has(n.id) || locked.has(n.id)).length;
              const total = batchTasks([r], [r.id], completed, skip, locked).count;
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
                      {r.nodes
                        .map((n) => {
                          const q = review?.quotes[n.id],
                            state = review?.states[n.id];
                          const model =
                            n.type === "frame"
                              ? "本地"
                              : q
                                ? `${q.provider} · ${q.model || "未选模型"} · ${q.price == null ? "单价未知" : `${q.price} ${q.currency}/次`}`
                                : "未配置";
                          return `${n.data.title}（${model}）${state ? stateLabels[state] : ""}`;
                        })
                        .join(" / ")}
                    </span>
                  </span>
                  <span className="shrink-0 font-mono tabular-nums">
                    已就绪 {done}/{r.nodes.length} · {total} 任务
                  </span>
                </label>
              );
            })}
          </div>
          {pages > 1 && (
            <div className="flex items-center justify-between">
              <button className="version-action" disabled={!index} onClick={() => setPage(index - 1)}>
                上一页
              </button>
              <span className="font-mono tabular-nums">
                {index + 1} / {pages} · 共 {visible.length} 项
              </span>
              <button className="version-action" disabled={index + 1 >= pages} onClick={() => setPage(index + 1)}>
                下一页
              </button>
            </div>
          )}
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
          {review && saved ? (
            <div className="flex flex-wrap items-center gap-2 rounded-lg bg-muted p-3 tabular-nums">
              <span>预估费用</span>
              {[...cost.amounts].map(([currency, value]) => (
                <strong key={currency} className="font-mono">
                  {value.toLocaleString("zh-CN", { maximumFractionDigits: 8 })} {currency}
                </strong>
              ))}
              {!cost.requests && <strong>无模型请求</strong>}
              {!!cost.unknown && <span className="text-warning">{cost.unknown} 次单价未知，未计入</span>}
              <span className="ml-auto text-muted-foreground">以实际扣费为准</span>
            </div>
          ) : (
            <p>{reviewError || "正在核对版本和费用…"}</p>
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
              {visible.filter((r) => chosen.includes(r.id)).length} 项 · {count} 个任务 · {cost.requests} 次模型请求
            </span>
            <button
              className="node-primary"
              disabled={busy || !count || !!warning || editing || !review || !saved}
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
