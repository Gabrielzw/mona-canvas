import { useConnection, useReactFlow, useViewport } from "@xyflow/react";
import { ArrowUp, Maximize2, Minimize2, Minus, Plus, RotateCcw, Square, Workflow } from "lucide-react";
import { Popover } from "radix-ui";
import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { useShallow } from "zustand/react/shallow";
import { useVideoInputs } from "@/hooks/useVideoInputs";
import { bounds } from "@/lib/canvas-geometry";
import { isFrame, isReference, NODE_PORTS, videoModes, type VideoMode } from "@/lib/ports";
import { useCanvasStore } from "@/stores/canvas";
import { chooseOutput, runNode, taskAction, useTasks } from "@/stores/tasks";
import type { AiKind, MonaNode } from "@/types/canvas";
import { Parameters, Picker, type Generator } from "./Parameters";
import { References } from "./References";
import { ImageSkills } from "./ImageSkills";

// Keep controls at screen scale, even when the canvas is zoomed out.
export function NodeComposer() {
  const selected = useCanvasStore(useShallow(s => s.nodes.filter(n => n.selected)));
  const node = selected[0];
  if (selected.length !== 1 || !node || (node.type !== "image" && node.type !== "video" && node.type !== "llm")) return null;
  return <Composer key={node.id} node={node} />;
}

function Composer({ node }: { node: Extract<MonaNode, { type?: AiKind }> }) {
  const { id, data } = node;
  const type = node.type!;
  const generator: Generator = { id, type, data };
  const state = useCanvasStore.getState;
  const { incoming, inputs, preview, mode, savedMode } = useVideoInputs(id, type === "video");
  const history = useTasks(useShallow(s => s.outputs.filter(o => o.nodeId === id)));
  const task = useTasks(s => s.tasks.find(t => t.nodeId === id));
  const running = task && !task.finishedAt;
  const [font, setFont] = useState(100);
  const [full, setFull] = useState(false);
  const [manual, setManual] = useState<VideoMode>("文生视频");
  const connected = savedMode !== "文生视频";
  useLayoutEffect(() => { setManual("文生视频"); }, [connected, incoming.length]);
  const current = preview || connected ? mode : manual;
  const frames = type === "video" && current === "首尾帧";
  const multi = type === "video" && current === "多参考";
  const slots = NODE_PORTS[type].filter(p => frames ? isFrame(p.id)
    : (type !== "video" || multi) && isReference(p.id));
  const missing = !data.prompt.trim() && !incoming.some(e => !e.targetHandle || e.targetHandle === "in") ? "请先填写提示词或连接文本"
    : frames && !incoming.some(e => e.targetHandle === "first") ? "请添加首帧"
    : multi && !connected ? "请添加参考图片、音频或视频" : "";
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
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented || document.querySelector("[data-template-dialog]")) return;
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
  // Reveal the node and editor on selection/size changes, never fight manual pan.
  useLayoutEffect(() => {
    if (!area.w || !node.measured?.height || full || node.dragging || connecting) return;
    const vp = getViewport();
    const left = vp.x + box.x * vp.zoom;
    const top = vp.y + box.y * vp.zoom;
    const right = left + box.width * vp.zoom;
    const bottom = top + box.height * vp.zoom;
    const dx = Math.max(42 - left, Math.min(0, area.w - right - 42));
    const dy = Math.max(76 - top, Math.min(0, area.h - area.height - bottom - 90));
    if (dx || dy) void setViewport({ ...vp, x: vp.x + dx, y: vp.y + dy });
  }, [area.w, area.h, area.height, box.width, box.height, full, connecting, getViewport, setViewport]);

  const center = x + (box.x + box.width/2) * zoom;
  const bottom = y + (box.y + box.height) * zoom;
  const above = y + box.y * zoom - area.height - 36;
  const width = Math.min(type === "video" ? 714 : 700, area.w - 24);
  const limit = area.h - area.height - 76;
  const hidden = bottom < 0 || bottom - box.height * zoom > area.h || center + box.width * zoom / 2 < 0 || center - box.width * zoom / 2 > area.w;
  const style: CSSProperties = full ? { inset: "7% 8%", zIndex: 40 } : {
    width, left: Math.max(12, Math.min(area.w - width - 12, center - width / 2)),
    top: Math.max(8, bottom + 14 > limit && above > 50 ? above : Math.min(limit, bottom + 14)),
    visibility: hidden || (connecting && !preview) || node.dragging || !area.w ? "hidden" : undefined,
    pointerEvents: preview ? "none" : undefined,
  };
  const run = (downstream: boolean) => {
    if (connecting) return;
    if (missing) return state().showToast(missing);
    if (!running) void runNode(id, downstream);
  };
  return <>
    {full && <div className="absolute inset-0 z-30 bg-canvas/80" onClick={() => setFull(false)} />}
    <div ref={panel} className="node-composer nowheel nodrag nopan" style={style}
      onKeyDown={e => {
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !e.nativeEvent.isComposing) {
          e.preventDefault(); e.stopPropagation(); if (!e.repeat) run(e.shiftKey);
        }
      }}>
      <div className="composer-tools">
        {type === "image" && <span className="mr-2 rounded-full bg-accent px-3 py-1 text-foreground">提示词</span>}
        {!!history.length && <select title="当前输出" className="max-w-60 truncate rounded-lg bg-muted p-1 font-mono"
          value={history.find(o => o.active)?.id} onChange={e => void chooseOutput(e.target.value)}>
          {history.map((o,i) => <option key={o.id} value={o.id}>v{history.length-i} · {new Date(o.createdAt).toLocaleString()} · {o.model}</option>)}
        </select>}
        <button className="ml-auto" title="缩小文字" disabled={font <= 60} onClick={() => setFont(font-10)}><Minus size={14} /></button>
        <span className="w-10 text-center font-mono tabular-nums">{font}%</span>
        <button title="放大文字" disabled={font >= 200} onClick={() => setFont(font+10)}><Plus size={14} /></button>
        <button title="恢复默认字号" disabled={font === 100} onClick={() => setFont(100)}><RotateCcw size={14} /></button>
        <button title={full ? "退出全屏" : "全屏编辑"} onClick={() => setFull(!full)}>{full ? <Minimize2 size={14} /> : <Maximize2 size={14} />}</button>
      </div>
      <References id={id} slots={slots} incoming={inputs} multi={multi} />
      <textarea id={`prompt-${id}`} aria-label="提示词" className="min-h-20 flex-1 resize-none bg-transparent leading-relaxed outline-none placeholder:text-muted-foreground"
        style={{ fontSize: 13 * font / 100 }} value={data.prompt}
        placeholder={{ image: "描述你想生成的画面，按 / 调用技能...", video: multi ? "例如：让 @Image1 中的人物模仿 @Video1 的动作，跟随 @Audio1 的节奏" : "描述您的修改或生成需求...", llm: "描述你想生成的文本，或用 {{input}} 引用上游内容..." }[type]}
        onKeyDown={e => {
          if (type !== "image" || e.key !== "/" || e.nativeEvent.isComposing || e.ctrlKey || e.altKey || e.metaKey) return;
          const before = data.prompt.slice(0, e.currentTarget.selectionStart);
          if (before && !/\s$/.test(before)) return;
          e.preventDefault();
          document.getElementById(`skills-${id}`)?.click();
        }}
        onFocus={() => state().beginNodeEdit(id)} onChange={e => state().updateNodeData(id, { prompt: e.target.value })}
        onBlur={() => state().commitNodeEdit(id)} />
      {task?.error && <p className="max-h-16 overflow-auto text-xs break-all text-destructive select-text">{task.error}</p>}
      <div className="mt-2 flex flex-wrap items-center gap-1">
        {type === "video" && <Picker title="生成模式" label={current}>
          {videoModes.map(m => <Popover.Close key={m} className="node-choice" disabled={connected && current !== m} onClick={() => setManual(m)}>{m}</Popover.Close>)}
          {connected && <p className="px-2 text-xs text-muted-foreground">断开参考素材或首尾帧连线后可切换模式</p>}
        </Picker>}
        <Parameters {...generator} frames={frames} />
        {type === "image" && <ImageSkills id={id} />}
        <button className="composer-trigger ml-auto" title="运行含下游 (Ctrl+Shift+Enter)" disabled={!!running || !!missing} onClick={() => run(true)}><Workflow size={16} /></button>
        {running ? <button className="node-primary" title="取消任务" onClick={() => taskAction(task)}><Square size={12} />{task.progress}%</button>
          : <button className="composer-run" disabled={!!missing} title={missing || "生成 (Ctrl+Enter)"} onClick={() => run(false)}><ArrowUp size={18} /></button>}
      </div>
    </div>
  </>;
}
