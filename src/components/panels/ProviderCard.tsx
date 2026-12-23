import { AlertCircle, Check, CheckCircle2, CircleHelp, Cloud, CloudDownload, FileJson2, KeyRound, Plus, PlugZap, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ai, type ProviderInfo, type ProviderSettings } from "@/lib/ai";
import { isDesktopRuntime } from "@/lib/ipc";
import { updateSites } from "@/stores/tasks";
import { availableModels, referenceCap, referenceLimit, syncModels } from "@/lib/model-catalog";
import { cn } from "@/lib/utils";
import { ModelCatalog } from "./ModelCatalog";
import { ModelRules } from "./ModelRules";
import { SettingsDisclosure, settingsField } from "./SettingsControls";

const routes = [
  { kind: "llm", label: "文本", protocol: "Chat Completions", caption: "对话与提示词" },
  { kind: "image", label: "图片", protocol: "Images", caption: "文生图与参考图" },
  { kind: "video", label: "视频", protocol: "Videos", caption: "提交、轮询与本地下载" },
  { kind: "audio", label: "音频", protocol: "Speech", caption: "语音生成与音频参考" },
] as const;

const adapters = [
  { id: "jik", name: "即客 JIK", detail: "已适配协议" },
  { id: "openai-compatible", name: "兼容接口", detail: "OpenAI API" },
  { id: "aihuw", name: "AIHUW", detail: "8 条视频线路" },
  { id: "profile", name: "自定义 JSON", detail: "导入协议" },
] as const;
const aihuwLines = [
  ["auto", "自动识别", "常见线路模型 ID"],
  ["mcmb", "MCMB", "麦麦 · 标准数组"],
  ["qqjy", "区区", "seconds · reference_*"],
  ["xgxg", "兴广", "duration · ratio"],
  ["sjnw", "视界", "aspect_ratio · reference_*"],
  ["zrst", "姿柔", "duration_sec · omni"],
  ["ayou", "诶优", "references · type/url"],
  ["xisi", "西西", "input.media · parameters"],
  ["daa", "大A", "多模态数组"],
] as const;

export type ProviderSummary = { name: string; models: number; hasKey: boolean };

export function ProviderCard({ onSummary }: { onSummary?: (summary: ProviderSummary) => void }) {
  const [sites, setSites] = useState<ProviderInfo[]>([]);
  const [index, setIndex] = useState(0);
  const [error, setError] = useState("");
  const info = sites[index];
  const refresh = useCallback(async (selectId?: string) => {
    if (!isDesktopRuntime()) return;
    try {
      const next = await ai.providers();
      setSites(next);
      if (selectId) {
        const index = next.findIndex(item => item.settings.id === selectId);
        if (index >= 0) setIndex(index);
      } else setIndex(current => Math.min(current, Math.max(0, next.length - 1)));
      setError("");
      updateSites(next.map(row => row.settings));
    } catch (err) { setError(String(err)); }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    if (info) onSummary?.({ name: info.settings.name, models: info.settings.models.length, hasKey: info.hasKey });
  }, [info, onSummary]);
  const addProvider = () => {
    if (!info) return;
    const draft: ProviderInfo = { hasKey: false, hasChatKey: false, hasR2Credentials: false, settings: {
      ...info.settings, id: crypto.randomUUID(), name: `服务商 ${sites.length + 1}`,
      jik: false, adapter: "openai-compatible", baseUrl: "", chatUrl: "",
      llm: "", image: "", video: "", audio: "", models: [], chatModels: [],
      catalog: {}, chatCatalog: {}, favorites: [], rules: {}, imageLimits: {}, referenceLimits: {},
      r2Endpoint: "", r2Bucket: "", r2Region: "auto", r2UrlTtlMinutes: 1440,
      protocolProfile: null,
    } };
    setSites(rows => [...rows, draft]);
    setIndex(sites.length);
  };
  if (!info) return <Card className="rounded-2xl border-border bg-card shadow-none">
    <CardContent className="py-6 text-sm text-muted-foreground">{error || (isDesktopRuntime() ? "正在读取服务商配置…" : "请在桌面端配置模型和密钥。")}</CardContent>
  </Card>;
  const patchProvider = (fresh: ProviderInfo) => {
    setSites(rows => rows.map(row => row.settings.id === fresh.settings.id ? fresh : row));
    updateSites([...sites.filter(row => row.settings.id !== fresh.settings.id), fresh].map(row => row.settings));
    void refresh(fresh.settings.id);
  };
  return <ProviderForm key={info.settings.id} info={info} sites={sites} onAdd={addProvider} onSaved={patchProvider}
    onSelect={id => {
      const next = sites.findIndex(row => row.settings.id === id);
      if (next >= 0) setIndex(next);
    }} />;
}

function ProviderForm({ info, sites, onAdd, onSaved, onSelect }: {
  info: ProviderInfo;
  sites: ProviderInfo[];
  onAdd: () => void;
  onSaved: (info: ProviderInfo) => void;
  onSelect: (id: string) => void;
}) {
  const [saved, setSaved] = useState(info);
  const [s, set] = useState(info.settings);
  const [key, setKey] = useState<string | null>(null);
  const [chatKey, setChatKey] = useState<string | null>(null);
  const [r2AccessKeyId, setR2AccessKeyId] = useState<string | null>(null);
  const [r2SecretAccessKey, setR2SecretAccessKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [showR2Secret, setShowR2Secret] = useState(false);
  const dirty = JSON.stringify(s) !== JSON.stringify(saved.settings) || key !== null || chatKey !== null
    || r2AccessKeyId !== null || r2SecretAccessKey !== null;
  const edit = (patch: Partial<ProviderSettings>) => {
    set(current => ({ ...current, ...patch }));
    setMessage("");
    setError("");
  };
  const save = useCallback(async (mode: "save" | "test" | "chat") => {
    setBusy(true); setError(""); setMessage("");
    try {
      let next = s;
      let feedback = "配置已保存";
      if (mode !== "save") {
        const chat = mode === "chat";
        const result = await ai.test(s, chat ? chatKey : key, chat);
        next = syncModels(s, result, chat);
        feedback = `${chat ? "文本接口" : "模型接口"}已连接 · 同步 ${result.models.length} 个模型${result.balance == null ? "" : ` · 余额 ¥${result.balance.toFixed(2)}`}`;
      }
      const fresh = await ai.save(next, key, chatKey, r2AccessKeyId, r2SecretAccessKey);
      setSaved(fresh); set(fresh.settings); setKey(null); setChatKey(null);
      setR2AccessKeyId(null); setR2SecretAccessKey(null); setMessage(feedback); onSaved(fresh);
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }, [chatKey, key, onSaved, r2AccessKeyId, r2SecretAccessKey, s]);
  const updateChat: React.Dispatch<React.SetStateAction<string | null>> = value => setChatKey(value);
  const updateMain: React.Dispatch<React.SetStateAction<string | null>> = value => setKey(value);
  const selectAdapter = (adapter: string) => {
    if (adapter === s.adapter) return;
    edit({ adapter, jik: adapter === "jik", ...(adapter === "profile" ? {} : { protocolProfile: null }), catalog: {}, models: [] });
  };
  const siteFields = (chat: boolean) => {
    const url = chat ? "chatUrl" : "baseUrl";
    const secret = chat ? chatKey : key;
    const update = chat ? updateChat : updateMain;
    const stored = chat ? saved.hasChatKey : saved.hasKey;
    const keep = stored && saved.settings[url] === s[url];
    return <div className="grid gap-3 lg:grid-cols-[1fr_1fr_auto] lg:items-end">
      <label className="space-y-1.5 text-xs font-medium">{chat ? "独立文本接口" : "服务端点"}
        <input className={settingsField} value={s[url]} aria-label={chat ? "文本 Base URL" : "Base URL"}
          placeholder={chat ? "留空时共用主站地址" : "https://api.example.com/v1"}
          onChange={event => { update(null); edit({ [url]: event.target.value, [chat ? "chatModels" : "models"]: [], [chat ? "chatCatalog" : "catalog"]: {} }); }} />
      </label>
      <label className="space-y-1.5 text-xs font-medium">{chat ? "文本 API Key" : "API Key · 安全保存在 Windows 凭据管理器"}
        <span className="relative block">
          <input type={showSecret ? "text" : "password"} autoComplete="new-password" disabled={chat && !s.chatUrl.trim()}
            aria-label={chat ? "文本 API Key" : "API Key"} value={secret ?? ""} className={cn(settingsField, "pr-10")}
            placeholder={secret === "" ? "保存后删除已保存的密钥" : keep ? "密钥已安全保存 · 留空保留" : "输入服务商提供的密钥"}
            onChange={event => { update(event.target.value || null); edit({}); }} />
          <button type="button" className="absolute inset-y-0 right-2 cursor-pointer px-1 text-muted-foreground hover:text-foreground"
            aria-label={showSecret ? "隐藏密钥" : "显示密钥"} onClick={() => setShowSecret(value => !value)}>
            {stored && secret == null ? <ShieldCheck className="size-4 text-success" aria-label="已保存的密钥" /> : <KeyRound className="size-4" />}
          </button>
        </span>
      </label>
      <Button variant="outline" size="sm" className="h-9 rounded-full text-xs" disabled={!s[url].trim() || busy || (!secret && !keep)}
        onClick={() => void save(chat ? "chat" : "test")}><PlugZap />{chat ? "连接文本接口" : "同步模型"}</Button>
    </div>;
  };
  return <div className="flex flex-col gap-3.5">
    <Card className="overflow-hidden rounded-2xl border-border-strong bg-card shadow-none">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-3.5 py-3 sm:px-4">
        <label className="flex min-w-0 items-center gap-2 text-xs font-medium">
          <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-muted"><KeyRound className="size-3.5" aria-hidden="true" /></span>
          <span className="sr-only">选择服务商</span>
          <select aria-label="配置服务商" className="max-w-38 cursor-pointer truncate bg-transparent font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring"
            value={info.settings.id} onChange={event => onSelect(event.target.value)}>
            {sites.map((row, i) => <option key={row.settings.id} value={row.settings.id}>{row.settings.name}{i === 0 ? " · 默认" : ""}</option>)}
          </select>
        </label>
        <span className="flex items-center gap-1">
          <Badge variant={saved.hasKey ? "outline" : "secondary"} className="h-6 gap-1 rounded-full px-2 text-[10px] font-normal">
            {saved.hasKey ? <CheckCircle2 className="size-3 text-success" /> : <CircleHelp className="size-3" />}
            {saved.hasKey ? "密钥已保存" : "尚未连接"}
          </Badge>
          <Button variant="ghost" size="sm" className="h-7 rounded-full px-2 text-xs" onClick={onAdd}><Plus />添加站点</Button>
        </span>
      </div>
      <CardContent className="space-y-4 p-3.5 sm:p-4">
        {s.adapter === "aihuw" && <div className="space-y-1.5">
          <label className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-medium">视频服务线路</span>
            <select aria-label="AIHUW 视频线路" className="h-8 min-w-42 cursor-pointer rounded-lg border border-border-strong bg-background px-2 text-xs outline-none focus:border-ring"
              value={s.aihuwLine ?? "auto"} onChange={event => edit({ aihuwLine: event.target.value as ProviderSettings["aihuwLine"] })}>
              {aihuwLines.map(([id, label, shape]) => <option key={id} value={id}>{label} · {shape}</option>)}
            </select>
            <span className="text-muted-foreground">可为不同线路各建一个服务商配置。</span>
          </label>
          <p className="pl-0.5 text-[11px] leading-relaxed text-muted-foreground">
            此选择只影响视频请求格式；文字、图片和音频仍走兼容接口。配置下方的 R2 后，可将本地参考素材安全转换成限时 HTTPS 链接。
          </p>
        </div>}
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
          <label className="space-y-1.5 text-xs font-medium">服务商名称
            <input className={cn(settingsField, "max-w-sm")} maxLength={40} value={s.name} onChange={event => edit({ name: event.target.value })} />
          </label>
          <div className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-xs sm:min-w-44">
            <span className="text-muted-foreground">站点并发</span>
            <div className="flex items-center gap-2">
              <button type="button" aria-label="降低服务商并发" disabled={s.concurrency <= 1 || busy} className="grid size-6 cursor-pointer place-items-center rounded-full border hover:bg-accent disabled:opacity-40" onClick={() => edit({ concurrency: Math.max(1, s.concurrency - 1) })}>−</button>
              <span className="min-w-4 text-center font-mono tabular-nums">{s.concurrency}</span>
              <button type="button" aria-label="提高服务商并发" disabled={s.concurrency >= 8 || busy} className="grid size-6 cursor-pointer place-items-center rounded-full border hover:bg-accent disabled:opacity-40" onClick={() => edit({ concurrency: Math.min(8, s.concurrency + 1) })}>+</button>
            </div>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted/70 p-1 sm:grid-cols-4" role="group" aria-label="接口协议">
          {adapters.map(({ id, name, detail }) => <button key={id} type="button" aria-pressed={s.adapter === id}
            disabled={busy} title={detail} onClick={() => selectAdapter(id)}
            className="flex min-h-10 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-lg px-2 text-xs font-medium text-muted-foreground transition-colors
              hover:text-foreground aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-sm disabled:cursor-default">
            {name}<span className="text-[10px] font-normal text-muted-foreground">{detail}</span>
          </button>)}
        </div>
        <div className="flex flex-col gap-3">{siteFields(false)}
          <SettingsDisclosure title="为文字使用不同的服务商地址">
            <div className="space-y-3"><p className="text-xs text-muted-foreground">留空后文字生成共用主站端点、密钥和模型目录。</p>{siteFields(true)}</div>
          </SettingsDisclosure>
        </div>
        {s.adapter === "aihuw" && <section aria-labelledby="r2-heading" className="rounded-xl border border-border-strong bg-background/45 p-3 sm:p-3.5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="flex items-start gap-2.5">
              <span className="grid size-8 shrink-0 place-items-center rounded-lg border bg-card"><Cloud className="size-4 text-muted-foreground" aria-hidden="true" /></span>
              <div>
                <h3 id="r2-heading" className="text-xs font-semibold">Cloudflare R2 · 本地素材中转</h3>
                <p className="mt-1 max-w-2xl text-[11px] leading-relaxed text-muted-foreground">
                  运行视频任务时才会将参考图、视频或音频上传到私有桶，再把限时签名链接交给 AIHUW。保存设置不会上传素材或发送生成请求。使用仅限目标桶的 Object Read &amp; Write 凭据；密钥只保存在 Windows 凭据管理器。
                </p>
              </div>
            </div>
            <Badge variant={saved.hasR2Credentials ? "outline" : "secondary"} className="h-6 gap-1 rounded-full px-2 text-[10px] font-normal">
              {saved.hasR2Credentials ? <CheckCircle2 className="size-3 text-success" /> : <CircleHelp className="size-3" />}
              {saved.hasR2Credentials ? "凭据已安全保存" : "尚未配置凭据"}
            </Badge>
            {saved.hasR2Credentials && <Button variant="ghost" size="sm" className="h-6 rounded-full px-2 text-[10px]"
              onClick={() => { setR2AccessKeyId(""); setR2SecretAccessKey(""); edit({}); }}>清除凭据</Button>}
          </div>
          <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
            <label className="space-y-1.5 text-xs font-medium">S3 API 端点
              <input className={settingsField} value={s.r2Endpoint} aria-label="R2 S3 API 端点"
                placeholder="https://<账户 ID>.r2.cloudflarestorage.com"
                onChange={event => edit({ r2Endpoint: event.target.value })} />
            </label>
            <label className="space-y-1.5 text-xs font-medium">私有存储桶
              <input className={settingsField} value={s.r2Bucket} aria-label="R2 存储桶名称"
                placeholder="mona-canvas-media"
                onChange={event => edit({ r2Bucket: event.target.value })} />
            </label>
            <label className="space-y-1.5 text-xs font-medium">Access Key ID
              <span className="relative block">
                <input type="password" autoComplete="new-password" aria-label="R2 Access Key ID"
                  value={r2AccessKeyId ?? ""} className={cn(settingsField, "pr-10")}
                  placeholder={saved.hasR2Credentials && r2AccessKeyId === null ? "凭据已保存 · 留空保留" : "粘贴 R2 Access Key ID"}
                  onChange={event => { setR2AccessKeyId(event.target.value); edit({}); }} />
                <span className="absolute inset-y-0 right-2 flex items-center px-1">
                  {saved.hasR2Credentials && r2AccessKeyId === null
                    ? <ShieldCheck className="size-4 text-success" aria-label="已安全保存的 R2 凭据" />
                    : <KeyRound className="size-4 text-muted-foreground" aria-hidden="true" />}
                </span>
              </span>
            </label>
            <label className="space-y-1.5 text-xs font-medium">Secret Access Key
              <span className="relative block">
                <input type={showR2Secret ? "text" : "password"} autoComplete="new-password" aria-label="R2 Secret Access Key"
                  value={r2SecretAccessKey ?? ""} className={cn(settingsField, "pr-10")}
                  placeholder={saved.hasR2Credentials && r2SecretAccessKey === null ? "凭据已保存 · 留空保留" : "粘贴 R2 Secret Access Key"}
                  onChange={event => { setR2SecretAccessKey(event.target.value); edit({}); }} />
                <button type="button" className="absolute inset-y-0 right-2 cursor-pointer px-1 text-muted-foreground hover:text-foreground"
                  aria-label={showR2Secret ? "隐藏 R2 Secret Access Key" : "显示 R2 Secret Access Key"}
                  onClick={() => setShowR2Secret(value => !value)}>
                  {showR2Secret ? <KeyRound className="size-4" /> : <ShieldCheck className="size-4" />}
                </button>
              </span>
            </label>
            <label className="space-y-1.5 text-xs font-medium">签名链接有效期
              <select className={settingsField} aria-label="R2 签名链接有效期" value={s.r2UrlTtlMinutes}
                onChange={event => edit({ r2UrlTtlMinutes: Number(event.target.value) })}>
                <option value={360}>6 小时</option>
                <option value={1440}>24 小时 · 推荐</option>
                <option value={4320}>3 天</option>
                <option value={10080}>7 天</option>
              </select>
            </label>
            <div className="flex items-end pb-1 text-[10px] leading-relaxed text-muted-foreground sm:col-span-2">
              素材在任务结束后立即删除。建议在 R2 桶中为 <code className="mx-1 rounded bg-muted px-1 py-0.5 font-mono">mona-canvas/temp/</code>
              添加 1 天自动删除规则，为程序异常退出提供清理兜底。
            </div>
          </div>
        </section>}
        {s.adapter === "profile" && <ProfileImport value={s.protocolProfile ?? ""} busy={busy}
          onChange={protocolProfile => edit({ protocolProfile })} onError={setError} />}
        <div aria-live="polite" className={cn("flex min-h-8 items-center gap-2 border-t pt-3 text-xs", error && "text-destructive", message && !error && "text-success")}>
          {error ? <><AlertCircle className="size-3.5 shrink-0" /><span>{error}</span></> : message
            ? <><CheckCircle2 className="size-3.5 shrink-0" /><span>{message}</span></>
            : <span className="text-muted-foreground">{busy ? "正在连接服务商…" : "API 请求由本机安全发送。仅凭接口连通性不会启动生成任务。"}</span>}
        </div>
      </CardContent>
    </Card>
    <section aria-labelledby="default-model-heading" className="overflow-hidden rounded-2xl border border-border bg-card">
      <header className="flex items-center justify-between gap-2 px-3.5 py-3 sm:px-4">
        <div><h2 id="default-model-heading" className="font-display text-sm font-semibold">默认模型路由</h2>
          <p className="mt-1 text-xs text-muted-foreground">在画布中新建节点时使用；单个节点可单独切换模型。</p></div>
        <Badge variant="outline" className="shrink-0 rounded-full px-2 text-[10px] font-normal">{s.models.length} 个同步模型</Badge>
      </header>
      <div className="grid grid-cols-2 gap-2 px-3.5 pb-3.5 sm:px-4 sm:pb-4 xl:grid-cols-4">
        {routes.map(({ kind, label, protocol, caption }) => {
          const models = availableModels(s, kind);
          const current = s[kind];
          return <label key={kind} className={cn("min-w-0 space-y-2 rounded-lg border p-3", current && "border-border-strong bg-background/40")}>
            <span className="flex items-center justify-between gap-1">
              <span className="text-xs font-semibold">{label}生成</span>
              <span className="hidden truncate font-mono text-[9px] text-muted-foreground 2xl:inline">{protocol}</span>
            </span>
            <input aria-label={`${label}默认模型`} list={`settings-models-${kind}`} className="h-8 w-full rounded-lg border border-border-strong bg-background px-2 font-mono text-[11px] outline-none focus:border-ring"
              value={current} placeholder="粘贴或选择模型 ID" onChange={event => edit({ [kind]: event.target.value })} />
            <datalist id={`settings-models-${kind}`}>{models.map(id => <option key={id} value={id} />)}</datalist>
            <span className="block truncate text-[10px] text-muted-foreground">{current || caption}</span>
            {kind !== "llm" && <span className="flex items-center gap-1 text-[10px] text-muted-foreground">
              最多 <select aria-label={`${label}模型参考图上限`} className="cursor-pointer rounded border bg-background px-1 py-0.5 text-foreground"
                value={referenceLimit(s, kind, current)} onChange={event => edit({ referenceLimits: { ...s.referenceLimits, [current.trim()]: Number(event.target.value) } })}>
                {Array.from({ length: referenceCap(s, kind, current) + 1 }, (_, n) => <option value={n} key={n}>{n}</option>)}
              </select>{kind === "image" ? "张参考图" : "张参考图 / 视频素材"}
            </span>}
          </label>;
        })}
      </div>
    </section>
    <ModelCatalog site={s} edit={edit} />
    <div className="grid gap-2.5 sm:grid-cols-2">
      <SettingsDisclosure title="生成规格与模型单价">
        <ModelRules settings={s} edit={edit} />
      </SettingsDisclosure>
      <SettingsDisclosure title="视频端点与响应字段" icon={<PlugZap className="size-4 text-muted-foreground" />}>
        <p className="mb-2 text-xs leading-relaxed text-muted-foreground">仅自定义 JSON 使用协议文件中的字段映射。其余适配器由程序自动处理。</p>
        <div className="grid grid-cols-2 gap-2">
          {([
            ["videoPath", "提交端点"],
            ["pollPath", "查询端点 · {id}"],
            ["idField", "任务 ID 字段"],
            ["statusField", "任务状态字段"],
            ["resultField", "结果下载地址"],
          ] as const).map(([name, label]) => <label key={name} className="min-w-0 text-xs text-muted-foreground">
            {label}<input aria-label={label} spellCheck={false} className="mt-1 block h-8 w-full rounded-lg border bg-background px-2 font-mono text-[11px] text-foreground outline-none focus:border-ring"
              value={s[name]} onChange={event => edit({ [name]: event.target.value })} />
          </label>)}
        </div>
      </SettingsDisclosure>
    </div>
    <div className="sticky bottom-2 z-10 rounded-2xl border border-border-strong bg-card/95 shadow-[0_12px_36px_-18px_rgb(0_0_0/.45)] supports-[backdrop-filter]:bg-card/85 supports-[backdrop-filter]:backdrop-blur-xl">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2.5 sm:px-4">
        <div className="flex min-w-0 items-center gap-2 text-xs">
          <span className={cn("size-2 shrink-0 rounded-full", error ? "bg-destructive" : dirty ? "bg-warning" : "bg-success")} aria-hidden="true" />
          <span aria-live="polite" className="truncate font-medium">{busy ? "正在连接服务商…" : error ? "配置尚未保存" : message || (dirty ? "有未保存的修改" : "配置已安全保存")}</span>
          <span className="hidden text-muted-foreground sm:inline">· 密钥保存在 Windows 凭据管理器</span>
        </div>
        <div className="flex shrink-0 gap-2">
          {dirty && <Button variant="ghost" size="sm" className="h-8 rounded-full text-xs" disabled={busy}
            onClick={() => { set(info.settings); setKey(null); setChatKey(null); setR2AccessKeyId(null); setR2SecretAccessKey(null); setError(""); setMessage(""); }}>还原</Button>}
          <Button size="sm" className="h-8 min-w-23 rounded-full px-4 text-xs" disabled={!dirty || busy}
            onClick={() => void save("save")}>{busy ? "保存中…" : <><Check className="size-3.5" />保存配置</>}</Button>
        </div>
      </div>
    </div>
  </div>;
}

function ProfileImport({ value, busy, onChange, onError }: {
  value: string;
  busy: boolean;
  onChange: (json: string) => void;
  onError: (error: string) => void;
}) {
  return <SettingsDisclosure title="自定义协议 JSON" icon={<FileJson2 className="size-4 text-muted-foreground" />}>
    <div className="space-y-2">
      <p className="text-xs leading-relaxed text-muted-foreground">导入 version 1 协议描述文件。模板采用白名单变量，设置页只解析 JSON，不执行 JavaScript。</p>
      <label className="flex cursor-pointer items-center gap-2 text-xs">
        <input type="file" accept=".json,application/json" disabled={busy} aria-label="导入协议 JSON" className="sr-only"
          onChange={async event => {
            const file = event.currentTarget.files?.[0];
            if (!file) return;
            try {
              const raw = await file.text();
              const parsed = JSON.parse(raw) as { version?: number; name?: string; operations?: Record<string, unknown> };
              if (parsed.version !== 1 || !parsed.name?.trim() || !parsed.operations || Object.keys(parsed.operations).length === 0) throw new Error("需要 version 1、name 和 operations");
              onChange(JSON.stringify(parsed, null, 2)); onError("");
            } catch (error) { onError(`协议 JSON 无效：${String(error)}`); }
            finally { event.currentTarget.value = ""; }
          }} />
        <span className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border px-3 hover:bg-accent"><CloudDownload className="size-3.5" />选择 JSON 文件</span>
        <span className="text-muted-foreground">也可直接编辑右侧协议字段</span>
      </label>
      <textarea aria-label="协议描述 JSON" spellCheck={false} className="h-52 w-full resize-y rounded-lg border border-border-strong bg-background p-3 font-mono text-[11px] leading-relaxed outline-none focus:border-ring"
        placeholder={'{\n  "version": 1,\n  "name": "我的服务商",\n  "operations": {}\n}'} value={value} onChange={event => { onChange(event.target.value); onError(""); }} />
    </div>
  </SettingsDisclosure>;
}
