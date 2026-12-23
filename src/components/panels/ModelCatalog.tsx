import { useState } from "react";
import { Check, Search } from "lucide-react";
import type { ModelInfo, ProviderSettings } from "@/lib/ai";
import { modelKinds, modelMatches, modelRate } from "@/lib/model-catalog";

type Row = { id: string; info?: ModelInfo; kind: ModelInfo["kind"]; chat: boolean };

export function ModelCatalog({ site, edit }: {
  site: ProviderSettings;
  edit: (patch: Partial<ProviderSettings>) => void;
}) {
  const [tab, setTab] = useState("all");
  const [query, setQuery] = useState("");
  const rows: Row[] = [];
  for (const chat of [false, true]) {
    if (chat && !site.chatUrl.trim()) continue;
    const catalog = chat ? site.chatCatalog : site.catalog;
    for (const id of chat ? site.chatModels : site.models) {
      const info = catalog?.[id];
      rows.push({ id, info, kind: info?.kind ?? (chat ? "llm" : "unknown"), chat });
    }
  }
  if (!rows.length) return null;
  const tabs = Object.entries({ all: "全部", ...modelKinds }).map(([value, label]) => ({
    value, label, count: value === "all" ? rows.length : rows.filter(r => r.kind === value).length,
  })).filter(t => t.count);
  const active = tabs.some(t => t.value === tab) ? tab : "all";
  const shown = rows.filter(r => (active === "all" || active === r.kind) && modelMatches(r.id, r.info, query));
  const action = ({ kind, id, chat }: Row) => {
    if (kind === "unknown") return <span>可手动指定</span>;
    if (kind === "audio" || kind === "other") return <span>暂无对应节点</span>;
    if ((kind === "llm" && !!site.chatUrl.trim()) !== chat) return <span>未使用此接口</span>;
    const selected = site[kind] === id;
    return <button type="button" disabled={selected} aria-pressed={selected} aria-label={"设为默认" + modelKinds[kind] + "模型 " + id}
      className="version-action shrink-0" onClick={() => edit({ [kind]: id })}>
      {selected ? <><Check size={12} />默认</> : "设为默认"}
    </button>;
  };
  return <section aria-label="已同步模型" className="space-y-2 rounded-2xl border p-3">
    <div className="flex flex-wrap items-center gap-2">
      <strong className="mr-1">模型库</strong>
      {tabs.map(t => <button type="button" className="version-action" key={t.value}
        aria-pressed={active === t.value} onClick={() => setTab(t.value)}>
        {t.label} <span className="font-mono tabular-nums">{t.count}</span>
      </button>)}
      <label className="ml-auto flex items-center gap-2 rounded-lg border bg-background/60 px-2">
        <Search size={13} className="text-muted-foreground" />
        <input type="search" className="h-8 w-44 bg-transparent outline-none" aria-label="搜索已同步模型"
          placeholder="搜索名称、ID 或分辨率" value={query} onChange={e => setQuery(e.target.value)} />
      </label>
    </div>
    <div key={active + query} className="max-h-56 overflow-y-auto">
      {shown.map(row => {
        const { id, kind, info, chat } = row;
        return <div key={String(chat) + id} className="flex items-center gap-3 border-t px-1 py-2 text-muted-foreground">
          <span className="shrink-0">{chat ? "独立文本" : modelKinds[kind]}</span>
          <div className="min-w-0 flex-1">
            <p className="truncate font-medium text-foreground" title={info?.name || id}>{info?.name || id}</p>
            {info?.name && info.name !== id && <p className="truncate font-mono text-[11px]" title={id}>{id}</p>}
          </div>
          <span className="hidden font-mono tabular-nums sm:block">{info?.seconds?.join("–")}{info?.seconds && "s"}</span>
          <span className="font-mono tabular-nums" title={info?.videoMultiplier ? "带参考视频 ×" + info.videoMultiplier : ""}>{modelRate(info)}</span>
          {action(row)}
        </div>;
      })}
      {!shown.length && <p className="py-4 text-center text-muted-foreground">没有匹配的模型</p>}
    </div>
    <p className="text-muted-foreground">同步后可在对应节点直接选用。更改默认模型后请保存配置。{site.jik && "价格为同步时的单价，参考视频可能加价，以实际扣费为准。"}</p>
    {!site.chatUrl.trim() && rows.every(r => r.kind !== "llm" && r.kind !== "unknown") &&
      <p className="text-muted-foreground">主站未返回文本模型。使用文本节点或提示词助手时，请配置独立文本接口。</p>}
  </section>;
}
