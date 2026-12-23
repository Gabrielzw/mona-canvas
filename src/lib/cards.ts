import type { AiKind, MonaEdge, MonaNode } from "@/types/canvas";
import type { ReferenceCard } from "./library";
import type { ProviderSettings } from "./ai";
import { isFrame } from "./ports";
import { modelInfo, referenceLimit } from "./model-catalog";

export const views = (kind: ReferenceCard["kind"]) =>
  kind === "角色" ? ["正面照", "侧面照", "全身照"] : ["主参考", "细节", "全景"];

export function cardReferences(
  node: Extract<MonaNode, { type?: AiKind }>,
  nodes: MonaNode[],
  edges: MonaEdge[],
  cards: ReferenceCard[],
  settings?: ProviderSettings,
) {
  const visited = new Set<string>();
  const names = new Set<string>();
  function scan(id: string, text: string) {
    if (visited.has(id)) return;
    visited.add(id);
    for (const match of text.matchAll(/@([\p{L}\p{N}_-]+)/gu)) names.add(match[1]);
    for (const e of edges) {
      if (e.target !== id || (e.targetHandle && e.targetHandle !== "in")) continue;
      const parent = nodes.find((n) => n.id === e.source);
      if (parent?.type === "text") scan(parent.id, parent.data.text);
    }
  }
  scan(node.id, node.data.prompt);
  const incoming = edges.filter(e => e.target === node.id);
  const pictures = incoming.filter(e => isFrame(e.targetHandle) || e.targetHandle === "reference");
  const frames = pictures.some((e) => isFrame(e.targetHandle));
  const refs = cards
    .filter((c) => names.has(c.name))
    .map((card) => {
      const use = node.data.cardUses?.[card.id];
      const index = use?.image ?? (frames ? -1 : card.images.findIndex(Boolean));
      return { card, index, image: card.images[index], outfit: use?.outfit ?? card.outfit };
    });
  const model = node.data.model.trim() || settings?.[node.type!]?.trim() || "";
  const limit = referenceLimit(settings, node.type!, model);
  const extra = new Set(refs.flatMap((r) => (r.image ? [r.image] : []))).size;
  const count = pictures.length + extra;
  const info = node.type === "video" && modelInfo(settings, "video", model);
  const videos = incoming.filter(e => e.targetHandle === "referenceVideo").length;
  const audios = incoming.filter(e => e.targetHandle === "referenceAudio").length;
  const warning = info && info.framesOnly && (!frames && count || videos || audios)
    ? "此模型仅支持文生视频和首尾帧，请改用首帧端口或切换模型。"
    : info && info.multiOnly && frames ? "此模型不支持首尾帧，请改用多参考。"
    : info && info.videos != null && videos > info.videos ? `此模型最多支持 ${info.videos} 个参考视频。`
    : info && info.audios != null && audios > info.audios ? `此模型最多支持 ${info.audios} 个参考音频。`
    : info && info.total != null && count + videos + audios > info.total ? `此模型合计最多支持 ${info.total} 个参考素材。`
    : refs.some((r) => r.index !== -1 && !r.image)
    ? "卡片图片已变更，请重新选择"
    : frames && extra
      ? "首尾帧模式请将卡片设为仅文字"
      : count > limit
        ? `${model || "该模型"} ${limit ? `最多支持 ${limit} 张参考图` : "不支持参考图"}，当前 ${count} 张。请减少连线或选择仅文字。`
        : "";
  return { refs, warning };
}
