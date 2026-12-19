import { Clapperboard, Download, FolderOpen, Loader2, Music2, X } from "lucide-react";
import { Dialog } from "radix-ui";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { ai } from "@/lib/ai";
import { library, type Asset } from "@/lib/library";
import { canvasShots, composition, newShot, shotFrames, type Movie } from "@/lib/storyboard";
import { stopVideoPlayback } from "@/lib/video-playback";
import { useCanvasStore } from "@/stores/canvas";
import type { Shot, Storyboard } from "@/types/canvas";
import { ShotList } from "./ShotList";

export function StoryboardDialog({ projectId }: { projectId: string }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  return <Dialog.Root open={open} onOpenChange={value => {
    if (busy) return;
    if (value) stopVideoPlayback();
    setOpen(value);
  }}>
    <Dialog.Trigger asChild>
      <Button size="sm" className="rounded-full text-xs"><Clapperboard />分镜导出</Button>
    </Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-40 bg-background/65" />
      <Dialog.Content data-canvas-dialog data-export-busy={busy || undefined}
        className="surface-glass fixed top-1/2 left-1/2 z-50 flex max-h-[92vh] w-[min(820px,94vw)] -translate-1/2 flex-col gap-4 overflow-auto rounded-2xl p-5 text-xs">
        <div className="flex items-center justify-between">
          <Dialog.Title className="flex items-center gap-2 font-display text-base font-semibold">
            <Clapperboard size={18} />分镜合成与导出
          </Dialog.Title>
          <Dialog.Close disabled={busy} title="关闭" className="rounded-full p-1 hover:bg-accent disabled:opacity-40"><X size={16} /></Dialog.Close>
        </div>
        <Dialog.Description className="text-muted-foreground">
          拖动序号调整顺序，点击封面预览。入点和出点以秒计，出点留空保留至片尾。编辑随项目保存。
        </Dialog.Description>
        <Editor projectId={projectId} busy={busy} setBusy={setBusy} />
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

function Editor({ projectId, busy, setBusy }: { projectId: string; busy: boolean; setBusy: (busy: boolean) => void }) {
  const [assets, setAssets] = useState<Asset[]>([]);
  const [initial, setInitial] = useState<Shot[]>();
  const [error, setError] = useState("");
  const [failures, setFailures] = useState<Record<string, string>>({});
  const [stage, setStage] = useState("");
  const [movie, setMovie] = useState<Movie>();
  const [beforeReset, setBeforeReset] = useState<Shot[]>();
  const saved = useCanvasStore(s => s.storyboard);
  const board = saved ?? { shots: initial ?? [], portrait: false, narration: null };
  const { shots, portrait, narration } = board;
  const byId = useMemo(() => new Map(assets.map(a => [a.id, a])), [assets]);
  const videos = assets.filter(a => a.kind === "video");
  const audio = assets.filter(a => a.kind === "audio");
  const state = useCanvasStore.getState;
  const edit = (patch: Partial<Storyboard>) => {
    setBeforeReset(undefined);
    setError("");
    setMovie(undefined);
    state().setStoryboard({ ...board, ...patch });
  };

  useEffect(() => {
    let active = true;
    void Promise.all([library.list(projectId), ai.outputs(projectId)]).then(([items, outputs]) => {
      if (!active) return;
      setAssets(items);
      setInitial(canvasShots(state().nodes, outputs, items.filter(a => a.kind === "video")));
    }).catch(e => { if (active) setError(`加载项目视频失败：${e}`); });
    return () => { active = false; };
  }, [projectId, state]);

  // Only probe legacy/generated assets actually used by this sequence.
  const missing = shots.find(s => byId.has(s.assetId) && !byId.get(s.assetId)?.meta.durationSec && !failures[s.assetId])?.assetId;
  useEffect(() => {
    if (!missing) return;
    let active = true;
    void composition.duration(projectId, missing).then(durationSec => {
      if (active) setAssets(items => items.map(a => a.id === missing ? { ...a, meta: { ...a.meta, durationSec } } : a));
    }).catch(e => { if (active) setFailures(prev => ({ ...prev, [missing]: String(e) })); });
    return () => { active = false; };
  }, [missing, projectId]);

  const frames = shots.map(s => shotFrames(s, byId.get(s.assetId)?.meta.durationSec));
  const valid = shots.length > 0 && frames.every(Boolean) && (!narration || byId.get(narration.assetId)?.kind === "audio");
  const seconds = frames.reduce((sum,n) => sum + n, 0) / 24;
  const submit = async () => {
    setError(""); setMovie(undefined); setBusy(true); setStage("保存分镜");
    try {
      if (!saved) state().setStoryboard(board);
      if (!await state().saveNow()) throw new Error(state().saveError || "分镜保存失败，请重试");
      setStage("准备导出");
      const output = await composition.export(projectId, board, setStage);
      setMovie(output);
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); setStage(""); }
  };

  if (!initial) return <p role="status" className={error ? "text-destructive" : "text-muted-foreground"}>{error || "正在读取项目素材…"}</p>;
  return <>
    <fieldset disabled={busy} className="flex min-h-0 flex-col gap-3">
      <div className="flex items-center gap-2">
        <span className="font-medium">镜头序列 · <span className="font-mono tabular-nums">{shots.length}</span></span>
        <span className="mr-auto font-mono text-muted-foreground tabular-nums">{valid && `共 ${seconds.toFixed(2)} s`}</span>
        {!!initial.length && <Button variant="outline" size="xs" className="rounded-full"
          title="用画布中选中的视频（未选时取全部）替换镜头和裁剪，按从左到右排列" onClick={() => {
            if (beforeReset) edit({ shots: beforeReset });
            else { edit({ shots: initial }); setBeforeReset(shots); }
          }}>{beforeReset ? "撤销重置" : "从画布重置"}</Button>}
        <select className="max-w-72 rounded-lg border bg-card px-2 py-1.5" aria-label="从项目添加视频" value=""
          disabled={!videos.length} onChange={e => {
            const assetId = e.target.value;
            edit({ shots: [...shots, newShot(assetId)] });
          }}>
          <option value="" disabled>＋ 添加项目视频</option>
          {videos.map(a => <option key={a.id} value={a.id}>{a.name} · {new Date(a.createdAt).toLocaleString()}</option>)}
        </select>
      </div>
      {shots.length ? <ShotList key={busy ? "render" : "edit"} shots={shots} assets={byId} busy={busy}
        failures={failures} change={next => edit({ shots: next })} /> :
        <div className="rounded-lg border border-dashed py-10 text-center text-muted-foreground">
          {videos.length ? "从「添加项目视频」选择镜头，可多次添加同一个视频。" : "先在画布导入或生成视频，再打开分镜导出。"}
        </div>}
      {valid && <div className="flex h-2 shrink-0 gap-0.5 overflow-hidden rounded-full bg-muted">
        {shots.map((s,i) => <span key={s.id} className="bg-primary/60 odd:bg-primary/30" style={{ flex: frames[i] }}
          title={`镜头 ${i+1} · ${(frames[i]/24).toFixed(2)} s`} />)}
      </div>}
      <div className="grid grid-cols-2 gap-3">
        <label className="flex min-w-0 items-center gap-2 rounded-lg border bg-card p-2.5">
          <Music2 size={14} />配音
          <select className="min-w-0 flex-1 truncate bg-card" value={narration?.assetId ?? ""}
            onChange={e => edit({ narration: e.target.value ? { assetId: e.target.value } : null })}>
            <option value="">不叠加{!audio.length && " · 可先导入项目音频"}</option>
            {narration && !byId.has(narration.assetId) && <option value={narration.assetId}>素材缺失，请重新选择</option>}
            {audio.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </label>
        <label className="flex items-center justify-between gap-2 rounded-lg border bg-card p-2.5">
          <span className="font-mono tabular-nums">MP4 · H.264 · 24 fps</span>
          <select className="bg-card" aria-label="画幅" value={portrait ? "vertical" : "horizontal"}
            onChange={e => edit({ portrait: e.target.value === "vertical" })}>
            <option value="horizontal">横屏 1920 × 1080</option>
            <option value="vertical">竖屏 1080 × 1920</option>
          </select>
        </label>
      </div>
    </fieldset>
    {error && <p role="alert" className="select-text break-all text-destructive">{error}</p>}
    <div className="flex items-center justify-between gap-3 border-t pt-3">
      {busy ? <>
        <span role="status" className="flex items-center gap-2"><Loader2 size={14} className="motion-safe:animate-spin" />{stage} · 请保持窗口打开</span>
        <Button size="sm" variant="outline" className="rounded-full" disabled={stage === "保存分镜" || stage === "正在取消"}
          onClick={() => { setStage("正在取消"); void composition.cancel().catch(e => { setError(String(e)); setStage("导出中"); }); }}>取消导出</Button>
      </> : <>
        {movie ? <div role="status" className="flex min-w-0 items-center gap-2">
          <span className="truncate text-success" title={movie.filePath}>已导出 {movie.name}</span>
          <Button size="xs" className="rounded-full" variant="secondary"
            onClick={() => void library.reveal(projectId,movie.assetId).catch(e => setError(`无法定位成片：${e}`))}><FolderOpen />定位文件</Button>
        </div> : <span className="text-muted-foreground">保存至项目 outputs 文件夹和素材库</span>}
        <Button size="sm" className="rounded-full" disabled={!valid} onClick={() => void submit()}><Download />合成导出 MP4</Button>
      </>}
    </div>
  </>;
}
