import { Thumbnail } from "@/components/common/Thumbnail";
import { ChevronDown, ChevronUp, GripVertical, Play, Square, Trash2, Volume2, VolumeX } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { toAssetUrl } from "@/lib/ipc";
import type { Asset } from "@/lib/library";
import { moveShot, shotFrames } from "@/lib/storyboard";
import { cn } from "@/lib/utils";
import { stateLabels, type Review } from "@/lib/ai";
import type { Shot } from "@/types/canvas";

interface Props {
  shots: Shot[];
  outdated:Set<string>;
  states?:Review["states"];
  assets: Map<string, Asset>;
  failures: Record<string, string>;
  change: (shots: Shot[]) => void;
  busy: boolean;
  current: string;
  select: (id:string)=>void;
  stopSequence: ()=>void;
  sequence: boolean;
}

export function ShotList({ shots, assets, failures, change, busy, current,select,sequence,stopSequence,outdated,states }: Props) {
  const [drag, setDrag] = useState<{ from: number; to: number }>();
  const [playing, setPlaying] = useState("");
  const [previewError, setPreviewError] = useState("");
  const player = useRef<HTMLVideoElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  useEffect(()=>{
    listRef.current?.querySelector('[aria-current="true"]')?.scrollIntoView({block:"nearest"});
  },[current,sequence]);
  useEffect(() => {
    const video = player.current;
    if (!video) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) video.pause();
    });
    const pauseOnHide = () => { if (document.hidden) video.pause(); };
    document.addEventListener("visibilitychange", pauseOnHide);
    observer.observe(video);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", pauseOnHide);
    };
  }, [playing, shots]);
  const move = (from: number, to: number) => change(moveShot(shots, from, to));
  const update = (id: string, patch: Partial<Shot>) => {
    change(shots.map(s => s.id === id ? { ...s, ...patch } : s));
  };
  return <ol ref={listRef} className="max-h-[45vh] min-h-16 flex-auto space-y-2 overflow-y-auto overscroll-contain pr-1">
    {shots.map((shot, i) => {
      const { id, assetId, start, end, muted } = shot;
      const asset = assets.get(assetId);
      const duration = asset?.meta.durationSec;
      const frames = shotFrames(shot, duration);
      const preview = playing === id && !busy && !sequence;
      const state=states?.[shot.nodeId ?? asset?.meta.nodeId ?? ""];
      const issue = !asset ? "缺少视频记录，请重新选择素材"
        : failures[assetId] || (!duration ? "正在读取时长…" : !frames ? "请在视频时长内裁剪，至少保留一帧" : "");
      return <li key={id} style={{contentVisibility:drag || preview?"visible":"auto",containIntrinsicSize:"auto 66px"}} data-shot={i} onClick={()=>select(id)} aria-current={id===current} className={cn("cursor-pointer rounded-lg border bg-card p-2",id===current && "border-primary",
        drag?.from === i && "opacity-50", drag?.to === i && "border-primary")}>
        <div className="flex items-center gap-2">
          {/* Pointer capture also works when WebView2 owns native file drops. */}
          <button type="button" className="flex touch-none cursor-grab items-center gap-1 font-mono text-muted-foreground tabular-nums active:cursor-grabbing"
            title="拖动排序，或按上下方向键" aria-label={`移动镜头 ${i+1}`}
            onKeyDown={e => {
              if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
              e.preventDefault();
              move(i, i + (e.key === "ArrowUp" ? -1 : 1));
            }}
            onPointerDown={e => {
              if (e.button !== 0 || !e.isPrimary) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              setDrag({ from: i, to: i });
            }}
            onPointerMove={e => {
              if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
              const list = e.currentTarget.closest("ol")!;
              const { top, bottom } = list.getBoundingClientRect();
              if (e.clientY < top + 24) list.scrollTop -= 18;
              if (e.clientY > bottom - 24) list.scrollTop += 18;
              const target = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-shot]");
              if (target && list.contains(target)) setDrag({ from: i, to: Number(target.dataset.shot) });
            }}
            onPointerUp={() => { if (drag && drag.from !== drag.to) move(drag.from, drag.to); setDrag(undefined); }}
            onLostPointerCapture={() => setDrag(undefined)}>
            <GripVertical size={14} />{String(i+1).padStart(2,"0")}
          </button>
          <button title={preview ? "收起预览" : "预览裁剪片段"} disabled={!frames}
            className="relative grid h-12 w-20 shrink-0 place-items-center overflow-hidden rounded-lg bg-media text-media-foreground"
            onClick={() => { stopSequence(); setPlaying(preview ? "" : id); setPreviewError(""); }}>
            {asset?.thumbPath && <Thumbnail className="absolute size-full object-cover opacity-75" alt="" draggable={false}
              loading="lazy" decoding="async" path={asset.thumbPath} />}
            {preview ? <Square size={14} className="relative" /> : <Play size={14} className="relative" fill="currentColor" />}
          </button>
          <div className="min-w-0 flex-1 space-y-1">
            <div className="truncate font-medium" title={asset?.name}>{asset?.name ?? "缺失镜头"}</div>
            {outdated.has(id)?<span className="text-warning">使用旧版本</span>:state && state!=="fresh" &&
              <span className={state==="locked"?"text-muted-foreground":"text-warning"}>{state==="missing"?"原件缺失，请到存储管理重新关联":`节点${stateLabels[state]}`}</span>}
            <div className="font-mono text-[11px] text-muted-foreground tabular-nums">
              {duration ? `${(frames/24).toFixed(2)}s / ${duration.toFixed(2)}s` : "—"}
            </div>
          </div>
          {(["start", "end"] as const).map(field => <label key={field} className="flex items-center gap-1 text-muted-foreground">
            {field === "start" ? "入" : "出"}
            <input type="number" step="0.01" min="0" max={duration} aria-label={`镜头 ${i+1} ${field === "start" ? "入点" : "出点"}（秒）`}
              className="w-20 rounded-lg border bg-background px-2 py-1.5 font-mono text-foreground tabular-nums"
              placeholder={field === "end" ? duration?.toFixed(2) ?? "片尾" : "0"}
              value={shot[field] ?? ""} onChange={e => {
                const n = e.currentTarget.valueAsNumber;
                setPlaying("");
                update(id, { [field]: Number.isFinite(n) ? n : field === "start" ? 0 : null });
              }} />
          </label>)}
          <Button size="icon-xs" variant="ghost" className="rounded-full" title={muted ? "恢复原声" : "静音"}
            aria-pressed={muted} onClick={() => update(id,{ muted: !muted })}>{muted ? <VolumeX /> : <Volume2 />}</Button>
          <Button size="icon-xs" variant="ghost" className="rounded-full" title="上移" disabled={!i} onClick={() => move(i,i-1)}><ChevronUp /></Button>
          <Button size="icon-xs" variant="ghost" className="rounded-full" title="下移" disabled={i === shots.length-1} onClick={() => move(i,i+1)}><ChevronDown /></Button>
          <Button size="icon-xs" variant="ghost" className="rounded-full" title="移出分镜" onClick={() => change(shots.filter(s => s.id !== id))}><Trash2 /></Button>
        </div>
        {issue && <p className={cn("mt-1 pl-12", duration || !asset || failures[assetId] ? "text-destructive" : "text-muted-foreground")}>{issue}</p>}
        {previewError === id && <p className="mt-1 text-warning">无法预览，请检查视频文件和系统解码支持。</p>}
        {preview && asset?.filePath && <video ref={player} className="mt-2 h-44 w-full rounded-lg bg-media object-contain"
          src={toAssetUrl(asset.filePath)} autoPlay muted={muted} controls playsInline
          onLoadedMetadata={e => {
            e.currentTarget.scrollIntoView({ block: "nearest" });
            e.currentTarget.currentTime = start;
          }}
          onPlay={e => {
            const v = e.currentTarget;
            if (v.currentTime < start || (end !== null && v.currentTime >= end)) v.currentTime = start;
          }}
          onTimeUpdate={e => {
            const v = e.currentTarget;
            if (end !== null && v.currentTime >= end) v.pause();
          }}
          onError={() => { setPreviewError(id); setPlaying(""); }} />}
      </li>;
    })}
  </ol>;
}
