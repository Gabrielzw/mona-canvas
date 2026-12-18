import { importProjectMedia, saveAssetThumbnail, toAssetUrl } from "@/lib/ipc";
import { createMediaNode } from "@/lib/node-factory";
import { captureVideoThumbnail } from "@/lib/video-thumb";
import { useCanvasStore } from "@/stores/canvas";
import type { ImportedMedia } from "@/types/canvas";
import type { XYPosition } from "@xyflow/react";

function hydrateVideoThumbnailAsync(
  projectId: string,
  nodeId: string,
  media: ImportedMedia,
): void {
  if (media.kind !== "video" || media.thumbPath) return;
  const assetUrl = toAssetUrl(media.filePath);
  if (!assetUrl) return;

  void captureVideoThumbnail(assetUrl).then(async (captured) => {
    if (!captured) return;
    try {
      const thumbPath = await saveAssetThumbnail(
        projectId,
        media.assetId,
        captured.jpegBytes,
      );
      const store = useCanvasStore.getState();
      if (store.projectId !== projectId) return;
      store.updateNodeData(
        nodeId,
        {
          thumbPath,
          width: captured.width,
          height: captured.height,
          durationSec: captured.durationSec,
        },
        { recordHistory: false, markDirty: true },
      );
    } catch (err) {
      console.warn("Failed to persist video thumbnail:", err);
    }
  });
}

export async function importMediaIntoNewNodes(
  projectId: string,
  filePaths: string[],
  origin: XYPosition,
): Promise<number> {
  const store = useCanvasStore.getState();
  const createdNodes = [];
  const videosToThumb: { nodeId: string; media: ImportedMedia }[] = [];
  let offsetIndex = 0;

  for (const path of filePaths) {
    try {
      const media = await importProjectMedia(projectId, path);
      const node = createMediaNode(media, {
        x: origin.x + offsetIndex * 40,
        y: origin.y + offsetIndex * 32,
      });
      createdNodes.push(node);
      if (media.kind === "video") {
        videosToThumb.push({ nodeId: node.id, media });
      }
      offsetIndex += 1;
    } catch (err) {
      store.showToast(String(err));
    }
  }

  if (createdNodes.length > 0) {
    store.addNodes(createdNodes);
    for (const item of videosToThumb) {
      hydrateVideoThumbnailAsync(projectId, item.nodeId, item.media);
    }
  }

  return createdNodes.length;
}

export async function importMediaIntoExistingNode(
  projectId: string,
  nodeId: string,
  expectedKind: "image" | "video",
  sourcePath: string,
): Promise<void> {
  const store = useCanvasStore.getState();
  try {
    const media = await importProjectMedia(projectId, sourcePath);
    if (media.kind !== expectedKind) {
      store.showToast(
        expectedKind === "image" ? "请选择图片格式的文件" : "请选择视频格式的文件",
      );
      return;
    }
    store.updateNodeData(
      nodeId,
      {
        assetId: media.assetId,
        fileName: media.name,
        filePath: media.filePath,
        thumbPath: media.thumbPath ?? undefined,
        width: media.width ?? undefined,
        height: media.height ?? undefined,
        sizeBytes: media.sizeBytes,
        ...(expectedKind === "video" ? { durationSec: undefined } : {}),
      },
      { recordHistory: true, markDirty: true },
    );
    if (media.kind === "video") {
      hydrateVideoThumbnailAsync(projectId, nodeId, media);
    }
  } catch (err) {
    store.showToast(String(err));
  }
}
