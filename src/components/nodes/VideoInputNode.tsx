import type { NodeProps } from "@xyflow/react";
import { Film, Play, RefreshCw, Square, Upload } from "lucide-react";
import { memo, useEffect, useState } from "react";
import { NodeShell } from "@/components/nodes/NodeShell";
import { importMediaIntoExistingNode } from "@/lib/import-media";
import { pickMediaFiles, toAssetUrl } from "@/lib/ipc";
import { formatBytes, formatDuration, NODE_PORTS } from "@/lib/ports";
import { queuePoster } from "@/lib/video-thumb";
import { requestVideoPlayback, stopVideoPlayback, useVideoPlayback } from "@/lib/video-playback";
import { useCanvasStore } from "@/stores/canvas";
import type { MonaNode } from "@/types/canvas";

type VideoProps = NodeProps<Extract<MonaNode, { type: "videoInput" }>>;

const VIDEO_INPUTS = NODE_PORTS.videoInput.filter((p) => p.direction === "input");
const VIDEO_OUTPUTS = NODE_PORTS.videoInput.filter((p) => p.direction === "output");

export const VideoInputNode = memo(function VideoInputNode({ id, data, selected }: VideoProps) {
  const projectId = useCanvasStore((s) => s.projectId);
  const showToast = useCanvasStore((s) => s.showToast);
  const playing = useVideoPlayback(id);
  const [importing, setImporting] = useState(false);
  const [thumbError, setThumbError] = useState(false);
  const [brokenPoster, setBrokenPoster] = useState("");
  const hasVideo = Boolean(data.filePath);
  const videoUrl = toAssetUrl(data.filePath);
  const thumbUrl = toAssetUrl(data.thumbPath);

  useEffect(() => () => stopVideoPlayback(id), [id, projectId, data.assetId]);
  useEffect(() => {
    const assetId = data.assetId;
    if (!projectId || !videoUrl || thumbUrl || !assetId) return;
    let cancelled = false;
    const current = () => {
      const store = useCanvasStore.getState();
      return !cancelled && store.projectId === projectId && store.nodes.some((node) =>
        node.id === id && node.type === "videoInput" && node.data.assetId === assetId);
    };
    setThumbError(false);
    void queuePoster(projectId, assetId, videoUrl, current).then((poster) => {
      if (!current()) return;
      if (!poster) return setThumbError(true);
      useCanvasStore.getState().updateNodeData(id, poster);
    });
    return () => { cancelled = true; };
  }, [data.assetId, videoUrl, thumbUrl, id, projectId]);

  useEffect(() => {
    if (!selected) stopVideoPlayback(id);
  }, [selected, id]);

  const handlePick = async () => {
    if (!projectId || importing) return;
    setImporting(true);
    stopVideoPlayback(id);
    try {
      const files = await pickMediaFiles("video", false);
      if (files[0]) {
        await importMediaIntoExistingNode(projectId, id, "video", files[0]);
      }
    } finally {
      setImporting(false);
    }
  };

  return (
    <NodeShell
      id={id}
      title={data.title ?? ""}
      defaultTitle="视频输入"
      icon={<Film className="size-3" />}
      selected={selected}
      inputs={VIDEO_INPUTS}
      outputs={VIDEO_OUTPUTS}
      badge="video"
    >
      {hasVideo && videoUrl ? (
        <div className="relative aspect-video w-full overflow-hidden rounded-lg border border-border bg-media">
          {playing ? (
            <>
              <video
                src={videoUrl}
                controls
                autoPlay
                loop
                playsInline
                className="nodrag h-full w-full object-contain"
                onError={() => {
                  stopVideoPlayback(id);
                  showToast("该视频格式无法在 WebView2 中解码");
                }}
              />
              <button
                type="button"
                onClick={() => stopVideoPlayback(id)}
                title="停止并返回封面"
                className="nodrag absolute top-1.5 right-1.5 inline-flex items-center gap-1 rounded-full border border-media-foreground/20 bg-media/75 px-2 py-0.5 text-[10px] text-media-foreground hover:bg-media"
              >
                <Square className="size-2.5 fill-current" />
                封面
              </button>
            </>
          ) : (
            <>
              {thumbUrl && brokenPoster !== thumbUrl ? (
                <img
                  src={thumbUrl}
                  onError={() => setBrokenPoster(thumbUrl)}
                  alt={data.fileName || data.title}
                  draggable={false}
                  loading="lazy"
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full w-full flex-col items-center justify-end pb-3 gap-1 text-muted-foreground">
                  <Film className="size-5 opacity-70" />
                  <span className="font-mono text-[10px] opacity-70">
                    {thumbError || thumbUrl || !data.assetId ? "无法加载封面" : "正在生成视频封面"}
                  </span>
                </div>
              )}

              <div className="pointer-events-none absolute top-1.5 left-1.5 flex items-center gap-1">
                <span className="rounded-full border border-media-foreground/15 bg-media/70 px-2 py-0.5 font-mono text-[9.5px] text-media-foreground">
                  封面帧
                </span>
                {data.durationSec ? (
                  <span className="rounded-full border border-media-foreground/15 bg-media/70 px-2 py-0.5 font-mono text-[9.5px] tabular-nums text-media-foreground">
                    {formatDuration(data.durationSec)}
                  </span>
                ) : null}
              </div>

              <button
                type="button"
                onClick={() => requestVideoPlayback(id)}
                title="播放视频"
                aria-label="播放视频"
                className="nodrag absolute inset-0 m-auto flex size-9 items-center justify-center rounded-full border border-media-foreground/30 bg-media/70 text-media-foreground transition-transform hover:scale-105 hover:bg-media-foreground hover:text-media"
              >
                <Play className="ml-0.5 size-4 fill-current" />
              </button>

              <button
                type="button"
                onClick={() => void handlePick()}
                title="替换视频"
                className="nodrag absolute top-1.5 right-1.5 inline-flex items-center gap-1 rounded-full border border-media-foreground/15 bg-media/70 px-2 py-0.5 text-[10px] text-media-foreground opacity-0 transition-opacity hover:bg-media/90 group-hover:opacity-100"
              >
                <RefreshCw className="size-2.5" />
                替换
              </button>
            </>
          )}
        </div>
      ) : (
        <div className="flex aspect-video w-full flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border-strong bg-[var(--card-subtle)] px-3 text-center select-none">
          <Film className="size-5 text-muted-foreground/70" />
          <span className="text-[11px] text-muted-foreground">
            拖拽本地视频或点击上传
          </span>
          <button
            type="button"
            onClick={() => void handlePick()}
            disabled={importing}
            className="nodrag inline-flex h-7 items-center gap-1.5 rounded-full bg-primary px-3.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            <Upload className="size-3.5" />
            {importing ? "导入中..." : "上传视频"}
          </button>
        </div>
      )}

      <div className="flex items-center justify-between gap-2 text-[10.5px] text-muted-foreground">
        <span className="min-w-0 truncate" title={data.fileName}>
          {data.fileName || "未选择文件"}
        </span>
        <span className="shrink-0 font-mono tabular-nums">
          {data.width && data.height ? `${data.width}×${data.height}` : ""}
          {data.width && data.sizeBytes ? " · " : ""}
          {formatBytes(data.sizeBytes)}
        </span>
      </div>
    </NodeShell>
  );
});
