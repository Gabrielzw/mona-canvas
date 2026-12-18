import type { NodeProps } from "@xyflow/react";
import { Image as ImageIcon, RefreshCw, Upload } from "lucide-react";
import { memo, useState } from "react";
import { NodeShell } from "@/components/nodes/NodeShell";
import { importMediaIntoExistingNode } from "@/lib/import-media";
import { pickMediaFiles, toAssetUrl } from "@/lib/ipc";
import { formatBytes, NODE_PORTS } from "@/lib/ports";
import { useCanvasStore } from "@/stores/canvas";
import type { MonaNode } from "@/types/canvas";

type ImageProps = NodeProps<Extract<MonaNode, { type: "imageInput" }>>;

const IMAGE_INPUTS = NODE_PORTS.imageInput.filter((p) => p.direction === "input");
const IMAGE_OUTPUTS = NODE_PORTS.imageInput.filter((p) => p.direction === "output");

export const ImageInputNode = memo(function ImageInputNode({ id, data, selected }: ImageProps) {
  const projectId = useCanvasStore((s) => s.projectId);
  const [hovered, setHovered] = useState(false);
  const [importing, setImporting] = useState(false);

  const hasImage = Boolean(data.filePath);
  const showOriginal = Boolean(hasImage && (selected || hovered));
  const activePath = showOriginal ? data.filePath : data.thumbPath || data.filePath;
  const imageUrl = toAssetUrl(activePath);
  const isThumb = Boolean(data.thumbPath && !showOriginal);

  const handlePick = async () => {
    if (!projectId || importing) return;
    setImporting(true);
    try {
      const files = await pickMediaFiles("image", false);
      if (files[0]) {
        await importMediaIntoExistingNode(projectId, id, "image", files[0]);
      }
    } finally {
      setImporting(false);
    }
  };

  return (
    <NodeShell
      id={id}
      title={data.title || "图片输入"}
      icon={<ImageIcon className="size-3" />}
      selected={selected}
      inputs={IMAGE_INPUTS}
      outputs={IMAGE_OUTPUTS}
      badge="image"
    >
      {hasImage && imageUrl ? (
        <div
          onMouseEnter={() => setHovered(true)}
          onMouseLeave={() => setHovered(false)}
          className="relative aspect-video w-full overflow-hidden rounded-lg border border-border bg-black/80"
        >
          <img
            src={imageUrl}
            alt={data.fileName || data.title}
            draggable={false}
            loading="lazy"
            className="h-full w-full object-cover"
          />
          <div className="pointer-events-none absolute top-1.5 left-1.5 flex items-center gap-1">
            <span className="rounded-full border border-white/15 bg-black/70 px-2 py-0.5 font-mono text-[9.5px] text-zinc-100">
              {isThumb ? "缩略图" : "原图"}
            </span>
          </div>
          <button
            type="button"
            onClick={() => void handlePick()}
            title="替换图片"
            className="nodrag absolute top-1.5 right-1.5 inline-flex items-center gap-1 rounded-full border border-white/15 bg-black/70 px-2 py-0.5 text-[10px] text-zinc-100 opacity-0 transition-opacity hover:bg-black/90 group-hover:opacity-100"
          >
            <RefreshCw className="size-2.5" />
            替换
          </button>
        </div>
      ) : (
        <div className="flex aspect-video w-full flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border-strong bg-[var(--card-subtle)] px-3 text-center select-none">
          <ImageIcon className="size-5 text-muted-foreground/70" />
          <span className="text-[11px] text-muted-foreground">
            拖拽本地图片或点击上传
          </span>
          <button
            type="button"
            onClick={() => void handlePick()}
            disabled={importing}
            className="nodrag inline-flex h-7 items-center gap-1.5 rounded-full bg-primary px-3.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            <Upload className="size-3.5" />
            {importing ? "导入中..." : "上传图片"}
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
