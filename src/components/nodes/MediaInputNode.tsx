import type { NodeProps } from "@xyflow/react";
import { memo } from "react";
import type { MonaNode } from "@/types/canvas";
import { EmptyMedia, MediaPreview } from "./MediaPreview";
import { NodeShell } from "./NodeShell";

type Props = NodeProps<Extract<MonaNode, { type: "imageInput" | "videoInput" }>>;

export const MediaInputNode = memo(function MediaInputNode({ id, type, data, selected }: Props) {
  const kind = type === "imageInput" ? "image" : "video";
  return <NodeShell id={id} type={type} title={data.title} selected={selected}>
    {data.filePath
      ? <MediaPreview key={data.assetId ?? data.filePath} id={id} kind={kind} data={data} selected={selected} />
      : <EmptyMedia id={id} kind={kind} input />}
  </NodeShell>;
});
