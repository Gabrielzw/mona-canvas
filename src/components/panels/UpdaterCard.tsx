import { ArrowUpCircle, CheckCircle2, Download, Loader2, RefreshCw } from "lucide-react";
import { Dialog } from "radix-ui";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { isDesktopRuntime } from "@/lib/ipc";
import { formatBytes } from "@/lib/ports";
import { useSettingsStore } from "@/stores/settings";
import { useUpdater } from "@/stores/updater";

function Progress() {
  const { phase, progress } = useUpdater();
  if (phase !== "downloading") return null;
  const loaded = progress?.downloaded ?? 0;
  const total = progress?.total;
  const percent = total ? Math.min(100, Math.floor(loaded * 100 / total)) : undefined;
  return <div className="space-y-2">
    <div className="flex justify-between gap-2 text-muted-foreground">
      {percent === 100 ? "正在校验签名…" : "正在下载…"}
      <span className="font-mono tabular-nums">{formatBytes(loaded) || "0 B"}
        {total ? ` / ${formatBytes(total)} · ${percent}%` : ""}</span>
    </div>
    <progress className="block h-1.5 w-full accent-foreground" aria-label="下载进度" max={100} value={percent} />
  </div>;
}

export function UpdaterCard({ version }: { version?: string }) {
  const { phase, check, release, error } = useUpdater();
  const auto = useSettingsStore(s => s.autoUpdateCheck);
  const setAuto = useSettingsStore(s => s.setAutoUpdateCheck);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  if (!isDesktopRuntime()) return null;
  const checking = phase === "checking";
  const change = async () => {
    setSaving(true); setMessage("");
    try { await setAuto(!auto); }
    catch (e) { setMessage(`无法保存偏好：${e}`); }
    finally { setSaving(false); }
  };
  return <Card className="rounded-2xl border-border bg-card shadow-none">
    <CardHeader>
      <CardTitle className="flex items-center gap-2 font-display text-base">
        <ArrowUpCircle size={16} />软件更新
        {version && <span className="rounded-full bg-muted px-2 py-1 font-mono text-xs font-normal tabular-nums">v{version}</span>}
      </CardTitle>
      <CardDescription className="text-xs" role="status">
        {checking ? "正在检查 GitHub Releases…" : phase === "current" ? "当前已是最新版本。"
          : release ? `发现新版本 v${release.version}${phase === "ready" ? "，已下载并验证签名。" : ""}`
          : "从 GitHub Releases 获取正式版本。"}
      </CardDescription>
    </CardHeader>
    <CardContent className="space-y-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <label className="mr-auto flex items-center gap-2">
          <input type="checkbox" className="accent-foreground" checked={auto} disabled={saving} onChange={() => void change()} />
          启动时自动检查更新
        </label>
        <Button size="sm" variant="outline" className="rounded-full text-xs"
          disabled={checking || phase === "downloading" || phase === "installing"} onClick={() => void check()}>
          <RefreshCw className={checking ? "motion-safe:animate-spin" : ""} />检查更新
        </Button>
        {release && <Button className="rounded-full text-xs" size="sm" disabled={checking}
          onClick={() => useUpdater.setState({ open: true })}>
          {phase === "ready" ? "准备安装" : phase === "downloading" ? "查看进度" : "查看新版"}
        </Button>}
      </div>
      <Progress />
      {(message || error) && <p className="text-destructive" role="alert">{message || error}</p>}
    </CardContent>
  </Card>;
}

export function UpdateDialog() {
  const hydrated = useSettingsStore(s => s.hydrated);
  const checked = useRef(false);
  const { open, phase, release, error, download, cancel, install } = useUpdater();
  useEffect(() => {
    if (!hydrated || checked.current || !isDesktopRuntime() || import.meta.env.DEV) return;
    checked.current = true;
    if (useSettingsStore.getState().autoUpdateCheck) void useUpdater.getState().check(true);
  }, [hydrated]);
  if (!release) return null;
  const installing = phase === "installing";
  return <Dialog.Root open={open} onOpenChange={next => {
    if (!installing) useUpdater.setState({ open: next });
  }}>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-50 bg-background/70" />
      <Dialog.Content data-canvas-dialog
        className="surface-glass fixed top-1/2 left-1/2 z-50 max-h-[85vh] w-[440px] -translate-1/2 space-y-4 overflow-auto rounded-2xl p-5 text-xs">
        <Dialog.Title className="flex items-center gap-2 font-display text-base font-semibold">
          <ArrowUpCircle size={18} />Mona Canvas <span className="font-mono tabular-nums">v{release.version}</span>
        </Dialog.Title>
        <Dialog.Description className="text-muted-foreground">
          {phase === "ready" || installing ? "安装前会保存画布。请先完成或取消当前任务，安装后应用将自动重启。"
            : "新版本已发布。可以在后台下载，验证完成后再安装。"}
        </Dialog.Description>
        {!!release.notes && <div className="max-h-52 overflow-y-auto rounded-lg border bg-card p-3 leading-relaxed whitespace-pre-wrap break-words select-text">
          {release.notes}
        </div>}
        <Progress />
        {phase === "ready" && <p className="flex items-center gap-2 text-success"><CheckCircle2 size={14} />签名和版本校验通过</p>}
        {error && <p role="alert" className="text-destructive">{error}</p>}
        <div className="flex items-center justify-end gap-2">
          {!installing && <Dialog.Close asChild><Button size="sm" className="rounded-full text-xs" variant="outline">
            {phase === "downloading" ? "后台下载" : "稍后再说"}
          </Button></Dialog.Close>}
          {phase === "downloading" ? <Button size="sm" variant="secondary" className="rounded-full text-xs" onClick={() => void cancel()}>取消下载</Button>
            : <Button size="sm" className="rounded-full text-xs" disabled={installing || phase === "checking"}
              onClick={() => void (phase === "ready" ? install() : download())}>
              {installing ? <><Loader2 className="motion-safe:animate-spin" />正在准备安装…</>
                : phase === "ready" ? "安装并重启" : <><Download />下载更新</>}
            </Button>}
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
