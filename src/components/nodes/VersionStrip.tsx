import { Thumbnail } from "@/components/common/Thumbnail";
import { ask } from "@tauri-apps/plugin-dialog";
import { Check, Columns2, Expand, Heart, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import type { Output } from "@/lib/ai";
import { previewOf, restoreParams, versionImpact } from "@/lib/versions";
import { useCanvasStore } from "@/stores/canvas";
import { openViewer } from "@/stores/preview";
import { chooseOutput, removeOutput, useTasks, loadHistory } from "@/stores/tasks";

export function VersionStrip({ history, kind, title }: { history: Output[]; kind: "image" | "video"; title: string }) {
  const favorites = useTasks(s => s.favorites);
  const [first, setFirst] = useState<string>();
  const active = history.find(o => o.active);
  const total = history[0]?.total ?? history.length;
  const more = total>history.length && <button className="version-action shrink-0" onClick={()=>void loadHistory(history[0].nodeId,true)}>加载更早版本</button>;
  const reset = () => useTasks.setState({ hoverId: undefined });
  useEffect(() => () => { useTasks.setState({ hoverId: undefined }); }, []);
  if (!active) return history.length ? <div className="mb-2 flex items-center gap-2 overflow-x-auto text-xs">
    <span className="shrink-0">快照未选用结果</span>
    {history.map((o,i)=><button key={o.id} className="version-action shrink-0" title={o.model} onClick={()=>void chooseOutput(o.id)}>选用 v{o.ordinal ?? history.length-i}</button>)}{more}
  </div> : null;
  async function remove(o: Output) {
    const { nodes, edges, storyboard } = useCanvasStore.getState();
    const uses = versionImpact(o,nodes,edges,storyboard);
    const impact = uses.length ? `涉及：${uses.join("、")}。\n` : "";
    if (await ask(`${impact}从历史中删除 v${o.ordinal ?? history.length-history.indexOf(o)}？项目素材和已有分镜将保留。${o.active ? "当前输出将切换到剩余最新版本，若无则清空。" : ""}`,
      { title: "删除版本", kind: "warning", okLabel: "删除版本", cancelLabel: "取消" })) {
      setFirst(undefined);
      await removeOutput(o.id);
    }
  }
  return <div className="mb-2 min-w-0 space-y-1.5 text-xs">
    <div className="flex items-center gap-1">
      <span className="mr-auto truncate text-muted-foreground">{first ? "请选择另一版进行对比" : `历史版本 · ${total}`}</span>
      <button className="version-action" onClick={() => openViewer(previewOf(active,kind,title))}><Expand size={12}/>预览</button>
      {history.length > 1 && <button className="version-action" aria-pressed={!!first} onClick={() => setFirst(first ? undefined : active.id)}>
        <Columns2 size={13}/>{first ? "取消对比" : "对比"}
      </button>}
      <button className="version-action" onClick={() => restoreParams(active)}>恢复这版参数</button>
      <button className="version-action hover:text-destructive" disabled={active.params.locked} title={active.params.locked?"请先解锁当前版本":"删除当前版本"} onClick={() => void remove(active)}><Trash2 size={13}/></button>
    </div>
    <div className="flex gap-1.5 overflow-x-auto p-0.5" onWheel={e => {
      if (e.currentTarget.scrollWidth > e.currentTarget.clientWidth && !e.deltaX) e.currentTarget.scrollLeft += e.deltaY;
    }}>
      {history.map((o,i) => {
        const version = `v${o.ordinal ?? history.length-i}`;
        return <button key={o.id} aria-pressed={o.active} aria-label={version}
          className="relative h-14 w-18 shrink-0 overflow-hidden rounded-lg bg-media text-media-foreground aria-pressed:ring-2 aria-pressed:ring-primary"
          title={`${version} · ${new Date(o.createdAt).toLocaleString()} · ${o.params.providerName??""} ${o.model}\n${o.prompt}`}
          onMouseEnter={() => useTasks.setState({ hoverId: o.id })} onMouseLeave={reset}
          onClick={() => {
            reset();
            if (first) {
              if (first !== o.id) { openViewer(previewOf(o,kind,title), [first,o.id]); setFirst(undefined); }
            } else if (active.params.locked) openViewer(previewOf(o,kind,title));
            else void chooseOutput(o.id);
          }}>
          {o.thumbPath ? <Thumbnail path={o.thumbPath} loading="lazy" decoding="async" className="size-full object-cover" alt="" /> : "无封面"}
          <span className="absolute bottom-0 left-0 rounded-tr-lg bg-media/80 px-1.5 font-mono text-[10px] tabular-nums">{version}</span>
          {o.active && <Check size={15} className="absolute top-1 left-1 rounded-full bg-primary p-0.5 text-primary-foreground" />}
          {favorites.includes(o.assetId ?? o.id) && <Heart size={13} fill="currentColor" className="absolute top-1 right-1 drop-shadow" />}
        </button>;
      })}{more}
    </div>
  </div>;
}
