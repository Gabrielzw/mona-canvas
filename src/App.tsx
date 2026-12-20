import { AnimatePresence, MotionConfig, motion } from "framer-motion";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { TopBar } from "@/components/common/TopBar";
import { UpdateDialog } from "@/components/panels/UpdaterCard";
import { useUpdater } from "@/stores/updater";
import { useCompletionAlerts } from "@/stores/preview";
import { getProject, getSystemInfo, isDesktopRuntime } from "@/lib/ipc";
import { TRANSITION_PANEL } from "@/lib/motion";
import { flushCanvasWithImports } from "@/lib/import-media";
import { HomePage } from "@/pages/HomePage";
import { SettingsPage } from "@/pages/SettingsPage";
import { useCanvasStore } from "@/stores/canvas";
import { useProjectStore } from "@/stores/project";
import { useSettingsStore } from "@/stores/settings";
import type { AppView, SystemInfo } from "@/types/system";

const CanvasPage = lazy(async () => ({ default: (await import("@/pages/CanvasPage")).CanvasPage }));
const AssetsPage = lazy(() => import("@/pages/AssetsPage"));

export function App() {
  useCompletionAlerts();
  const activeView = useSettingsStore((s) => s.activeView);
  const setActiveView = useSettingsStore((s) => s.setActiveView);
  const hydrate = useSettingsStore((s) => s.hydrate);
  const syncSystemTheme = useSettingsStore((s) => s.syncSystemTheme);

  const fetchProjects = useProjectStore((s) => s.fetchProjects);
  const setActiveProject = useProjectStore((s) => s.setActiveProject);
  const createProject = useProjectStore((s) => s.createProject);

  const [systemInfo, setSystemInfo] = useState<SystemInfo | null>(null);
  const [loadingInfo, setLoadingInfo] = useState(true);
  const [infoError, setInfoError] = useState<string | null>(null);

  const [loadingProject, setLoadingProject] = useState(false);
  const [projectLoadError, setProjectLoadError] = useState<string | null>(null);
  const projectRequestRef = useRef(0);
  const closingRef = useRef(false);

  const isDesktop = isDesktopRuntime();

  const refreshSystemInfo = useCallback(async () => {
    setLoadingInfo(true);
    setInfoError(null);
    try {
      const info = await getSystemInfo();
      setSystemInfo(info);
    } catch (err) {
      setInfoError(String(err));
    } finally {
      setLoadingInfo(false);
    }
  }, []);

  useEffect(() => {
    void hydrate();
    void refreshSystemInfo();
    void fetchProjects();

    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => syncSystemTheme();
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, [hydrate, refreshSystemInfo, fetchProjects, syncSystemTheme]);

  // Clear canvas if active project gets deleted from the project list.
  const activeProjectId = useProjectStore((s) => s.activeProjectId);
  useEffect(() => {
    const canvasProjectId = useCanvasStore.getState().projectId;
    if (canvasProjectId && activeProjectId !== canvasProjectId) {
      useCanvasStore.getState().reset();
    }
  }, [activeProjectId]);

  const flushCanvasIfDirty = useCallback(async () => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    const ok = await flushCanvasWithImports();
    if (!ok) {
      setActiveView("canvas");
      setProjectLoadError(null);
    }
    return ok;
  }, [setActiveView]);

  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      const canvas = useCanvasStore.getState();
      if (canvas.projectId && canvas.saveStatus !== "saved") {
        event.preventDefault();
        event.returnValue = true;
      }
      void canvas.saveNow();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    let disposed = false;
    const listener = isDesktop && getCurrentWindow().onCloseRequested(async (event) => {
      if (useUpdater.getState().phase === "installing" || document.querySelector("[data-export-busy]")) {
        event.preventDefault();
        document.querySelector<HTMLElement>("[data-export-busy]")?.focus();
        return;
      }
      if (disposed || closingRef.current) {
        event.preventDefault();
        return;
      }
      closingRef.current = true;
      try {
        if (await flushCanvasIfDirty()) return; // Tauri destroys the window on success.
      } catch (err) {
        useCanvasStore.getState().showToast(String(err));
      }
      event.preventDefault();
      closingRef.current = false;
    });
    return () => {
      disposed = true;
      window.removeEventListener("beforeunload", onBeforeUnload);
      if (listener) void listener.then((unlisten) => unlisten());
    };
  }, [flushCanvasIfDirty, isDesktop]);

  const handleOpenProject = useCallback(
    async (id: string) => {
      const requestId = ++projectRequestRef.current;
      if (!(await flushCanvasIfDirty()) || requestId !== projectRequestRef.current) return;
      setActiveView("canvas");
      setLoadingProject(true);
      setProjectLoadError(null);
      try {
        const detail = await getProject(id);
        if (requestId !== projectRequestRef.current) return;
        useCanvasStore.getState().loadProject(detail);
        setActiveProject(detail.id, detail.name);
      } catch (err) {
        if (requestId === projectRequestRef.current) setProjectLoadError(String(err));
      } finally {
        if (requestId === projectRequestRef.current) setLoadingProject(false);
      }
    },
    [flushCanvasIfDirty, setActiveProject, setActiveView],
  );

  const handleQuickCreateProject = useCallback(async () => {
    if (!isDesktop) {
      setActiveView("projects");
      return;
    }
    const count = useProjectStore.getState().projects.length + 1;
    try {
      const created = await createProject(`未命名项目 ${count}`);
      await handleOpenProject(created.id);
    } catch (err) {
      setProjectLoadError(String(err));
    }
  }, [createProject, handleOpenProject, isDesktop, setActiveView]);

  const handleSwitchView = useCallback(
    async (view: AppView) => {
      if (view === activeView) return;
      const requestId = ++projectRequestRef.current;
      if ((activeView === "canvas" || activeView === "assets") && !(await flushCanvasIfDirty())) return;
      if (requestId !== projectRequestRef.current) return;
      setLoadingProject(false);
      setProjectLoadError(null);
      setActiveView(view);
      if (view === "projects") {
        void fetchProjects();
      }
    },
    [activeView, fetchProjects, flushCanvasIfDirty, setActiveView],
  );

  return (
    <MotionConfig reducedMotion="user">
      <div className="flex h-screen w-screen flex-col overflow-hidden bg-background text-foreground">
        <UpdateDialog />
        <TopBar isDesktop={isDesktop} onSwitchView={(v) => void handleSwitchView(v)}
          onOpenProject={(id)=>void handleOpenProject(id)} />
        <main className="relative min-h-0 flex-1 overflow-hidden">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={activeView}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={TRANSITION_PANEL}
              className="h-full w-full"
            >
              {activeView === "projects" && (
                <HomePage
                  systemInfo={systemInfo}
                  onOpenProject={(id) => void handleOpenProject(id)}
                />
              )}
              {activeView === "canvas" && (
                <Suspense fallback={null}>
                  <CanvasPage
                    loadingProject={loadingProject}
                    loadError={projectLoadError}
                    onQuickCreateProject={() => void handleQuickCreateProject()}
                  />
                </Suspense>
              )}
              {activeView === "assets" && <Suspense fallback={null}><AssetsPage /></Suspense>}
              {activeView === "settings" && (
                <SettingsPage
                  systemInfo={systemInfo}
                  loading={loadingInfo}
                  error={infoError}
                  onRefresh={() => void refreshSystemInfo()}
                />
              )}
            </motion.div>
          </AnimatePresence>
        </main>
      </div>
    </MotionConfig>
  );
}

export default App;
