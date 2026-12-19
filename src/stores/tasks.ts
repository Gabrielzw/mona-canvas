import { listen } from "@tauri-apps/api/event";
import { useEffect } from "react";
import { create } from "zustand";
import { ai, type Output, type ProviderSettings, type Task } from "@/lib/ai";
import { flushCanvasWithImports } from "@/lib/import-media";
import { useCanvasStore } from "@/stores/canvas";

interface Runtime {
  tasks: Task[];
  outputs: Output[];
  defaults?: ProviderSettings;
  models: string[];
  chatModels: string[];
}
export const useTasks = create<Runtime>(() => ({ tasks: [], outputs: [], models: [], chatModels: [] }));

function report(err: unknown) {
  useCanvasStore.getState().showToast(String(err));
}

let version = 0;
async function loadOutputs(projectId: string) {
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
    useTasks.setState({ tasks: [], outputs: [] });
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
    void ai.settings().then(({ settings }) => {
      if (active) useTasks.setState({ defaults: settings });
    }).catch(report);
    return () => { active = false; };
  }, [defaults]);
  return defaults?.[kind];
}

export async function runNode(nodeId: string, downstream = false) {
  const { projectId, showToast } = useCanvasStore.getState();
  if (!projectId) return;
  try {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    if (!await flushCanvasWithImports() || useCanvasStore.getState().projectId !== projectId) return;
    const count = await ai.run(projectId, nodeId, downstream);
    showToast(`已加入 ${count} 个任务`);
  } catch (err) { report(err); }
}

export async function chooseOutput(id: string) {
  const { projectId } = useCanvasStore.getState();
  if (!projectId) return;
  try {
    await ai.select(projectId, id);
    await loadOutputs(projectId);
  } catch (err) { report(err); }
}

export function taskAction(task: Task) {
  void (task.finishedAt ? ai.retry(task.id) : ai.cancel(task.id)).catch(report);
}
