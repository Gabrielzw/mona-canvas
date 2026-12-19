import { useState } from "react";
import { Popover } from "radix-ui";
import { Star } from "lucide-react";
import { ai, type ProviderSettings } from "@/lib/ai";
import { flushCanvasWithImports } from "@/lib/import-media";
import { useTasks, updateSites } from "@/stores/tasks";
import { useCanvasStore } from "@/stores/canvas";
import type { Generator } from "./Parameters";

export function ModelPicker({ type, id, data }: Generator) {
  const sites = useTasks((s) => s.sites);
  const tasks = useTasks((s) => s.tasks);
  const state = useCanvasStore.getState;
  const [provider, setProvider] = useState(data.providerId || "primary");
  const site = sites.find((s) => s.id === provider);
  const [input, setInput] = useState(data.model);
  const [choices, setChoices] = useState<[string, string][]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!site)
    return (
      <select
        aria-label="服务商"
        value=""
        className="node-field bg-card"
        onChange={(e) => setProvider(e.target.value)}
      >
        <option disabled value="">
          请选择服务商
        </option>
        {sites.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </select>
    );
  const recent = [
    ...new Set(
      tasks.filter((t) => t.kind === type && (t.providerId || "primary") === provider).map((t) => t.model),
    ),
  ].slice(0, 5);
  const available = type === "llm" && site.chatUrl ? site.chatModels : site.models;
  const models = [
    ...new Set([...site.favorites, ...recent, site[type], ...Object.keys(site.rules), ...available]),
  ].filter(Boolean);
  const model = input.trim() || site[type].trim();
  const rule = site.rules[model];
  const limit = type === "video" ? 32 : 1;
  function choose(s: ProviderSettings, value: string) {
    const m = value || s[type].trim();
    const rule = s.rules[m];
    const patch = {
      providerId: s.id,
      model: value,
      size: data.size,
      duration: data.duration,
      count: data.count,
    };
    if (rule?.ratios?.length && !rule.ratios.includes(data.size)) patch.size = rule.ratios[0];
    if (rule?.durations?.length && !rule.durations.includes(Number(data.duration)))
      patch.duration = String(rule.durations[0]);
    if (type === "image") patch.count = Math.min(data.count ?? 1, s.imageLimits[m] ?? 8);
    state().updateNodeData(id, patch, { recordHistory: true });
  }
  async function favorite(s: ProviderSettings, name: string) {
    setBusy(true);
    setError("");
    try {
      const favorites = s.favorites.includes(name)
        ? s.favorites.filter((m) => m !== name)
        : [...s.favorites, name];
      const info = await ai.save({ ...s, favorites }, null, null);
      updateSites(sites.map((v) => (v.id === s.id ? info.settings : v)));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  async function compare() {
    setBusy(true);
    setError("");
    try {
      const project = state().projectId;
      if (!project || !(await flushCanvasWithImports()) || state().projectId !== project)
        throw Error("请先保存画布");
      const n = await ai.compare(project, id, choices);
      setChoices([]);
      state().showToast(`已提交 ${n} 个模型，结果保存在节点历史中`);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const star = (m: string) => (
    <button
      className="version-action"
      aria-label={`收藏模型 ${m}`}
      aria-pressed={site.favorites.includes(m)}
      onClick={() => void favorite(site, m)}
    >
      <Star size={14} fill={site.favorites.includes(m) ? "currentColor" : "none"} />
    </button>
  );
  const add = (m: string) => (
    <button
      className="version-action"
      disabled={!m || choices.length >= 8 || choices.some(([s, v]) => s === provider && v === m)}
      onClick={() => setChoices([...choices, [provider, m]])}
    >
      ＋ 对比
    </button>
  );
  return (
    <fieldset disabled={busy} className="w-80 space-y-2 text-xs">
      <label className="flex items-center gap-2">
        服务商
        <select
          aria-label="服务商"
          className="node-field min-w-0 flex-1 bg-card"
          value={provider}
          onChange={(e) => {
            setProvider(e.target.value);
            setInput("");
            setError("");
          }}
        >
          {sites.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </label>
      <div className="flex items-center gap-1">
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          aria-label="模型名"
          placeholder={`默认 · ${site[type] || "输入模型名"}`}
          className="node-field min-w-0 flex-1"
        />
        {model && star(model)}
        {add(model)}
        <Popover.Close className="node-primary" disabled={!model} onClick={() => choose(site, input.trim())}>
          选用
        </Popover.Close>
      </div>
      <p className="break-all leading-5 text-muted-foreground">
        {model} · 参考图 ≤ {Math.min(site.referenceLimits?.[model] ?? limit, limit)} 张
        {type !== "llm" && ` · 画幅 ${rule?.ratios == null ? "自定义" : rule.ratios.join(" / ") || "自动"}`}
        {type === "video" &&
          ` · 时长 ${rule?.durations == null ? "1–60 秒" : rule.durations.length ? rule.durations.join(" / ") + " 秒" : "自动"}`}
      </p>
      <div className="max-h-36 overflow-auto border-y py-1">
        <Popover.Close className="node-choice" onClick={() => choose(site, "")}>
          跟随默认 · {site[type] || "未设置"}
        </Popover.Close>
        {models.map((m) => (
          <div className="flex items-center gap-1" key={m}>
            {star(m)}
            <Popover.Close
              className="min-w-0 flex-1 truncate rounded-lg px-1 py-2 text-left hover:bg-accent"
              title={m}
              onClick={() => choose(site, m)}
            >
              {recent.includes(m) && <span className="mr-1 text-muted-foreground">最近</span>}
              {m}
            </Popover.Close>
            {add(m)}
          </div>
        ))}
      </div>
      {choices.length > 0 && (
        <div className="space-y-1">
          <strong>同一提示词 · {choices.length} 次请求</strong>
          {choices.map(([s, m], i) => (
            <div key={i} className="flex items-center justify-between gap-1">
              <span className="break-all">
                {sites.find((v) => v.id === s)?.name} / {m}
              </span>
              <button
                className="version-action"
                onClick={() => setChoices(choices.filter((_, j) => i !== j))}
              >
                移除
              </button>
            </div>
          ))}
          <p className="text-muted-foreground">每个模型生成一份，分别计费。保留相同输入，不运行下游。</p>
          <button disabled={choices.length < 2} className="node-primary" onClick={() => void compare()}>
            确认对比 · {choices.length} 次请求
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="text-warning">
          {error}
        </p>
      )}
    </fieldset>
  );
}
