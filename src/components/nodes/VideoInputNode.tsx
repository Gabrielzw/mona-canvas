import type { NodeProps } from "@xyflow/react";
import { Film, Play, RefreshCw, Square, Upload } from "lucide-react";
import { memo, useEffect, useState } from "react";
import { NodeShell } from "@/components/nodes/NodeShell";
import { importMediaIntoExistingNode } from "@/lib/import-media";
import { pickMediaFiles, toAssetUrl } from "@/lib/ipc";
import { formatBytes, formatDuration, NODE_PORTS } from "@/lib/ports";
import { useCanvasStore } from "@/stores/canvas";
import type { MonaNode } from "@/types/canvas";

type VideoProps = NodeProps<Extract<MonaNode, { type: "videoInput" }>>;

const VIDEO_INPUTS = NODE_PORTS.videoInput.filter((p) => p.direction === "input");
const VIDEO_OUTPUTS = NODE_PORTS.videoInput.filter((p) => p.direction === "output");

export const VideoInputNode = memo(function VideoInputNode({ id, data, selected }: VideoProps) {
  const projectId = useCanvasStore((s) => s.projectId);
  const [playing, setPlaying] = useState(false);
  const [importing, setImporting] = useState(false);

  // Unmount <video> when node is deselected to avoid keeping idle decoders alive in WebView2.
  useEffect(() => {
    if (!selected && playing) {
      setPlaying(false);
    }
  }, [selected, playing]);

  const hasVideo = Boolean(data.filePath);
  const videoUrl = toAssetUrl(data.filePath);
  const thumbUrl = toAssetUrl(data.thumbPath);

  const handlePick = async () => {
    if (!projectId || importing) return;
    setImporting(true);
    setPlaying(false);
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
      title={data.title || "视频输入"}
      icon={<Film className="size-3" />}
      selected={selected}
      inputs={VIDEO_INPUTS}
      outputs={VIDEO_OUTPUTS}
      badge="video"
    >
      {hasVideo && videoUrl ? (
        <div className="relative aspect-video w-full overflow-hidden rounded-lg border border-border bg-black">
          {playing ? (
            <>
              <video
                src={videoUrl}
                controls
                autoPlay
                loop
                playsInline
                className="nodrag h-full w-full object-contain"
              />
              <button
                type="button"
                onClick={() => setPlaying(false)}
                title="停止并返回封面"
                className="nodrag absolute top-1.5 right-1.5 inline-flex items-center gap-1 rounded-full border border-white/20 bg-black/75 px-2 py-0.5 text-[10px] text-zinc-100 hover:bg-black"
              >
                <Square className="size-2.5 fill-current" />
                封面
              </button>
            </>
          ) : (
            <>
              {thumbUrl ? (
                <img
                  src={thumbUrl}
                  alt={data.fileName || data.title}
                  draggable={false}
                  loading="lazy"
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full w-full flex-col items-center justify-center gap-1 text-zinc-400">
                  <Film className="size-5 opacity-70" />
                  <span className="font-mono text-[10px] opacity-70">视频封面待生成</span>
                </div>
              )}

              <div className="pointer-events-none absolute top-1.5 left-1.5 flex items-center gap-1">
                <span className="rounded-full border border-white/15 bg-black/70 px-2 py-0.5 font-mono text-[9.5px] text-zinc-100">
                  封面帧
                </span>
                {data.durationSec ? (
                  <span className="rounded-full border border-white/15 bg-black/70 px-2 py-0.5 font-mono text-[9.5px] tabular-nums text-zinc-100">
                    {formatDuration(data.durationSec)}
                  </span>
                ) : null}
              </div>

              <button
                type="button"
                onClick={() => setPlaying(true)}
                title="播放视频"
                aria-label="播放视频"
                className="nodrag absolute inset-0 m-auto flex size-9 items-center justify-center rounded-full border border-white/30 bg-black/70 text-white transition-transform hover:scale-105 hover:bg-white hover:text-zinc-950"
              >
                <Play className="ml-0.5 size-4 fill-current" />
              </button>

              <button
                type="button"
                onClick={() => void handlePick()}
                title="替换视频"
                className="nodrag absolute top-1.5 right-1.5 inline-flex items-center gap-1 rounded-full border border-white/15 bg-black/70 px-2 py-0.5 text-[10px] text-zinc-100 opacity-0 transition-opacity hover:bg-black/90 group-hover:opacity-100"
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
