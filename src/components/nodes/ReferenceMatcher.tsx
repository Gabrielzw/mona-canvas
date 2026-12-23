import { Check, ChevronDown, Image, Music2, ScanLine, Video, X } from "lucide-react";
import { Popover, Select } from "radix-ui";
import { useState } from "react";
import { Thumbnail } from "@/components/common/Thumbnail";
import { mediaNames, type PromptMatch, type VideoReference } from "@/lib/video-references";
import { useCanvasStore } from "@/stores/canvas";

export function ReferenceThumb({ item }: { item: VideoReference }) {
  const Icon = { image: Image, video: Video, audio: Music2 }[item.kind];
  return item.thumb ? <Thumbnail path={item.thumb} alt="" className="size-full object-cover" />
    : <Icon size={17} className="text-muted-foreground" />;
}

function Choice({ item }: { item: VideoReference }) {
  return <>
    <span className="grid size-7 shrink-0 place-items-center overflow-hidden rounded-lg bg-accent">
      <ReferenceThumb item={item} />
    </span>
    <span className="min-w-0 flex-1 truncate text-left" title={item.name}>{item.name}</span>
    <span className="shrink-0 font-mono text-[10px] text-muted-foreground">{item.label}</span>
  </>;
}

function MatchRow({ match, value, change }: { match: PromptMatch; value: string; change: (value: string) => void }) {
  const selected = match.options.find(r => r.edge.source === value);
  return <div className="flex items-center gap-2 py-1">
    <span className="w-28 shrink-0 truncate font-mono tabular-nums" title={"[" + match.key + "]"}>
      [{match.key}]{match.count > 1 && <span className="ml-1 text-[10px] text-muted-foreground">×{match.count}</span>}
    </span>
    <Select.Root value={value} onValueChange={change}>
      <Select.Trigger aria-label={"匹配 [" + match.key + "]"}
        className="flex h-10 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg border px-2 hover:bg-accent">
        {selected ? <Choice item={selected} /> : <span className="flex-1 truncate text-left text-muted-foreground">
          {value === "plain" ? "保留原文" : match.broken ? "连线已断开" :
            match.options.length ? "选择" + mediaNames[match.kind] : "未连接" + mediaNames[match.kind]}
        </span>}
        <ChevronDown size={13} className="shrink-0 text-muted-foreground" />
      </Select.Trigger>
      <Select.Portal>
        <Select.Content position="popper" sideOffset={4} collisionPadding={12} data-canvas-dialog
          className="z-[60] max-h-[min(42vh,var(--radix-select-content-available-height))] w-[var(--radix-select-trigger-width)] overflow-hidden rounded-2xl border bg-popover p-1 text-xs text-popover-foreground shadow-lg">
          <Select.Viewport>
            {match.options.map(item => <Select.Item key={item.edge.id} value={item.edge.source} textValue={item.name}
              className="flex h-10 cursor-pointer items-center gap-2 rounded-lg px-2 outline-none data-highlighted:bg-accent">
              <Choice item={item} />
              <Select.ItemIndicator><Check size={12} /></Select.ItemIndicator>
            </Select.Item>)}
            <Select.Item value="plain" className="flex h-9 cursor-pointer items-center gap-2 rounded-lg px-2 outline-none data-highlighted:bg-accent">
              <Select.ItemText>保留原文</Select.ItemText>
              <Select.ItemIndicator><Check size={12} /></Select.ItemIndicator>
            </Select.Item>
          </Select.Viewport>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
  </div>;
}

export function ReferenceMatcher({ id, matches }: { id: string; matches: PromptMatch[] }) {
  const [draft, setDraft] = useState<Record<string, string>>();
  const bindings: Record<string, string> = {};
  for (const match of matches) {
    const item = match.options.find(r => r.edge.source === draft?.[match.key]);
    if (item) bindings[match.key] = item.edge.source;
  }
  const count = Object.keys(bindings).length;
  const changed = matches.some(m => m.broken || m.bound?.edge.source !== bindings[m.key]);
  const unresolved = matches.some(m => m.broken && !bindings[m.key] && draft?.[m.key] !== "plain");
  function apply() {
    if (changed) useCanvasStore.getState().updateNodeData(id, { promptBindings: bindings }, { recordHistory: true });
    setDraft(undefined);
  }
  return <Popover.Root open={!!draft} onOpenChange={open => setDraft(open
    ? Object.fromEntries(matches.map(m => [m.key, m.suggested?.edge.source ?? ""])) : undefined)}>
    <Popover.Trigger className="composer-trigger ml-auto" title="自动匹配参考素材">
      <ScanLine size={15} />自动匹配
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content side="top" align="end" sideOffset={10} collisionPadding={12} data-canvas-dialog
        className="node-popover nowheel w-[min(430px,calc(100vw-24px))] text-xs"
        onKeyDown={e => e.stopPropagation()}>
        <div className="flex items-center gap-2">
          <h3 className="font-display text-sm font-semibold">匹配参考素材</h3>
          <Popover.Close className="version-action ml-auto" aria-label="关闭匹配"><X size={14} /></Popover.Close>
        </div>
        {!matches.length ? <div className="space-y-2 py-3 text-muted-foreground">
          <p>请先在提示词中输入素材标记，例如</p>
          <p className="rounded-lg bg-accent p-3 text-foreground">让 [image1] 中的人物模仿 [video1] 的动作，跟随 [audio1] 的节奏。</p>
          <p>连接参考素材后，同一标记只需匹配一次。</p>
        </div> : <>
          <p className="mt-1 text-muted-foreground">按同类素材的连线顺序预选，重复标记共用一个素材。</p>
          <div className="my-2 max-h-[36vh] overflow-y-auto">
            {matches.map(match => <MatchRow key={match.key} match={match} value={draft?.[match.key] ?? ""}
              change={value => setDraft(prev => ({ ...prev, [match.key]: value }))} />)}
          </div>
          <div className="flex items-center gap-2 border-t pt-2">
            <span className="mr-auto text-muted-foreground">
              {unresolved ? "断线标记请重选素材或保留原文" : count + " / " + matches.length + " 已匹配" +
                (count < matches.length ? "，其余保留原文" : "")}
            </span>
            <Popover.Close className="version-action">取消</Popover.Close>
            <button className="node-primary" disabled={unresolved || !changed} onClick={apply}>确认匹配</button>
          </div>
        </>}
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}
