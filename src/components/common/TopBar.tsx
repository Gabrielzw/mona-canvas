import { motion } from "framer-motion";
import { FolderKanban, Settings, Workflow } from "lucide-react";
import { ThemeToggle } from "@/components/common/ThemeToggle";
import { Badge } from "@/components/ui/badge";
import { SPRING_LAYOUT } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings";
import type { AppView } from "@/types/system";

const NAV_ITEMS: { id: AppView; label: string; icon: typeof Workflow }[] = [
  { id: "projects", label: "项目", icon: FolderKanban },
  { id: "canvas", label: "画布", icon: Workflow },
  { id: "settings", label: "设置", icon: Settings },
];

export function TopBar({ isDesktop }: { isDesktop: boolean }) {
  const activeView = useSettingsStore((s) => s.activeView);
  const setActiveView = useSettingsStore((s) => s.setActiveView);

  return (
    <header className="surface-glass relative z-20 flex h-12 shrink-0 items-center justify-between border-x-0 border-t-0 px-4">
      <div className="flex items-center gap-2.5">
        <div
          aria-hidden="true"
          className="flex size-7 items-center justify-center rounded-lg border border-border-strong bg-card text-foreground"
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
            <rect
              x="2"
              y="3"
              width="8"
              height="8"
              rx="2.2"
              stroke="currentColor"
              strokeWidth="1.6"
            />
            <rect
              x="6"
              y="5.5"
              width="8"
              height="8"
              rx="2.2"
              stroke="currentColor"
              strokeWidth="1.6"
              opacity="0.65"
            />
          </svg>
        </div>
        <span className="font-display text-sm font-semibold tracking-tight text-foreground">
          Mona Canvas
        </span>
        <Badge
          variant="outline"
          className="rounded-full border-border-strong px-2 py-0 font-mono text-[10px] font-medium tracking-wider text-muted-foreground"
        >
          LOCAL
        </Badge>
      </div>

      <nav
        aria-label="主导航"
        className="flex items-center gap-1 rounded-full border border-border-strong bg-muted/60 p-0.5"
      >
        {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
          const isActive = activeView === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setActiveView(id)}
              className={cn(
                "relative flex items-center gap-1.5 rounded-full px-3.5 py-1 text-xs font-medium transition-colors",
                isActive
                  ? "text-primary-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {isActive && (
                <motion.span
                  layoutId="topbar-nav-pill"
                  transition={SPRING_LAYOUT}
                  className="absolute inset-0 rounded-full bg-primary shadow-xs"
                />
              )}
              <Icon className="relative z-10 size-3.5" />
              <span className="relative z-10">{label}</span>
            </button>
          );
        })}
      </nav>

      <div className="flex items-center gap-2">
        <Badge
          variant="secondary"
          className="hidden items-center gap-1.5 rounded-full px-2.5 py-0.5 font-mono text-[11px] font-normal text-muted-foreground sm:inline-flex"
        >
          <span
            className={cn(
              "size-1.5 rounded-full",
              isDesktop ? "bg-success" : "bg-warning",
            )}
          />
          {isDesktop ? "Tauri 2" : "Browser Preview"}
        </Badge>
        <ThemeToggle />
      </div>
    </header>
  );
}
