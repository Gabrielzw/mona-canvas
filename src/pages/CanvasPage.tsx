import {
  Background,
  BackgroundVariant,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  SelectionMode,
  useViewport,
  type Connection,
  type Edge,
  type FinalConnectionState,
} from "@xyflow/react";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowLeft, FolderPlus, Loader2, Workflow } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { CanvasDock } from "@/components/canvas/CanvasDock";
import { TaskPanel } from "@/components/panels/TaskPanel";
import { MediaViewer } from "@/components/panels/MediaViewer";
import { useTaskEvents } from "@/stores/tasks";
import { CanvasTopReadout } from "@/components/canvas/CanvasTopReadout";
import { DropOverlay } from "@/components/canvas/DropOverlay";
import { edgeTypes } from "@/components/canvas/TypedEdge";
import { nodeTypes } from "@/components/nodes";
import { NodeComposer } from "@/components/nodes/NodeComposer";
import { Button } from "@/components/ui/button";
import { useCanvasFileDrop } from "@/hooks/useCanvasFileDrop";
import { useCanvasShortcuts } from "@/hooks/useCanvasShortcuts";
import { SingleSelection } from "@/hooks/useMediaVisibility";
import { MEDIA_DOUBLE_CLICK_MS, TRANSITION_PANEL } from "@/lib/motion";
import { alignmentGuides } from "@/lib/canvas-geometry";
import { connectionFromHandles, planConnection } from "@/lib/ports";
import { useCanvasStore } from "@/stores/canvas";
import { useSettingsStore } from "@/stores/settings";
import type { MonaNode } from "@/types/canvas";

interface CanvasPageProps {
  loadingProject: boolean;
  loadError: string | null;
  onQuickCreateProject: () => void;
}

function Guides({ nodes }: { nodes: MonaNode[] }) {
  const { x, y, zoom } = useViewport();
  const active = nodes.find((n) => n.dragging && n.type !== "group");
  if (!active) return null;
  const guides = alignmentGuides(active, nodes, zoom);
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 z-10 overflow-hidden">
      {guides.x !== undefined && <div className="absolute inset-y-0 border-l border-dashed border-port-image" style={{ left: x + guides.x * zoom }} />}
      {guides.y !== undefined && <div className="absolute inset-x-0 border-t border-dashed border-port-image" style={{ top: y + guides.y * zoom }} />}
    </div>
  );
}

function CanvasWorkspace() {
  const projectId = useCanvasStore((s) => s.projectId);
  const nodes = useCanvasStore((s) => s.nodes);
  const edges = useCanvasStore((s) => s.edges);
  const viewport = useCanvasStore((s) => s.viewport);
  const interactionMode = useCanvasStore((s) => s.interactionMode);
  const showMinimap = useCanvasStore((s) => s.showMinimap);
  const toast = useCanvasStore((s) => s.toast);
  const resolvedTheme = useSettingsStore((s) => s.resolvedTheme);
  const [deferredNode, defer] = useState<string>();
  const pending = useRef<number | undefined>(undefined);
  useEffect(() => () => clearTimeout(pending.current), []);

  const onNodesChange = useCanvasStore((s) => s.onNodesChange);
  const onEdgesChange = useCanvasStore((s) => s.onEdgesChange);
  const onNodeDragStart = useCanvasStore((s) => s.onNodeDragStart);
  const onNodeDragStop = useCanvasStore((s) => s.onNodeDragStop);
  const onConnect = useCanvasStore((s) => s.onConnect);
  const showToast = useCanvasStore((s) => s.showToast);
  const setViewport = useCanvasStore((s) => s.setViewport);

  useCanvasShortcuts();
  useTaskEvents(projectId);
  const { isDraggingFiles, isImportingFiles } = useCanvasFileDrop();

  const isValidConnection = useCallback((connection: Connection | Edge) => {
    const { nodes, edges } = useCanvasStore.getState();
    return planConnection(nodes, edges, connection).valid;
  }, []);

  const minimapNodeColor = useCallback((node: MonaNode) => {
    if (node.type === "note") return "var(--note-border)";
    if (node.type === "group") return "var(--group-border)";
    if (node.type === "imageInput" || node.type === "image" || node.type === "frame") return "var(--port-image)";
    if (node.type === "videoInput" || node.type === "video") return "var(--port-video)";
    if (node.type === "audioInput") return "var(--port-audio)";
    return "var(--muted-foreground)";
  }, []);

  if (!projectId) return null;

  return (
    <SingleSelection.Provider value={nodes.filter(n => n.selected).length === 1}>
    <div className="relative h-full w-full overflow-hidden"
      onPointerDownCapture={e => {
        // A newly selected generator can pan to reveal its composer. Don't
        // move the second click away from the image the user is inspecting.
        if (e.button !== 0 || !(e.target instanceof Element)) return;
        const id = e.target.closest("[data-preview-target]")?.closest<HTMLElement>(".react-flow__node")?.dataset.id;
        if (!id || !nodes.some(n => n.id === id && !n.selected)) return;
        clearTimeout(pending.current);
        defer(id);
        pending.current = window.setTimeout(() => defer(undefined), MEDIA_DOUBLE_CLICK_MS);
      }}
      onDoubleClickCapture={e => {
        if (deferredNode && e.target instanceof Element && e.target.closest("[data-preview-target]")) {
          useCanvasStore.getState().clearSelection();
        }
      }}>
      <ReactFlow
        key={projectId}
        className={resolvedTheme}
        nodes={nodes}
        onlyRenderVisibleElements={nodes.length >= 100}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        defaultViewport={viewport}
        defaultEdgeOptions={{ type: "typed" }}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onNodeDragStart={(_event, node, moving) => onNodeDragStart(node.id, moving.map((n) => n.id))}
        onNodeDragStop={onNodeDragStop}
        onConnect={onConnect}
        onConnectEnd={(_event, connectionState: FinalConnectionState) => {
          if (connectionState.isValid === false) {
            const link = connectionFromHandles(connectionState.fromHandle, connectionState.toHandle);
            if (link) {
              const { nodes, edges } = useCanvasStore.getState();
              const check = planConnection(nodes, edges, link);
              if (check.reason) showToast(check.reason);
            }
          }
        }}
        isValidConnection={isValidConnection}
        connectOnClick={false}
        connectionRadius={28}
        onMoveEnd={(_event, vp) => setViewport(vp, true)}
        panOnDrag={interactionMode === "pan" ? true : [1, 2]}
        selectionOnDrag={interactionMode === "select"}
        selectionMode={SelectionMode.Full}
        deleteKeyCode={null}
        zoomOnDoubleClick={false}
        minZoom={0.2}
        maxZoom={2.5}
        fitView={false}
        proOptions={{ hideAttribution: true }}
      >
        <Guides nodes={nodes} />
        <Background
          variant={BackgroundVariant.Dots}
          gap={24}
          size={1.25}
          color="var(--grid-dot)"
        />
        {showMinimap && (
          <MiniMap
            pannable
            zoomable
            position="bottom-right"
            nodeColor={minimapNodeColor}
            bgColor="transparent"
            maskColor="var(--minimap-mask)"
            maskStrokeColor="var(--border-strong)"
            style={{ width: 176, height: 112, marginBottom: 16, marginRight: 16 }}
          />
        )}
      </ReactFlow>

      <NodeComposer deferredNode={deferredNode} />
      <CanvasTopReadout />
      <TaskPanel projectId={projectId} />
      <MediaViewer projectId={projectId} />

      {/* Transient floating feedback toast */}
      <AnimatePresence>
        {toast && (
          <motion.div
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={TRANSITION_PANEL}
            role="status"
            className="surface-glass pointer-events-none absolute top-16 left-1/2 z-30 max-w-[75%] -translate-x-1/2 rounded-2xl px-3.5 py-2 text-xs font-medium break-words text-foreground"
          >
            {toast}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Subtle empty hint when canvas has no nodes */}
      {nodes.length === 0 && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="flex max-w-sm flex-col items-center gap-2 rounded-3xl border border-dashed border-border-strong bg-card/70 px-6 py-5 text-center">
            <Workflow className="size-5 text-muted-foreground" />
            <div className="font-display text-sm font-semibold text-foreground">
              画布为空
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              点击底部「+ 节点」添加提示词和 AI 生成节点，或从资源管理器拖入本地图片、音频与视频。
            </p>
          </div>
        </div>
      )}

      <CanvasDock />
      <DropOverlay visible={isDraggingFiles || isImportingFiles} importing={isImportingFiles} />
    </div>
    </SingleSelection.Provider>
  );
}

export function CanvasPage({
  loadingProject,
  loadError,
  onQuickCreateProject,
}: CanvasPageProps) {
  const projectId = useCanvasStore((s) => s.projectId);
  const setActiveView = useSettingsStore((s) => s.setActiveView);

  if (loadingProject) {
    return (
      <div className="canvas-dot-grid flex h-full w-full items-center justify-center">
        <div className="surface-glass flex items-center gap-2.5 rounded-full px-4 py-2 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin text-foreground" />
          <span>正在加载项目画布...</span>
        </div>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="canvas-dot-grid flex h-full w-full items-center justify-center p-6">
        <div className="flex max-w-md flex-col items-center gap-3 rounded-3xl border border-destructive/40 bg-card p-7 text-center">
          <div className="font-display text-base font-semibold text-foreground">
            打开项目失败
          </div>
          <p className="text-xs text-destructive">{loadError}</p>
          <Button
            variant="outline"
            size="sm"
            className="rounded-full"
            onClick={() => setActiveView("projects")}
          >
            <ArrowLeft className="size-3.5" />
            返回项目列表
          </Button>
        </div>
      </div>
    );
  }

  if (!projectId) {
    return (
      <div className="canvas-dot-grid flex h-full w-full items-center justify-center p-6">
        <div className="flex max-w-md flex-col items-center gap-4 rounded-3xl border border-border-strong bg-card p-8 text-center">
          <div className="flex size-12 items-center justify-center rounded-2xl border border-border-strong bg-muted text-foreground">
            <Workflow className="size-5" />
          </div>
          <div className="space-y-1.5">
            <h2 className="font-display text-lg font-semibold text-foreground">
              尚未打开项目
            </h2>
            <p className="text-xs leading-relaxed text-muted-foreground">
              先从项目工作台打开已有项目，或直接新建一个本地画布项目开始创作。
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              className="rounded-full"
              onClick={onQuickCreateProject}
            >
              <FolderPlus className="size-3.5" />
              新建项目
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="rounded-full"
              onClick={() => setActiveView("projects")}
            >
              <ArrowLeft className="size-3.5" />
              项目列表
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <ReactFlowProvider>
      <CanvasWorkspace />
    </ReactFlowProvider>
  );
}
