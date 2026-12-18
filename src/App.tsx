import { AnimatePresence, MotionConfig, motion } from "framer-motion";
import { useCallback, useEffect, useState } from "react";
import { TopBar } from "@/components/common/TopBar";
import { getSystemInfo, isDesktopRuntime } from "@/lib/ipc";
import { TRANSITION_PANEL } from "@/lib/motion";
import { CanvasPage } from "@/pages/CanvasPage";
import { HomePage } from "@/pages/HomePage";
import { SettingsPage } from "@/pages/SettingsPage";
import { useSettingsStore } from "@/stores/settings";
import type { SystemInfo } from "@/types/system";

export function App() {
  const activeView = useSettingsStore((s) => s.activeView);
  const hydrate = useSettingsStore((s) => s.hydrate);
  const syncSystemTheme = useSettingsStore((s) => s.syncSystemTheme);

  const [systemInfo, setSystemInfo] = useState<SystemInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const isDesktop = isDesktopRuntime();

  const refreshSystemInfo = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const info = await getSystemInfo();
      setSystemInfo(info);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void hydrate();
    void refreshSystemInfo();

    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => syncSystemTheme();
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, [hydrate, refreshSystemInfo, syncSystemTheme]);

  return (
    <MotionConfig reducedMotion="user">
      <div className="flex h-screen w-screen flex-col overflow-hidden bg-background text-foreground">
        <TopBar isDesktop={isDesktop} />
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
                <HomePage systemInfo={systemInfo} loading={loading} />
              )}
              {activeView === "canvas" && <CanvasPage />}
              {activeView === "settings" && (
                <SettingsPage
                  systemInfo={systemInfo}
                  loading={loading}
                  error={error}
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
