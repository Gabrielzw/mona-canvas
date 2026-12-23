import { useState } from "react";
import type { ModelRule, ProviderSettings } from "@/lib/ai";

export const ratios = ["16:9", "9:16", "4:3", "3:4", "1:1", "2:3", "3:2", "21:9"];

export function ModelRules({
  settings: s,
  edit,
}: {
  settings: ProviderSettings;
  edit: (patch: Partial<ProviderSettings>) => void;
}) {
  const [input, setInput] = useState(s.image);
  const model = input.trim();
  const rule = s.rules[model] ?? {};
  const update = (patch: ModelRule) => edit({ rules: { ...s.rules, [model]: { ...rule, ...patch } } });
  const models = new Set([s.llm, s.image, s.video, ...Object.keys(s.rules), ...s.models, ...s.chatModels]);
  return (
    <details className="rounded-lg border p-3">
      <summary className="cursor-pointer">模型能力与单价 · 按服务商和模型名保存</summary>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <label>
          模型{" "}
          <input
            aria-label="配置模型能力"
            className="node-field"
            list="model-rules"
            value={input}
            onChange={(e) => setInput(e.target.value)}
          />
        </label>
        <datalist id="model-rules">
          {[...models].filter(Boolean).map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
        <label>
          本站计费单位{" "}
          <select
            className="node-field bg-card"
            value={s.currency}
            onChange={(e) => edit({ currency: e.target.value })}
          >
            {["CNY", "USD", "EUR", "积分"].map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
      </div>
      <fieldset disabled={!model} className="mt-3 space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <label>
            每次生成单价{" "}
            <input
              className="node-field w-28 font-mono"
              type="number"
              min="0"
              step="any"
              placeholder="未知"
              value={rule.price ?? ""}
              onChange={(e) => update({ price: e.target.value === "" ? null : e.target.valueAsNumber })}
            />
          </label>
          <label>
            参考图上限{" "}
            <input
              className="node-field w-24 font-mono"
              type="number"
              min="0"
              max="50"
              placeholder="默认"
              value={s.referenceLimits?.[model] ?? ""}
              onChange={(e) =>
                edit({
                  referenceLimits: {
                    ...s.referenceLimits,
                    [model]: e.target.value === "" ? undefined : e.target.valueAsNumber,
                  } as Record<string, number>,
                })
              }
            />
          </label>
          <label>
            <input
              type="checkbox"
              checked={!!rule.noTemperature}
              onChange={(e) => update({ noTemperature: e.target.checked })}
            />{" "}
            隐藏温度
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          画幅
          <button
            className="version-action"
            aria-pressed={rule.ratios == null}
            onClick={() => update({ ratios: null })}
          >
            跟随模型
          </button>
          <button
            className="version-action"
            aria-pressed={rule.ratios?.length === 0}
            onClick={() => update({ ratios: [] })}
          >
            不传
          </button>
          {ratios.map((r) => (
            <button
              key={r}
              className="version-action font-mono"
              aria-pressed={!!rule.ratios?.includes(r)}
              onClick={() =>
                update({
                  ratios: rule.ratios?.includes(r)
                    ? rule.ratios.filter((v) => v !== r)
                    : [...(rule.ratios ?? []), r],
                })
              }
            >
              {r}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          视频时长
          <button
            className="version-action"
            aria-pressed={rule.durations == null}
            onClick={() => update({ durations: null })}
          >
            跟随模型
          </button>
          <button
            className="version-action"
            aria-pressed={rule.durations?.length === 0}
            onClick={() => update({ durations: [] })}
          >
            不传
          </button>
          <select
            className="node-field bg-card"
            aria-label="添加可用时长"
            value=""
            onChange={(e) =>
              update({
                durations: [...new Set([...(rule.durations ?? []), Number(e.target.value)])].sort(
                  (a, b) => a - b,
                ),
              })
            }
          >
            <option value="" disabled>
              添加时长
            </option>
            {Array.from({ length: 60 }, (_, i) => (
              <option key={i} value={i + 1}>
                {i + 1} 秒
              </option>
            ))}
          </select>
          {rule.durations?.map((n) => (
            <button
              className="version-action"
              key={n}
              onClick={() => update({ durations: rule.durations?.filter((d) => d !== n) })}
            >
              {n} 秒 ×
            </button>
          ))}
        </div>
        <p className="text-muted-foreground">
          未手动设置时使用同步的能力和单价。「不传」会隐藏对应参数。图片和文本节点至多使用 1
          张参考图。手动单价按每次请求估算，优先于同步价格。
        </p>
      </fieldset>
    </details>
  );
}
