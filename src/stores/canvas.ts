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
  stripNodeEphemeral,
  stripEdgeEphemeral,
  deriveProjectCover,
  parseCanvasJson,
  parseViewportJson,
  serializeCanvasJson,
} from "@/lib/canvas-schema";
import { arrange, bounds, groupMembers, refreshGroups, wrapGroup, type Layout } from "@/lib/canvas-geometry";
import { aspectRatio, createNode, mediaWidth, numberTitle } from "@/lib/node-factory";
import { saveProjectCanvas, saveProjectViewport } from "@/lib/ipc";
import { arePortsCompatible, NODE_PORTS, planConnection } from "@/lib/ports";
import { useProjectStore } from "@/stores/project";
import type { Bookmark, MonaEdge, MonaNode, MonaNodeType, PortDef, ProjectDetail, Storyboard, StoryPlan } from "@/types/canvas";

export type SaveStatus = "idle" | "dirty" | "saving" | "saved" | "error";
export type InteractionMode = "select" | "pan";

interface GraphSnapshot {
  nodes: MonaNode[];
  edges: MonaEdge[];
}

const MAX_HISTORY = 60;
// The store and React Flow replace changed objects. Reuse detached, transient-
// free history entries for every unchanged object, including across undo/redo.
function cachedCopy<T extends object>(strip: (item: T) => T) {
  const cache = new WeakMap<T, T>();
  return (item: T) => {
    const previous = cache.get(item);
    if (previous) return previous;
    const entry = strip(item);
    cache.set(item, entry);
    cache.set(entry, entry);
    return entry;
  };
}
const copyNode = cachedCopy(stripNodeEphemeral);
const copyEdge = cachedCopy(stripEdgeEphemeral);
function cloneGraphSnapshot(nodes: MonaNode[], edges: MonaEdge[]): GraphSnapshot {
  return {nodes:nodes.map(copyNode), edges:edges.map(copyEdge)};
}
const AUTOSAVE_DELAY_MS = 800;

let saveTimer: number | null = null;

let toastTimer: number | null = null;
let dragStartSnapshot: GraphSnapshot | null = null;
const resizeStartSnapshots = new Map<string, GraphSnapshot>();
let dragMembers = new Map<string, MonaNode>();
const pendingEdits = new Map<string, { before: MonaNode; keys: Set<string> }>();
let session = 0;
let saveChain = Promise.resolve(true);

function debounceSave() {
  clearSaveTimer();
  saveTimer = window.setTimeout(() => void useCanvasStore.getState().saveNow(), AUTOSAVE_DELAY_MS);
}

function clearSaveTimer(): void {
  if (saveTimer !== null) {
    window.clearTimeout(saveTimer);
    saveTimer = null;
  }
}

function pushPast(past: GraphSnapshot[], snap: GraphSnapshot): GraphSnapshot[] {
  // A concurrent action (e.g. a finished import) must not capture drafts.
  // Snapshots are detached from live nodes, so restore only uncommitted fields.
  for (const [id, { before, keys }] of pendingEdits) {
    if (!keys.size) continue;
    const index = snap.nodes.findIndex(n => n.id === id && n.type === before.type);
    if (index === -1) continue;
    const node = stripNodeEphemeral(snap.nodes[index]);
    snap.nodes[index] = node;
    for (const key of keys) {
      if (Object.hasOwn(before.data, key)) node.data[key] = before.data[key];
      else delete node.data[key];
    }
    if (keys.has("size") && (node.type === "image" || node.type === "video")) {
      node.style = { ...node.style, width: before.style?.width };
    }
  }
  const next = [...past, snap];
  return next.length > MAX_HISTORY ? next.slice(next.length - MAX_HISTORY) : next;
}

function positionsChanged(before: MonaNode[], after: MonaNode[]): boolean {
  if (before.length !== after.length) return true;
  const map = new Map(before.map((n) => [n.id, n.position]));
  for (const node of after) {
    const prev = map.get(node.id);
    if (!prev || prev.x !== node.position.x || prev.y !== node.position.y) {
      return true;
    }
  }
  return false;
}

function nodeGeometryChanged(before: MonaNode, after: MonaNode): boolean {
  return JSON.stringify(before.style ?? null) !== JSON.stringify(after.style ?? null)
    || before.width !== after.width
    || before.height !== after.height;
}

function selectedSnapshot(nodes: MonaNode[], edges: MonaEdge[]) {
  const selected = nodes.filter((node) => node.selected);
  if (!selected.length) return null;
  const ids = new Set(selected.map((node) => node.id));
  for (const id of groupMembers(nodes,ids).keys()) ids.add(id);
  return cloneGraphSnapshot(nodes.filter(n => ids.has(n.id)), edges.filter((edge) => ids.has(edge.source) && ids.has(edge.target)));
}

interface CanvasState {
  projectId: string | null;
  storyboard?: Storyboard;
  cover?: { assetId:string;thumbPath:string };
  storyPlan?: StoryPlan;
  setStoryPlan: (plan: StoryPlan) => void;
  applyPrompts: (ids: string[], prompt: string) => void;
  bookmarks: Bookmark[];
  setBookmarks: (items: Bookmark[]) => void;
  arrange: (mode: Layout, selection: boolean) => void;
  groupSelection: () => void;
  setStoryboard: (board: Storyboard) => void;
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
  hasPendingViewportSave: boolean;
  toast: string | null;

  loadProject: (detail: ProjectDetail) => void;
  reset: () => void;
  setInteractionMode: (mode: InteractionMode) => void;
  toggleMinimap: () => void;
  setViewport: (viewport: Viewport, schedulePersist?: boolean) => void;
  selectAll: () => void;
  clearSelection: () => void;
  showToast: (message: string) => void;

  // React Flow handlers
  onNodesChange: (changes: NodeChangeset<MonaNode>) => void;
  onEdgesChange: (changes: EdgeChangeset<MonaEdge>) => void;
  onNodeDragStart: (nodeId?: string, moving?: string[]) => void;
  onNodeDragStop: () => void;
  onNodeResizeStart: (id: string) => void;
  onNodeResizeEnd: (id: string) => void;
  onConnect: (connection: Connection) => void;

  // Discrete mutations
  addNodes: (newNodes: MonaNode[]) => void;
  insertWorkflow: (graph: GraphSnapshot, groupsOnly?: boolean) => void;
  addConnectedNode: (anchorNodeId: string, anchorPort: PortDef, target: MonaNodeType | MonaNode, drop?: MonaNode["position"]) => void;
  setMediaNode: (id: string, replacement: MonaNode) => void;
  disconnect: (edgeId: string) => void;
  selectNode: (id: string) => void;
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
  pasteClipboard: (duplicate?: boolean) => void;
  duplicateSelected: () => void;

  // History
  undo: () => void;
  redo: () => void;

  // Persistence
  scheduleSave: () => void;
  saveNow: () => Promise<boolean>;
}

export const useCanvasStore = create<CanvasState>((set, get) => ({
  projectId: null,
  bookmarks: [],
  setBookmarks: bookmarks => { set({bookmarks}); get().scheduleSave(); },
  setStoryPlan: storyPlan => { set({storyPlan}); get().scheduleSave(); },
  applyPrompts: (ids, prompt) => {
    const { nodes, edges, past } = get();
    const selected = new Set(ids);
    const next = nodes.map(n => selected.has(n.id) && (n.type === "image" || n.type === "video" || n.type === "llm")
      ? { ...n, data: { ...n.data, prompt } } : n);
    set({ nodes: next, past: pushPast(past, cloneGraphSnapshot(nodes, edges)), future: [] });
    get().scheduleSave();
  },
  arrange: (mode, selection) => {
    const { nodes,edges,past } = get();
    const next = arrange(nodes,mode,selection);
    if (!positionsChanged(nodes,next)) return;
    set({ nodes: refreshGroups(next), past: pushPast(past,cloneGraphSnapshot(nodes,edges)), future: [] });
    get().scheduleSave();
  },
  groupSelection: () => {
    const { nodes,edges,past } = get();
    const children = nodes.filter(n => n.selected && n.type !== "group");
    if (!children.length) return get().showToast("请先选中要分组的节点");
    const ids = new Set(children.map(n => n.id));
    const remaining = nodes.flatMap((n): MonaNode[] => {
      if (n.type !== "group" || !n.data.members) return [n];
      const members = n.data.members.filter(id => !ids.has(id));
      return members.length ? [{...n,data:{...n.data,members}}] : [];
    });
    const group = wrapGroup(numberTitle(createNode("group",children[0].position),nodes),children);
    set({nodes:[...refreshGroups(remaining).map(n => n.selected ? {...n,selected:false} : n),{...group,selected:true}],
      past:pushPast(past,cloneGraphSnapshot(nodes,edges)),future:[]});
    get().scheduleSave();
  },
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
  hasPendingViewportSave: false,
  toast: null,

  loadProject: (detail) => {
    let repaired = 0;
    const doc = parseCanvasJson(detail.canvasJson, count => { repaired = count; });
    if (detail.schemaVersion > CURRENT_CANVAS_SCHEMA_VERSION) throw new Error("请升级应用后再打开此项目");
    clearSaveTimer();
    session++;
    dragStartSnapshot = null;
    dragMembers.clear();
    resizeStartSnapshots.clear();
    pendingEdits.clear();
    const viewport = parseViewportJson(detail.viewportJson);
    set({
      projectId: detail.id,
      cover:doc.cover,
      storyboard: doc.storyboard,
      storyPlan: doc.storyPlan,
      bookmarks: doc.bookmarks ?? [],
      nodes: doc.nodes,
      edges: doc.edges,
      viewport,
      past: [],
      future: [],
      saveStatus: "saved",
      saveError: null,
      lastSavedAt: detail.updatedAt,
      hasPendingViewportSave: false,
      clipboard: null,
      toast: null,
    });
    if (repaired) get().showToast(`已修复 ${repaired} 个节点的异常坐标，请检查布局`);
  },

  reset: () => {
    clearSaveTimer();
    session++;
    dragStartSnapshot = null;
    dragMembers.clear();
    resizeStartSnapshots.clear();
    pendingEdits.clear();
    set({
      projectId: null,
      storyboard: undefined,
      cover:undefined,
      storyPlan: undefined,
      bookmarks: [],
      nodes: [],
      edges: [],
      viewport: { x: 0, y: 0, zoom: 1 },
      past: [],
      future: [],
      saveStatus: "idle",
      saveError: null,
      lastSavedAt: null,
      hasPendingViewportSave: false,
      clipboard: null,
      toast: null,
    });
  },

  setStoryboard: (storyboard) => {
    set({ storyboard });
    get().scheduleSave();
  },
  setInteractionMode: (interactionMode) => set({ interactionMode }),
  toggleMinimap: () => set((s) => ({ showMinimap: !s.showMinimap })),
  selectAll: () => set((state) => ({ nodes: state.nodes.map((node) => ({ ...node, selected: true })) })),
  selectNode: (id) => set(({ nodes, edges }) => ({
    nodes: nodes.map(n => !!n.selected === (n.id === id) ? n : { ...n, selected: n.id === id }),
    edges: edges.map(e => e.selected ? { ...e, selected: false } : e),
  })),
  clearSelection: () =>
    set((state) => ({
      nodes: state.nodes.map((node) => ({ ...node, selected: false })),
      edges: state.edges.map((edge) => ({ ...edge, selected: false })),
    })),

  setViewport: (viewport, schedulePersist = false) => {
    const prev = get().viewport;
    if (prev.x === viewport.x && prev.y === viewport.y && prev.zoom === viewport.zoom) return;
    if (schedulePersist && get().projectId) {
      set({ viewport, hasPendingViewportSave: true });
      if (saveTimer === null) debounceSave();
    } else set({ viewport });
  },

  showToast: (message) => {
    if (toastTimer !== null) window.clearTimeout(toastTimer);
    set({ toast: message });
    toastTimer = window.setTimeout(() => {
      set({ toast: null });
      toastTimer = null;
    }, Math.min(9000, Math.max(2400, message.length * 120)));
  },

  onNodesChange: (changes) => {
    const state = get();
    const removeChanges = changes.getByType("remove");
    const positionChanges = changes.getByType("position");
    const hasRemove = removeChanges.length > 0;
    const hasKeyboardPositionChange =
      dragStartSnapshot === null && resizeStartSnapshots.size === 0 &&
      positionChanges.length > 0 &&
      positionChanges.every((c) => c.dragging !== true);

    let nextNodes = changes.applyTo(state.nodes);
    if (positionChanges.length && !resizeStartSnapshots.size) {
      const members = dragStartSnapshot ? dragMembers : groupMembers(state.nodes, new Set(positionChanges.map((c) => c.id)));
      if (members.size) {
        const original = new Map((dragStartSnapshot?.nodes ?? state.nodes).map((n) => [n.id, n.position]));
        const next = new Map(nextNodes.map((n) => [n.id, n.position]));
        nextNodes = nextNodes.map((node) => {
          const group = members.get(node.id);
          const start = original.get(node.id);
          const end = group && next.get(group.id);
          if (!group || !start || !end) return node;
          return { ...node, position: {
            x: start.x + end.x - group.position.x, y: start.y + end.y - group.position.y,
          } };
        });
      }
    }
    if (hasRemove) {
      const snap = cloneGraphSnapshot(state.nodes, state.edges);
      const removedIds = new Set(removeChanges.map((c) => c.id));
      const nextEdges = state.edges.filter(
        (e) => !removedIds.has(e.source) && !removedIds.has(e.target),
      );
      set({
        nodes: refreshGroups(nextNodes),
        edges: nextEdges,
        past: pushPast(state.past, snap),
        future: [],
      });
      get().scheduleSave();
      return;
    }

    if (hasKeyboardPositionChange && positionsChanged(state.nodes, nextNodes)) {
      set({
        nodes: refreshGroups(nextNodes),
        past: pushPast(state.past, cloneGraphSnapshot(state.nodes, state.edges)),
        future: [],
      });
      get().scheduleSave();
      return;
    }
    set({ nodes: nextNodes });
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

  onNodeDragStart: (nodeId, moving) => {
    const { nodes, edges } = get();
    dragStartSnapshot = cloneGraphSnapshot(nodes, edges);
    dragMembers = groupMembers(nodes, new Set(moving ?? (nodeId ? [nodeId] : [])));
  },

  onNodeDragStop: () => {
    if (!dragStartSnapshot) return;
    const snap = dragStartSnapshot;
    dragStartSnapshot = null;
    dragMembers.clear();
    const { nodes, past } = get();
    if (positionsChanged(snap.nodes, nodes)) {
      set({ nodes: refreshGroups(nodes), past: pushPast(past, snap), future: [] });
      get().scheduleSave();
    }
  },

  onNodeResizeStart: (id) => {
    const { nodes, edges } = get();
    if (!nodes.some((node) => node.id === id)) return;
    resizeStartSnapshots.set(id, cloneGraphSnapshot(nodes, edges));
  },

  onNodeResizeEnd: (id) => {
    const snap = resizeStartSnapshots.get(id);
    resizeStartSnapshots.delete(id);
    if (!snap) return;
    const { nodes, past } = get();
    const before = snap.nodes.find((node) => node.id === id);
    const after = nodes.find((node) => node.id === id);
    if (before && after && nodeGeometryChanged(before, after)) {
      const resized = after.type==="group" ? nodes.map(n=>n.id===id&&n.type==="group"
        ? {...n,data:{...n.data,members:undefined}} : n) : refreshGroups(nodes);
      set({nodes:resized, past: pushPast(past, snap), future: [] });
      get().scheduleSave();
    }
  },

  onConnect: (connection) => {
    const { nodes, edges, past } = get();
    const check = planConnection(nodes, edges, connection);
    if (!check.valid) {
      if (check.reason) get().showToast(check.reason);
      return;
    }

    const snap = cloneGraphSnapshot(nodes, edges);
    const nextEdges = addEdge<MonaEdge>(
      {
        ...connection,
        targetHandle: check.targetHandle,
        type: "typed",
        data: { portType: check.portType },
      },
      check.edges,
    );
    set({
      edges: nextEdges,
      past: pushPast(past, snap),
      future: [],
    });
    get().scheduleSave();
  },

  insertWorkflow: (graph, groupsOnly = false) => {
    const { nodes, edges, past } = get();
    set({
      nodes: [...nodes.map(n => n.selected ? { ...n, selected: false } : n),
        ...graph.nodes.map(n => ({ ...n, selected: !groupsOnly || n.type === "group" }))],
      edges: [...edges.map(e => e.selected ? { ...e, selected: false } : e), ...graph.edges],
      past: pushPast(past, cloneGraphSnapshot(nodes, edges)),
      future: [],
    });
    get().scheduleSave();
  },

  addNodes: (newNodes) => {
    if (newNodes.length === 0) return;
    const { nodes, edges, past } = get();
    const snap = cloneGraphSnapshot(nodes, edges);
    const deselected = nodes.map((n) => (n.selected ? { ...n, selected: false } : n));
    const added: MonaNode[] = [];
    for (const n of newNodes) added.push({ ...numberTitle(n, [...nodes, ...added]), selected: true });
    set({
      nodes: [...deselected, ...added],
      past: pushPast(past, snap),
      future: [],
    });
    get().scheduleSave();
  },

  disconnect: (edgeId) => {
    const { nodes, edges, past } = get();
    if (!edges.some(e => e.id === edgeId)) return;
    set({ edges: edges.filter(e => e.id !== edgeId), past: pushPast(past, cloneGraphSnapshot(nodes, edges)), future: [] });
    get().scheduleSave();
  },

  // Upload and generation share a card, but the execution graph distinguishes
  // an asset source from a job. Keep its identity and every outgoing edge.
  setMediaNode: (id, replacement) => {
    const { nodes, edges, past } = get();
    const before = nodes.find(n => n.id === id);
    if (!before || !before.type || !replacement.type ||
        !["image", "video", "imageInput", "videoInput", "audioInput"].includes(before.type) ||
        before.type.replace("Input", "") !== replacement.type.replace("Input", "")) return;
    if (replacement.type.endsWith("Input") && edges.some(e => e.target === id)) {
      get().showToast("请先断开上游连线，或在下方添加参考素材");
      return;
    }
    const next = { ...replacement, id, position: before.position, style: before.style,
      selected: before.selected, data: { ...replacement.data, title: before.data.title } } as MonaNode;
    set({ nodes: nodes.map(n => n.id === id ? next : n), past: pushPast(past, cloneGraphSnapshot(nodes, edges)), future: [] });
    get().scheduleSave();
  },

  addConnectedNode: (anchorNodeId, anchorPort, candidate, drop) => {
    const { nodes, edges, past } = get();
    const anchor = nodes.find((n) => n.id === anchorNodeId);
    if (!anchor) return;

    const targetType = typeof candidate === "string" ? candidate : candidate.type;
    if (!targetType) return;
    const oppositeDir = anchorPort.direction === "output" ? "input" : "output";
    const matchingPort = NODE_PORTS[targetType].find((p) =>
      p.direction === oppositeDir && arePortsCompatible(p.type, anchorPort.type));
    if (!matchingPort) return;

    const attaching = typeof candidate !== "string";
    const newNode = attaching ? { ...candidate } : numberTitle(createNode(targetType, anchor.position), nodes);
    const offsetX = anchorPort.direction === "output" ? Number(anchor.style?.width) + 128 : -Number(newNode.style?.width) - 128;
    const x = anchor.position.x + (offsetX || (anchorPort.direction === "output" ? 420 : -420));
    let y = anchor.position.y;
    const box = bounds(newNode);
    for (const other of nodes.filter(n => n.type !== "group").map(bounds).sort((a,b) => a.y - b.y)) {
      if (x < other.x + other.width + 32 && x + box.width + 32 > other.x &&
          y < other.y + other.height + 64 && y + box.height + 64 > other.y) {
        y = other.y + Math.max(202, other.height) + 64;
      }
    }
    newNode.position = drop ? { x:drop.x - (anchorPort.direction === "input" ? box.width : 0), y:drop.y-box.height/2 } : { x, y };

    const source = anchorPort.direction === "output" ? anchorNodeId : newNode.id;
    const sourceHandle = anchorPort.direction === "output" ? anchorPort.id : matchingPort.id;
    const target = anchorPort.direction === "output" ? newNode.id : anchorNodeId;
    const targetHandle = anchorPort.direction === "output" ? matchingPort.id : anchorPort.id;

    const snap = cloneGraphSnapshot(nodes, edges);
    const deselected = nodes.map((n) => (n.selected ? { ...n, selected: false } : n));
    const parent = groupMembers(nodes,new Set(nodes.filter(n => n.type==="group").map(n => n.id))).get(anchorNodeId);
    const nextNodes: MonaNode[] = [...(attaching ? nodes : deselected), { ...newNode, selected: !attaching }];
    if (parent) {
      const ids = groupMembers(nodes,new Set([parent.id]));
      nextNodes[nodes.indexOf(parent)] = wrapGroup({...parent,selected:false},[...nodes.filter(n => ids.has(n.id)),newNode]);
    }
    const check = planConnection(nextNodes, edges, { source, sourceHandle, target, targetHandle });
    if (!check.valid) {
      if (check.reason) get().showToast(check.reason);
      return;
    }
    const nextEdges = addEdge<MonaEdge>(
      {
        source,
        sourceHandle,
        target,
        targetHandle: check.targetHandle,
        type: "typed",
        data: { portType: check.portType },
      },
      check.edges,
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
    const nextNodes = refreshGroups(nodes.filter((n) => !selectedNodeIds.has(n.id)));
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
      nodes: refreshGroups(nodes.filter((n) => n.id !== id)),
      edges: edges.filter((e) => e.source !== id && e.target !== id),
      past: pushPast(past, snap),
      future: [],
    });
    get().scheduleSave();
  },

  beginNodeEdit: (id) => {
    if (pendingEdits.has(id)) return;
    const before = get().nodes.find(n => n.id === id);
    if (before) pendingEdits.set(id, { before, keys: new Set() });
  },

  updateNodeData: (id, patch, options) => {
    const recordHistory = options?.recordHistory ?? false;
    const shouldDirty = options?.markDirty ?? true;
    const { nodes, edges, past } = get();
    if (!nodes.some((node) => node.id === id)) return;
    const snap = recordHistory ? cloneGraphSnapshot(nodes, edges) : null;
    const edit = pendingEdits.get(id);
    if (edit && !recordHistory) {
      for (const key of Object.keys(patch)) edit.keys.add(key);
    }
    const nextNodes = nodes.map((node) => {
      if (node.id !== id) return node;
      const next = { ...node, data: { ...node.data, ...patch } } as MonaNode;
      if (typeof patch.size === "string" && (node.type === "image" || node.type === "video")) {
        const ratio = aspectRatio(patch.size) ?? (node.type === "video" ? 16 / 9 : 1);
        next.style = { ...node.style, width: mediaWidth(ratio) };
      }
      return next;
    });
    set({
      nodes: nextNodes,
      ...(snap ? { past: pushPast(past, snap), future: [] } : {}),
    });
    if (shouldDirty) get().scheduleSave();
  },

  commitNodeEdit: (id) => {
    const edit = pendingEdits.get(id);
    if (!edit) return;
    const { nodes, edges, past } = get();
    const current = nodes.find(n => n.id === id && n.type === edit.before.type);
    const changed = current && [...edit.keys].some(key =>
      JSON.stringify(edit.before.data[key]) !== JSON.stringify(current.data[key]));
    const history = changed ? pushPast(past, cloneGraphSnapshot(nodes, edges)) : null;
    pendingEdits.delete(id);
    if (!history) return;
    set({ past: history, future: [] });
    get().scheduleSave();
  },

  copySelected: () => {
    const { nodes, edges } = get();
    const clipboard = selectedSnapshot(nodes, edges);
    if (!clipboard) return;
    set({ clipboard });
    get().showToast(`已复制 ${clipboard.nodes.length} 个节点`);
  },

  duplicateSelected: () => get().pasteClipboard(true),

  pasteClipboard: (duplicate = false) => {
    const { nodes, edges, past } = get();
    const clipboard = duplicate ? selectedSnapshot(nodes, edges) : get().clipboard;
    if (!clipboard) return;
    const snap = cloneGraphSnapshot(nodes, edges);
    const idMap = new Map<string, string>();
    const group = clipboard.nodes.find(n => n.type === "group");
    let offset = group ? 0 : 36;
    if (group && nodes.length) {
      const right = Math.max(...nodes.map(bounds).map(b => b.x + b.width));
      offset = right + 96 - Math.min(...clipboard.nodes.map(n => n.position.x));
    }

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
        position: { x: node.position.x + offset, y: node.position.y + (group ? 0 : offset) },
        data: { ...node.data },
      } as MonaNode;
    });

    for (const node of pastedNodes) {
      if (node.type === "video" && node.data.promptBindings) {
        node.data.promptBindings = Object.fromEntries(Object.entries(node.data.promptBindings)
          .flatMap(([key, source]) => idMap.has(source) ? [[key, idMap.get(source)!]] : []));
      }
      if (node.type !== "group") continue;
      delete node.data.storyRowId;
      if (node.data.members) node.data.members = node.data.members.flatMap(id => idMap.get(id) ?? []);
      const match = /^(.*?)(\d+)$/.exec(node.data.title);
      if (match && match[2].length < 15) {
        let i = Number(match[2]);
        do { node.data.title = match[1]+String(++i).padStart(match[2].length,"0"); }
        while (nodes.some(n => n.data.title === node.data.title));
      }
    }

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
      ...(duplicate || group ? {} : { clipboard: nextClipboard }),
      past: pushPast(past, snap),
      future: [],
    });
    get().scheduleSave();
  },

  undo: () => {
    const { past, future, nodes, edges } = get();
    if (past.length === 0) return;
    const previous = past[past.length - 1];
    const current = cloneGraphSnapshot(nodes, edges);
    pendingEdits.clear();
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
    pendingEdits.clear();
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
    set({ saveStatus: "dirty", saveError: null });
    debounceSave();
  },

  // Include edits made during IPC before allowing navigation or window close.
  saveNow: () => {
    const owner = session;
    const drain = async () => {
      while (owner === session) {
        clearSaveTimer();
        const { projectId, nodes, edges, storyboard, bookmarks, storyPlan, viewport, saveStatus, hasPendingViewportSave } = get();
        if (!projectId) return true;
        const content = saveStatus === "dirty" || saveStatus === "error";
        if (!content && !hasPendingViewportSave) return true;
        const viewportJson = JSON.stringify(viewport);
        try {
          if (content) {
            set({ saveStatus: "saving", saveError: null });
            const cover=get().cover;
            const coverPath = cover?.thumbPath ?? deriveProjectCover(nodes);
            const updatedAt = await saveProjectCanvas({
              id: projectId, canvasJson: serializeCanvasJson(nodes, edges, storyboard, bookmarks, storyPlan,cover), viewportJson,
              schemaVersion: CURRENT_CANVAS_SCHEMA_VERSION, coverPath,
            });
            if (session !== owner) return false;
            set({
              saveStatus: get().saveStatus === "dirty" ? "dirty" : "saved",
              lastSavedAt: updatedAt, saveError: null,
              hasPendingViewportSave: get().viewport !== viewport,
            });
            useProjectStore.getState().updateSummaryMeta(projectId, {
              nodeCount: nodes.length, edgeCount: edges.length, coverPath, updatedAt,
            });
          } else {
            await saveProjectViewport({ id: projectId, viewportJson });
            if (session !== owner) return false;
            set({ hasPendingViewportSave: get().viewport !== viewport });
          }
        } catch (err) {
          if (session !== owner) return false;
          if (content) set({ saveStatus: "error", saveError: String(err) });
          else if (get().saveStatus === "dirty") continue;
          get().showToast(`保存失败，请重试：${String(err)}`);
          return false;
        }
      }
      return false;
    };
    saveChain = saveChain.then(drain, drain);
    return saveChain;
  },
}));
