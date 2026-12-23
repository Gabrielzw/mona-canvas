import { Check, CheckCircle2, CircleHelp, Cloud, KeyRound, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ai, type AssetStorageInfo, type AssetStorageSettings } from "@/lib/ai";
import { cn } from "@/lib/utils";
import { settingsField } from "./SettingsControls";

const defaults: AssetStorageSettings = { endpoint: "", bucket: "", region: "auto", urlTtlMinutes: 1440 };

export function AssetStorageCard() {
  const [saved, setSaved] = useState<AssetStorageInfo>({ settings: defaults, hasCredentials: false });
  const [draft, setDraft] = useState<AssetStorageSettings>(defaults);
  const [accessKeyId, setAccessKeyId] = useState<string | null>(null);
  const [secretAccessKey, setSecretAccessKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved.settings) || accessKeyId !== null || secretAccessKey !== null;
  const edit = (patch: Partial<AssetStorageSettings>) => { setDraft(value => ({ ...value, ...patch })); setError(""); setMessage(""); };

  useEffect(() => {
    void ai.assetStorage().then(value => { setSaved(value); setDraft(value.settings); }).catch(value => setError(String(value)));
  }, []);

  const save = async () => {
    setBusy(true); setError(""); setMessage("");
    try {
      const next = await ai.saveAssetStorage(draft, accessKeyId, secretAccessKey);
      setSaved(next); setDraft(next.settings); setAccessKeyId(null); setSecretAccessKey(null);
      setMessage("素材库设置已保存");
    } catch (value) { setError(String(value)); }
    finally { setBusy(false); }
  };

  return <Card className="rounded-2xl border-border bg-card shadow-none">
    <CardHeader className="pb-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <span className="grid size-8 shrink-0 place-items-center rounded-lg border bg-background"><Cloud className="size-4 text-muted-foreground" /></span>
          <div>
            <CardTitle className="font-display text-base">云端素材库 · Cloudflare R2</CardTitle>
            <CardDescription className="mt-1 max-w-2xl text-xs leading-relaxed">
              全局素材存储设置，与服务商和模型无关。启用后，生成请求中的本地参考素材会先上传至私有桶，再以限时 HTTPS 链接交给当前协议适配器；保存配置不会上传素材或调用生成服务。
            </CardDescription>
          </div>
        </div>
        <Badge variant={saved.hasCredentials ? "outline" : "secondary"} className="h-6 gap-1 rounded-full px-2 text-[10px] font-normal">
          {saved.hasCredentials ? <CheckCircle2 className="size-3 text-success" /> : <CircleHelp className="size-3" />}
          {saved.hasCredentials ? "凭据已安全保存" : "未配置"}
        </Badge>
      </div>
    </CardHeader>
    <CardContent className="space-y-3">
      <div className="grid gap-2.5 sm:grid-cols-2">
        <label className="space-y-1.5 text-xs font-medium">S3 API 端点
          <input className={settingsField} value={draft.endpoint} aria-label="R2 S3 API 端点"
            placeholder="https://<账户 ID>.r2.cloudflarestorage.com"
            onChange={event => edit({ endpoint: event.target.value })} />
        </label>
        <label className="space-y-1.5 text-xs font-medium">私有存储桶
          <input className={settingsField} value={draft.bucket} aria-label="R2 存储桶名称"
            placeholder="mona-canvas-media" onChange={event => edit({ bucket: event.target.value })} />
        </label>
        <label className="space-y-1.5 text-xs font-medium">Access Key ID
          <span className="relative block">
            <input type="password" autoComplete="new-password" aria-label="R2 Access Key ID"
              value={accessKeyId ?? ""} className={cn(settingsField, "pr-10")}
              placeholder={saved.hasCredentials && accessKeyId === null ? "凭据已保存 · 留空保留" : "粘贴 R2 Access Key ID"}
              onChange={event => setAccessKeyId(event.target.value)} />
            <span className="absolute inset-y-0 right-2 flex items-center px-1">
              {saved.hasCredentials && accessKeyId === null ? <ShieldCheck className="size-4 text-success" /> : <KeyRound className="size-4 text-muted-foreground" />}
            </span>
          </span>
        </label>
        <label className="space-y-1.5 text-xs font-medium">Secret Access Key
          <input type="password" autoComplete="new-password" aria-label="R2 Secret Access Key"
            value={secretAccessKey ?? ""} className={settingsField}
            placeholder={saved.hasCredentials && secretAccessKey === null ? "凭据已保存 · 留空保留" : "粘贴 R2 Secret Access Key"}
            onChange={event => setSecretAccessKey(event.target.value)} />
        </label>
        <label className="space-y-1.5 text-xs font-medium">签名链接有效期
          <select className={settingsField} aria-label="R2 签名链接有效期" value={draft.urlTtlMinutes}
            onChange={event => edit({ urlTtlMinutes: Number(event.target.value) })}>
            <option value={360}>6 小时</option><option value={1440}>24 小时 · 推荐</option>
            <option value={4320}>3 天</option><option value={10080}>7 天</option>
          </select>
        </label>
      </div>
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        R2 凭据仅保存在 Windows 凭据管理器。参考素材使用后会尝试立即删除；建议为 <code className="rounded bg-muted px-1 py-0.5 font-mono">mona-canvas/temp/</code> 配置 1 天生命周期规则，清理异常退出留下的文件。
      </p>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
        <div className={cn("min-h-5 text-xs", error ? "text-destructive" : "text-muted-foreground")} aria-live="polite">
          {error || message || (dirty ? "有未保存的修改" : "R2 设置对所有服务商全局生效")}
        </div>
        <div className="flex gap-2">
          {saved.hasCredentials && <Button variant="outline" size="sm" className="h-8 rounded-full text-xs" disabled={busy}
            onClick={() => { setAccessKeyId(""); setSecretAccessKey(""); }}>清除凭据</Button>}
          <Button size="sm" className="h-8 rounded-full px-4 text-xs" disabled={!dirty || busy} onClick={() => void save()}>
            <Check className="size-3.5" />{busy ? "保存中…" : "保存素材库"}
          </Button>
        </div>
      </div>
    </CardContent>
  </Card>;
}
