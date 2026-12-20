import { motion } from "framer-motion";
import { ChevronDown, FolderKanban, Images, ListChecks, Settings, Workflow } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { ThemeToggle } from "@/components/common/ThemeToggle";
import { Badge } from "@/components/ui/badge";
import { SPRING_LAYOUT } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { useCanvasStore } from "@/stores/canvas";
import { useProjectStore } from "@/stores/project";
import { useSettingsStore } from "@/stores/settings";
import { useUpdater } from "@/stores/updater";
import type { AppView } from "@/types/system";

const TaskCenter = lazy(()=>import("@/components/panels/TaskCenter"));

const NAV_ITEMS: { id: AppView; label: string; icon: typeof Workflow }[] = [
  { id: "projects", label: "项目", icon: FolderKanban },
  { id: "canvas", label: "画布", icon: Workflow },
  { id: "assets", label: "素材库", icon: Images },
  { id: "settings", label: "设置", icon: Settings },
];

export function TopBar({
  isDesktop,
  onSwitchView,
  onOpenProject,
}: {
  isDesktop: boolean;
  onSwitchView: (view: AppView) => void;
  onOpenProject: (id:string)=>void;
}) {
  const [center,setCenter]=useState(false);
  const activeView = useSettingsStore((s) => s.activeView);
  const activeProjectName = useProjectStore((s) => s.activeProjectName);
  const saveStatus = useCanvasStore((s) => s.saveStatus);
  const update = useUpdater(s => s.phase);

  return (
    <header className="surface-glass relative z-20 flex h-12 shrink-0 items-center justify-between border-x-0 border-t-0 px-4">
      <div className="flex min-w-0 items-center gap-2.5">
        <div
          aria-hidden="true"
          className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-border-strong bg-card text-foreground"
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
        <span className="shrink-0 font-display text-sm font-semibold tracking-tight text-foreground">
          Mona Canvas
        </span>
        <Badge
          variant="outline"
          className="hidden shrink-0 rounded-full border-border-strong px-2 py-0 font-mono text-[10px] font-medium tracking-wider text-muted-foreground sm:inline-flex"
        >
          LOCAL
        </Badge>

        {activeProjectName && (
          <>
            <div className="h-4 w-px shrink-0 bg-border-strong" />
            <button
              type="button"
              onClick={() => onSwitchView(activeView === "canvas" ? "projects" : "canvas")}
              title={activeView === "canvas" ? "返回项目列表" : "回到当前画布"}
              className="flex max-w-[200px] items-center gap-1.5 rounded-full border border-border bg-card px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:border-border-strong hover:bg-accent"
            >
              <span
                className={cn(
                  "size-1.5 shrink-0 rounded-full",
                  saveStatus === "error"
                    ? "bg-destructive"
                    : saveStatus === "dirty" || saveStatus === "saving"
                      ? "bg-warning"
                      : "bg-success",
                )}
              />
              <span className="truncate">{activeProjectName}</span>
              <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
            </button>
          </>
        )}
      </div>

      <nav
        aria-label="主导航"
        className="flex shrink-0 items-center gap-1 rounded-full border border-border-strong bg-muted/60 p-0.5"
      >
        {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
          const isActive = activeView === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onSwitchView(id)}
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

      <div className="flex shrink-0 items-center gap-2">
        {isDesktop && <button className="flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs hover:bg-accent"
          onClick={()=>setCenter(true)} title="跨项目任务中心" aria-label="任务中心">
          <ListChecks size={15}/><span className="hidden lg:inline">任务中心</span>
        </button>}
        {center && <Suspense fallback={<span className="text-xs">加载中…</span>}>
          <TaskCenter close={()=>setCenter(false)} openProject={onOpenProject}/>
        </Suspense>}
        {["available", "ready", "downloading"].includes(update) && <button
          onClick={() => useUpdater.setState({ open: true })}
          className="rounded-full bg-primary px-2.5 py-1 text-xs text-primary-foreground">
          {update === "ready" ? "安装更新" : update === "downloading" ? "下载中…" : "有新版本"}
        </button>}
        <Badge
          variant="secondary"
          className="hidden items-center gap-1.5 rounded-full px-2.5 py-0.5 font-mono text-[11px] font-normal text-muted-foreground md:inline-flex"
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
