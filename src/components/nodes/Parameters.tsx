import { ChevronDown } from "lucide-react";
import { Popover } from "radix-ui";
import { type ReactNode } from "react";
import { useCanvasStore } from "@/stores/canvas";
import { useDefaultModel, useTasks } from "@/stores/tasks";
import type { AiKind, AiNodeData } from "@/types/canvas";

import { ratios } from "../panels/ModelRules";
import { ModelPicker } from "./ModelPicker";
import { modelConstraints } from "@/lib/model-catalog";
export type Generator = { id: string; type: AiKind; data: AiNodeData };

export function Picker({ title, label, children }: { title: string; label: ReactNode; children: ReactNode }) {
  return (
    <Popover.Root>
      <Popover.Trigger title={title} aria-label={title} className="composer-trigger">
        <span className="truncate">{label}</span>
        <ChevronDown size={13} className="shrink-0 opacity-60" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="top"
          align="start"
          sideOffset={8}
          collisionPadding={12}
          className="node-popover nowheel w-max max-w-[calc(100vw-32px)]"
        >
          {children}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function Parameters({ id, type, data, frames, mode }: Generator & { frames: boolean; mode?: ReactNode }) {
  const state = useCanvasStore.getState;
  useDefaultModel(type);
  const site = useTasks((s) => s.sites.find((v) => v.id === (data.providerId || "primary")));
  const model = data.model.trim() || site?.[type].trim() || "";
  const { rule, ratios: presets, durations, seconds } = modelConstraints(site, type, model);
  const sizes = presets ?? ratios;
  const field = (key: "temperature" | "duration" | "size" | "model") => ({
    value: data[key],
    onFocus: () => state().beginNodeEdit(id),
    onBlur: () => state().commitNodeEdit(id),
    onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
      state().updateNodeData(id, { [key]: e.target.value }),
  });
  const change = (key: "model" | "size", value: string) => {
    if (value !== data[key]) state().updateNodeData(id, { [key]: value }, { recordHistory: true });
  };
  const video = type === "video";
  const dimension = frames ? "跟随首帧" : sizes.length ? data.size || "自动" : "";
  const label =
    type === "llm"
      ? rule?.noTemperature
        ? ""
        : `温度 ${data.temperature}`
      : [dimension, video && durations?.length !== 0 && `${data.duration}S`].filter(Boolean).join(" · ");
  const key = video ? "duration" : "temperature";
  const range = video ? { min: seconds?.[0] ?? 1, max: seconds?.[1] ?? 60, step: 1 } : { min: 0, max: 2, step: 0.1 };
  return (
    <>
      <Picker title="模型" label={`${site?.name ?? "服务商"} · ${model || "选择模型"}`}>
        <ModelPicker id={id} type={type} data={data} />
      </Picker>
      {mode}
      {label && (
        <Picker
          title={video ? "视频参数" : type === "image" ? "图片参数" : "文本参数"}
          label={<span className="font-mono tabular-nums">{label}</span>}
        >
          <div className="w-[354px] max-w-[calc(100vw-64px)] space-y-3 text-xs">
            {video && !!durations?.length && (
              <div className="flex flex-wrap gap-1">
                时长
                {durations.map((d) => (
                  <button
                    key={d}
                    className="version-action"
                    aria-pressed={String(d) === data.duration}
                    onClick={() =>
                      state().updateNodeData(id, { duration: String(d) }, { recordHistory: true })
                    }
                  >
                    {d} 秒
                  </button>
                ))}
              </div>
            )}
            {(type === "llm" || (video && !durations)) && (
              <label className="block">
                {video ? `时长（${range.min}–${range.max} 秒）` : "温度"}
                <span className="mt-2 flex items-center gap-3">
                  <input
                    aria-label={video ? "调节时长" : "调节温度"}
                    type="range"
                    {...range}
                    {...field(key)}
                    className="h-1 flex-1 accent-primary"
                    onPointerUp={(e) => e.currentTarget.blur()}
                  />
                  <input
                    aria-label={video ? "时长（秒）" : "温度"}
                    type="number"
                    {...range}
                    {...field(key)}
                    className="node-field w-20 font-mono"
                  />
                </span>
              </label>
            )}
            {type !== "llm" &&
              sizes.length > 0 &&
              (frames ? (
                <p>画面比例跟随首帧</p>
              ) : (
                <>
                  <div>比例</div>
                  <div className="node-segments flex-wrap">
                    {sizes.map((r) => {
                      const [w, h] = r.split(":").map(Number);
                      return (
                        <button
                          key={r}
                          className="flex h-14 min-w-10 flex-col items-center justify-center gap-1.5 font-mono"
                          aria-pressed={r === data.size}
                          onClick={() => change("size", r)}
                        >
                          <span
                            className="rounded-[2px] border border-current"
                            style={{ width: (16 * w) / Math.max(w, h), height: (16 * h) / Math.max(w, h) }}
                          />
                          {r}
                        </button>
                      );
                    })}
                  </div>
                  {!rule?.ratios && (!video || !presets) && (
                    <input
                      aria-label="比例或尺寸"
                      {...field("size")}
                      placeholder={video ? "自定义比例，留空自动" : "自定义比例或像素尺寸，如 1024x1024"}
                      className="node-field w-full font-mono"
                    />
                  )}
                </>
              ))}
          </div>
        </Picker>
      )}
    </>
  );
}
