import { AnimatePresence, MotionConfig, motion } from "framer-motion";
import { useCallback, useEffect, useState } from "react";
import { TopBar } from "@/components/common/TopBar";
import { getProject, getSystemInfo, isDesktopRuntime } from "@/lib/ipc";
import { TRANSITION_PANEL } from "@/lib/motion";
import { CanvasPage } from "@/pages/CanvasPage";
import { HomePage } from "@/pages/HomePage";
import { SettingsPage } from "@/pages/SettingsPage";
import { useCanvasStore } from "@/stores/canvas";
import { useProjectStore } from "@/stores/project";
import { useSettingsStore } from "@/stores/settings";
import type { AppView, SystemInfo } from "@/types/system";

export function App() {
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
    const canvas = useCanvasStore.getState();
    if (canvas.projectId && canvas.saveStatus === "dirty") {
      await canvas.saveNow();
    }
  }, []);

  const handleOpenProject = useCallback(
    async (id: string) => {
      await flushCanvasIfDirty();
      setActiveView("canvas");
      setLoadingProject(true);
      setProjectLoadError(null);
      try {
        const detail = await getProject(id);
        setActiveProject(detail.id, detail.name);
        useCanvasStore.getState().loadProject(detail);
      } catch (err) {
        setProjectLoadError(String(err));
      } finally {
        setLoadingProject(false);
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
      if (activeView === "canvas" && view !== "canvas") {
        await flushCanvasIfDirty();
      }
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
        <TopBar isDesktop={isDesktop} onSwitchView={(v) => void handleSwitchView(v)} />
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
                <CanvasPage
                  loadingProject={loadingProject}
                  loadError={projectLoadError}
                  onQuickCreateProject={() => void handleQuickCreateProject()}
                />
              )}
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
