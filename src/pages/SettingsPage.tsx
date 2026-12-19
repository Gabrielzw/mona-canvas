import {
  CheckCircle2,
  Database,
  FileText,
  FolderTree,
  Image as ImageIcon,
  Monitor,
  Moon,
  RefreshCw,
  Sun,
  Trash2,
  XCircle,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { ProviderCard } from "@/components/panels/ProviderCard";
import { UsageCard } from "@/components/panels/UsageCard";
import { StorageManager } from "@/components/panels/StorageManager";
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

export function SettingsPage({ systemInfo, loading, error, onRefresh }: SettingsPageProps) {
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
    <div className="h-full overflow-y-auto px-6 py-8">
      <div className="mx-auto flex max-w-4xl flex-col gap-5">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="font-display text-2xl font-semibold tracking-tight text-foreground">
              设置与环境诊断
            </h1>
            <p className="mt-1 text-xs text-muted-foreground">
              管理生成模型、外观偏好和本地工作空间。
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="rounded-full"
            onClick={onRefresh}
            disabled={loading}
          >
            <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
            刷新状态
          </Button>
        </div>

        <UpdaterCard version={systemInfo?.appVersion} />
        <ProviderCard />
        {systemInfo && <UsageCard/>}
        <PreviewPreferences />
        {/* Theme card */}
        <Card className="rounded-2xl border-border bg-card shadow-none">
          <CardHeader>
            <div className="flex items-center justify-between">
              <div>
                <CardTitle className="font-display text-base">外观主题</CardTitle>
                <CardDescription className="text-xs">
                  首次启动默认深色模式，支持通过右上角或此处切换。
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
                  onClick={() => void setTheme(value)}
                  className={cn(
                    "flex flex-col items-start gap-2 rounded-lg border p-3.5 text-left transition-colors",
                    selected
                      ? "border-primary bg-accent text-foreground"
                      : "border-border bg-background/50 text-muted-foreground hover:border-border-strong hover:text-foreground",
                  )}
                >
                  <Icon className="size-4" />
                  <div>
                    <div className="text-xs font-medium text-foreground">{label}</div>
                    <div className="text-[11px] text-muted-foreground">{description}</div>
                  </div>
                </button>
              );
            })}
          </CardContent>
        </Card>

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
      </div>
    </div>
  );
}

function PreviewPreferences() {
  const preferences = usePreferences();
  return <Card className="rounded-2xl shadow-none">
    <CardHeader>
      <CardTitle className="font-display text-base">快捷键、预览与任务提醒</CardTitle>
      <CardDescription className="text-xs">双击打开预览 · ← / → 切换版本 · Esc 退出 · Ctrl + S 保存 · Ctrl + F 搜索 · Ctrl + G 分组</CardDescription>
    </CardHeader>
    <CardContent className="grid grid-cols-2 gap-3 text-xs">
      {([["generateShortcut","Ctrl + Enter 生成 · 加 Shift 运行下游"],["toolShortcuts","V 选择 · H / 空格平移 · Shift + F 适配"],["hoverVideo", "悬停时静音预览视频"], ["merge", "同一批任务合并提醒"], ["sound", "任务结束提示音"], ["desktop", "Windows 桌面通知"]] as const)
        .map(([key,label]) => <label key={key} className="flex items-center justify-between rounded-lg border p-3">
          {label}<input className="accent-primary" type="checkbox" checked={preferences[key]}
            onChange={e => usePreferences.setState({ [key]: e.target.checked })} />
        </label>)}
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
