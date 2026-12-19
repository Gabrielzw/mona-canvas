import type { XYPosition } from "@xyflow/react";
import type { ImportedMedia, MonaNode, MonaNodeType } from "@/types/canvas";

function makeId(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export const nodeLabels = {
  llm: "文本生成", text: "文本", image: "图片", imageInput: "图片",
  video: "视频", videoInput: "视频", frame: "抽帧", note: "便签", group: "分组",
};

export function aspectRatio(size: string) {
  const [w, h] = size.split(/[:x×]/).map(Number);
  return w > 0 && h > 0 && Number.isFinite(w / h) ? w / h : undefined;
}

export function mediaWidth(ratio: number) {
  return 2 + Math.round(200 * Math.max(1, Math.min(2.33, ratio)));
}

export function numberTitle(node: MonaNode, nodes: MonaNode[]) {
  const label = nodeLabels[node.type!];
  if (node.data.title !== label || node.data.assetId) return node;
  const titles = new Set(nodes.map(n => n.data.title));
  let index = 1;
  while (titles.has(label + index)) index++;
  return { ...node, data: { ...node.data, title: label + index } } as MonaNode;
}

export function createNode(type: MonaNodeType, position: XYPosition): MonaNode {
  const pos = { x: Math.round(position.x), y: Math.round(position.y) };
  switch (type) {
    case "frame":
      return {
        id: makeId("frame"), type, position: pos, style: { width: 280 },
        data: { title: nodeLabels.frame, mode: "last", seconds: "0" },
      };
    case "llm":
    case "image":
    case "video":
      return {
        id: makeId(type), type, position: pos, style: { width: { llm: 300, image: 202, video: 358 }[type] },
        data: {
          title: nodeLabels[type],
          model: "", prompt: "", temperature: "0.7", duration: "5", size: type === "video" ? "16:9" : type === "image" ? "1:1" : "",
        },
      };
    case "text":
      return {
        id: makeId("txt"),
        type: "text",
        position: pos,
        style: { width: 300 },
        data: { title: "文本", text: "" },
      };
    case "imageInput":
      return {
        id: makeId("img"),
        type: "imageInput",
        position: pos,
        style: { width: 202 },
        data: { title: "图片" },
      };
    case "videoInput":
      return {
        id: makeId("vid"),
        type: "videoInput",
        position: pos,
        style: { width: 358 },
        data: { title: "视频" },
      };
    case "note":
      return {
        id: makeId("note"),
        type: "note",
        position: pos,
        style: { width: 240, height: 160 },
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
      style: { width: 202 },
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
    style: { width: 358 },
    data: {
      title: media.name.replace(/\.[^.]+$/, "") || "视频输入",
      durationSec: media.durationSec ?? undefined,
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
