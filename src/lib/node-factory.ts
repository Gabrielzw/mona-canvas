import type { XYPosition } from "@xyflow/react";
import type { ImportedMedia, MonaNode, MonaNodeType } from "@/types/canvas";

function makeId(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export function createNode(type: MonaNodeType, position: XYPosition): MonaNode {
  const pos = { x: Math.round(position.x), y: Math.round(position.y) };
  switch (type) {
    case "llm":
    case "image":
    case "video":
      return {
        id: makeId(type), type, position: pos, style: { width: 316 },
        data: {
          title: { llm: "文本生成", image: "图片生成", video: "视频生成" }[type],
          model: "", prompt: "", temperature: "0.7", duration: "5", size: type === "video" ? "16:9" : "",
        },
      };
    case "text":
      return {
        id: makeId("txt"),
        type: "text",
        position: pos,
        style: { width: 280 },
        data: { title: "文本 / 提示词", text: "" },
      };
    case "imageInput":
      return {
        id: makeId("img"),
        type: "imageInput",
        position: pos,
        style: { width: 280 },
        data: { title: "图片输入" },
      };
    case "videoInput":
      return {
        id: makeId("vid"),
        type: "videoInput",
        position: pos,
        style: { width: 300 },
        data: { title: "视频输入" },
      };
    case "note":
      return {
        id: makeId("note"),
        type: "note",
        position: pos,
        style: { width: 240 },
        data: { title: "便签", text: "" },
      };
    case "group":
      return {
        id: makeId("grp"),
        type: "group",
        position: pos,
        zIndex: -10,
        style: { width: 520, height: 320 },
        data: { title: "分组" },
      };
  }
}

export function createMediaNode(media: ImportedMedia, position: XYPosition): MonaNode {
  const pos = { x: Math.round(position.x), y: Math.round(position.y) };
  if (media.kind === "image") {
    return {
      id: makeId("img"),
      type: "imageInput",
      position: pos,
      style: { width: 280 },
      data: {
        title: media.name.replace(/\.[^.]+$/, "") || "图片输入",
        assetId: media.assetId,
        fileName: media.name,
        filePath: media.filePath,
        thumbPath: media.thumbPath ?? undefined,
        width: media.width ?? undefined,
        height: media.height ?? undefined,
        sizeBytes: media.sizeBytes,
      },
    };
  }
  return {
    id: makeId("vid"),
    type: "videoInput",
    position: pos,
    style: { width: 300 },
    data: {
      title: media.name.replace(/\.[^.]+$/, "") || "视频输入",
      assetId: media.assetId,
      fileName: media.name,
      filePath: media.filePath,
      thumbPath: media.thumbPath ?? undefined,
      width: media.width ?? undefined,
      height: media.height ?? undefined,
      sizeBytes: media.sizeBytes,
    },
  };
}
