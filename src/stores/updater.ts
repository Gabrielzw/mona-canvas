import { Channel, invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { flushCanvasWithImports } from "@/lib/import-media";
import { useCanvasStore } from "@/stores/canvas";

interface Release {
  version: string;
  notes: string;
  verified: boolean;
}

interface Progress {
  downloaded: number;
  total: number | null;
}

interface Updates {
  phase: "idle" | "checking" | "current" | "available" | "downloading" | "ready" | "installing";
  release?: Release;
  progress?: Progress;
  error?: string;
  open: boolean;
  check: (automatic?: boolean) => Promise<void>;
  download: () => Promise<void>;
  cancel: () => Promise<void>;
  install: () => Promise<void>;
}

export const useUpdater = create<Updates>((set, get) => ({
  phase: "idle",
  open: false,
  check: async (automatic = false) => {
    if (["checking", "downloading", "installing"].includes(get().phase)) return;
    const previous = get().phase;
    set({ phase: "checking", error: undefined });
    try {
      const release = await invoke<Release | null>("check_update");
      const canShow = !automatic || (!document.querySelector('[role="dialog"]')
        && !document.activeElement?.matches("input, textarea, [contenteditable=true]"));
      set(release ? { phase: release.verified ? "ready" : "available", release, open: canShow, progress: undefined }
        : { phase: "current", release: undefined, open: false, progress: undefined });
    } catch (err) {
      // A startup network failure is visible only in Settings, never a blocking dialog.
      set({ phase: previous === "current" ? "idle" : previous, error: String(err) });
    }
  },
  download: async () => {
    const { phase, release } = get();
    if (!release || phase !== "available") return;
    const progress = new Channel<Progress>();
    progress.onmessage = value => {
      if (get().phase === "downloading") set({ progress: value });
    };
    set({ phase: "downloading", progress: undefined, error: undefined });
    try {
      await invoke("download_update", { version: release.version, progress });
      set({ phase: "ready" });
    } catch (err) {
      set({ phase: "available", progress: undefined, error: String(err).includes("已取消下载") ? undefined : String(err) });
    }
  },
  cancel: async () => {
    if (get().phase !== "downloading") return;
    try { await invoke("cancel_update_download"); }
    catch (err) { set({ error: String(err) }); }
  },
  install: async () => {
    const { phase, release } = get();
    if (phase !== "ready" || !release) return;
    set({ phase: "installing", open: true, error: undefined });
    try {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      if (document.querySelector("[data-export-busy]")) throw new Error("请等待分镜导出完成。");
      if (!await flushCanvasWithImports()) {
        throw new Error(`项目保存失败，已停止安装。${useCanvasStore.getState().saveError ?? ""}`);
      }
      await invoke("install_update", { version: release.version });
    } catch (err) { set({ phase: "ready", error: String(err) }); }
  },
}));
