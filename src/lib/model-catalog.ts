import type { ModelInfo, ModelProbe, ProviderSettings } from "./ai";
import type { AiKind } from "@/types/canvas";

export const modelKinds = { image: "图片", video: "视频", llm: "文本", audio: "音频", other: "其他", unknown: "未分类" };
const jikDefaults: Partial<Record<AiKind, string>> = { image: "image-2.5-1K", video: "seedance-2.5-flash-480" };

export function modelInfo(site: ProviderSettings | undefined, kind: AiKind, id: string) {
  const catalog = kind === "llm" && site?.chatUrl.trim() ? site.chatCatalog : site?.catalog;
  return catalog && Object.hasOwn(catalog, id) ? catalog[id] : undefined;
}

export function acceptsModel(site: ProviderSettings, kind: AiKind, id: string) {
  const info = modelInfo(site, kind, id);
  return !info || info.kind === kind || info.kind === "unknown";
}

export function availableModels(site: ProviderSettings, kind: AiKind, recent: string[] = []) {
  const chat = kind === "llm" && !!site.chatUrl.trim();
  const source = chat ? site.chatModels : site.models;
  const other = new Set(chat ? site.models : site.chatModels);
  const ids = new Set(source);
  return [...new Set([...site.favorites, ...recent, site[kind], ...Object.keys(site.rules), ...source])]
    .filter(id => id && acceptsModel(site, kind, id) &&
      (ids.has(id) || id === site[kind] || !other.has(id)));
}

export function syncModels(site: ProviderSettings, probe: ModelProbe, chat: boolean): ProviderSettings {
  const models = [...new Set(probe.models)];
  if (!models.length) throw Error("未发现可用模型，已保留原配置");
  const next = chat ? { ...site, chatModels: models, chatCatalog: probe.catalog }
    : { ...site, models, catalog: probe.catalog };
  const kinds: AiKind[] = chat ? ["llm"] : site.chatUrl.trim() ? ["image", "video", "audio"] : ["image", "video", "audio", "llm"];
  for (const kind of kinds) {
    // Preserve custom defaults even if the server doesn't advertise them.
    const current = site[kind]?.trim() ?? "";
    if (!current || !acceptsModel(next, kind, current)) {
      const preferred = site.jik && !chat ? jikDefaults[kind] : undefined;
      next[kind] = preferred && models.includes(preferred) && probe.catalog[preferred]?.kind === kind
        ? preferred : models.find(id => probe.catalog[id]?.kind === kind) ?? "";
    }
  }
  return next;
}

export function modelMatches(id: string, info: ModelInfo | undefined, query: string) {
  const text = (id + " " + (info?.name ?? "")).toLowerCase();
  return query.trim().toLowerCase().split(/\s+/).every(term => text.includes(term));
}

export function modelRate(info?: ModelInfo) {
  return info?.rate == null ? "" : "¥" + info.rate + (info.perSecond ? "/秒" : "/次");
}

export function referenceCap(site: ProviderSettings | undefined, kind: AiKind, id: string) {
  const cap = modelInfo(site, kind, id)?.images;
  return kind === "video" ? Math.min(50, cap ?? 32) : Math.min(1, cap ?? 1);
}

export function referenceLimit(site: ProviderSettings | undefined, kind: AiKind, id: string) {
  const max = referenceCap(site, kind, id);
  return Math.min(max, site?.referenceLimits?.[id] ?? max);
}

export function modelConstraints(site: ProviderSettings | undefined, kind: AiKind, id: string) {
  const info = modelInfo(site, kind, id);
  const rule = site?.rules[id];
  return {
    info, rule,
    ratios: rule?.ratios ?? (info?.ratios.length ? info.ratios : undefined),
    durations: rule?.durations,
    seconds: rule?.durations == null ? info?.seconds : undefined,
  };
}
