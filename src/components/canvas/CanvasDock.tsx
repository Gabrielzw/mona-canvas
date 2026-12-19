import { useReactFlow, useViewport } from "@xyflow/react";
import { AnimatePresence, motion } from "framer-motion";
import {
  BoxSelect,
  Bot,
  Clapperboard,
  ImagePlus,
  Film,
  Hand,
  Image as ImageIcon,
  Map as MapIcon,
  Maximize2,
  Minus,
  MousePointer2,
  Plus,
  Redo2,
  StickyNote,
  Type,
  Undo2,
  Upload,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { importMediaIntoNewNodes } from "@/lib/import-media";
import { pickMediaFiles } from "@/lib/ipc";
import { TRANSITION_PANEL } from "@/lib/motion";
import { createNode } from "@/lib/node-factory";
import { cn } from "@/lib/utils";
import { useCanvasStore } from "@/stores/canvas";
import type { MonaNodeType } from "@/types/canvas";

const ADDABLE_NODES: {
  type: MonaNodeType;
  label: string;
  desc: string;
  badge: string;
  icon: typeof Type;
}[] = [
  {
    type: "text",
    label: "文本 / 提示词",
    desc: "支持 {{input}} 变量拼接",
    badge: "text",
    icon: Type,
  },
  {
    type: "imageInput",
    label: "图片输入 / 参考图",
    desc: "导入本地图与缩略图预览",
    badge: "image",
    icon: ImageIcon,
  },
  {
    type: "videoInput",
    label: "视频输入",
    desc: "封面帧预览与按需播放",
    badge: "video",
    icon: Film,
  },
  {
    type: "llm", label: "文本生成", desc: "扩写脚本、拆解分镜或看图写词", badge: "LLM", icon: Bot,
  },
  {
    type: "image", label: "图片生成", desc: "按提示词与参考图生成画面", badge: "AI", icon: ImagePlus,
  },
  {
    type: "video", label: "视频生成", desc: "文生视频、参考图或首尾帧", badge: "AI", icon: Clapperboard,
  },
  {
    type: "note",
    label: "便签",
    desc: "标注说明与镜头笔记",
    badge: "note",
    icon: StickyNote,
  },
  {
    type: "group",
    label: "分组框",
    desc: "可调整大小的画布区域",
    badge: "group",
    icon: BoxSelect,
  },
];

export function CanvasDock() {
  const { zoomIn, zoomOut, fitView, screenToFlowPosition } = useReactFlow();
  const { zoom } = useViewport();

  const projectId = useCanvasStore((s) => s.projectId);
  const interactionMode = useCanvasStore((s) => s.interactionMode);
  const setInteractionMode = useCanvasStore((s) => s.setInteractionMode);
  const showMinimap = useCanvasStore((s) => s.showMinimap);
  const toggleMinimap = useCanvasStore((s) => s.toggleMinimap);
  const addNodes = useCanvasStore((s) => s.addNodes);
  const undo = useCanvasStore((s) => s.undo);
  const redo = useCanvasStore((s) => s.redo);
  const canUndo = useCanvasStore((s) => s.past.length > 0);
  const canRedo = useCanvasStore((s) => s.future.length > 0);

  const [menuOpen, setMenuOpen] = useState(false);
  const popoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onEscape);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onEscape);
    };
  }, [menuOpen]);

  const getViewportCenter = () => {
    const jitterX = Math.round((Math.random() - 0.5) * 48);
    const jitterY = Math.round((Math.random() - 0.5) * 48);
    return screenToFlowPosition({
      x: window.innerWidth / 2 + jitterX,
      y: window.innerHeight / 2 + jitterY,
    });
  };

  const handleAddNode = (type: MonaNodeType) => {
    const pos = getViewportCenter();
    const node = createNode(type, pos);
    node.position.x -= Number(node.style?.width ?? 280) / 2;
    node.position.y -= Number(node.style?.height ?? 220) / 2;
    addNodes([node]);
    setMenuOpen(false);
  };

  const handleImportFiles = async () => {
    setMenuOpen(false);
    if (!projectId) return;
    const files = await pickMediaFiles("all", true);
    if (files.length === 0) return;
    const center = getViewportCenter();
    await importMediaIntoNewNodes(projectId, files, center);
  };

  const zoomPercent = Math.round(zoom * 100);

  return (
    <div
      ref={popoverRef}
      className="pointer-events-none absolute inset-x-0 bottom-5 z-20 flex flex-col items-center gap-2.5"
    >
      <AnimatePresence>
        {menuOpen && (
          <motion.div
            initial={{ opacity: 0, y: 10, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.97 }}
            transition={TRANSITION_PANEL}
            className="surface-glass pointer-events-auto max-h-[calc(100vh-150px)] w-[360px] max-w-[calc(100vw-32px)] overflow-y-auto rounded-2xl p-3"
          >
            <div className="mb-2 flex items-center justify-between px-1">
              <span className="text-xs font-semibold text-foreground">添加节点到画布</span>
              <span className="font-mono text-[10px] text-muted-foreground">强类型端口校验</span>
            </div>
            <div className="grid grid-cols-1 gap-1">
              {ADDABLE_NODES.map(({ type, label, desc, badge, icon: Icon }) => (
                <button
                  key={type}
                  type="button"
                  onClick={() => handleAddNode(type)}
                  className="flex items-center gap-2.5 rounded-lg border border-transparent px-2.5 py-2 text-left transition-colors hover:border-border-strong hover:bg-accent"
                >
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-border-strong bg-card text-foreground">
                    <Icon className="size-3.5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-medium text-foreground">{label}</span>
                      <span className="rounded-full border border-border bg-muted px-1.5 py-0 font-mono text-[9.5px] text-muted-foreground">
                        {badge}
                      </span>
                    </div>
                    <div className="truncate text-[11px] text-muted-foreground">{desc}</div>
                  </div>
                </button>
              ))}
            </div>
            <div className="mt-2 border-t border-border pt-2">
              <button
                type="button"
                onClick={() => void handleImportFiles()}
                className="flex w-full items-center justify-center gap-1.5 rounded-full border border-border-strong bg-card px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent"
              >
                <Upload className="size-3.5" />
                从本地导入图片 / 视频（支持直接拖拽到画布）
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Main bottom floating dock */}
      <div className="surface-glass pointer-events-auto flex items-center gap-1 rounded-full px-2 py-1.5">
        <DockIconButton
          active={interactionMode === "select"}
          onClick={() => setInteractionMode("select")}
          title="选择 / 框选工具 (V)"
        >
          <MousePointer2 className="size-3.5" />
        </DockIconButton>
        <DockIconButton
          active={interactionMode === "pan"}
          onClick={() => setInteractionMode("pan")}
          title="抓手平移 (H / 按住 Space)"
        >
          <Hand className="size-3.5" />
        </DockIconButton>

        <div className="mx-1 h-4 w-px bg-border-strong" />

        <button
          type="button"
          onClick={() => setMenuOpen((v) => !v)}
          className={cn(
            "inline-flex h-7 items-center gap-1 rounded-full px-3 text-xs font-medium transition-colors",
            menuOpen
              ? "bg-primary text-primary-foreground"
              : "bg-primary text-primary-foreground hover:opacity-90",
          )}
        >
          <Plus className="size-3.5" />
          <span>节点</span>
        </button>

        <DockIconButton
          onClick={undo}
          disabled={!canUndo}
          title="撤销 (Ctrl+Z)"
        >
          <Undo2 className="size-3.5" />
        </DockIconButton>
        <DockIconButton
          onClick={redo}
          disabled={!canRedo}
          title="重做 (Ctrl+Y / Ctrl+Shift+Z)"
        >
          <Redo2 className="size-3.5" />
        </DockIconButton>

        <div className="mx-1 h-4 w-px bg-border-strong" />

        <DockIconButton
          active={showMinimap}
          onClick={toggleMinimap}
          title="显示 / 隐藏小地图"
        >
          <MapIcon className="size-3.5" />
        </DockIconButton>
        <DockIconButton onClick={() => void zoomOut({ duration: 180 })} title="缩小">
          <Minus className="size-3.5" />
        </DockIconButton>
        <span className="w-10 text-center font-mono text-[11px] tabular-nums text-muted-foreground">
          {zoomPercent}%
        </span>
        <DockIconButton onClick={() => void zoomIn({ duration: 180 })} title="放大">
          <Plus className="size-3.5" />
        </DockIconButton>
        <DockIconButton
          onClick={() => void fitView({ padding: 0.2, duration: 220 })}
          title="适应视图 (Shift+F)"
        >
          <Maximize2 className="size-3.5" />
        </DockIconButton>
      </div>
    </div>
  );
}

function DockIconButton({
  active,
  disabled,
  title,
  onClick,
  children,
}: {
  active?: boolean;
  disabled?: boolean;
  title: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={title}
      className={cn(
        "flex size-7 items-center justify-center rounded-full transition-colors disabled:pointer-events-none disabled:opacity-35",
        active
          ? "bg-primary text-primary-foreground"
          : "text-muted-foreground hover:bg-accent hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}
