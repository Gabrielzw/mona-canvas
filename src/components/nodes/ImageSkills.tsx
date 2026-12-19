import { Clapperboard, Frame, Layers, Palette, Search, Shirt, Sparkles } from "lucide-react";
import { Popover } from "radix-ui";
import { useState } from "react";
import { useCanvasStore } from "@/stores/canvas";

const skills = [
  { title: "角色服装设定", icon: Shirt, prompt: "保留人物的面部特征和体态，设计一套与故事背景相符的服装。并排展示正面、侧面和背面全身造型，补充面料、配饰和色板细节。" },
  { title: "暗黑童话插画", icon: Palette, prompt: "将场景绘制成暗黑童话插画。用深色树影框住主体，以冷月光勾勒轮廓，暖色微光指向画面焦点，保留手绘纸张纹理。" },
  { title: "角色融入场景", icon: Layers, prompt: "将参考角色自然放入指定场景，保持人物身份与服饰特征。匹配镜头视角、环境光、景深、接触阴影和反射，让人物与环境形成自然互动。" },
  { title: "电影分镜", icon: Clapperboard, prompt: "将以下情节画成四格电影分镜，依次为环境全景、人物中景、动作特写和反应镜头。保持角色、轴线和光线连续，不添加对白或字幕。" },
  { title: "海报构图", icon: Frame, prompt: "设计一张电影海报，以单一视觉主体和明确的光影对比传达情绪，在上方留出片名空间，控制背景细节，不生成文字或水印。" },
];

export function ImageSkills({ id }: { id: string }) {
  const [query, setQuery] = useState("");
  const matches = skills.filter(s => (s.title + s.prompt).includes(query.trim()));
  return <Popover.Root onOpenChange={() => setQuery("")}>
    <Popover.Trigger id={`skills-${id}`} title="添加技能 (/)" className="composer-trigger"><Sparkles size={15} />技能</Popover.Trigger>
    <Popover.Portal>
      <Popover.Content side="top" align="start" sideOffset={10} collisionPadding={14}
        onCloseAutoFocus={e => { e.preventDefault(); document.getElementById(`prompt-${id}`)?.focus(); }}
        className="node-popover w-[472px] max-w-[calc(100vw-32px)]">
        <div className="mb-3 flex items-center gap-3">
          <strong>技能列表</strong>
          <label className="flex flex-1 items-center gap-2 rounded-full bg-accent px-3 py-1.5">
            <Search size={14} className="text-muted-foreground" />
            <input value={query} onChange={e => setQuery(e.target.value)} placeholder="搜索技能" className="flex-1 bg-transparent outline-none" />
          </label>
        </div>
        {matches.map(({ title, prompt, icon: Icon }) => (
          <Popover.Close key={title} title={prompt} className="flex w-full cursor-pointer items-center gap-3 rounded-lg p-2 text-left hover:bg-accent"
            onClick={() => {
              const state = useCanvasStore.getState();
              const existing = state.nodes.find(n => n.id === id)?.data.prompt;
              state.updateNodeData(id, { prompt: existing ? `${existing}\n${prompt}` : prompt }, { recordHistory: true });
            }}>
            <span className="grid size-11 shrink-0 place-items-center rounded-lg bg-accent"><Icon size={20} /></span>
            <span className="min-w-0"><strong>{title}</strong><span className="mt-1 block truncate text-xs text-muted-foreground">{prompt}</span></span>
          </Popover.Close>
        ))}
        {!matches.length && <div className="p-4 text-center text-muted-foreground">没有匹配的技能</div>}
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}
