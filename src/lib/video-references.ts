import type { MediaKind, MonaEdge, MonaNode } from "@/types/canvas";
import type { Output } from "./ai";
import { referencePorts } from "./ports";

export const bracketToken = /\[(image|audio|video)([1-9][0-9]*)\]/gi;
export const mediaNames = { image: "图片", audio: "音频", video: "视频" };

export function promptTokens(prompt: string) {
  const tokens = new Map<string, { key: string; kind: MediaKind; index: number; count: number }>();
  for (const [, type, number] of prompt.matchAll(bracketToken)) {
    const kind = type.toLowerCase() as MediaKind;
    const key = kind + number;
    const token = tokens.get(key);
    if (token) token.count++;
    else tokens.set(key, { key, kind, index: Number(number), count: 1 });
  }
  return [...tokens.values()];
}

// Match the provider's per-kind numbering, independent of text, cards and frame ports.
export function videoReferences(incoming: MonaEdge[], nodes: MonaNode[], outputs: ReadonlyMap<string, Output>) {
  const counts = { image: 0, audio: 0, video: 0 };
  const sources = new Map(nodes.map(n => [n.id, n]));
  return incoming.flatMap(edge => {
    const kind = referencePorts.find(port => port.id === edge.targetHandle)?.type;
    if (!kind) return [];
    const index = ++counts[kind];
    const source = sources.get(edge.source);
    if (!source) return [];
    const input = source.type === "imageInput" || source.type === "audioInput" || source.type === "videoInput"
      ? source.data : undefined;
    return [{
      kind, index, edge, name: input?.fileName || source.data.title || mediaNames[kind] + index,
      thumb: input ? input.thumbPath : outputs.get(edge.source)?.thumbPath,
      duration: typeof input?.durationSec === "number" ? input.durationSec : undefined,
      label: "@" + { image: "Image", audio: "Audio", video: "Video" }[kind] + index,
    }];
  });
}

export type VideoReference = ReturnType<typeof videoReferences>[number];

export function matchPrompt(prompt: string, refs: VideoReference[], bindings: Record<string, string> = {}) {
  const byKind: Record<MediaKind, VideoReference[]> = { image: [], audio: [], video: [] };
  for (const ref of refs) byKind[ref.kind].push(ref);
  return promptTokens(prompt).map(token => {
    const source = bindings[token.key];
    const options = byKind[token.kind];
    const bound = options.find(ref => ref.edge.source === source);
    // Never silently reassign a disconnected source to a new occupant of its index.
    const suggested = source ? bound : options.find(ref => ref.index === token.index);
    return { ...token, options, bound, suggested, broken: !!source && !bound };
  });
}

export type PromptMatch = ReturnType<typeof matchPrompt>[number];
