import {
  addEdge,
  type Connection,
  type EdgeChangeset,
  type NodeChangeset,
  type Viewport,
} from "@xyflow/react";
import { create } from "zustand";
import {
  CURRENT_CANVAS_SCHEMA_VERSION,
  cloneGraphSnapshot,
  deriveProjectCover,
  parseCanvasJson,
  parseViewportJson,
  serializeCanvasJson,
} from "@/lib/canvas-schema";
import { createNode } from "@/lib/node-factory";
import { saveProjectCanvas } from "@/lib/ipc";
import { getPortDef, validateConnection } from "@/lib/ports";
import { useProjectStore } from "@/stores/project";
import type { MonaEdge, MonaNode, MonaNodeType, PortDef, ProjectDetail } from "@/types/canvas";

export type SaveStatus = "idle" | "dirty" | "saving" | "saved" | "error";
export type InteractionMode = "select" | "pan";

interface GraphSnapshot {
  nodes: MonaNode[];
  edges: MonaEdge[];
}

const MAX_HISTORY = 60;
const AUTOSAVE_DELAY_MS = 800;

let saveTimer: number | null = null;
let toastTimer: number | null = null;
let dragStartSnapshot: GraphSnapshot | null = null;
let pendingEditSnapshots = new Map<string, GraphSnapshot>();

function clearSaveTimer(): void {
  if (saveTimer !== null) {
    window.clearTimeout(saveTimer);
    saveTimer = null;
  }
}

function pushPast(past: GraphSnapshot[], snap: GraphSnapshot): GraphSnapshot[] {
  const next = [...past, snap];
  return next.length > MAX_HISTORY ? next.slice(next.length - MAX_HISTORY) : next;
}

function positionsChanged(before: MonaNode[], after: MonaNode[]): boolean {
  if (before.length !== after.length) return true;
  const map = new Map(before.map((n) => [n.id, n.position]));
  for (const node of after) {
    const prev = map.get(node.id);
    if (!prev || Math.abs(prev.x - node.position.x) > 0.5 || Math.abs(prev.y - node.position.y) > 0.5) {
      return true;
    }
  }
  return false;
}

interface CanvasState {
  projectId: string | null;
  nodes: MonaNode[];
  edges: MonaEdge[];
  viewport: Viewport;
  past: GraphSnapshot[];
  future: GraphSnapshot[];
  clipboard: GraphSnapshot | null;
  interactionMode: InteractionMode;
  showMinimap: boolean;
  saveStatus: SaveStatus;
  saveError: string | null;
  lastSavedAt: string | null;
  toast: string | null;

  loadProject: (detail: ProjectDetail) => void;
  reset: () => void;
  setInteractionMode: (mode: InteractionMode) => void;
  toggleMinimap: () => void;
  setViewport: (viewport: Viewport, schedulePersist?: boolean) => void;
  showToast: (message: string) => void;

  // React Flow handlers
  onNodesChange: (changes: NodeChangeset<MonaNode>) => void;
  onEdgesChange: (changes: EdgeChangeset<MonaEdge>) => void;
  onNodeDragStart: () => void;
  onNodeDragStop: () => void;
  onConnect: (connection: Connection) => void;

  // Discrete mutations
  addNodes: (newNodes: MonaNode[]) => void;
  addConnectedNode: (anchorNodeId: string, anchorPort: PortDef, targetType: MonaNodeType) => void;
  deleteSelected: () => void;
  deleteNodeById: (id: string) => void;
  beginNodeEdit: (id: string) => void;
  updateNodeData: (
    id: string,
    patch: Record<string, unknown>,
    options?: { recordHistory?: boolean; markDirty?: boolean },
  ) => void;
  commitNodeEdit: (id: string) => void;
  copySelected: () => void;
  pasteClipboard: () => void;
  duplicateSelected: () => void;

  // History
  undo: () => void;
  redo: () => void;

  // Persistence
  scheduleSave: () => void;
  saveNow: () => Promise<void>;
}

export const useCanvasStore = create<CanvasState>((set, get) => ({
  projectId: null,
  nodes: [],
  edges: [],
  viewport: { x: 0, y: 0, zoom: 1 },
  past: [],
  future: [],
  clipboard: null,
  interactionMode: "select",
  showMinimap: true,
  saveStatus: "idle",
  saveError: null,
  lastSavedAt: null,
  toast: null,

  loadProject: (detail) => {
    clearSaveTimer();
    dragStartSnapshot = null;
    pendingEditSnapshots.clear();
    const doc = parseCanvasJson(detail.canvasJson);
    const viewport = parseViewportJson(detail.viewportJson);
    set({
      projectId: detail.id,
      nodes: doc.nodes,
      edges: doc.edges,
      viewport,
      past: [],
      future: [],
      saveStatus: "saved",
      saveError: null,
      lastSavedAt: detail.updatedAt,
    });
  },

  reset: () => {
    clearSaveTimer();
    dragStartSnapshot = null;
    pendingEditSnapshots.clear();
    set({
      projectId: null,
      nodes: [],
      edges: [],
      viewport: { x: 0, y: 0, zoom: 1 },
      past: [],
      future: [],
      saveStatus: "idle",
      saveError: null,
      lastSavedAt: null,
    });
  },

  setInteractionMode: (interactionMode) => set({ interactionMode }),
  toggleMinimap: () => set((s) => ({ showMinimap: !s.showMinimap })),

  setViewport: (viewport, schedulePersist = false) => {
    set({ viewport });
    if (schedulePersist && get().projectId) {
      get().scheduleSave();
    }
  },

  showToast: (message) => {
    if (toastTimer !== null) window.clearTimeout(toastTimer);
    set({ toast: message });
    toastTimer = window.setTimeout(() => {
      set({ toast: null });
      toastTimer = null;
    }, 2400);
  },

  onNodesChange: (changes) => {
    const state = get();
    const removeChanges = changes.getByType("remove");
    const dimensionChanges = changes.getByType("dimensions");
    const hasRemove = removeChanges.length > 0;
    const hasResizeEnd = dimensionChanges.some((c) => c.resizing === false);

    const nextNodes = changes.applyTo(state.nodes);
    if (hasRemove) {
      const snap = cloneGraphSnapshot(state.nodes, state.edges);
      const removedIds = new Set(removeChanges.map((c) => c.id));
      const nextEdges = state.edges.filter(
        (e) => !removedIds.has(e.source) && !removedIds.has(e.target),
      );
      set({
        nodes: nextNodes,
        edges: nextEdges,
        past: pushPast(state.past, snap),
        future: [],
      });
      get().scheduleSave();
      return;
    }

    set({ nodes: nextNodes });
    if (hasResizeEnd) {
      get().scheduleSave();
    }
  },

  onEdgesChange: (changes) => {
    const state = get();
    const hasRemove = changes.getByType("remove").length > 0;
    const nextEdges = changes.applyTo(state.edges);
    if (hasRemove) {
      const snap = cloneGraphSnapshot(state.nodes, state.edges);
      set({
        edges: nextEdges,
        past: pushPast(state.past, snap),
        future: [],
      });
      get().scheduleSave();
      return;
    }
    set({ edges: nextEdges });
  },

  onNodeDragStart: () => {
    const { nodes, edges } = get();
    dragStartSnapshot = cloneGraphSnapshot(nodes, edges);
  },

  onNodeDragStop: () => {
    if (!dragStartSnapshot) return;
    const snap = dragStartSnapshot;
    dragStartSnapshot = null;
    const { nodes, past } = get();
    if (positionsChanged(snap.nodes, nodes)) {
      set({ past: pushPast(past, snap), future: [] });
      get().scheduleSave();
    }
  },

  onConnect: (connection) => {
    const { nodes, edges, past } = get();
    const check = validateConnection(
      nodes,
      connection.source,
      connection.sourceHandle,
      connection.target,
      connection.targetHandle,
    );
    if (!check.valid) {
      if (check.reason) get().showToast(check.reason);
      return;
    }

    const duplicate = edges.some(
      (e) =>
        e.source === connection.source &&
        e.target === connection.target &&
        (e.sourceHandle ?? null) === (connection.sourceHandle ?? null) &&
        (e.targetHandle ?? null) === (connection.targetHandle ?? null),
    );
    if (duplicate) return;

    const snap = cloneGraphSnapshot(nodes, edges);
    const nextEdges = addEdge<MonaEdge>(
      {
        ...connection,
        type: "typed",
        data: { portType: check.portType },
      },
      edges,
    );
    set({
      edges: nextEdges,
      past: pushPast(past, snap),
      future: [],
    });
    get().scheduleSave();
  },

  addNodes: (newNodes) => {
    if (newNodes.length === 0) return;
    const { nodes, edges, past } = get();
    const snap = cloneGraphSnapshot(nodes, edges);
    const deselected = nodes.map((n) => (n.selected ? { ...n, selected: false } : n));
    const added = newNodes.map((n) => ({ ...n, selected: true }));
    set({
      nodes: [...deselected, ...added],
      past: pushPast(past, snap),
      future: [],
    });
    get().scheduleSave();
  },

  addConnectedNode: (anchorNodeId, anchorPort, targetType) => {
    const { nodes, edges, past } = get();
    const anchor = nodes.find((n) => n.id === anchorNodeId);
    if (!anchor) return;

    const oppositeDir = anchorPort.direction === "output" ? "input" : "output";
    const matchingPort = getPortDef(targetType, null, oppositeDir);
    if (!matchingPort) return;

    const offsetX = anchorPort.direction === "output" ? 360 : -360;
    const newNode = createNode(targetType, {
      x: anchor.position.x + offsetX,
      y: anchor.position.y,
    });

    const source = anchorPort.direction === "output" ? anchorNodeId : newNode.id;
    const sourceHandle = anchorPort.direction === "output" ? anchorPort.id : matchingPort.id;
    const target = anchorPort.direction === "output" ? newNode.id : anchorNodeId;
    const targetHandle = anchorPort.direction === "output" ? matchingPort.id : anchorPort.id;

    const snap = cloneGraphSnapshot(nodes, edges);
    const deselected = nodes.map((n) => (n.selected ? { ...n, selected: false } : n));
    const nextNodes: MonaNode[] = [...deselected, { ...newNode, selected: true }];
    const nextEdges = addEdge<MonaEdge>(
      {
        source,
        sourceHandle,
        target,
        targetHandle,
        type: "typed",
        data: { portType: anchorPort.type === "any" ? matchingPort.type : anchorPort.type },
      },
      edges,
    );

    set({
      nodes: nextNodes,
      edges: nextEdges,
      past: pushPast(past, snap),
      future: [],
    });
    get().scheduleSave();
  },

  deleteSelected: () => {
    const { nodes, edges, past } = get();
    const selectedNodeIds = new Set(nodes.filter((n) => n.selected).map((n) => n.id));
    const hasSelectedEdge = edges.some((e) => e.selected);
    if (selectedNodeIds.size === 0 && !hasSelectedEdge) return;

    const snap = cloneGraphSnapshot(nodes, edges);
    const nextNodes = nodes.filter((n) => !selectedNodeIds.has(n.id));
    const nextEdges = edges.filter(
      (e) => !e.selected && !selectedNodeIds.has(e.source) && !selectedNodeIds.has(e.target),
    );
    set({
      nodes: nextNodes,
      edges: nextEdges,
      past: pushPast(past, snap),
      future: [],
    });
    get().scheduleSave();
  },

  deleteNodeById: (id) => {
    const { nodes, edges, past } = get();
    if (!nodes.some((n) => n.id === id)) return;
    const snap = cloneGraphSnapshot(nodes, edges);
    set({
      nodes: nodes.filter((n) => n.id !== id),
      edges: edges.filter((e) => e.source !== id && e.target !== id),
      past: pushPast(past, snap),
      future: [],
    });
    get().scheduleSave();
  },

  beginNodeEdit: (id) => {
    if (pendingEditSnapshots.has(id)) return;
    const { nodes, edges } = get();
    pendingEditSnapshots.set(id, cloneGraphSnapshot(nodes, edges));
  },

  updateNodeData: (id, patch, options) => {
    const recordHistory = options?.recordHistory ?? false;
    const shouldDirty = options?.markDirty ?? true;
    const { nodes, edges, past } = get();
    const snap = recordHistory ? cloneGraphSnapshot(nodes, edges) : null;
    const nextNodes = nodes.map((node) =>
      node.id === id ? ({ ...node, data: { ...node.data, ...patch } } as MonaNode) : node,
    );
    set({
      nodes: nextNodes,
      ...(snap ? { past: pushPast(past, snap), future: [] } : {}),
    });
    if (shouldDirty) get().scheduleSave();
  },

  commitNodeEdit: (id) => {
    const snap = pendingEditSnapshots.get(id);
    if (!snap) return;
    pendingEditSnapshots.delete(id);
    const { nodes, past } = get();
    const prevNode = snap.nodes.find((n) => n.id === id);
    const currNode = nodes.find((n) => n.id === id);
    if (prevNode && currNode && JSON.stringify(prevNode.data) !== JSON.stringify(currNode.data)) {
      set({ past: pushPast(past, snap), future: [] });
      get().scheduleSave();
    }
  },

  copySelected: () => {
    const { nodes, edges } = get();
    const selectedNodes = nodes.filter((n) => n.selected);
    if (selectedNodes.length === 0) return;
    const ids = new Set(selectedNodes.map((n) => n.id));
    const selectedEdges = edges.filter((e) => ids.has(e.source) && ids.has(e.target));
    set({ clipboard: cloneGraphSnapshot(selectedNodes, selectedEdges) });
    get().showToast(`已复制 ${selectedNodes.length} 个节点`);
  },

  pasteClipboard: () => {
    const { clipboard, nodes, edges, past } = get();
    if (!clipboard || clipboard.nodes.length === 0) return;

    const snap = cloneGraphSnapshot(nodes, edges);
    const idMap = new Map<string, string>();
    const offset = 36;

    const pastedNodes = clipboard.nodes.map((node) => {
      const suffix =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID().slice(0, 8)
          : Math.random().toString(36).slice(2, 10);
      const newId = `${node.type}_${suffix}`;
      idMap.set(node.id, newId);
      return {
        ...node,
        id: newId,
        selected: true,
        position: { x: node.position.x + offset, y: node.position.y + offset },
        data: { ...node.data },
      } as MonaNode;
    });

    const pastedEdges: MonaEdge[] = clipboard.edges
      .map((edge) => {
        const source = idMap.get(edge.source);
        const target = idMap.get(edge.target);
        if (!source || !target) return null;
        return {
          ...edge,
          id: `e_${source}_${target}_${Math.random().toString(36).slice(2, 6)}`,
          source,
          target,
          selected: false,
        } as MonaEdge;
      })
      .filter((e): e is MonaEdge => e !== null);

    // Shift clipboard slightly so repeated Ctrl+V cascades neatly.
    const nextClipboard: GraphSnapshot = {
      nodes: clipboard.nodes.map((n) => ({
        ...n,
        position: { x: n.position.x + offset, y: n.position.y + offset },
      }) as MonaNode),
      edges: clipboard.edges,
    };

    const deselected = nodes.map((n) => (n.selected ? { ...n, selected: false } : n));
    set({
      nodes: [...deselected, ...pastedNodes],
      edges: [...edges, ...pastedEdges],
      clipboard: nextClipboard,
      past: pushPast(past, snap),
      future: [],
    });
    get().scheduleSave();
  },

  duplicateSelected: () => {
    const { nodes } = get();
    if (!nodes.some((n) => n.selected)) return;
    get().copySelected();
    get().pasteClipboard();
  },

  undo: () => {
    const { past, future, nodes, edges } = get();
    if (past.length === 0) return;
    const previous = past[past.length - 1];
    const current = cloneGraphSnapshot(nodes, edges);
    set({
      nodes: previous.nodes,
      edges: previous.edges,
      past: past.slice(0, -1),
      future: [current, ...future].slice(0, MAX_HISTORY),
    });
    get().scheduleSave();
  },

  redo: () => {
    const { past, future, nodes, edges } = get();
    if (future.length === 0) return;
    const next = future[0];
    const current = cloneGraphSnapshot(nodes, edges);
    set({
      nodes: next.nodes,
      edges: next.edges,
      past: pushPast(past, current),
      future: future.slice(1),
    });
    get().scheduleSave();
  },

  scheduleSave: () => {
    if (!get().projectId) return;
    clearSaveTimer();
    set({ saveStatus: "dirty", saveError: null });
    saveTimer = window.setTimeout(() => {
      saveTimer = null;
      void get().saveNow();
    }, AUTOSAVE_DELAY_MS);
  },

  saveNow: async () => {
    clearSaveTimer();
    const { projectId, nodes, edges, viewport } = get();
    if (!projectId) return;

    set({ saveStatus: "saving", saveError: null });
    const canvasJson = serializeCanvasJson(nodes, edges);
    const viewportJson = JSON.stringify({
      x: Math.round(viewport.x * 100) / 100,
      y: Math.round(viewport.y * 100) / 100,
      zoom: Math.round(viewport.zoom * 1000) / 1000,
    });
    const coverPath = deriveProjectCover(nodes);

    try {
      const updatedAt = await saveProjectCanvas({
        id: projectId,
        canvasJson,
        viewportJson,
        schemaVersion: CURRENT_CANVAS_SCHEMA_VERSION,
        coverPath,
      });
      if (get().projectId === projectId) {
        set({ saveStatus: "saved", lastSavedAt: updatedAt, saveError: null });
        useProjectStore.getState().updateSummaryMeta(projectId, {
          nodeCount: nodes.length,
          edgeCount: edges.length,
          coverPath,
          updatedAt,
        });
      }
    } catch (err) {
      if (get().projectId === projectId) {
        set({ saveStatus: "error", saveError: String(err) });
      }
    }
  },
}));
