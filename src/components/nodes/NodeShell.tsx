import { Handle, Position, useConnection } from "@xyflow/react";
import { Bot, Clapperboard, Film, Image as ImageIcon, ImagePlus, Plus, Trash2, Type } from "lucide-react";
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { arePortsCompatible, getPortColorVar, getPortDef, NODE_PORTS } from "@/lib/ports";
import { cn } from "@/lib/utils";
import { useCanvasStore } from "@/stores/canvas";
import type { MonaNodeType, PortDef } from "@/types/canvas";

interface NodeShellProps {
  id: string;
  title: string;
  defaultTitle?: string;
  icon: ReactNode;
  selected?: boolean;
  inputs?: PortDef[];
  outputs?: PortDef[];
  badge?: string;
  className?: string;
  children: ReactNode;
}

const QUICK_ADD_CATALOG: { type: MonaNodeType; label: string; icon: typeof Type }[] = [
  { type: "text", label: "文本 / 提示词", icon: Type },
  { type: "imageInput", label: "图片输入", icon: ImageIcon },
  { type: "videoInput", label: "视频输入", icon: Film },
  { type: "llm", label: "文本生成", icon: Bot },
  { type: "image", label: "图片生成", icon: ImagePlus },
  { type: "video", label: "视频生成", icon: Clapperboard },
];

function getCompatibleQuickTargets(port: PortDef) {
  const neededDir = port.direction === "output" ? "input" : "output";
  return QUICK_ADD_CATALOG.filter((item) => NODE_PORTS[item.type].some(
    (p) => p.direction === neededDir && arePortsCompatible(p.type, port.type),
  ));
}

/**
 * Shared chrome for React Flow canvas nodes.
 * Uses solid --card surface (NEVER backdrop-blur) for WebView2 pan/zoom performance.
 * Connection handles sit detached outside the left/right edges as circular (+) buttons
 * so node dragging and edge creation never collide.
 */
export function NodeShell({
  id,
  title,
  defaultTitle,
  icon,
  selected,
  inputs = [],
  outputs = [],
  badge,
  className,
  children,
}: NodeShellProps) {
  const beginNodeEdit = useCanvasStore((s) => s.beginNodeEdit);
  const updateNodeData = useCanvasStore((s) => s.updateNodeData);
  const commitNodeEdit = useCanvasStore((s) => s.commitNodeEdit);
  const deleteNodeById = useCanvasStore((s) => s.deleteNodeById);
  const addConnectedNode = useCanvasStore((s) => s.addConnectedNode);

  const connection = useConnection();
  const [quickMenuPort, setQuickMenuPort] = useState<PortDef | null>(null);
  const pointerDownPos = useRef<{ x: number; y: number } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!quickMenuPort) return;
    const onPointerDown = (e: globalThis.MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setQuickMenuPort(null);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    return () => window.removeEventListener("mousedown", onPointerDown);
  }, [quickMenuPort]);

  useEffect(() => {
    if (!quickMenuPort) return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setQuickMenuPort(null);
    };
    window.addEventListener("keydown", onEscape);
    return () => window.removeEventListener("keydown", onEscape);
  }, [quickMenuPort]);

  // Close quick menu when starting a connection drag.
  useEffect(() => {
    if (connection.inProgress && quickMenuPort) {
      setQuickMenuPort(null);
    }
  }, [connection.inProgress, quickMenuPort]);

  const getPortConnectState = (port: PortDef): "idle" | "compatible" | "incompatible" => {
    if (!connection.inProgress || !connection.fromNode || !connection.fromHandle) {
      return "idle";
    }
    if (connection.fromNode.id === id) {
      return "incompatible";
    }
    const fromDir = connection.fromHandle.type === "source" ? "output" : "input";
    if (fromDir === port.direction) {
      return "incompatible";
    }
    const fromPort = getPortDef(
      connection.fromNode.type,
      connection.fromHandle.id,
      fromDir,
    );
    if (!fromPort) return "incompatible";

    const ok =
      fromDir === "output"
        ? arePortsCompatible(fromPort.type, port.type)
        : arePortsCompatible(port.type, fromPort.type);
    return ok ? "compatible" : "incompatible";
  };

  const handlePortPointerDown = (e: MouseEvent) => {
    pointerDownPos.current = { x: e.clientX, y: e.clientY };
  };

  const handlePortClick = (e: MouseEvent, port: PortDef) => {
    e.stopPropagation();
    const start = pointerDownPos.current;
    pointerDownPos.current = null;
    if (start) {
      const dist = Math.hypot(e.clientX - start.x, e.clientY - start.y);
      if (dist > 4) return;
    }
    setQuickMenuPort((curr) =>
      curr && curr.id === port.id && curr.direction === port.direction ? null : port,
    );
  };

  const renderDetachedHandle = (port: PortDef, idx: number, total: number) => {
    const topPct = total === 1 ? 50 : 24 + (idx * 60) / (total - 1);
    const isInput = port.direction === "input";
    const connectState = getPortConnectState(port);
    const portColor = getPortColorVar(port.type);
    const isMenuOpen =
      quickMenuPort?.id === port.id && quickMenuPort?.direction === port.direction;

    return (
      <Handle
        key={`${port.direction}-${port.id}`}
        id={port.id}
        type={isInput ? "target" : "source"}
        position={isInput ? Position.Left : Position.Right}
        onMouseDown={handlePortPointerDown}
        onClick={(e) => handlePortClick(e, port)}
        title={`拖动连线或点击快捷添加 · ${isInput ? "输入" : "输出"}: ${port.label} (${port.type})`}
        style={{
          top: `${topPct}%`,
          borderColor:
            connectState === "compatible" || isMenuOpen
              ? portColor
              : undefined,
          boxShadow:
            connectState === "compatible"
              ? `0 0 0 3px color-mix(in srgb, ${portColor} 28%, transparent)`
              : undefined,
        }}
        className={cn(
          "nodrag border-[1.5px] border-border-strong bg-card text-muted-foreground hover:border-foreground hover:bg-accent hover:text-foreground",
          connectState === "compatible" && "opacity-100 text-foreground",
          connectState === "incompatible" && "opacity-20",
          connectState === "idle" &&
            (selected || isMenuOpen
              ? "opacity-100"
              : "opacity-70 group-hover:opacity-100"),
        )}
      >
        <Plus className="pointer-events-none size-3.5 stroke-[2.2]" />
        {isInput && total > 1 && <span className="pointer-events-none absolute right-full mr-1.5 whitespace-nowrap rounded-full bg-card px-1.5 py-0.5 text-[10px] text-muted-foreground">{port.label}</span>}
        <span
          aria-hidden="true"
          style={{ backgroundColor: portColor }}
          className="pointer-events-none absolute -right-0.5 -bottom-0.5 size-2 rounded-full border border-card"
        />
      </Handle>
    );
  };

  const quickTargets = quickMenuPort ? getCompatibleQuickTargets(quickMenuPort) : [];

  return (
    <div
      style={{
        boxShadow: selected ? "var(--shadow-node-selected)" : "var(--shadow-node)",
      }}
      className={cn(
        "group relative flex w-full flex-col rounded-2xl border bg-card text-card-foreground transition-colors",
        selected ? "border-border-strong" : "border-border hover:border-border-strong",
        className,
      )}
    >
      {/* Header */}
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
          {icon}
        </span>
        <input
          type="text"
          value={title}
          placeholder={defaultTitle}
          onFocus={() => beginNodeEdit(id)}
          onChange={(e) => updateNodeData(id, { title: e.target.value })}
          onBlur={(e) => {
            if (defaultTitle && e.currentTarget.value.trim() === "") {
              updateNodeData(id, { title: defaultTitle });
            }
            commitNodeEdit(id);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.currentTarget.blur();
            }
          }}
          aria-label="节点标题"
          className="nodrag min-w-0 flex-1 truncate bg-transparent text-xs font-medium text-foreground outline-none focus:rounded focus:bg-muted/70 focus:px-1"
        />
        {badge && (
          <span className="shrink-0 rounded-full border border-border bg-muted/60 px-1.5 py-0 font-mono text-[9.5px] uppercase text-muted-foreground">
            {badge}
          </span>
        )}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            deleteNodeById(id);
          }}
          title="删除节点"
          aria-label="删除节点"
          className="nodrag flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground opacity-0 transition-opacity hover:bg-destructive/10 hover:text-destructive group-hover:opacity-100"
        >
          <Trash2 className="size-3" />
        </button>
      </div>

      {/* Body */}
      <div className="flex flex-col gap-2 p-2.5">{children}</div>

      {/* Detached outer circular (+) Handles */}
      {inputs.map((port, idx) => renderDetachedHandle(port, idx, inputs.length))}
      {outputs.map((port, idx) => renderDetachedHandle(port, idx, outputs.length))}

      {/* Contextual quick-connect menu when clicking (+) */}
      {quickMenuPort && (
        <div
          ref={menuRef}
          data-quick-menu="true"
          onMouseDown={(e) => e.stopPropagation()}
          style={{ boxShadow: "var(--shadow-float)" }}
          className={cn(
            "nodrag nowheel absolute top-1/2 z-40 w-48 -translate-y-1/2 rounded-2xl border border-border-strong bg-popover p-2 text-popover-foreground",
            quickMenuPort.direction === "input" ? "right-[calc(100%+40px)]" : "left-[calc(100%+40px)]",
          )}
        >
          <div className="mb-1.5 flex items-center justify-between px-1.5">
            <span className="text-[11px] font-medium text-foreground">
              {quickMenuPort.direction === "output" ? "连接到下游" : "连接上游来源"}
            </span>
            <span
              style={{ color: getPortColorVar(quickMenuPort.type) }}
              className="font-mono text-[10px]"
            >
              {quickMenuPort.type}
            </span>
          </div>

          {quickTargets.length > 0 ? (
            <div className="flex flex-col gap-0.5">
              {quickTargets.map(({ type, label, icon: TargetIcon }) => (
                <button
                  key={type}
                  type="button"
                  onClick={() => {
                    addConnectedNode(id, quickMenuPort, type);
                    setQuickMenuPort(null);
                  }}
                  className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
                >
                  <TargetIcon className="size-3.5 text-muted-foreground" />
                  <span>{label}</span>
                </button>
              ))}
            </div>
          ) : (
            <div className="rounded-lg bg-muted/60 px-2 py-1.5 text-[11px] leading-relaxed text-muted-foreground">
              拖住此 <span className="font-mono text-foreground">+</span>{" "}
              直接连向兼容端口。
            </div>
          )}
        </div>
      )}
    </div>
  );
}
