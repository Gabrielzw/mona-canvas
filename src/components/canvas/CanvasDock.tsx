import { useReactFlow, useViewport } from "@xyflow/react";
import { AnimatePresence, motion } from "framer-motion";
import {
  Hand,
  Map as MapIcon,
  Maximize2,
  Minus,
  MousePointer2,
  Plus,
  Redo2,
  Undo2,
  Upload,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { catalog, NodeChoices } from "@/components/nodes/NodeChoices";
import { TemplateDialog } from "@/components/panels/Templates";
import { StoryPlanner } from "@/components/panels/StoryPlanner";
import { CanvasTools } from "./CanvasTools";
import { bounds } from "@/lib/canvas-geometry";
import { importMediaIntoNewNodes } from "@/lib/import-media";
import { pickMediaFiles } from "@/lib/ipc";
import { TRANSITION_PANEL } from "@/lib/motion";
import { createNode } from "@/lib/node-factory";
import { cn } from "@/lib/utils";
import { useCanvasStore } from "@/stores/canvas";
import type { MonaNodeType } from "@/types/canvas";

export function CanvasDock() {
  const { zoomIn, zoomOut, fitView, screenToFlowPosition, setCenter } = useReactFlow();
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
  const empty = useCanvasStore(s=>!s.nodes.length);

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
    return screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
  };

  const handleAddNode = (type: MonaNodeType) => {
    const pos = getViewportCenter();
    const node = createNode(type, pos);
    node.position.x -= Number(node.style?.width ?? 280) / 2;
    node.position.y -= Number(node.style?.height ?? 220) / 2;
    const others = useCanvasStore.getState().nodes;
    const { width, height } = bounds(node);
    for (const other of others.map(bounds).sort((a,b) => a.x - b.x)) {
      if (node.position.x < other.x + other.width + 90 && node.position.x + width + 90 > other.x &&
          node.position.y < other.y + other.height + 45 && node.position.y + height + 45 > other.y) {
        node.position.x = other.x + other.width + 128;
      }
    }
    if (node.position.x + width > pos.x + window.innerWidth / (2 * zoom) - 48) {
      void setCenter(node.position.x + width / 2, pos.y, { zoom });
    }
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
      {empty && projectId && <div className="pointer-events-auto absolute bottom-[calc(50vh-80px)] flex items-center gap-2 rounded-3xl border bg-card p-3">
        <button className="node-primary" onClick={()=>void handleImportFiles()}><Upload size={14}/>导入素材</button>
        <StoryPlanner projectId={projectId} fromStart/>
        <TemplateDialog projectId={projectId} empty/>
      </div>}
      <AnimatePresence>
        {menuOpen && (
          <motion.div
            initial={{ opacity: 0, y: 10, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.97 }}
            transition={TRANSITION_PANEL}
            className="node-popover pointer-events-auto w-[280px]"
          >
            <div className="mb-2 px-2 text-muted-foreground">添加节点</div>
            <NodeChoices choices={catalog} onChoose={handleAddNode} />
            <div className="mt-2 border-t border-border pt-2">
              <button onClick={handleImportFiles} className="node-choice"><Upload size={16} />上传</button>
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
        {projectId && <TemplateDialog projectId={projectId} />}
        {projectId && <StoryPlanner projectId={projectId}/>}
        <CanvasTools/>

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
