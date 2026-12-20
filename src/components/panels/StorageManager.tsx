import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { useEffect, useState } from "react";
import { FolderOpen, Trash2 } from "lucide-react";
import { library } from "@/lib/library";
import { formatBytes } from "@/lib/ports";

interface Entry {
  id: string;
  name: string;
  kind: string;
  projectId: string | null;
  project: string;
  path: string;
  bytes: number;
  duplicate: number | null;
  missing: boolean;
}
interface Report {
  projects: number;
  images: number;
  videos: number;
  audio: number;
  thumbnails: number;
  files: Entry[];
}
const categories = {
  projects: "项目文件",
  images: "图片",
  videos: "视频",
  audio: "音频",
  thumbnails: "缩略图缓存",
};
const size = (n: number) => formatBytes(n) || "0 B";

export function StorageManager() {
  const [report, setReport] = useState<Report>();
  const [find, setFind] = useState(false);
  const [missingOnly, setMissingOnly] = useState(false);
  const [minimum, setMinimum] = useState("");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(50);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [review, setReview] = useState<{ entry: Entry; refs: string[] }>();
  const [message, setMessage] = useState("");
  async function scan(duplicates = false, clear = false) {
    setBusy(true);
    setError("");
    setReview(undefined);
    setMessage("");
    try {
      const next = await invoke<Report>("storage_report", { find: duplicates, clear });
      if (clear && report)
        setMessage(
          `已释放 ${size(Math.max(0, report.thumbnails - next.thumbnails))}，下次查看时自动重建缩略图。`,
        );
      setReport(next);
      setFind(duplicates);
      setLimit(50);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void scan();
  }, []);
  async function relink(entry: Entry) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const path = await open({ title: `找回原件 · ${entry.name}`, multiple: false,
        filters: [{ name: "原始文件", extensions: [entry.path.split(".").pop()!] }] });
      if (!path) return;
      await invoke("relink_asset", { id: entry.id, path });
      await scan();
      setMessage(`已将「${entry.name}」复制回素材目录，关联的节点、分镜与历史版本可继续使用。`);
    } catch (err) { setError(String(err)); }
    finally { setBusy(false); }
  }
  async function inspect(entry: Entry, remove = false) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const refs = await invoke<string[]>("review_original", { id: entry.id, delete: remove });
      if (remove && !refs.length) {
        await scan(find);
        setMessage(`已删除「${entry.name}」的原文件`);
      } else setReview({ entry, refs });
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const rows =
    report?.files
      .filter(
        (f) =>
          (!find || f.duplicate !== null) && (!missingOnly || f.missing) &&
          (missingOnly || f.bytes >= Number(minimum) * 1048576) &&
          `${f.project} ${f.name} ${f.path}`.toLowerCase().includes(query.trim().toLowerCase()),
      )
      .sort((a, b) => (find ? a.duplicate! - b.duplicate! : b.bytes - a.bytes)) ?? [];
  return (
    <fieldset disabled={busy} className="space-y-3 rounded-lg border p-3 text-xs">
      <div className="grid grid-cols-5 gap-2">
        {(Object.keys(categories) as (keyof typeof categories)[]).map((k) => (
          <div key={k} className="rounded-lg bg-muted p-3 text-muted-foreground">
            {categories[k]}
            <p className="mt-1 font-mono text-sm text-foreground tabular-nums">
              {report ? size(report[k]) : "—"}
            </p>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground">
        <span>项目文件含数据库、快照及其他项目数据。缩略图按需重建。</span>
        <button
          className="version-action border"
          disabled={!report?.thumbnails}
          onClick={() => void scan(false, true)}
        >
          清理缩略图缓存
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t pt-3">
        <input
          className="node-field min-w-0 flex-1"
          placeholder="搜索项目或文件"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <label>
          至少{" "}
          <input
            type="number"
            min="0"
            step="any"
            className="node-field w-20 font-mono"
            value={minimum}
            onChange={(e) => setMinimum(e.target.value)}
            placeholder="0"
          />{" "}
          MB
        </label>
        <button className="version-action" aria-pressed={missingOnly} onClick={() => {setFind(false); setMissingOnly(!missingOnly);}}>
          缺失 {report?.files.filter(f=>f.missing).length ?? 0}
        </button>
        <button className="version-action" aria-pressed={find} onClick={() => {setMissingOnly(false); void scan(!find);}}>
          {find ? "查看全部" : "查找重复素材"}
        </button>
        <button className="version-action" onClick={() => void scan(find)}>
          刷新
        </button>
      </div>
      {review && (
        <div className="space-y-2 rounded-lg border bg-background p-3">
          <strong className="break-all">删除原文件 · {review.entry.name}</strong>
          <p className="select-text break-all font-mono text-muted-foreground">{review.entry.path}</p>
          {review.refs.length ? (
            <>
              <p className="text-warning">以下位置仍在使用，请先解除引用：</p>
              <ul className="max-h-28 overflow-auto">
                {review.refs.map((r, i) => (
                  <li key={i}>{r}</li>
                ))}
              </ul>
            </>
          ) : (
            <p>未发现节点、分镜、快照、设定卡或运行中任务引用。永久删除后无法用画布快照找回。</p>
          )}
          <div className="flex justify-end gap-2">
            <button className="version-action" onClick={() => setReview(undefined)}>
              取消
            </button>
            {!review.refs.length && (
              <button
                className="version-action text-destructive"
                onClick={() => void inspect(review.entry, true)}
              >
                确认永久删除
              </button>
            )}
          </div>
        </div>
      )}
      {busy && <p role="status">正在检查文件…</p>}
      {error && (
        <p role="alert" className="break-all text-destructive">
          {error}
        </p>
      )}
      {message && <p role="status">{message}</p>}
      <div className="max-h-64 divide-y overflow-auto">
        {rows.slice(0, limit).map((f) => (
          <div className="flex items-center gap-3 py-2" key={f.id}>
            {find && <span className="rounded-full bg-muted px-2 py-1 font-mono">重复组 {f.duplicate}</span>}
            <div className="min-w-0 flex-1" title={f.path}>
              <p className="truncate">{f.name}</p>
              <p className="truncate text-muted-foreground">
                {f.project} · {f.path}
              </p>
            </div>
            <span className="font-mono tabular-nums">{f.missing ? "缺失" : size(f.bytes)}</span>
            {f.missing ? <button className="node-primary" onClick={()=>void relink(f)}>重新关联</button> : <>
            <button
              className="version-action"
              disabled={f.missing}
              title="定位文件"
              onClick={() => void library.reveal(f.projectId, f.id).catch((e) => setError(String(e)))}
            >
              <FolderOpen size={14} />
            </button>
            <button
              className="version-action"
              title="删除原文件前查看引用"
              disabled={f.missing}
              onClick={() => void inspect(f)}
            >
              <Trash2 size={14} />
              删除原文件
            </button>
            </>}
          </div>
        ))}
        {rows.length > limit && (
          <button className="version-action" onClick={() => setLimit(limit + 50)}>
            加载更多 · 共 {rows.length} 项
          </button>
        )}
        {!rows.length && !busy && (
          <p className="py-2 text-center text-muted-foreground">
            {find ? "未找到符合条件的重复素材" : "暂无符合条件的文件"}
          </p>
        )}
      </div>
    </fieldset>
  );
}
