import { listen } from "@tauri-apps/api/event";
import { useEffect } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { ai, currentBatch, type Task } from "@/lib/ai";
import { isDesktopRuntime } from "@/lib/ipc";
import { stopVideoPlayback } from "@/lib/video-playback";
import { useCanvasStore } from "./canvas";

export const usePreferences = create(persist(() => ({
  sound: false, desktop: false, hoverVideo: false, merge: true,
  generateShortcut:true, toolShortcuts:true,
}), { name: "mona-canvas:preview" }));

export interface Preview {
  nodeId: string;
  title: string;
  kind: "image" | "video";
  assetId: string;
  filePath: string;
  outputId?: string;
}

export const useViewer = create<{ item?: Preview; compare?: [string,string]; pair?: Preview[] }>(() => ({}));
export const useEditor = create<{ image?: Preview }>(()=>({}));

export function comparePictures(pair:Preview[]) {
  stopVideoPlayback();
  useViewer.setState({item:pair[0],pair,compare:undefined});
}

export function openViewer(item: Preview, compare?: [string,string]) {
  stopVideoPlayback();
  useViewer.setState({ item, compare, pair:undefined });
}

export function closeViewer() {
  useViewer.setState({ item: undefined, compare: undefined, pair:undefined });
}

function chime() {
  const context = new AudioContext();
  const tone = context.createOscillator();
  const volume = context.createGain();
  tone.frequency.value = 660;
  volume.gain.setValueAtTime(0.06, context.currentTime);
  volume.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.45);
  tone.connect(volume).connect(context.destination);
  tone.onended = () => void context.close();
  tone.start();
  tone.stop(context.currentTime + 0.46);
}

// Listen outside the canvas so switching tabs doesn't lose completions.
export function useCompletionAlerts() {
  useEffect(() => {
    if (!isDesktopRuntime()) return;
    const announced = new Set<string>();
    const listener = listen<Task>("task-changed", async ({ payload: task }) => {
      if (!task.finishedAt) return;
      const { sound, desktop, merge } = usePreferences.getState();
      const combined = task.batch && merge;
      const group = combined ? currentBatch(await ai.tasks(task.projectId, task.batch!.id), task) : [task];
      if (combined && (group.length !== task.batch!.count || group.some(t => !t.finishedAt))) return;
      const key = group.map(t => t.id).join(",");
      if (announced.has(key)) return;
      announced.add(key);
      if (announced.size > 300) announced.delete(announced.values().next().value!);
      const ok = group.filter(t => t.status === "succeeded").length;
      const failed = group.filter(t => t.status === "failed").length;
      if (!ok && !failed) return;
      const state = useCanvasStore.getState();
      if (state.projectId === task.projectId && combined)
        state.showToast(`${task.title} · 完成 ${ok} 项，失败 ${failed} 项${ok + failed < group.length ? `，已取消 ${group.length-ok-failed} 项` : ""}`);
      if (desktop) void ai.notify(ok,failed).catch(console.warn);
      if (sound) chime();
    });
    return () => { void listener.then(off => off()); };
  }, []);
}
