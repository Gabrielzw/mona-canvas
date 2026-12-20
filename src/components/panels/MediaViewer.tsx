import { ChevronLeft, ChevronRight, Download, Heart, Maximize, Minus, Plus, StepBack, StepForward, X } from "lucide-react";
import { Dialog } from "radix-ui";
import { useEffect, useRef, useState } from "react";
import type { Output } from "@/lib/ai";
import { toAssetUrl } from "@/lib/ipc";
import { library } from "@/lib/library";
import { frameIndex, imageAsset, placeImages, previewOf, restoreParams } from "@/lib/versions";
import { useCanvasStore } from "@/stores/canvas";
import { closeViewer, openViewer, useViewer, type Preview } from "@/stores/preview";
import { chooseOutput, toggleFavorite, useTasks, useHistory } from "@/stores/tasks";

const tool = "inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-full bg-media-foreground/10 px-3 py-2 text-xs hover:bg-media-foreground/20 disabled:cursor-default disabled:opacity-40";

function Pane({ item, output, projectId, version }: { item: Preview; output?: Output; projectId: string; version: number }) {
  const locked=useTasks(s=>output && s.activeOutputByNodeId.get(output.nodeId)?.params.locked);
  const favorite = useTasks(s => s.favorites.includes(item.assetId));
  const [message,setMessage] = useState("");
  const original = useCanvasStore(s => s.nodes.find(n => n.id === item.nodeId));
  const params = output?.params;
  const frame = params?.frame;
  const detail = frame ? typeof frame === "object" ? `${frame.At}s` : frame === "First" ? "首帧" : "尾帧"
    : [params?.videoMode, params?.videoMode === "首尾帧" ? "跟随首帧" : params?.size || "自动",
      item.kind === "video" && params?.duration && `${params.duration}s`,
      item.kind === "image" && params?.count && `${params.count} 张`].filter(Boolean).join(" · ");
  return <div className="flex min-h-0 min-w-0 flex-1 flex-col">
    <div className="flex flex-wrap items-center justify-center gap-2 pb-2 text-xs">
      {output && <span className="font-mono tabular-nums">v{version}</span>}
      {output && <button className={tool} disabled={output.active || locked} onClick={() => void chooseOutput(output.id)}>{output.active ? "当前版本" : locked ? "当前版本已锁定" : "选用这版"}</button>}
      <button className={tool} onClick={() => void toggleFavorite(item.assetId)}><Heart size={13} fill={favorite ? "currentColor" : "none"}/>{favorite ? "已收藏" : "收藏"}</button>
      <button className={tool} onClick={() => void library.saveAs(projectId,item.assetId).then(ok => setMessage(ok ? "已另存" : "")).catch(e => setMessage(String(e)))}><Download size={13}/>另存为</button>
      {item.kind === "image" && <button className={tool} onClick={() => {
        placeImages(item.nodeId, [imageAsset(item, output?.thumbPath ?? original?.data.thumbPath as string | undefined)],true);
        closeViewer();
      }}>用作参考图</button>}
      {message && <span role="status">{message}</span>}
    </div>
    {item.kind === "image" ? <Picture item={item}/> : <Movie item={item} projectId={projectId}/>}
    {output && <div className="mx-auto max-h-[22vh] w-full max-w-3xl overflow-auto rounded-2xl bg-media-foreground/5 px-4 py-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono break-all tabular-nums">{output.params.providerName} {output.model} · {detail}</span>
        <span className="opacity-60">{new Date(output.createdAt).toLocaleString()}</span>
        <button className={`${tool} ml-auto`} onClick={() => { restoreParams(output); closeViewer(); }}>恢复这版参数</button>
      </div>
      {output.prompt && <p className="mt-1 leading-relaxed wrap-anywhere whitespace-pre-wrap select-text">{output.prompt}</p>}
    </div>}
  </div>;
}

export function MediaViewer({ projectId }: { projectId: string }) {
  const { item,compare,pair } = useViewer();
  const [slide,setSlide] = useState(false);
  useEffect(()=>setSlide(false),[item]);
  const history = useHistory(item?.outputId ? item.nodeId : undefined);
  useEffect(() => closeViewer, [projectId]);
  if (!item) return null;
  const index = history.findIndex(o => o.id === item.outputId);
  const navigate = (delta: number) => {
    if (history.length < 2 || compare) return;
    const next = history[(index+delta+history.length)%history.length];
    openViewer(previewOf(next,item.kind,item.title));
  };
  const versions = compare ? compare.map(id => history.find(o => o.id === id)) : [history[index]];
  const pictures = pair ?? versions.map(o=>o?previewOf(o,item.kind,item.title):item);
  const comparing=!!compare||!!pair;
  return <Dialog.Root open onOpenChange={open => { if (!open) closeViewer(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-50 bg-media"/>
      <Dialog.Content data-canvas-dialog className="fixed inset-0 z-50 flex flex-col gap-2 overflow-hidden bg-media p-4 text-media-foreground outline-none"
        onKeyDownCapture={e => {
          if (!comparing && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
            e.preventDefault(); e.stopPropagation(); navigate(e.key === "ArrowLeft" ? 1 : -1);
          }
        }}>
        <div className="flex items-center gap-4">
          <Dialog.Title className="max-w-[40%] truncate font-display text-sm font-semibold">{pair?"图片对比":compare ? "版本对比" : item.title}</Dialog.Title>
          <Dialog.Description className="text-xs opacity-60">{!comparing && history.length > 1 && "← → 切换版本 · "}Esc 返回画布</Dialog.Description>
          {comparing && item.kind==="image" && <button className={tool} onClick={()=>setSlide(!slide)}>{slide?"并排对比":"滑杆对比"}</button>}
          <Dialog.Close title="关闭预览" className={`${tool} ml-auto`}><X size={16}/></Dialog.Close>
        </div>
        {slide && comparing ? <Slider pictures={pictures}/> : <div className="flex min-h-0 flex-1 gap-3">
          {!compare && history.length > 1 && <button className={`${tool} self-center`} title="上一版" onClick={() => navigate(1)}><ChevronLeft size={20}/></button>}
          {pictures.map((picture,i) => <Pane key={picture.assetId} item={picture}
            output={versions[i]} projectId={projectId} version={versions[i] ? versions[i].ordinal ?? history.length-history.indexOf(versions[i]) : 0} />)}
          {!compare && history.length > 1 && <button className={`${tool} self-center`} title="下一版" onClick={() => navigate(-1)}><ChevronRight size={20}/></button>}
        </div>}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

function Slider({pictures}:{pictures:Preview[]}) {
  const [pos,setPos]=useState(50);
  return <div className="relative min-h-0 flex-1 touch-none overflow-hidden">
    {pictures.map((picture,i)=><img key={picture.assetId} alt={picture.title} draggable={false}
      src={toAssetUrl(picture.filePath)} className="absolute inset-0 size-full bg-media object-contain"
      style={{clipPath:i?`inset(0 0 0 ${pos}%)`:undefined}}/>)}
    <div style={{left:`${pos}%`}} className="absolute inset-y-0 flex items-center border-l-2 border-media-foreground">
      <span className="-translate-x-1/2 rounded-full bg-media-foreground p-2 text-media">↔</span>
    </div>
    <input aria-label="对比分界线" type="range" min={0} max={100} value={pos} onChange={e=>setPos(+e.target.value)}
      className="absolute inset-0 size-full cursor-ew-resize opacity-0"/>
  </div>;
}

function Picture({ item }: { item: Preview }) {
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const [dimensions, setDimensions] = useState({ w: 0, h: 0 });
  const [fit, setFit] = useState(1);
  const [view, setView] = useState({ x: 0, y: 0, zoom: 0 });
  const [error,setError] = useState(false);
  const scale = view.zoom || fit;
  useEffect(() => {
    const el = stage.current!;
    if (!dimensions.w) return;
    const observer = new ResizeObserver(() => setFit(Math.min(1, el.clientWidth / dimensions.w, el.clientHeight / dimensions.h)));
    observer.observe(el);
    return () => observer.disconnect();
  }, [dimensions]);
  function zoomBy(factor: number, x = 0, y = 0) {
    const zoom = Math.max(Math.min(fit,0.05), Math.min(20, scale * factor));
    setView({ zoom, x: x + (view.x-x)*zoom/scale, y: y + (view.y-y)*zoom/scale });
  }
  return <>
    <div ref={stage} className="relative flex min-h-0 flex-1 touch-none items-center justify-center overflow-hidden select-none"
      onWheel={e => {
        const rect = e.currentTarget.getBoundingClientRect();
        zoomBy(e.deltaY > 0 ? 1/1.15 : 1.15, e.clientX-rect.left-rect.width/2, e.clientY-rect.top-rect.height/2);
      }}
      onPointerDown={e => {
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX-view.x, y: e.clientY-view.y };
      }}
      onPointerMove={e => {
        if (drag.current) setView({ zoom: scale, x: e.clientX-drag.current.x, y: e.clientY-drag.current.y });
      }}
      onLostPointerCapture={() => { drag.current = null; }}>
      {error ? "无法加载图片，请检查本地文件" : <img alt={item.title} src={toAssetUrl(item.filePath)} draggable={false}
        onError={() => setError(true)}
        onLoad={e => setDimensions({ w:e.currentTarget.naturalWidth, h:e.currentTarget.naturalHeight })}
        className="max-w-none shrink-0 cursor-grab active:cursor-grabbing"
        style={{ width: dimensions.w, height: dimensions.h, transform: `translate(${view.x}px,${view.y}px) scale(${scale})` }} />}
    </div>
    <div className="flex items-center justify-center gap-2 py-2 font-mono text-xs tabular-nums">
      <button className={tool} title="缩小" onClick={() => zoomBy(1/1.25)}><Minus size={13}/></button>
      <span className="w-12 text-center">{Math.round(scale*100)}%</span>
      <button className={tool} title="放大" onClick={() => zoomBy(1.25)}><Plus size={13}/></button>
      <button className={tool} title="原始尺寸" onClick={() => setView({x:0,y:0,zoom:1})}>1:1</button>
      <button className={tool} title="适应窗口" onClick={() => setView({x:0,y:0,zoom:0})}><Maximize size={13}/></button>
      {dimensions.w > 0 && <span className="opacity-60">{dimensions.w} × {dimensions.h}</span>}
    </div>
  </>;
}

function Movie({ item, projectId }: { item: Preview; projectId: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const frames = useRef<number[] | null>(null);
  const [paused,setPaused] = useState(true);
  const [ready,setReady] = useState(false);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  async function frame(step: -1 | 0 | 1, reference = false) {
    const player = video.current;
    if (!player || busy) return;
    player.pause();
    setBusy(true);
    setError("");
    try {
      const times = frames.current ??= await library.frames(projectId,item.assetId);
      if (video.current !== player) return;
      const index = Math.min(times.length-1,Math.max(0,frameIndex(times,player.currentTime)+step));
      if (step) {
        player.currentTime = times[index] + 0.00001;
      } else {
        const asset = await library.still(projectId,item.assetId,times[index]);
        if (video.current !== player || useCanvasStore.getState().projectId !== projectId) return;
        placeImages(item.nodeId,[asset],reference);
        closeViewer();
      }
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }
  return <>
    <video ref={video} className="min-h-0 w-full flex-1 object-contain" src={toAssetUrl(item.filePath)} controls playsInline
      controlsList="nofullscreen" onLoadedData={() => setReady(true)} onPlay={() => setPaused(false)} onPause={() => setPaused(true)}
      onError={() => setError("无法播放视频，请检查文件或转为 H.264 MP4")} />
    <div className="flex flex-wrap items-center justify-center gap-1.5 py-2">
      <button className={tool} title="上一帧" disabled={!ready || busy} onClick={() => void frame(-1)}><StepBack size={14}/></button>
      <button className={tool} title="下一帧" disabled={!ready || busy} onClick={() => void frame(1)}><StepForward size={14}/></button>
      <select aria-label="播放倍速" defaultValue="1" className="rounded-full bg-media px-2 py-1 font-mono text-xs" onChange={e => { video.current!.playbackRate = Number(e.target.value); }}>
        {[0.25,0.5,0.75,1,1.25,1.5,2].map(speed => <option key={speed} value={speed}>{speed}×</option>)}
      </select>
      <button className={tool} disabled={!ready || !paused || busy} onClick={() => void frame(0)}>{busy ? "处理中…" : "提取当前帧"}</button>
      <button className={tool} disabled={!ready || !paused || busy} onClick={() => void frame(0,true)}>用作参考图</button>
      {error && <span role="alert" className="text-xs">{error}</span>}
    </div>
  </>;
}
