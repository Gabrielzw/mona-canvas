import type { NodeProps } from "@xyflow/react";
import { Music2 } from "lucide-react";
import { memo } from "react";
import { toAssetUrl } from "@/lib/ipc";
import { formatBytes } from "@/lib/ports";
import { useCanvasStore } from "@/stores/canvas";
import type { MonaNode } from "@/types/canvas";
import { EmptyMedia, MediaPreview, UploadButton } from "./MediaPreview";
import { NodeShell } from "./NodeShell";

type Props = NodeProps<Extract<MonaNode, { type?: "imageInput" | "videoInput" | "audioInput" }>>;

export const MediaInputNode = memo(function MediaInputNode({ id, type, data, selected }: Props) {
  if (type === "audioInput") return <NodeShell id={id} type={type} title={data.title} selected={selected}>
    <div className={data.filePath ? "node-preview flex-col gap-3 p-4" : "node-empty"}>
      <Music2 size={21} />
      {data.filePath && (selected
        ? <audio key={data.assetId} className="nodrag nowheel w-full" controls preload="none"
            src={toAssetUrl(data.filePath)} onError={() => useCanvasStore.getState().showToast("无法播放此音频")} />
        : <span className="text-xs">选中试听 · {formatBytes(data.sizeBytes)}</span>)}
      <UploadButton id={id} kind="audio" replace={!!data.filePath} />
    </div>
  </NodeShell>;
  const kind = type === "imageInput" ? "image" : "video";
  return <NodeShell id={id} type={type} title={data.title} selected={selected}>
    {data.filePath
      ? <MediaPreview key={data.assetId ?? data.filePath} id={id} kind={kind} data={data} selected={selected} />
      : <EmptyMedia id={id} kind={kind} input />}
  </NodeShell>;
});
