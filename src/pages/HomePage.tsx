import { ArrowRight, CheckCircle2, Database, FolderOpen, HardDrive, Layers, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useSettingsStore } from "@/stores/settings";
import type { SystemInfo } from "@/types/system";

interface HomePageProps {
  systemInfo: SystemInfo | null;
  loading: boolean;
}

export function HomePage({ systemInfo, loading }: HomePageProps) {
  const setActiveView = useSettingsStore((s) => s.setActiveView);

  const milestones = [
    { label: "Tauri 2 + React 19 + Tailwind v4 + Zustand", ready: true },
    { label: "shadcn/ui + beUI theme.json + Framer Motion", ready: true },
    {
      label: systemInfo
        ? `SQLite ${systemInfo.db.sqliteVersion} · ${systemInfo.db.tables.length} 张表就绪`
        : "SQLite 初始化（仅桌面端运行）",
      ready: Boolean(systemInfo),
    },
    {
      label: systemInfo
        ? `数据目录（${systemInfo.dataPaths.isFallback ? "LOCALAPPDATA 回退" : "软件同级优先"}）`
        : "本地目录与 asset:// 协议",
      ready: Boolean(systemInfo),
    },
  ];

  return (
    <div className="h-full overflow-y-auto px-6 py-8">
      <div className="mx-auto flex max-w-5xl flex-col gap-6">
        <section className="rounded-3xl border border-border-strong bg-card p-8">
          <div className="flex flex-wrap items-start justify-between gap-6">
            <div className="max-w-2xl space-y-3">
              <Badge
                variant="outline"
                className="rounded-full border-border-strong font-mono text-[11px] text-muted-foreground"
              >
                Phase 0 · 工程骨架与环境打通
              </Badge>
              <h1 className="font-display text-3xl font-semibold tracking-tight text-foreground">
                本地优先的 AI 视频创作无限画布
              </h1>
              <p className="text-sm leading-relaxed text-muted-foreground">
                所有项目、素材、生成产物与任务历史均保存在本地目录。Phase 0
                已完成桌面端骨架、明暗双主题（默认深色）、SQLite 迁移、日志与{" "}
                <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
                  asset://
                </code>{" "}
                协议链路。
              </p>
              <div className="flex flex-wrap items-center gap-2.5 pt-2">
                <Button
                  className="rounded-full"
                  onClick={() => setActiveView("canvas")}
                >
                  <Sparkles className="size-3.5" />
                  预览画布工作区
                  <ArrowRight className="size-3.5" />
                </Button>
                <Button
                  variant="outline"
                  className="rounded-full"
                  onClick={() => setActiveView("settings")}
                >
                  <HardDrive className="size-3.5" />
                  查看系统诊断与设置
                </Button>
              </div>
            </div>

            <div className="w-full max-w-xs space-y-2 rounded-2xl border border-border bg-muted/40 p-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-foreground">环境检查</span>
                <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                  {loading ? "加载中..." : systemInfo ? `v${systemInfo.appVersion}` : "Web 预览"}
                </span>
              </div>
              <ul className="space-y-2 pt-1">
                {milestones.map((item) => (
                  <li key={item.label} className="flex items-start gap-2 text-xs text-muted-foreground">
                    <CheckCircle2
                      className={
                        item.ready
                          ? "mt-0.5 size-3.5 shrink-0 text-success"
                          : "mt-0.5 size-3.5 shrink-0 text-muted-foreground/50"
                      }
                    />
                    <span>{item.label}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>

        <section className="grid gap-4 md:grid-cols-3">
          <Card className="rounded-2xl border-border bg-card shadow-none">
            <CardHeader className="pb-2">
              <CardDescription className="flex items-center gap-1.5 text-xs">
                <FolderOpen className="size-3.5" />
                本地项目数
              </CardDescription>
              <CardTitle className="font-mono text-2xl font-semibold tabular-nums">
                {systemInfo ? systemInfo.db.projectCount : "—"}
              </CardTitle>
            </CardHeader>
            <CardContent className="text-xs text-muted-foreground">
              Phase 1 将在此接入项目列表 CRUD 与最近打开记录。
            </CardContent>
          </Card>

          <Card className="rounded-2xl border-border bg-card shadow-none">
            <CardHeader className="pb-2">
              <CardDescription className="flex items-center gap-1.5 text-xs">
                <Database className="size-3.5" />
                数据库 Schema
              </CardDescription>
              <CardTitle className="font-mono text-2xl font-semibold tabular-nums">
                {systemInfo ? `v${systemInfo.db.schemaVersion}` : "—"}
              </CardTitle>
            </CardHeader>
            <CardContent className="text-xs text-muted-foreground">
              {systemInfo
                ? `${systemInfo.db.tables.length} 张核心表已启用 WAL 与外键约束。`
                : "通过 pnpm tauri dev 启动桌面端以连接 SQLite。"}
            </CardContent>
          </Card>

          <Card className="rounded-2xl border-border bg-card shadow-none">
            <CardHeader className="pb-2">
              <CardDescription className="flex items-center gap-1.5 text-xs">
                <Layers className="size-3.5" />
                字体与圆角层级
              </CardDescription>
              <CardTitle className="font-display text-2xl font-semibold">
                3xl / 2xl / lg
              </CardTitle>
            </CardHeader>
            <CardContent className="text-xs text-muted-foreground">
              Plus Jakarta Sans · Inter · JetBrains Mono（本地离线加载）。
            </CardContent>
          </Card>
        </section>
      </div>
    </div>
  );
}
