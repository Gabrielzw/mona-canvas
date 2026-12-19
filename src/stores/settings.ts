import { create } from "zustand";
import { getSettings, updateSettings } from "@/lib/ipc";
import type { AppView, ResolvedTheme, ThemeMode } from "@/types/system";

const THEME_CACHE_KEY = "mona-canvas:theme";

function getCachedTheme(): ThemeMode {
  try {
    const raw = window.localStorage.getItem(THEME_CACHE_KEY);
    if (raw === "dark" || raw === "light" || raw === "system") {
      return raw;
    }
  } catch {
    // Ignore storage access failures.
  }
  return "dark";
}

function cacheTheme(theme: ThemeMode): void {
  try {
    window.localStorage.setItem(THEME_CACHE_KEY, theme);
  } catch {
    // Ignore storage access failures.
  }
}

export function resolveTheme(mode: ThemeMode): ResolvedTheme {
  if (mode === "system") {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  return mode;
}

export function applyThemeToDocument(resolved: ResolvedTheme): void {
  const root = document.documentElement;
  root.classList.toggle("dark", resolved === "dark");
  root.classList.toggle("light", resolved === "light");
  root.dataset.theme = resolved;
  root.style.colorScheme = resolved;
}

interface SettingsState {
  theme: ThemeMode;
  resolvedTheme: ResolvedTheme;
  activeView: AppView;
  hydrated: boolean;
  autoUpdateCheck: boolean;
  setAutoUpdateCheck: (value: boolean) => Promise<void>;
  setActiveView: (view: AppView) => void;
  setTheme: (theme: ThemeMode) => Promise<void>;
  syncSystemTheme: () => void;
  hydrate: () => Promise<void>;
}

const initialTheme = typeof window !== "undefined" ? getCachedTheme() : "dark";
const initialResolved: ResolvedTheme =
  typeof window !== "undefined" ? resolveTheme(initialTheme) : "dark";

export const useSettingsStore = create<SettingsState>((set, get) => ({
  theme: initialTheme,
  resolvedTheme: initialResolved,
  activeView: "projects",
  hydrated: false,
  autoUpdateCheck: true,
  setAutoUpdateCheck: async (autoUpdateCheck) => {
    const previous = get().autoUpdateCheck;
    set({ autoUpdateCheck });
    try {
      await updateSettings({ theme: get().theme, autoUpdateCheck });
    } catch (error) {
      set({ autoUpdateCheck: previous });
      throw error;
    }
  },

  setActiveView: (activeView) => set({ activeView }),

  setTheme: async (theme) => {
    const resolvedTheme = resolveTheme(theme);
    applyThemeToDocument(resolvedTheme);
    cacheTheme(theme);
    set({ theme, resolvedTheme });
    try {
      await updateSettings({ theme, autoUpdateCheck: get().autoUpdateCheck });
    } catch (err) {
      console.error("Failed to persist theme setting:", err);
    }
  },

  syncSystemTheme: () => {
    const { theme } = get();
    if (theme === "system") {
      const resolvedTheme = resolveTheme("system");
      applyThemeToDocument(resolvedTheme);
      set({ resolvedTheme });
    }
  },

  hydrate: async () => {
    applyThemeToDocument(get().resolvedTheme);
    try {
      const remote = await getSettings();
      if (remote) {
        const resolvedTheme = resolveTheme(remote.theme);
        applyThemeToDocument(resolvedTheme);
        cacheTheme(remote.theme);
        set({ theme: remote.theme, resolvedTheme, autoUpdateCheck: remote.autoUpdateCheck, hydrated: true });
        return;
      }
    } catch (err) {
      console.error("Failed to load settings from backend:", err);
    }
    set({ hydrated: true });
  },
}));
