import { listen } from "@tauri-apps/api/event";
import { ask } from "@tauri-apps/plugin-dialog";
import { RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { ai, type Task, type TaskFilter, type TaskPage } from "@/lib/ai";
import { useCanvasStore } from "@/stores/canvas";
import { useTasks } from "@/stores/tasks";
import { TaskRow } from "./TaskRow";

const filters: Record<TaskFilter, string> = {
  all: "全部",
  active: "未完成",
  failed: "待重试",
  succeeded: "已完成",
  cancelled: "已取消",
};

export function TaskList({
  projectId,
  openProject,
  close,
}: {
  projectId?: string;
  openProject?: (id: string) => void;
  close?: () => void;
}) {
  const [scope, setScope] = useState(projectId ?? "");
  const [filter, setFilter] = useState<TaskFilter>("all");
  const [page, setPage] = useState(0);
  const [data, setData] = useState<TaskPage>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [refresh, reload] = useState(0);
  const [selected, select] = useState(new Map<string, Task>());
  const paused = useTasks((s) => s.paused);
  const report = useCallback((e: unknown) => setError(String(e)), []);
  const projects = data?.projects ?? [];
  const current = projects.find((p) => p.id === scope);
  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / 30));
  const failures = current?.failed ?? projects.reduce((n, p) => n + p.failed, 0);
  const pending = current?.active ?? projects.reduce((n, p) => n + p.active, 0);

  useEffect(() => {
    let live = true,
      inFlight = false,
      again = false;
    let timer: number | undefined;
    const load = async () => {
      timer = undefined;
      if (!live) return;
      if (inFlight) {
        again = true;
        return;
      }
      inFlight = true;
      try {
        const next = await ai.page(scope || null, filter, page);
        if (!live) return;
        if (page && !next.rows.length) setPage(Math.max(0, Math.ceil(next.total / 30) - 1));
        else setData(next);
      } catch (e) {
        if (live) report(e);
      } finally {
        inFlight = false;
        if (live && again) {
          again = false;
          schedule();
        }
      }
    };
    function schedule() {
      if (timer === undefined) timer = window.setTimeout(load, 180);
    }
    const listener = listen<Task>("task-changed", ({ payload: t }) => {
      if (!live || (scope && t.projectId !== scope)) return;
      if (t.retryOf)
        select((previous) => {
          if (!previous.has(t.retryOf!)) return previous;
          const next = new Map(previous);
          next.delete(t.retryOf!);
          return next;
        });
      if (t.finishedAt || t.status === "pending" || inFlight) schedule();
      setData((old) =>
        old && old.rows.some((r) => r.id === t.id && !r.finishedAt)
          ? { ...old, rows: old.rows.map((r) => (r.id === t.id ? t : r)) }
          : old,
      );
    });
    void listener.then(load, (e) => {
      if (live) {
        report(e);
        void load();
      }
    });
    return () => {
      live = false;
      window.clearTimeout(timer);
      void listener.then(
        (off) => off(),
        () => {},
      );
    };
  }, [scope, filter, page, refresh, report, paused]);

  function changeView(project: string, status: TaskFilter, index = 0) {
    if (scope !== project || filter !== status) select(new Map());
    setScope(project);
    setFilter(status);
    setPage(index);
    setData((old) => old && { ...old, rows: [] });
    setError("");
  }
  async function changeQueue(retry: boolean) {
    if (!current || busy) return;
    setBusy(true);
    setError("");
    try {
      if (retry) {
        const count = [...selected.values()].filter((t) => t.kind !== "frame").length;
        if (
          count &&
          !(await ask(`将重新提交 ${count} 次模型请求，可能再次收费。如有原任务编号，可先单独查询。`, {
            title: "重试选中任务",
            kind: "warning",
            okLabel: "重新提交",
            cancelLabel: "取消",
          }))
        )
          return;
        await ai.retrySelected(scope, [...selected.keys()]);
        changeView(scope, "active");
      } else {
        await ai.pause(scope, !current.paused);
        if (useCanvasStore.getState().projectId === scope) useTasks.setState({ paused: !current.paused });
        setData(
          (old) =>
            old && {
              ...old,
              projects: old.projects.map((p) => (p.id === scope ? { ...p, paused: !current.paused } : p)),
            },
        );
        reload((n) => n + 1);
      }
    } catch (e) {
      report(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {!projectId && (
        <div className="flex items-center gap-2">
          <select
            className="node-field min-w-0 flex-1"
            aria-label="筛选项目"
            disabled={busy}
            value={scope}
            onChange={(e) => changeView(e.target.value, filter)}
          >
            <option value="">所有项目 · {projects.length}</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} · {p.active} 未完成 · {p.failed} 待重试{p.paused ? " · 已暂停" : ""}
              </option>
            ))}
          </select>
          {scope && (
            <button className="version-action" onClick={() => openProject?.(scope)}>
              进入项目
            </button>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-1 text-xs">
        {(Object.keys(filters) as TaskFilter[]).map((status) => (
          <button
            key={status}
            className="version-action"
            aria-pressed={filter === status}
            disabled={busy}
            onClick={() => {
              if (status !== filter) changeView(scope, status);
            }}
          >
            {filters[status]}
            {status === "active" ? ` ${pending}` : status === "failed" ? ` ${failures}` : ""}
          </button>
        ))}
        <button
          className="version-action ml-auto"
          title="刷新"
          onClick={() => {
            setError("");
            reload((n) => n + 1);
          }}
        >
          <RefreshCw size={13} />
        </button>
        {current && (
          <button className="node-primary" disabled={busy} onClick={() => void changeQueue(false)}>
            {current.paused ? "恢复提交" : "暂停后续提交"}
          </button>
        )}
      </div>
      {current?.paused && <p className="text-xs text-warning">本项目已暂停。已发出的请求仍会查询和保存。</p>}
      {filter === "failed" && current && (
        <div className="flex items-center justify-between text-xs">
          <span className="text-muted-foreground">可跨页勾选失败项</span>
          <button
            className="version-action border"
            disabled={busy || !selected.size}
            onClick={() => void changeQueue(true)}
          >
            重试选中 · {selected.size}
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <ul key={`${scope}-${filter}-${page}`} className="min-h-0 flex-1 space-y-2 overflow-auto">
        {!data?.rows.length && !error && (
          <li className="mt-12 text-center text-xs text-muted-foreground">
            {data ? "没有符合条件的任务" : "正在加载任务…"}
          </li>
        )}
        {data?.rows.map((t) => (
          <TaskRow
            key={t.id}
            task={t}
            onError={report}
            onOpen={close}
            openProject={openProject}
            projectName={scope ? undefined : projects.find((p) => p.id === t.projectId)?.name}
            check={
              filter === "failed" &&
              current && (
                <input
                  type="checkbox"
                  disabled={busy || t.status !== "failed"}
                  aria-label={`重试 ${t.title}`}
                  checked={selected.has(t.id)}
                  onChange={(e) => {
                    const next = new Map(selected);
                    if (e.target.checked) next.set(t.id, t);
                    else next.delete(t.id);
                    select(next);
                  }}
                />
              )
            }
          />
        ))}
      </ul>
      {pages > 1 && (
        <div className="flex items-center justify-between text-xs">
          <button
            className="version-action"
            disabled={!page || busy}
            onClick={() => changeView(scope, filter, page - 1)}
          >
            上一页
          </button>
          <span className="font-mono tabular-nums">
            {page + 1} / {pages} · {data?.total} 条
          </span>
          <button
            className="version-action"
            disabled={page + 1 >= pages || busy}
            onClick={() => changeView(scope, filter, page + 1)}
          >
            下一页
          </button>
        </div>
      )}
      <p className="text-[11px] text-muted-foreground">
        {!scope && "选定项目后可暂停提交和批量重试。"}取消将停止本地处理，远端任务可能继续计费。
      </p>
    </>
  );
}
