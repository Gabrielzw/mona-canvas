import { listen } from "@tauri-apps/api/event";
import { ask } from "@tauri-apps/plugin-dialog";
import { useEffect } from "react";
import { create } from "zustand";
import { ai, type Output, type ProviderSettings, type Task, type Review } from "@/lib/ai";
import { flushCanvasWithImports } from "@/lib/import-media";
import { library, type ReferenceCard, type Asset } from "@/lib/library";
import { useCanvasStore } from "@/stores/canvas";
import { groupByNode, indexOutputs, mergeEvents, replaceHistory, type Index } from "@/lib/task-index";

interface Runtime extends Index {
  workflow?: Review;
  reviewError?: string;
  cards: ReferenceCard[];
  globalImages: Asset[];
  paused: boolean;
  batchScope?: string[];
  review?: { project: string; ids: string[] };
  setupNodeId?: string;
  favorites: string[];
  hoverId?: string;
  defaults?: ProviderSettings;
  sites: ProviderSettings[];
}
const emptyIndex = () => ({ tasks: [], tasksByNodeId: new Map<string, Task[]>(), ...indexOutputs([]) });
export const useTasks = create<Runtime>(() => ({
  ...emptyIndex(),
  sites: [],
  favorites: [],
  cards: [],
  globalImages: [],
  paused: false,
}));
const noTasks: Task[] = [];
const noOutputs: Output[] = [];
export const useNodeTasks = (id: string) => useTasks((s) => s.tasksByNodeId.get(id) ?? noTasks);
export const useHistory = (id?: string) =>
  useTasks((s) => (id ? (s.outputsByNodeId.get(id) ?? noOutputs) : noOutputs));

export function updateSites(sites: ProviderSettings[]) {
  useTasks.setState({ sites, defaults: sites[0] });
}

function report(err: unknown) {
  useCanvasStore.getState().showToast(String(err));
}

let version = 0;
export async function loadOutputs(projectId: string) {
  const request = ++version;
  const outputs = await ai.outputs(projectId);
  if (version === request && useCanvasStore.getState().projectId === projectId)
    useTasks.setState(indexOutputs(outputs));
}

const pendingHistory = new Map<string, symbol>();
export async function loadHistory(nodeId: string, more = false) {
  const project = useCanvasStore.getState().projectId;
  if (!project) return;
  const token = Symbol();
  pendingHistory.set(nodeId, token);
  const current = useTasks.getState().outputsByNodeId.get(nodeId);
  try {
    const history = await ai.outputs(project, nodeId, Math.max(8, current?.length ?? 0) + (more ? 24 : 0));
    if (project !== useCanvasStore.getState().projectId || pendingHistory.get(nodeId) !== token) return;
    if (current !== useTasks.getState().outputsByNodeId.get(nodeId)) {
      await loadHistory(nodeId, more);
      return;
    }
    useTasks.setState((s) => replaceHistory(s, nodeId, history));
  } catch (e) {
    report(e);
  } finally {
    if (pendingHistory.get(nodeId) === token) pendingHistory.delete(nodeId);
  }
}

export function useTaskEvents(projectId: string | null) {
  const saved = useCanvasStore((s) => s.lastSavedAt);
  const outputs = useTasks((s) => s.outputs);
  const scope = useTasks((s) => s.batchScope);
  const sites = useTasks((s) => s.sites);
  const cards = useTasks((s) => s.cards);
  useEffect(() => {
    if (!projectId) return;
    let live = true;
    if (scope) useTasks.setState({ workflow: undefined, reviewError: undefined });
    const timer = window.setTimeout(
      async () => {
        try {
          if (scope && !(await flushCanvasWithImports())) throw Error("画布未保存");
          if (!live) return;
          const workflow = await ai.review(projectId);
          if (live) useTasks.setState({ workflow, reviewError: undefined });
        } catch (err) {
          if (live) useTasks.setState({ workflow: undefined, reviewError: String(err) });
        }
      },
      scope ? 40 : 240,
    );
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [projectId, saved, outputs, scope, sites, cards]);
  useEffect(() => {
    if (!projectId) return;
    let disposed = false;
    let loading = true;
    const changed = new Map<string, Task>();
    useTasks.setState({
      workflow: undefined,
      reviewError: undefined,
      ...emptyIndex(),
      favorites: [],
      hoverId: undefined,
      setupNodeId: undefined,
      paused: false,
      batchScope: undefined,
    });
    let timer: number | undefined;
    const flush = () => {
      timer = undefined;
      if (disposed || !changed.size) return;
      const events = [...changed.values()];
      changed.clear();
      useTasks.setState((s) => mergeEvents(s, events));
      for (const event of events) if (event.status === "succeeded" && !event.output) void loadHistory(event.nodeId);
    };
    void ai
      .paused(projectId)
      .then((paused) => {
        if (!disposed) useTasks.setState({ paused });
      })
      .catch(report);
    void library
      .cards()
      .then(async (rows) => {
        if (disposed) return;
        const cards = rows ?? [];
        useTasks.setState({ cards, globalImages: [] });
        if (!cards.some((c) => c.images.some(Boolean))) return;
        const images = await library.list(null);
        if (!disposed) useTasks.setState({ globalImages: images.filter((a) => a.kind === "image") });
      })
      .catch(report);
    void library
      .favorites(projectId)
      .then((favorites) => {
        if (!disposed) useTasks.setState({ favorites });
      })
      .catch(report);
    const listener = listen<Task>("task-changed", ({ payload }) => {
      if (disposed || payload.projectId !== projectId) return;
      if (changed.get(payload.id)?.finishedAt && !payload.finishedAt) return;
      changed.set(payload.id, payload);
      if (!loading && timer === undefined) timer = window.setTimeout(flush, 40);
    });
    void listener
      .then(async () => {
        if (disposed) return;
        const [tasks] = await Promise.all([ai.tasks(projectId), loadOutputs(projectId)]);
        if (disposed) return;
        const review = useTasks.getState().review;
        if (review?.project === projectId) {
          useTasks.setState({ batchScope: review.ids, review: undefined });
        }
        loading = false;
        useTasks.setState({ tasks, tasksByNodeId: groupByNode(tasks) });
        flush();
      })
      .catch((err) => {
        if (!disposed) {
          loading = false;
          flush();
          report(err);
        }
      });
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      pendingHistory.clear();
      ++version;
      void listener.then(
        (off) => off(),
        () => {},
      );
    };
  }, [projectId]);
}

export async function toggleLock(output: Output) {
  const project = useCanvasStore.getState().projectId;
  if (!project) return;
  try {
    await ai.lock(project, output.id, !output.params.locked);
    if (project === useCanvasStore.getState().projectId) await loadHistory(output.nodeId);
  } catch (e) {
    report(e);
  }
}

// Load the provider used by the editor only when a generator is selected.
export function useDefaultModel(kind: Exclude<Task["kind"], "frame">) {
  const defaults = useTasks((s) => s.defaults);
  useEffect(() => {
    if (defaults) return;
    let active = true;
    void ai
      .providers()
      .then((rows) => {
        if (active) updateSites(rows.map((row) => row.settings));
      })
      .catch(report);
    return () => {
      active = false;
    };
  }, [defaults]);
  return defaults?.[kind];
}

export async function runNode(nodeId: string, downstream = false, members?: string[]) {
  const { projectId, showToast } = useCanvasStore.getState();
  if (!projectId) return;
  if (members) {
    if (!members.length) return showToast("组内没有可运行的节点");
    useTasks.setState({ batchScope: members });
    return;
  }
  if (downstream) {
    const { nodes, edges } = useCanvasStore.getState();
    const scope = new Set([nodeId]);
    for (const id of scope) for (const e of edges) if (e.source === id) scope.add(e.target);
    if (nodes.filter((n) => scope.has(n.id) && ["llm", "image", "video", "frame"].includes(n.type!)).length > 1) {
      useTasks.setState({ batchScope: [...scope] });
      return;
    }
  }
  try {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    if (!(await flushCanvasWithImports()) || useCanvasStore.getState().projectId !== projectId) return;
    useTasks.setState({ setupNodeId: undefined });
    const count = await ai.run(projectId, nodeId, downstream);
    showToast(`已加入 ${count} 个任务`);
  } catch (err) {
    if (/API Key|密钥/i.test(String(err))) useTasks.setState({ setupNodeId: nodeId });
    report(err);
  }
}

export async function chooseOutput(id: string) {
  const { projectId } = useCanvasStore.getState();
  if (!projectId) return;
  try {
    await ai.select(projectId, id);
    const node = useTasks.getState().outputs.find((o) => o.id === id)?.nodeId;
    if (node && projectId === useCanvasStore.getState().projectId) await loadHistory(node);
  } catch (err) {
    report(err);
  }
}

export async function removeOutput(id: string) {
  const { projectId } = useCanvasStore.getState();
  if (!projectId) return;
  try {
    await ai.remove(projectId, id);
    const node = useTasks.getState().outputs.find((o) => o.id === id)?.nodeId;
    if (node && projectId === useCanvasStore.getState().projectId) await loadHistory(node);
  } catch (err) {
    report(err);
  }
}

export async function toggleFavorite(id: string) {
  const { projectId } = useCanvasStore.getState();
  if (!projectId) return;
  const favorite = !useTasks.getState().favorites.includes(id);
  try {
    await library.favorite(projectId, id, favorite);
    if (useCanvasStore.getState().projectId === projectId)
      useTasks.setState(({ favorites }) => ({
        favorites: favorite ? [...favorites, id] : favorites.filter((key) => key !== id),
      }));
  } catch (err) {
    report(err);
  }
}

export async function taskAction(task: Task, queryOriginal = false, onError = report) {
  try {
    if (!task.finishedAt) return await ai.cancel(task.id);
    if (
      !queryOriginal &&
      task.kind !== "frame" &&
      !(await ask("将按原参数发起 1 次新请求，可能再次收费。是否继续？", {
        title: "重新提交",
        kind: "warning",
        okLabel: "重新提交",
        cancelLabel: "取消",
      }))
    )
      return;
    await ai.retry(task.id, queryOriginal);
  } catch (err) {
    onError(err);
  }
}
