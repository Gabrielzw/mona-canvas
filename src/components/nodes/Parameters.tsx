import { Check, ChevronDown } from "lucide-react";
import { Popover } from "radix-ui";
import { type ReactNode } from "react";
import { useCanvasStore } from "@/stores/canvas";
import { useDefaultModel, useTasks } from "@/stores/tasks";
import type { AiKind, AiNodeData } from "@/types/canvas";

export type Generator = { id: string; type: AiKind; data: AiNodeData };
const ratios = ["16:9", "9:16", "4:3", "3:4", "1:1", "2:3", "3:2", "21:9"];

export function Picker({ title, label, children }: { title: string; label: ReactNode; children: ReactNode }) {
  return <Popover.Root>
    <Popover.Trigger title={title} aria-label={title} className="composer-trigger">
      <span className="truncate">{label}</span><ChevronDown size={13} className="shrink-0 opacity-60" />
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content side="top" align="start" sideOffset={8} collisionPadding={12} className="node-popover nowheel w-max max-w-[calc(100vw-32px)]">
        {children}
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}

export function Parameters({ id, type, data, frames }: Generator & { frames: boolean }) {
  const state = useCanvasStore.getState;
  const defaults = useDefaultModel(type);
  const models = useTasks(s => type === "llm" && s.defaults?.chatUrl ? s.chatModels : s.models);
  const field = (key: "temperature" | "duration" | "size" | "model") => ({
    value: data[key], onFocus: () => state().beginNodeEdit(id), onBlur: () => state().commitNodeEdit(id),
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => state().updateNodeData(id, { [key]: e.target.value }),
  });
  const change = (key: "model" | "size", value: string) => {
    if (value !== data[key]) state().updateNodeData(id, { [key]: value }, { recordHistory: true });
  };
  const video = type === "video";
  const dimension = frames ? "跟随首帧" : data.size || "自动";
  const key = video ? "duration" : "temperature";
  const range = video ? { min: 1, max: 60, step: 1 } : { min: 0, max: 2, step: 0.1 };
  return <>
    <Picker title="模型" label={data.model || defaults || "选择模型"}>
      <div className="flex w-64 flex-col gap-1">
        <input {...field("model")} aria-label="模型名" placeholder="输入模型名" className="node-field mb-1" />
        {["", ...models].map(model => <Popover.Close key={model} className="node-choice" onClick={() => change("model", model)}>
          <span className="flex-1 truncate text-left">{model || `默认 · ${defaults || "未设置"}`}</span>
          {model === data.model && <Check size={14} />}
        </Popover.Close>)}
      </div>
    </Picker>
    <Picker title={video ? "视频参数" : type === "image" ? "图片参数" : "文本参数"}
      label={<span className="font-mono tabular-nums">{type === "llm" ? `温度 ${data.temperature}` : `${dimension}${video ? ` · ${data.duration}S` : ""}`}</span>}>
      <div className="w-[354px] max-w-[calc(100vw-64px)] space-y-3 text-xs">
        {type !== "image" && <label className="block">
          {video ? "时长（秒）" : "温度"}
          <span className="mt-2 flex items-center gap-3">
            <input aria-label={video ? "调节时长" : "调节温度"} type="range" {...range} {...field(key)} className="h-1 flex-1 accent-primary"
              onPointerUp={e => e.currentTarget.blur()} />
            <input aria-label={video ? "时长（秒）" : "温度"} type="number" {...range} {...field(key)} className="node-field w-20 font-mono" />
          </span>
        </label>}
        {type !== "llm" && (frames ? <p>画面比例跟随首帧</p> : <>
          <div>比例</div>
          <div className="node-segments">
            {ratios.map(r => {
              const [w,h] = r.split(":").map(Number);
              return <button key={r} className="flex h-14 flex-col items-center justify-center gap-1.5 font-mono" aria-pressed={r === data.size} onClick={() => change("size",r)}>
                <span className="rounded-[2px] border border-current" style={{ width: 16*w/Math.max(w,h), height: 16*h/Math.max(w,h) }} />{r}
              </button>;
            })}
          </div>
          <input aria-label="比例或尺寸" {...field("size")} placeholder={video ? "自定义比例，留空自动" : "自定义比例或像素尺寸，如 1024x1024"} className="node-field w-full font-mono" />
        </>)}
      </div>
    </Picker>
  </>;
}
