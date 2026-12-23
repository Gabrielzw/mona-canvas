import { useConnection, useReactFlow, useViewport } from "@xyflow/react";
import { ArrowUp, Maximize2, Minimize2, Minus, Plus, RotateCcw, Square, Workflow } from "lucide-react";
import { Popover } from "radix-ui";
import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useShallow } from "zustand/react/shallow";
import { useVideoInputs } from "@/hooks/useVideoInputs";
import { bounds } from "@/lib/canvas-geometry";
import { isFrame, isReference, NODE_PORTS, videoModes, type VideoMode } from "@/lib/ports";
import { useCanvasStore } from "@/stores/canvas";
import { usePreferences,useViewer } from "@/stores/preview";
import { chooseOutput, runNode, taskAction, useTasks, useHistory, useNodeTasks, loadHistory } from "@/stores/tasks";
import type { AiKind, MonaNode } from "@/types/canvas";
import { Parameters, Picker, type Generator } from "./Parameters";
import { References, VideoReferences } from "./References";
import { ReferenceMatcher } from "./ReferenceMatcher";
import { VideoPrompt } from "./VideoPrompt";
import { matchPrompt, videoReferences } from "@/lib/video-references";
import { ImageSkills } from "./ImageSkills";
import { PromptAssistant } from "./PromptAssistant";
import { VersionStrip } from "./VersionStrip";
import { OpenSettings, TaskFeedback } from "./TaskFeedback";
import { currentBatch } from "@/lib/ai";
import { cardReferences } from "@/lib/cards";
import { modelInfo, referenceLimit as imageReferenceLimit } from "@/lib/model-catalog";
import { CardMentions } from "./CardMentions";

// Keep controls at screen scale, even when the canvas is zoomed out.
export function NodeComposer({ deferredNode }: { deferredNode?: string }) {
  const selected = useCanvasStore(useShallow(s => s.nodes.filter(n => n.selected)));
  const node = selected[0];
  if (selected.length !== 1 || !node || node.id === deferredNode || (node.type !== "image" && node.type !== "video" && node.type !== "audio" && node.type !== "llm")) return null;
  return <Composer key={node.id} node={node} />;
}

function Composer({ node }: { node: Extract<MonaNode, { type?: AiKind }> }) {
  const { id, data } = node;
  const type = node.type!;
  const generator: Generator = { id, type, data };
  const state = useCanvasStore.getState;
  const { incoming, inputs, preview, mode, savedMode } = useVideoInputs(id, type === "video");
  const history = useHistory(id);
  const locked = useTasks(s=>s.activeOutputByNodeId.get(id)?.params.locked);
  const tasks = useNodeTasks(id);
  const latest = tasks[0];
  const batch = latest ? currentBatch(tasks,latest) : [];
  const running = batch.filter(t => !t.finishedAt);
  const failures = batch.filter(t => t.error);
  const defaults = useTasks(s => s.sites.find(v=>v.id===(data.providerId||"primary")));
  const setup = useTasks(s => s.setupNodeId === id);
  const count = type === "image" ? data.count ?? 1 : 1;
  const model = data.model.trim() || defaults?.[type].trim() || "";
  const referenceLimit = imageReferenceLimit(defaults, type, model);
  const info = modelInfo(defaults, type, model);
  const limitCount = defaults?.imageLimits[model] ?? 8;
  const [font, setFont] = useState(100);
  const [full, setFull] = useState(false);
  const [manual, setManual] = useState<VideoMode>("文生视频");
  const connected = savedMode !== "文生视频";
  useLayoutEffect(() => { setManual("文生视频"); }, [connected, incoming.length]);
  const supportsMode = (m: VideoMode) => m === "首尾帧" ? !!referenceLimit && !info?.multiOnly
    : m !== "多参考" || !info?.framesOnly;
  const current = preview || connected ? mode : supportsMode(manual) ? manual : "文生视频";
  const frames = type === "video" && current === "首尾帧";
  const multi = type === "video" && current === "多参考";
  const slots = NODE_PORTS[type].filter(p => {
    if(p.type==="image" && (!referenceLimit || (p.id==="last" && referenceLimit<2)))return false;
    if (!frames && (info?.framesOnly || (p.type === "audio" && info?.audios === 0) || (p.type === "video" && info?.videos === 0))) return false;
    return frames ? isFrame(p.id) : isReference(p.id);
  });
  const video = type === "video";
  const audio = type === "audio";
  const sourceIds = useMemo(() => new Set(incoming.map(e => e.source)), [incoming]);
  const sources = useCanvasStore(useShallow(s => video ? s.nodes.filter(n => sourceIds.has(n.id)) : []));
  const outputs = useTasks(s => s.activeOutputByNodeId);
  const refs = useMemo(() => videoReferences(incoming, sources, outputs), [incoming, sources, outputs]);
  const matches = useMemo(() => video ? matchPrompt(data.prompt, refs, data.promptBindings) : [],
    [video, data.prompt, data.promptBindings, refs]);
  const broken = matches.find(m => m.broken);
  const nodes = useCanvasStore(s => s.nodes);
  const strip = video && !frames && (slots.length > 0 || refs.length > 0) && <VideoReferences id={id} slots={slots}
    refs={preview ? videoReferences(inputs, nodes, outputs) : refs} />;
  const cards = useTasks(s => s.cards);
  const mentions = cardReferences(node, nodes, useCanvasStore(s => s.edges), cards, defaults);
  const missing = mentions.warning || (broken ? `[${broken.key}] 连线已断开，请重新匹配`
    : count > limitCount ? `当前模型每批最多 ${limitCount} 张，请调整数量`
    : !data.prompt.trim() && !incoming.some(e => !e.targetHandle || e.targetHandle === "in") ? "请先填写提示词或连接文本"
    : frames && !incoming.some(e => e.targetHandle === "first") ? "请添加首帧"
    : multi && !connected && !mentions.refs.some(r => r.image) ? "请添加参考图片、音频或视频" : "");
  const panel = useRef<HTMLDivElement>(null);
  const [area, setArea] = useState({ w: 0, h: 0, height: 0 });
  const { x, y, zoom } = useViewport();
  const connecting = useConnection(c => c.inProgress);
  useLayoutEffect(() => {
    const el = panel.current!;
    const parent = el.parentElement!;
    const resize = () => setArea({ w: parent.clientWidth, h: parent.clientHeight, height: el.offsetHeight });
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(parent);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented || document.querySelector("[data-canvas-dialog]")) return;
      if (event.target instanceof Element && event.target.closest(".node-popover")) return;
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      if (full) setFull(false);
      else state().clearSelection();
      event.stopPropagation();
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [full, state]);
  const box = bounds(node);
  const { getViewport, setViewport } = useReactFlow();
  const center = x + (box.x + box.width/2) * zoom;
  const available = area.h - box.height * zoom - 170;
  const side = !full && available < (video ? 260 : area.height);
  // Use the compact height immediately on exit from fullscreen, before ResizeObserver fires.
  const height = video ? (side ? 332 : Math.min(332, available)) : area.height;
  const onLeft = center > area.w / 2;
  const width = side ? Math.min(area.w - 24, 558, Math.max(400,area.w - box.width*zoom - 110))
    : Math.min(type === "video" ? 714 : 700, area.w - 24);
  // Reveal the node and editor on selection/size changes, never fight manual pan.
  useLayoutEffect(() => {
    if (!area.w || !node.measured?.height || full || node.dragging || connecting || useViewer.getState().item) return;
    const vp = getViewport();
    const left = vp.x + box.x * vp.zoom;
    const top = vp.y + box.y * vp.zoom;
    const right = left + box.width * vp.zoom;
    const bottom = top + box.height * vp.zoom;
    const gap = side ? width + 56 : 42;
    const dx = Math.max((onLeft ? gap : 42) - left, Math.min(0, area.w - right - (onLeft ? 42 : gap)));
    const dy = Math.max(76 - top, Math.min(0, area.h - (side ? 0 : height) - bottom - 90));
    if (dx || dy) void setViewport({ ...vp, x: vp.x + dx, y: vp.y + dy });
  }, [area.w, area.h, height, box.width, box.height, full, connecting, getViewport, setViewport, side]);

  const bottom = y + (box.y + box.height) * zoom;
  const above = y + box.y * zoom - height - 36;
  const limit = area.h - height - 76;
  const hidden = bottom < 0 || bottom - box.height * zoom > area.h || center + box.width * zoom / 2 < 0 || center - box.width * zoom / 2 > area.w;
  const style: CSSProperties = full ? { inset: video ? "2px 12px" : "7% 8%", zIndex: 40, overflowY: "auto" } : {
    width, height: video ? height : undefined,
    maxHeight: area.h ? area.h - 144 : undefined, overflowY: "auto",
    left: Math.max(12, Math.min(area.w - width - 12, side
      ? center + (onLeft ? -(box.width*zoom/2 + width + 42) : box.width*zoom/2 + 42) : center - width / 2)),
    top: side ? Math.max(60, Math.min(limit, y + box.y * zoom)) : Math.max(8, bottom + 14 > limit && above > 50 ? above : Math.min(limit, bottom + 14)),
    visibility: hidden || (connecting && !preview) || node.dragging || !area.w ? "hidden" : undefined,
    pointerEvents: preview ? "none" : undefined,
  };
  const run = (downstream: boolean) => {
    if (connecting) return;
    if (locked && !downstream) return state().showToast("请先解锁当前版本");
    if (missing) return state().showToast(missing);
    if (!running.length) void runNode(id, downstream);
  };
  return <>
    {full && <div className="absolute inset-0 z-30 bg-canvas/80" onClick={() => setFull(false)} />}
    <div ref={panel} className="node-composer nowheel nodrag nopan" data-video={video} data-full={full} style={style}
      onKeyDown={e => {
        if(!e.currentTarget.contains(e.target as Node)) return;
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !e.nativeEvent.isComposing && usePreferences.getState().generateShortcut) {
          e.preventDefault(); e.stopPropagation(); if (!e.repeat) run(e.shiftKey);
        }
      }}>
      <div className="composer-tools">
        {video && full && <button className="composer-grip" title="收起全屏" onClick={() => setFull(false)}><span /></button>}
        {!full && strip}
        {type === "image" && <span className="mr-2 rounded-full bg-accent px-3 py-1 text-foreground">提示词</span>}
        {type === "llm" && !!history.length && <select disabled={locked} title={locked?"请先解锁当前版本":"当前输出"} className="max-w-60 truncate rounded-lg bg-muted p-1 font-mono"
          value={history.find(o => o.active)?.id??""} onChange={e => void chooseOutput(e.target.value)}>
          {!history.some(o=>o.active)&&<option disabled value="">选择历史版本</option>}
          {history.map((o,i) => <option key={o.id} value={o.id}>v{o.ordinal ?? history.length-i} · {new Date(o.createdAt).toLocaleString()} · {o.params.providerName} {o.model}</option>)}
        </select>}
        {type==="llm" && (history[0]?.total ?? 0)>history.length && <button className="version-action" onClick={()=>void loadHistory(id,true)}>加载更早版本</button>}
        <button className="ml-auto" title="缩小文字" disabled={font <= 60} onClick={() => setFont(font-10)}><Minus size={14} /></button>
        <span className="w-10 text-center font-mono tabular-nums">{font}%</span>
        <button title="放大文字" disabled={font >= 200} onClick={() => setFont(font+10)}><Plus size={14} /></button>
        <button title="恢复默认字号" disabled={font === 100} onClick={() => setFont(100)}><RotateCcw size={14} /></button>
        <button title={full ? "退出全屏" : "全屏编辑"} onClick={() => setFull(!full)}>{full ? <Minimize2 size={14} /> : <Maximize2 size={14} />}</button>
      </div>
      {full && strip && <div className="mb-2 mt-1 flex">{strip}</div>}
      {(type === "image" || type === "video") && <VersionStrip history={history} kind={type} title={data.title} />}
      <References id={id} slots={strip ? [] : slots} incoming={strip ? inputs.filter(e => !isReference(e.targetHandle)) : inputs} />
      <CardMentions {...generator} {...mentions}/>
      {video ? <VideoPrompt id={id} prompt={data.prompt} bindings={data.promptBindings} refs={refs} font={font} /> :
      <textarea id={`prompt-${id}`} aria-label="提示词" className="min-h-20 flex-1 resize-none bg-transparent leading-relaxed outline-none placeholder:text-muted-foreground"
        style={{ fontSize: 13 * font / 100 }} value={data.prompt}
        placeholder={type === "image" ? "描述你想生成的画面，按 / 调用技能..." : audio ? "输入要合成的语音文本..." : "描述你想生成的文本，或用 {{input}} 引用上游内容..."}
        onKeyDown={e => {
          if (type !== "image" || e.key !== "/" || e.nativeEvent.isComposing || e.ctrlKey || e.altKey || e.metaKey) return;
          const before = data.prompt.slice(0, e.currentTarget.selectionStart);
          if (before && !/\s$/.test(before)) return;
          e.preventDefault();
          document.getElementById(`skills-${id}`)?.click();
        }}
        onFocus={() => state().beginNodeEdit(id)} onChange={e => state().updateNodeData(id, { prompt: e.target.value })}
        onBlur={() => state().commitNodeEdit(id)} />}
      {video && <div className="mt-1 flex items-center text-[10px] text-muted-foreground">
        {broken && <span className="text-xs text-warning">{missing}</span>}
        <span className="ml-auto font-mono tabular-nums">{data.prompt.length} 字</span>
      </div>}
      {setup && <div className="flex items-center gap-2 text-xs">密钥不可用，请到设置里检查。<OpenSettings /></div>}
      {!setup && !!failures.length && <div className="max-h-28 space-y-2 overflow-auto">
        {failures.map(t => <div key={t.id} className="flex items-start gap-2 text-xs">
          {t.batch && <span className="max-w-28 shrink-0 truncate rounded-full bg-muted px-2 py-1 font-mono">{t.batch.comparison?t.model:`第 ${t.batch.slot+1} 张`}</span>}
          <TaskFeedback task={t} />
        </div>)}
      </div>}
      {type === "image" && <div className="mt-1 flex items-center gap-2 text-xs">
        <div className="node-segments w-36 font-mono">
          {[1,2,4,8].filter(n => n <= limitCount).map(n => <button key={n} aria-pressed={count === n}
            onClick={() => { if (n !== count) state().updateNodeData(id,{ count: n },{ recordHistory: true }); }}>{n}</button>)}
        </div>
        <span className="text-muted-foreground">{count > limitCount ? missing : `生成 ${count} 张 · ${count} 次请求${count > 1 ? " · 选图后手动运行下游" : ""}`}</span>
      </div>}
      <div className="composer-actions mt-2 flex flex-wrap items-center gap-1">
        <Parameters {...generator} frames={frames} mode={video && <Picker title="生成模式" label={current}>
          {videoModes.filter(m => m === current || supportsMode(m)).map(m => <Popover.Close key={m} className="node-choice" disabled={connected && current !== m} onClick={() => setManual(m)}>{m}</Popover.Close>)}
          {connected && <p className="px-2 text-xs text-muted-foreground">断开参考素材或首尾帧连线后可切换模式</p>}
        </Picker>} />
        {type === "image" && <ImageSkills id={id} />}
        {video && <ReferenceMatcher id={id} matches={matches} />}
        <PromptAssistant id={id} prompt={data.prompt}/>
        <button className={video ? "composer-trigger" : "composer-trigger ml-auto"} title="运行含下游 (Ctrl+Shift+Enter)" disabled={!!running.length || !!missing || count > 1} onClick={() => run(true)}><Workflow size={16} /></button>
        {running.length ? <button className="node-primary" title="取消剩余任务" onClick={() => running.forEach(t => void taskAction(t))}><Square size={12} />取消{running.length > 1 && ` ${running.length} 项`}</button>
          : <button className="composer-run" disabled={locked || !!missing} title={locked?"请先解锁当前版本":missing || "生成 (Ctrl+Enter)"} onClick={() => run(false)}><ArrowUp size={18} /></button>}
      </div>
    </div>
  </>;
}
