import { Image, Play, RefreshCw, Square, SquarePlay, Upload } from "lucide-react";
import { useContext, useEffect, useState } from "react";
import { SingleSelection, useMediaVisibility } from "@/hooks/useMediaVisibility";
import { importMediaIntoExistingNode } from "@/lib/import-media";
import { pickMediaFiles, toAssetUrl } from "@/lib/ipc";
import { createNode } from "@/lib/node-factory";
import { formatBytes, formatDuration } from "@/lib/ports";
import { queuePoster } from "@/lib/video-thumb";
import { requestVideoPlayback, stopVideoPlayback, useVideoPlayback } from "@/lib/video-playback";
import { useCanvasStore } from "@/stores/canvas";
import type { MediaKind, VideoInputNodeData } from "@/types/canvas";

type Kind = "image" | "video";
interface MediaProps {
  id: string;
  kind: Kind;
  selected: boolean;
  data: VideoInputNodeData;
  generated?: boolean;
  ratio?: number;
}

export function UploadButton({ id, kind, replace = false }: { id: string; kind: MediaKind; replace?: boolean }) {
  const [busy, setBusy] = useState(false);
  const label = `${replace ? "替换" : "上传"}${{ image: "图片", video: "视频", audio: "音频" }[kind]}`;
  const pick = async () => {
    const { projectId, showToast } = useCanvasStore.getState();
    if (!projectId || busy) return;
    setBusy(true);
    try {
      const [path] = await pickMediaFiles(kind, false);
      if (path) await importMediaIntoExistingNode(projectId, id, kind, path);
    } catch (error) { showToast(String(error)); }
    finally { setBusy(false); }
  };
  return <button className={`nodrag ${replace ? "media-replace" : "node-primary"}`} title={label} disabled={busy} onClick={pick}>
    {replace ? <RefreshCw size={12} /> : <Upload size={13} />}{busy ? "导入中…" : replace ? "替换" : label}
  </button>;
}

export function EmptyMedia({ id, kind, input, ratio, canUpload = true }: {
  id: string; kind: Kind; input?: boolean; ratio?: number; canUpload?: boolean;
}) {
  const image = kind === "image";
  const Icon = image ? Image : SquarePlay;
  const generate = () => {
    const store = useCanvasStore.getState();
    if (input) store.setMediaNode(id, createNode(kind, { x: 0, y: 0 }));
    store.selectNode(id);
    requestAnimationFrame(() => {
      if (image) document.getElementById(`skills-${id}`)?.click();
      else document.getElementById(`prompt-${id}`)?.focus();
    });
  };
  return <div className="node-empty" style={{ aspectRatio: ratio || (image ? 1 : 16 / 9) }}>
    <Icon size={21} className="mb-1" />
    <span>{!canUpload ? (image ? "使用提示词或参考图生成图片" : "使用下方提示词生成视频") : image ? "尝试上传图片，或下方技能" : "尝试上传或生成视频"}</span>
    <div className="flex gap-2">
      {canUpload && <UploadButton id={id} kind={kind} />}
      <button className="node-primary nodrag" onClick={generate}>{image ? "生图技能" : "生成视频"}</button>
    </div>
  </div>;
}

export function MediaPreview({ id, kind, selected, data, generated, ratio }: MediaProps) {
  const [hover, setHover] = useState(false);
  const [failed, setFailed] = useState(false);
  const [poster, setPoster] = useState(data.thumbPath);
  const [broken, setBroken] = useState(false);
  const projectId = useCanvasStore(s => s.projectId);
  const video = kind === "video";
  const { ref, visible } = useMediaVisibility();
  const single = useContext(SingleSelection);
  const inspect = visible && (hover || (selected && single));
  const playing = useVideoPlayback(id);
  const url = visible && (playing || inspect) ? toAssetUrl(data.filePath) : "";
  const asset = data.assetId;
  useEffect(() => {
    // The sidecar supplies normal covers. Only use a WebView decoder on demand
    // for legacy assets or codecs that did not produce a poster.
    if (!video || !asset || !projectId || !url || poster || !inspect || playing) return;
    let active = true;
    void queuePoster(projectId, asset, url, () => active).then(meta => {
      if (!active) return;
      if (!meta) return setBroken(true);
      setPoster(meta.thumbPath);
      const state = useCanvasStore.getState();
      if (!generated && state.projectId === projectId && state.nodes.some(n => n.id === id && n.data.assetId === asset)) {
        state.updateNodeData(id, meta);
      }
    });
    return () => { active = false; };
  }, [asset, generated, inspect, id, playing, poster, projectId, url, video]);
  useEffect(() => () => stopVideoPlayback(id), [id]);
  useEffect(() => {
    if (!visible) setHover(false);
    if (!visible || !selected) stopVideoPlayback(id);
  }, [visible, selected, id]);
  const original = !video && inspect && !failed;
  const dimensions = data.width && data.height ? data.width / data.height : undefined;
  return <div ref={ref} className="node-preview" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}
    title={[data.fileName, dimensions && `${data.width}×${data.height}`, formatBytes(data.sizeBytes)].filter(Boolean).join(" · ")}
    style={{ aspectRatio: dimensions || ratio || (video ? 16 / 9 : 1) }}>
    {!visible ? null : video && playing ? <>
      <video src={url} controls autoPlay playsInline className="nodrag nowheel size-full object-contain"
        onEnded={() => stopVideoPlayback(id)} onError={() => {
          stopVideoPlayback(id); useCanvasStore.getState().showToast("视频播放失败，请检查本地文件是否存在，或转为 H.264 MP4 后重新导入");
        }} />
      <button className="nodrag media-replace" onClick={() => stopVideoPlayback(id)}><Square size={12} />封面</button>
    </> : <>
      {poster && !broken ? <img draggable={false} decoding="async" loading="lazy" src={toAssetUrl(poster)} alt={data.title}
        onError={() => setBroken(true)} /> : <span className="absolute bottom-3 text-xs text-muted-foreground">
        {video ? broken ? "无法加载封面" : inspect ? "正在生成封面" : "悬停生成封面" : failed ? "图片无法加载" : "悬停查看原图"}
      </span>}
      {original && <img draggable={false} decoding="async" src={url} alt={data.title} onError={() => {
        setFailed(true); useCanvasStore.getState().showToast("原图无法读取，请检查项目文件或重新导入图片");
      }} />}
      {video && <button title="播放视频" className="nodrag relative rounded-full bg-media/70 p-3" onClick={() => {
        useCanvasStore.getState().selectNode(id); requestVideoPlayback(id);
      }}><Play size={16} fill="currentColor" /></button>}
      {!!data.durationSec && <span className="absolute top-2 left-2 rounded-full bg-media/70 px-2 py-1 font-mono text-[10px]">{formatDuration(data.durationSec)}</span>}
      {!generated && <UploadButton id={id} kind={kind} replace />}
    </>}
  </div>;
}
