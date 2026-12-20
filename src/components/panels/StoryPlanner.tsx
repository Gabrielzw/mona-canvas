import { useReactFlow } from "@xyflow/react";
import { ArrowDown, ArrowUp, ListVideo, Plus, Trash2, X } from "lucide-react";
import { Dialog } from "radix-ui";
import { useState } from "react";
import { ai } from "@/lib/ai";
import { bounds } from "@/lib/canvas-geometry";
import { newRow, parsePlan, splitStory, storyGraph, storyGroups, storyRequest } from "@/lib/story-plan";
import { track } from "@/lib/import-media";
import { useCanvasStore } from "@/stores/canvas";
import { useTasks } from "@/stores/tasks";
import type { StoryPlan, StoryRow } from "@/types/canvas";

const empty: StoryPlan = { story: "", seconds: 16, ratio: "16:9", rows: [] };
const columns = "grid grid-cols-[72px_86px_minmax(160px,1fr)_115px_67px_128px_90px] items-center gap-2";
const PAGE_SIZE = 12;

export function StoryPlanner({ projectId, fromStart = false }: { projectId: string; fromStart?: boolean }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState(0);
  const [checked, check] = useState(new Set<string>());
  const [duration, setDuration] = useState("");
  const [motion, setMotion] = useState("");
  const [card, setCard] = useState("");
  const plan = useCanvasStore((s) => s.storyPlan) ?? empty;
  const cards = useTasks((s) => s.cards);
  const { setViewport } = useReactFlow();
  const state = useCanvasStore.getState;
  const { rows, seconds, story, ratio } = plan;
  const groups = storyGroups(open ? state().nodes : []);
  const remaining = rows.filter((r) => !groups.has(r.id));
  const chosen = remaining.filter((r) => checked.has(r.id));
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const index = Math.min(page, pages - 1);
  const start = index * PAGE_SIZE;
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
    setPage(Math.floor(to / PAGE_SIZE));
  }
  function applyBatch() {
    if (duration && (!Number.isInteger(+duration) || +duration < 1 || +duration > 60))
      return setError("每镜需 1–60 整秒");
    edit({
      rows: rows.map((r) =>
        !checked.has(r.id) || groups.has(r.id)
          ? r
          : {
              ...r,
              duration: duration ? +duration : r.duration,
              motion: motion.trim() || r.motion,
              cards: card && !r.cards.includes(card) ? [...r.cards, card] : r.cards,
            },
      ),
    });
    setMotion("");
    setDuration("");
    setCard("");
  }
  async function generate(remote: boolean) {
    setBusy(true);
    setError("");
    try {
      const next = remote
        ? parsePlan(await track(ai.assist(projectId, storyRequest(plan))))
        : splitStory(story, seconds);
      edit({ rows: next });
      check(new Set(next.map((r) => r.id)));
      setPage(0);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  function insert(targets: StoryRow[], preview = false) {
    const invalid = targets.find(
      (r) => !r.scene.trim() || !r.scale.trim() || !r.motion.trim() || r.duration < 1 || r.duration > 60,
    );
    if (invalid) {
      const i = rows.indexOf(invalid);
      setPage(Math.floor(i / PAGE_SIZE));
      return setError(`请填写第 ${i + 1} 镜的景别、画面、运镜和 1–60 秒的时长`);
    }
    try {
      const graph = storyGraph(state().nodes, plan, new Set(targets.map((r) => r.id)));
      if (graph.nodes.length) state().insertWorkflow(graph, true);
      const placed = storyGroups(state().nodes);
      const ids = targets.flatMap((r) => placed.get(r.id)?.id ?? []);
      if (!ids.length) return setError("没有可创建的镜头");
      setOpen(false);
      if (preview) useTasks.setState({ batchScope: ids });
      else state().showToast(`已创建 ${graph.nodes.length / 4} 个镜头。可在「批量运行」核对费用。`);
      const first = bounds(placed.get(targets[0].id)!);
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
          if (v) {
            const existing = storyGroups(state().nodes);
            check(new Set(rows.filter((r) => !existing.has(r.id)).map((r) => r.id)));
            setPage(0);
          }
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
              草稿随项目保存 · 已创建的镜头在画布中编辑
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
            <fieldset disabled={busy} className="flex flex-wrap items-center gap-2">
              <button className="version-action" onClick={() => check(new Set(remaining.map((r) => r.id)))}>
                全选未创建
              </button>
              <button className="version-action" onClick={() => check(new Set())}>
                清空
              </button>
              <span className="mr-auto font-mono tabular-nums">
                {chosen.length} 已选 · {rows.length - remaining.length} 已创建
              </span>
              <input
                className="node-field w-20"
                aria-label="批量时长"
                type="number"
                placeholder="秒数"
                min={1}
                max={60}
                value={duration}
                onChange={(e) => setDuration(e.target.value)}
              />
              <input
                className="node-field w-28"
                aria-label="批量运镜"
                placeholder="统一运镜"
                value={motion}
                onChange={(e) => setMotion(e.target.value)}
              />
              <select
                className="node-field max-w-36"
                aria-label="批量添加卡片"
                value={card}
                onChange={(e) => setCard(e.target.value)}
              >
                <option value="">添加角色或设定</option>
                {cards.map((c) => (
                  <option key={c.id} value={c.name}>
                    {c.name}
                  </option>
                ))}
              </select>
              <button
                className="version-action border"
                disabled={!chosen.length || (!duration && !motion.trim() && !card)}
                onClick={applyBatch}
              >
                应用到所选
              </button>
            </fieldset>
          )}
          {!!rows.length && (
            <div key={index} className="min-h-36 overflow-auto rounded-lg border bg-card">
              <fieldset disabled={busy} className="min-w-[840px]">
                <div className={`${columns} sticky top-0 z-10 bg-muted px-3 py-2 text-muted-foreground`}>
                  {["镜头", "景别", "画面", "运镜", "秒", "角色与设定", "顺序"].map((t) => (
                    <span key={t}>{t}</span>
                  ))}
                </div>
                {rows.slice(start, start + PAGE_SIZE).map((row, j) => {
                  const i = start + j;
                  const existing = groups.has(row.id);
                  return (
                    <fieldset key={row.id} disabled={existing} className={`${columns} border-t px-3 py-2`}>
                      <label className="flex flex-wrap items-center gap-1 font-mono tabular-nums">
                        <input
                          type="checkbox"
                          aria-label={`选择镜头 ${i + 1}`}
                          disabled={existing}
                          checked={!existing && checked.has(row.id)}
                          onChange={(e) => {
                            const next = new Set(checked);
                            if (e.target.checked) next.add(row.id);
                            else next.delete(row.id);
                            check(next);
                          }}
                        />
                        {String(i + 1).padStart(2, "0")}
                        {existing && <span className="text-[10px] text-success">已创建</span>}
                      </label>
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
                        <button
                          className="version-action"
                          title="上移"
                          disabled={!i}
                          onClick={() => move(i, i - 1)}
                        >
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
                    </fieldset>
                  );
                })}
              </fieldset>
            </div>
          )}
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button
              className="version-action"
              disabled={busy || rows.length >= 100}
              onClick={() => {
                const row = newRow();
                edit({ rows: [...rows, row] });
                check(new Set([...checked, row.id]));
                setPage(Math.floor(rows.length / PAGE_SIZE));
              }}
            >
              <Plus size={14} />
              添加镜头
            </button>
            <span
              className={`mr-auto font-mono tabular-nums ${rows.length && total !== seconds ? "text-warning" : ""}`}
            >
              {rows.length} 镜 · {total} / {seconds} 秒
            </span>
            {pages > 1 && (
              <>
                <button className="version-action" disabled={!index} onClick={() => setPage(index - 1)}>
                  上一页
                </button>
                <span className="font-mono tabular-nums">
                  {index + 1} / {pages}
                </span>
                <button className="version-action" disabled={index + 1 >= pages} onClick={() => setPage(index + 1)}>
                  下一页
                </button>
              </>
            )}
            <button
              className="version-action border"
              disabled={busy || !rows.length}
              title="创建首镜并核对费用，确认后才提交"
              onClick={() => insert([rows[0]], true)}
            >
              试做首镜
            </button>
            <button className="node-primary" disabled={busy || !chosen.length} onClick={() => insert(chosen)}>
              生成到画布 · {chosen.length} 镜
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
