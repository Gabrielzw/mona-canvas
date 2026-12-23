import {
  CheckCircle2,
  ChevronRight,
  Database,
  FileText,
  FolderTree,
  Image as ImageIcon,
  KeyRound,
  Monitor,
  Moon,
  RefreshCw,
  ShieldCheck,
  Sun,
  Trash2,
  XCircle,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { ProviderCard, type ProviderSummary } from "@/components/panels/ProviderCard";
import { SettingsSwitch } from "@/components/panels/SettingsControls";
import { UsageCard } from "@/components/panels/UsageCard";
import { StorageManager } from "@/components/panels/StorageManager";
import { AssetStorageCard } from "@/components/panels/AssetStorageCard";
import { usePreferences } from "@/stores/preview";
import { UpdaterCard } from "@/components/panels/UpdaterCard";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { openDataFolder, scheduleWorkspace, temporaryCache, toAssetUrl, writeProbeLog } from "@/lib/ipc";
import { formatBytes } from "@/lib/ports";
import { cn } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings";
import type { SystemInfo, ThemeMode } from "@/types/system";

interface SettingsPageProps {
  systemInfo: SystemInfo | null;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
}

const THEME_OPTIONS: { value: ThemeMode; label: string; description: string; icon: typeof Moon }[] = [
  { value: "dark", label: "深色", description: "默认，突出画面内容", icon: Moon },
  { value: "light", label: "浅色", description: "高对比中性浅底", icon: Sun },
  { value: "system", label: "跟随系统", description: "随 Windows 外观切换", icon: Monitor },
];

const sections = [
  { id: "models", label: "模型与 API", description: "连接生成服务，同步模型，并为画布配置文本、图片、视频和音频的默认模型。", icon: KeyRound },
  { id: "appearance", label: "外观偏好", description: "选择适合创作的界面主题，调整预览、快捷键和任务提醒。", icon: Sun },
  { id: "storage", label: "素材库与存储", description: "配置全局云端素材库，管理本地素材和缓存，并检查桌面端运行状态。", icon: Database },
] as const;

export function SettingsPage({ systemInfo, loading, error, onRefresh }: SettingsPageProps) {
  const [section, setSection] = useState<(typeof sections)[number]["id"]>("models");
  const [provider, setProvider] = useState<ProviderSummary>();
  const current = sections.find(item => item.id === section)!;
  const theme = useSettingsStore((s) => s.theme);
  const resolvedTheme = useSettingsStore((s) => s.resolvedTheme);
  const setTheme = useSettingsStore((s) => s.setTheme);

  const [assetStatus, setAssetStatus] = useState<"idle" | "loaded" | "error">("idle");
  const [logMessage, setLogMessage] = useState<string | null>(null);

  const [storageError, setStorageError] = useState("");
  const [busy, setBusy] = useState(false);
  const handleStorage = async (action: "open" | "migrate" | "cancel") => {
    setBusy(true);
    setStorageError("");
    try {
      if (action === "open") await openDataFolder();
      else {
        await scheduleWorkspace(action === "cancel");
        onRefresh();
      }
    } catch (err) { setStorageError(String(err)); }
    finally { setBusy(false); }
  };

  const probeUrl = systemInfo ? toAssetUrl(systemInfo.assetProbePath) : "";

  const handleWriteLog = async () => {
    try {
      const ts = new Date().toISOString();
      await writeProbeLog(`settings-check @ ${ts}`);
      setLogMessage(`已写入日志（${ts}）`);
    } catch (err) {
      setLogMessage(`写入失败：${String(err)}`);
    }
  };

  return (
    <div className="mx-auto flex h-full max-w-[1320px] flex-col px-4 sm:px-7 lg:px-9">
      <div className="flex min-h-13 shrink-0 flex-wrap items-center justify-between gap-2 border-b py-2 text-xs">
        <div className="flex items-center gap-2 text-muted-foreground">
          <span>设置</span><ChevronRight className="size-3" aria-hidden="true" />
          <span className="font-medium text-foreground">{current.label}</span>
        </div>
        <div className="flex items-center gap-3">
          <span className="hidden items-center gap-1.5 rounded-full border px-2.5 py-1 text-muted-foreground sm:inline-flex">
            <ShieldCheck className="size-3.5 text-success" aria-hidden="true" /> Windows 凭据管理器
          </span>
          <Button variant="outline" size="sm" className="rounded-full text-xs" onClick={onRefresh} disabled={loading}>
            <RefreshCw className={cn("size-3.5", loading && "motion-safe:animate-spin")} />刷新状态
          </Button>
        </div>
      </div>
      <div className="grid min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] gap-x-7 md:grid-cols-[176px_minmax(0,1fr)] md:grid-rows-1 lg:grid-cols-[208px_minmax(0,1fr)]">
        <aside className="space-y-5 overflow-auto py-3 md:py-7">
          <nav aria-label="设置分组" className="flex gap-1 md:flex-col">
            <div className="mb-1 hidden px-3 text-xs font-medium text-muted-foreground md:block">设置分组</div>
            {sections.map(({ id, label, icon: Icon }) => (
              <button key={id} type="button" aria-current={section === id ? "page" : undefined} onClick={() => setSection(id)}
                className="flex min-h-9 min-w-0 cursor-pointer items-center gap-2.5 rounded-lg border border-transparent px-2 text-left text-xs font-medium text-muted-foreground
                  hover:bg-accent hover:text-foreground aria-[current=page]:border-border-strong aria-[current=page]:bg-card aria-[current=page]:text-foreground md:px-3 md:text-[13px]">
                <Icon className="size-4 shrink-0" aria-hidden="true" />{label}
                {id === "models" && !!provider?.models && <span className="ml-auto hidden rounded-full bg-muted px-1.5 font-mono text-[11px] tabular-nums md:inline">{provider.models}</span>}
              </button>
            ))}
          </nav>
          <dl className="hidden space-y-3 rounded-2xl border bg-card p-3.5 text-xs md:block">
            <SummaryRow label="当前版本" value={systemInfo ? `v${systemInfo.appVersion}` : "—"} />
            <SummaryRow label="服务商" value={provider?.name ?? "—"} />
            <SummaryRow label="主站密钥" value={provider ? (provider.hasKey ? "已保存" : "未配置") : "—"} ok={provider?.hasKey} />
            <SummaryRow label="SQLite" value={systemInfo ? `schema v${systemInfo.db.schemaVersion}` : "—"} />
          </dl>
        </aside>
        <div className="min-w-0 overflow-y-auto py-4 pr-1 md:py-7 md:pr-3" key="settings-content">
          <section aria-labelledby="settings-heading" className="mb-5">
            <h1 id="settings-heading" className="font-display text-2xl font-semibold tracking-tight md:text-[28px]">{current.label}</h1>
            <p className="mt-1.5 text-[13px] leading-relaxed text-muted-foreground">{current.description}</p>
          </section>
          <div hidden={section !== "models"} className={cn(section === "models" && "flex flex-col gap-4")}>
            <UpdaterCard version={systemInfo?.appVersion} />
            <ProviderCard onSummary={setProvider} />
            {section === "models" && systemInfo && <UsageCard />}
          </div>
          {section === "appearance" && <div className="flex flex-col gap-4">
        <Card className="rounded-2xl border-border bg-card shadow-none">
          <CardHeader>
            <div className="flex items-center justify-between">
              <div>
                <CardTitle className="font-display text-base">外观主题</CardTitle>
                <CardDescription className="text-xs">
                  立即应用到整个工作台。
                </CardDescription>
              </div>
              <Badge variant="secondary" className="rounded-full font-mono text-[11px]">
                当前：{resolvedTheme === "dark" ? "dark" : "light"}
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-3">
            {THEME_OPTIONS.map(({ value, label, description, icon: Icon }) => {
              const selected = theme === value;
              return (
                <button
                  key={value}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => void setTheme(value)}
                  className={cn(
                    "relative flex cursor-pointer flex-col items-start gap-3 rounded-lg border p-3 text-left transition-colors",
                    selected
                      ? "border-primary bg-accent text-foreground"
                      : "border-border bg-background/50 text-muted-foreground hover:border-border-strong hover:text-foreground",
                  )}
                >
                  <ThemePreview value={value} />
                  <div className="flex items-center gap-2">
                    <Icon className="size-4 shrink-0" />
                    <div>
                      <div className="text-sm font-medium">{label}</div>
                      <div className="text-xs text-muted-foreground">{description}</div>
                    </div>
                    {selected && <CheckCircle2 className="absolute top-2 right-2 size-4 rounded-full bg-card text-success" aria-label="当前选择" />}
                  </div>
                </button>
              );
            })}
          </CardContent>
        </Card>
        <PreviewPreferences />
        </div>}

        {section === "storage" && <div className="flex flex-col gap-4">
        <AssetStorageCard />
        {error && (
          <div className="rounded-2xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-xs text-destructive">
            获取桌面端系统信息失败：{error}
          </div>
        )}

        {/* Storage & DB card */}
        <Card className="rounded-2xl border-border bg-card shadow-none">
          <CardHeader>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <FolderTree className="size-4 text-muted-foreground" />
                <div>
                  <CardTitle className="font-display text-base">本地存储与缓存</CardTitle>
                  <CardDescription className="text-xs">
                    软件同级 <code className="font-mono">data/</code> 优先，只读目录自动回退至{" "}
                    <code className="font-mono">%LOCALAPPDATA%\mona-canvas\data\</code>。
                  </CardDescription>
                </div>
              </div>
              {systemInfo && (
                <Badge
                  variant={systemInfo.dataPaths.isFallback ? "secondary" : "outline"}
                  className="rounded-full font-mono text-[11px]"
                >
                  {systemInfo.dataPaths.isFallback ? "回退模式" : systemInfo.dataPaths.dataRoot !== systemInfo.dataPaths.preferredRoot ? "自定义目录" : "默认目录"}
                </Badge>
              )}
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            {systemInfo ? (
              <>
                <div className="space-y-2 rounded-lg border border-border bg-muted/40 p-3 font-mono text-[11px]">
                  <PathRow label="data_root" value={systemInfo.dataPaths.dataRoot} />
                  <PathRow label="app.db" value={systemInfo.dataPaths.dbPath} />
                  <PathRow label="logs" value={systemInfo.logFile} />
                  <PathRow label="projects" value={systemInfo.dataPaths.projectsDir} />
                  <PathRow label="assets/global" value={systemInfo.dataPaths.globalAssetsDir} />
                  <PathRow label="cache" value={systemInfo.dataPaths.cacheDir} />
                  <PathRow label="templates" value={systemInfo.dataPaths.templatesDir} />
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="outline" size="sm" disabled={busy} onClick={() => void handleStorage("open")}>
                    打开数据目录
                  </Button>
                  <Button variant="secondary" size="sm" disabled={busy || loading}
                    onClick={() => void handleStorage(systemInfo.pendingWorkspace ? "cancel" : "migrate")}>
                    {systemInfo.pendingWorkspace ? "取消迁移" : "迁移工作空间"}
                  </Button>
                  <p className="w-full break-all text-xs text-muted-foreground">
                    {systemInfo.pendingWorkspace
                      ? `下次启动时复制并切换至 ${systemInfo.pendingWorkspace}，原目录将保留。`
                      : "选择上级目录，下次启动时将数据复制到新建的 Mona Canvas Data 文件夹。原目录将保留。"}
                  </p>
                  {(storageError || systemInfo.dataPaths.migrationError) && (
                    <p role="alert" className="text-xs text-destructive">{storageError || systemInfo.dataPaths.migrationError}</p>
                  )}
                </div>

                {systemInfo.dataPaths.isFallback && systemInfo.dataPaths.fallbackReason && (
                  <p className="text-[11px] text-warning">
                    首选目录 <code className="font-mono">{systemInfo.dataPaths.preferredRoot}</code>{" "}
                    不可写：{systemInfo.dataPaths.fallbackReason}
                  </p>
                )}

                <StorageManager/>
                <CacheTools key={systemInfo.dataPaths.cacheDir} refreshing={loading} />
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-3">
                  <div className="flex items-center gap-2 text-xs">
                    <Database className="size-3.5 text-success" />
                    <span className="font-medium text-foreground">
                      SQLite {systemInfo.db.sqliteVersion}
                    </span>
                    <span className="font-mono text-[11px] text-muted-foreground">
                      schema v{systemInfo.db.schemaVersion} · {systemInfo.db.tables.join(", ")}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    {logMessage && (
                      <span className="font-mono text-[11px] text-muted-foreground">
                        {logMessage}
                      </span>
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      className="rounded-full text-xs"
                      onClick={() => void handleWriteLog()}
                    >
                      <FileText className="size-3" />
                      写入测试日志
                    </Button>
                  </div>
                </div>
              </>
            ) : (
              <p className="text-xs text-muted-foreground">
                当前运行在纯浏览器预览环境，请使用{" "}
                <code className="rounded bg-muted px-1.5 py-0.5 font-mono">pnpm tauri dev</code>{" "}
                或打包后的桌面端查看本地 SQLite 与目录路径。
              </p>
            )}
          </CardContent>
        </Card>

        {/* Asset protocol verification card */}
        <Card className="rounded-2xl border-border bg-card shadow-none">
          <CardHeader>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ImageIcon className="size-4 text-muted-foreground" />
                <div>
                  <CardTitle className="font-display text-base">
                    asset:// 本地文件协议验证
                  </CardTitle>
                  <CardDescription className="text-xs">
                    通过 <code className="font-mono">convertFileSrc</code> 直接加载本地{" "}
                    <code className="font-mono">cache/asset-probe.svg</code>，不使用 base64。
                  </CardDescription>
                </div>
              </div>
              {assetStatus === "loaded" && (
                <Badge variant="outline" className="gap-1 rounded-full border-success/40 text-success">
                  <CheckCircle2 className="size-3" />
                  加载成功
                </Badge>
              )}
              {assetStatus === "error" && (
                <Badge variant="outline" className="gap-1 rounded-full border-destructive/40 text-destructive">
                  <XCircle className="size-3" />
                  加载失败
                </Badge>
              )}
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            {probeUrl ? (
              <div className="flex flex-wrap items-center gap-4">
                <img
                  src={probeUrl}
                  alt="Tauri asset protocol verification preview"
                  width={320}
                  height={120}
                  onLoad={() => setAssetStatus("loaded")}
                  onError={() => setAssetStatus("error")}
                  className="rounded-2xl border border-border-strong bg-muted"
                />
                <div className="min-w-0 flex-1 space-y-1 font-mono text-[11px] text-muted-foreground">
                  <div className="truncate" title={systemInfo?.assetProbePath}>
                    file: {systemInfo?.assetProbePath}
                  </div>
                  <div className="break-all">url: {probeUrl}</div>
                </div>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">仅在 Tauri 桌面端运行时验证本地协议。</p>
            )}
          </CardContent>
        </Card>
        </div>}
        </div>
      </div>
    </div>
  );
}

function SummaryRow({ label, value, ok }: { label: string; value: string; ok?: boolean }) {
  return <div className="flex items-center justify-between gap-2">
    <dt className="shrink-0 text-muted-foreground">{label}</dt>
    <dd className={cn("truncate font-mono text-[11px] tabular-nums", ok && "text-success")} title={value}>{value}</dd>
  </div>;
}

function ThemePreview({ value }: { value: ThemeMode }) {
  const preview = (dark: boolean) => (
    <span className={cn(dark ? "dark" : "", "flex min-w-0 flex-1")} data-theme-preview={dark ? "dark" : "light"}>
      <span className="flex flex-1 items-stretch gap-1.5 bg-background p-2 text-foreground">
        <span className="flex w-1/4 flex-col gap-1 rounded-sm bg-card p-1.5">
          <span className="h-1 w-3/4 rounded-full bg-foreground/30" />
          <span className="h-1 w-1/2 rounded-full bg-foreground/15" />
        </span>
        <span className="flex flex-1 flex-col gap-1.5 rounded-sm border bg-card p-2">
          <span className="h-1 w-2/5 rounded-full bg-foreground/30" />
          <span className="flex flex-1 gap-1.5"><span className="flex-1 rounded-sm bg-accent" /><span className="w-1/3 rounded-sm bg-accent" /></span>
        </span>
      </span>
    </span>
  );
  return <span aria-hidden="true" className="flex h-20 w-full overflow-hidden rounded-lg border border-border-strong">
    {value !== "light" && preview(true)}{value !== "dark" && preview(false)}
  </span>;
}

function PreviewPreferences() {
  const preferences = usePreferences();
  return <Card className="rounded-2xl shadow-none">
    <CardHeader>
      <CardTitle className="font-display text-base">快捷键、预览与任务提醒</CardTitle>
      <CardDescription className="text-xs">双击打开预览 · ← / → 切换版本 · Esc 退出 · Ctrl + S 保存 · Ctrl + F 搜索 · Ctrl + G 分组</CardDescription>
    </CardHeader>
    <CardContent className="grid gap-2 text-xs lg:grid-cols-2">
      {([["generateShortcut","Ctrl + Enter 生成 · 加 Shift 运行下游"],["toolShortcuts","V 选择 · H / 空格平移 · Shift + F 适配"],["hoverVideo", "悬停时静音预览视频"], ["merge", "同一批任务合并提醒"], ["sound", "任务结束提示音"], ["desktop", "Windows 桌面通知"]] as const)
        .map(([key,label]) => <div key={key} className="rounded-lg border p-3">
          <SettingsSwitch checked={preferences[key]} onChange={checked => usePreferences.setState({ [key]: checked })}>
            {label}
          </SettingsSwitch>
        </div>)}
    </CardContent>
  </Card>;
}

function CacheTools({ refreshing }: { refreshing: boolean }) {
  const [size, setSize] = useState<number>();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [clearing, setClearing] = useState(false);
  useEffect(() => {
    if (refreshing || clearing) return;
    let active = true;
    void temporaryCache().then(report => {
      if (active) {
        setSize(report.bytes);
        setError(prev => prev.startsWith("读取缓存失败") ? "" : prev);
      }
    }).catch(e => { if (active) setError(`读取缓存失败：${e}`); });
    return () => { active = false; };
  }, [refreshing, clearing]);
  const clear = async () => {
    setClearing(true); setError(""); setMessage("");
    try {
      const { bytes, files, skipped } = await temporaryCache(true);
      setMessage(`已清理 ${files} 个文件，释放 ${formatBytes(bytes) || "0 B"}`);
      if (skipped) setError(`${skipped} 个文件未清理，请检查文件占用或目录权限后重试。`);
    } catch (e) { setError(`清理失败：${e}`); }
    finally { setClearing(false); }
  };
  return <div className="flex items-center justify-between gap-3 rounded-lg border p-3 text-xs">
    <div className="space-y-1">
      <div className="font-medium">临时缓存 <span className="ml-1 font-mono tabular-nums">{size === undefined ? "—" : formatBytes(size) || "0 B"}</span></div>
      <p className="text-muted-foreground">清理中断的导出和模板导入临时文件，保留素材、封面和生成结果。</p>
      {message && <p role="status" className="text-success">{message}</p>}
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </div>
    <Button size="sm" variant="outline" className="rounded-full text-xs" disabled={clearing || refreshing || size === 0}
      onClick={() => void clear()}><Trash2 />{clearing ? "清理中…" : "清理临时缓存"}</Button>
  </div>;
}

function PathRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5 sm:flex-row sm:items-baseline sm:gap-3">
      <span className="w-28 shrink-0 text-muted-foreground">{label}</span>
      <span className="min-w-0 break-all text-foreground">{value}</span>
    </div>
  );
}
