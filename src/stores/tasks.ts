import { listen } from "@tauri-apps/api/event";
import { ask } from "@tauri-apps/plugin-dialog";
import { useEffect } from "react";
import { create } from "zustand";
import { ai, type Output, type ProviderSettings, type Task } from "@/lib/ai";
import { flushCanvasWithImports } from "@/lib/import-media";
import { library, type ReferenceCard, type Asset } from "@/lib/library";
import { useCanvasStore } from "@/stores/canvas";

interface Runtime {
  cards: ReferenceCard[];
  globalImages: Asset[];
  paused: boolean;
  batchScope?: string[];
  review?: { project: string; ids: string[] };
  setupNodeId?: string;
  favorites: string[];
  hoverId?: string;
  tasks: Task[];
  outputs: Output[];
  defaults?: ProviderSettings;
  sites:ProviderSettings[];
}
export const useTasks = create<Runtime>(() => ({ tasks: [], outputs: [], sites:[], favorites: [], cards: [], globalImages: [], paused: false }));

export function updateSites(sites:ProviderSettings[]) {
  useTasks.setState({sites,defaults:sites[0]});
}

function report(err: unknown) {
  useCanvasStore.getState().showToast(String(err));
}

let version = 0;
export async function loadOutputs(projectId: string) {
  const request = ++version;
  const outputs = await ai.outputs(projectId);
  if (version === request && useCanvasStore.getState().projectId === projectId) useTasks.setState({ outputs });
}

export function useTaskEvents(projectId: string | null) {
  useEffect(() => {
    if (!projectId) return;
    let disposed = false;
    let loading = true;
    const changed = new Map<string, Task>();
    useTasks.setState({ tasks: [], outputs: [], favorites: [], hoverId: undefined, setupNodeId: undefined, paused: false, batchScope: undefined });
    void ai.paused(projectId).then(paused => { if (!disposed) useTasks.setState({ paused }); }).catch(report);
    void library.cards().then(async rows => {
      if (disposed) return;
      const cards = rows ?? [];
      useTasks.setState({ cards, globalImages: [] });
      if (!cards.some(c => c.images.some(Boolean))) return;
      const images = await library.list(null);
      if (!disposed) useTasks.setState({ globalImages: images.filter(a => a.kind === "image") });
    }).catch(report);
    void library.favorites(projectId).then(favorites => {
      if (!disposed) useTasks.setState({ favorites });
    }).catch(report);
    const listener = listen<Task>("task-changed", ({ payload }) => {
      if (disposed || payload.projectId !== projectId) return;
      if (loading) changed.set(payload.id, payload);
      useTasks.setState(({ tasks }) => {
        const index = tasks.findIndex((t) => t.id === payload.id);
        if (index < 0) return { tasks: [payload, ...tasks] };
        const next = [...tasks];
        next[index] = payload;
        return { tasks: next };
      });
      if (payload.status === "succeeded") void loadOutputs(projectId).catch(report);
    });
    void listener.then(async () => {
      if (disposed) return;
      void loadOutputs(projectId).catch(report);
      const tasks = await ai.tasks(projectId);
      if (disposed) return;
      const review = useTasks.getState().review;
      if (review?.project === projectId) {
        useTasks.setState({batchScope:review.ids,review:undefined});
      }
      loading = false;
      const known = new Set(tasks.map((t) => t.id));
      useTasks.setState({ tasks: [
        ...[...changed.values()].filter((t) => !known.has(t.id)).reverse(),
        ...tasks.map((t) => changed.get(t.id) ?? t),
      ] });
      changed.clear();
    }).catch(report);
    return () => {
      disposed = true;
      ++version;
      void listener.then((off) => off(), () => {});
    };
  }, [projectId]);
}

// Load the provider used by the editor only when a generator is selected.
export function useDefaultModel(kind: Exclude<Task["kind"], "frame">) {
  const defaults = useTasks(s => s.defaults);
  useEffect(() => {
    if (defaults) return;
    let active = true;
    void ai.providers().then(rows => {
      if (active) updateSites(rows.map(row=>row.settings));
    }).catch(report);
    return () => { active = false; };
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
    const {nodes, edges} = useCanvasStore.getState();
    const scope = new Set([nodeId]);
    for (const id of scope) for (const e of edges) if (e.source === id) scope.add(e.target);
    if (nodes.filter(n=>scope.has(n.id) && ["llm","image","video","frame"].includes(n.type!)).length > 1) {
      useTasks.setState({batchScope:[...scope]});
      return;
    }
  }
  try {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    if (!await flushCanvasWithImports() || useCanvasStore.getState().projectId !== projectId) return;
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
    await loadOutputs(projectId);
  } catch (err) { report(err); }
}

export async function removeOutput(id: string) {
  const { projectId } = useCanvasStore.getState();
  if (!projectId) return;
  try {
    await ai.remove(projectId, id);
    await loadOutputs(projectId);
  } catch (err) { report(err); }
}

export async function toggleFavorite(id: string) {
  const { projectId } = useCanvasStore.getState();
  if (!projectId) return;
  const favorite = !useTasks.getState().favorites.includes(id);
  try {
    await library.favorite(projectId, id, favorite);
    if (useCanvasStore.getState().projectId === projectId) useTasks.setState(({ favorites }) =>
      ({ favorites: favorite ? [...favorites, id] : favorites.filter(key => key !== id) }));
  } catch (err) { report(err); }
}

export async function taskAction(task: Task, queryOriginal = false) {
  try {
    if (!task.finishedAt) return await ai.cancel(task.id);
    if (!queryOriginal && task.kind !== "frame" && !await ask("将按原参数发起 1 次新请求，可能再次收费。是否继续？",
      { title: "重新提交", kind: "warning", okLabel: "重新提交", cancelLabel: "取消" })) return;
    await ai.retry(task.id, queryOriginal);
  } catch (err) { report(err); }
}
