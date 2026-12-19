import { useReactFlow } from "@xyflow/react";
import { ArrowDown, ArrowUp, ListVideo, Plus, Trash2, X } from "lucide-react";
import { Dialog } from "radix-ui";
import { useState } from "react";
import { ai } from "@/lib/ai";
import { bounds } from "@/lib/canvas-geometry";
import { newRow, parsePlan, splitStory, storyGraph, storyRequest } from "@/lib/story-plan";
import { useCanvasStore } from "@/stores/canvas";
import { useTasks } from "@/stores/tasks";
import type { StoryPlan, StoryRow } from "@/types/canvas";

const empty: StoryPlan = { story: "", seconds: 16, ratio: "16:9", rows: [] };
const columns = "grid grid-cols-[32px_86px_minmax(160px,1fr)_115px_67px_128px_90px] items-center gap-2";

export function StoryPlanner({ projectId, fromStart = false }: { projectId: string; fromStart?: boolean }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const plan = useCanvasStore((s) => s.storyPlan) ?? empty;
  const cards = useTasks((s) => s.cards);
  const { setViewport } = useReactFlow();
  const state = useCanvasStore.getState;
  const { rows, seconds, story, ratio } = plan;
  const total = rows.reduce((n, r) => n + r.duration, 0);
  function edit(patch: Partial<StoryPlan>) {
    if (state().projectId !== projectId) return;
    setError("");
    state().setStoryPlan({ ...plan, ...patch });
  }
  function update(i: number, patch: Partial<StoryRow>) {
    edit({ rows: rows.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  }
  function move(i: number, to: number) {
    const next = rows.slice();
    next.splice(to, 0, ...next.splice(i, 1));
    edit({ rows: next });
  }
  async function generate(remote: boolean) {
    setBusy(true);
    setError("");
    try {
      const next = remote ? parsePlan(await ai.assist(projectId, storyRequest(plan))) : splitStory(story, seconds);
      edit({ rows: next });
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  function insert() {
    if (rows.some((r) => !r.scene.trim() || !r.scale.trim() || !r.motion.trim() || r.duration < 1 || r.duration > 60))
      return setError("请填写每镜的景别、画面、运镜和 1–60 秒的时长");
    try {
      const graph = storyGraph(state().nodes, plan);
      state().insertWorkflow(graph, true);
      setOpen(false);
      state().showToast(`已创建 ${rows.length} 个镜头。可从「批量运行」先试第一镜。`);
      const first = bounds(graph.nodes[0]);
      const zoom = Math.min(1, (window.innerWidth - 128) / first.width, (window.innerHeight - 256) / first.height);
      void setViewport({
        zoom,
        x: window.innerWidth / 2 - (first.x + first.width / 2) * zoom,
        y: 108 - first.y * zoom,
      });
    } catch (e) {
      setError(String(e));
    }
  }
  const canSplit = !!story.trim() && seconds >= 1 && seconds <= 6000;
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(v) => {
        if (!busy) {
          setError("");
          setOpen(v);
        }
      }}
    >
      <Dialog.Trigger className="version-action h-7">
        {fromStart ? (
          "从故事开始"
        ) : (
          <>
            <ListVideo size={15} />
            智能分镜
          </>
        )}
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-background/70" />
        <Dialog.Content
          data-canvas-dialog
          className="surface-glass fixed top-1/2 left-1/2 z-50 flex max-h-[94vh] w-[min(1070px,96vw)] -translate-1/2 flex-col gap-3 overflow-auto rounded-2xl p-5 text-xs"
        >
          <div className="flex items-center gap-2">
            <Dialog.Title className="flex-1 font-display text-base font-semibold">智能分镜</Dialog.Title>
            <Dialog.Description className="text-muted-foreground">
              草稿随项目保存 · 生成到画布后可单独运行每一镜
            </Dialog.Description>
            <Dialog.Close disabled={busy} className="version-action" title="关闭">
              <X size={16} />
            </Dialog.Close>
          </div>
          <fieldset className="space-y-3" disabled={busy}>
            <textarea
              className="node-field min-h-20 w-full resize-y"
              placeholder="粘贴故事，或每段写一个镜头…"
              value={story}
              onChange={(e) => edit({ story: e.target.value })}
            />
            <div className="flex flex-wrap items-center gap-2">
              目标时长{" "}
              <input
                aria-label="目标时长"
                className="node-field w-20 font-mono"
                type="number"
                min={1}
                max={6000}
                value={seconds || ""}
                onChange={(e) => edit({ seconds: Math.trunc(+e.target.value) })}
              />{" "}
              秒
              <select
                aria-label="目标画幅"
                className="node-field font-mono"
                value={ratio}
                onChange={(e) => edit({ ratio: e.target.value })}
              >
                {["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"].map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
              <span className="ml-auto text-muted-foreground">{!!rows.length && "重新拆分会替换当前表格"}</span>
              <button className="version-action" disabled={!canSplit} onClick={() => void generate(false)}>
                按段拆分
              </button>
              <button className="node-primary" disabled={!canSplit} onClick={() => void generate(true)}>
                {busy ? "拆解中…" : "AI 拆解 · 1 次请求"}
              </button>
            </div>
          </fieldset>
          {!!rows.length && (
            <fieldset disabled={busy} className="min-h-36 overflow-auto rounded-lg border bg-card">
              <div className="min-w-[760px]">
                <div className={`${columns} sticky top-0 z-10 bg-muted px-3 py-2 text-muted-foreground`}>
                  {["镜头", "景别", "画面", "运镜", "秒", "角色与设定", "顺序"].map((t) => (
                    <span key={t}>{t}</span>
                  ))}
                </div>
                {rows.map((row, i) => (
                  <div key={row.id} className={`${columns} border-t px-3 py-2`}>
                    <span className="font-mono tabular-nums">{String(i + 1).padStart(2, "0")}</span>
                    <input
                      className="node-field min-w-0"
                      aria-label="景别"
                      value={row.scale}
                      onChange={(e) => update(i, { scale: e.target.value })}
                    />
                    <textarea
                      className="node-field resize-y"
                      aria-label="画面"
                      value={row.scene}
                      onChange={(e) => update(i, { scene: e.target.value })}
                    />
                    <input
                      className="node-field min-w-0"
                      aria-label="运镜"
                      value={row.motion}
                      onChange={(e) => update(i, { motion: e.target.value })}
                    />
                    <input
                      className="node-field min-w-0 font-mono"
                      aria-label="镜头时长"
                      type="number"
                      min={1}
                      max={60}
                      value={row.duration || ""}
                      onChange={(e) => update(i, { duration: Math.trunc(+e.target.value) })}
                    />
                    <div className="flex flex-wrap gap-1">
                      {row.cards.map((name) => (
                        <button
                          key={name}
                          className="version-action max-w-full bg-muted"
                          onClick={() => update(i, { cards: row.cards.filter((n) => n !== name) })}
                        >
                          <span className="truncate">@{name}</span>
                          <X size={11} />
                        </button>
                      ))}
                      <select
                        aria-label="指定角色或设定"
                        className="node-field w-full"
                        value=""
                        disabled={!cards.length}
                        onChange={(e) => update(i, { cards: [...row.cards, e.target.value] })}
                      >
                        <option value="" disabled>
                          {cards.length ? "添加卡片" : "全局库建卡"}
                        </option>
                        {cards
                          .filter((c) => !row.cards.includes(c.name))
                          .map((c) => (
                            <option key={c.id} value={c.name}>
                              {c.kind} · {c.name}
                            </option>
                          ))}
                      </select>
                    </div>
                    <div className="flex">
                      <button className="version-action" title="上移" disabled={!i} onClick={() => move(i, i - 1)}>
                        <ArrowUp size={13} />
                      </button>
                      <button
                        className="version-action"
                        title="下移"
                        disabled={i === rows.length - 1}
                        onClick={() => move(i, i + 1)}
                      >
                        <ArrowDown size={13} />
                      </button>
                      <button
                        className="version-action"
                        title="删除镜头"
                        onClick={() => edit({ rows: rows.filter((r) => r !== row) })}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </fieldset>
          )}
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
          <div className="flex items-center gap-3">
            <button
              className="version-action"
              disabled={busy || rows.length >= 100}
              onClick={() => edit({ rows: [...rows, newRow()] })}
            >
              <Plus size={14} />
              添加镜头
            </button>
            <span
              className={`mr-auto font-mono tabular-nums ${rows.length && total !== seconds ? "text-warning" : ""}`}
            >
              {rows.length} 镜 · {total} / {seconds} 秒
            </span>
            <span className="text-muted-foreground">仅创建节点和连线</span>
            <button className="node-primary" disabled={busy || !rows.length} onClick={insert}>
              生成到画布
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
