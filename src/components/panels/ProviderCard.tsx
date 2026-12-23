import { useEffect, useState } from "react";
import { CheckCircle2, KeyRound, PlugZap } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { ai, type ProviderInfo, type ProviderSettings } from "@/lib/ai";
import { isDesktopRuntime } from "@/lib/ipc";
import { updateSites } from "@/stores/tasks";
import { ModelRules } from "./ModelRules";
import { ModelCatalog } from "./ModelCatalog";
import { availableModels, referenceCap, referenceLimit, syncModels } from "@/lib/model-catalog";

const field =
  "mt-1.5 h-9 w-full rounded-lg border border-border bg-background/60 px-3 font-mono text-xs text-foreground outline-none focus:border-ring";
const routes = [
  ["llm", "文本生成", "Chat Completions"],
  ["image", "图片生成", "Images"],
  ["video", "视频生成", "Videos"],
  ["audio", "音频生成", "Audio"],
] as const;
const mapping = [
  ["videoPath", "提交路径"],
  ["pollPath", "查询路径 · {id} 为任务编号"],
  ["idField", "任务编号"],
  ["statusField", "任务状态"],
  ["resultField", "成片地址"],
] as const;

export function ProviderCard() {
  const [sites, setSites] = useState<ProviderInfo[]>([]);
  const [index, select] = useState(0);
  const info = sites[index];
  const [error, setError] = useState("");
  useEffect(() => {
    if (isDesktopRuntime())
      void ai
        .providers()
        .then(setSites)
        .catch((e) => setError(String(e)));
  }, []);
  return (
    <Card className="rounded-2xl border-border bg-card shadow-none">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 font-display text-base">
          <KeyRound className="size-4" />
          模型与 API
        </CardTitle>
        <CardDescription className="text-xs">
          一个站点可用于三种生成任务。API Key 仅保存在 Windows 凭据管理器。
        </CardDescription>
      </CardHeader>
      <CardContent className="text-xs">
        {info ? (
          <>
            <div className="mb-4 flex items-center gap-2">
              服务商
              <select
                aria-label="配置服务商"
                className="node-field max-w-56 bg-card"
                value={index}
                onChange={(e) => select(Number(e.target.value))}
              >
                {sites.map(({ settings }, i) => (
                  <option value={i} key={settings.id}>
                    {settings.name}
                    {!i ? " · 默认" : ""}
                  </option>
                ))}
              </select>
              <Button
                size="xs"
                variant="outline"
                className="rounded-full"
                onClick={() => {
                  const draft = {
                    ...sites[0].settings,
                    id: crypto.randomUUID(),
                    name: `服务商 ${sites.length + 1}`,
                    jik: false,
                    adapter: "openai-compatible",
                    baseUrl: "",
                    chatUrl: "",
                    llm: "",
                    image: "",
                    video: "",
                    audio: "",
                    models: [],
                    chatModels: [],
                    catalog: {},
                    chatCatalog: {},
                    favorites: [],
                    rules: {},
                    imageLimits: {},
                    referenceLimits: {},
                  };
                  setSites([...sites, { settings: draft, hasKey: false, hasChatKey: false }]);
                  select(sites.length);
                }}
              >
                添加服务商
              </Button>
              <span className="text-muted-foreground">切换前请保存配置</span>
            </div>
            <ProviderForm
              key={info.settings.id}
              initial={info}
              savedInfo={async (fresh) => {
                setSites(current => current.map(item => item.settings.id === fresh.settings.id ? fresh : item));
                updateSites((await ai.providers()).map((row) => row.settings));
              }}
            />
          </>
        ) : (
          error || (isDesktopRuntime() ? "正在读取配置…" : "请在桌面端配置模型和密钥。")
        )}
      </CardContent>
    </Card>
  );
}

function ProviderForm({
  initial,
  savedInfo,
}: {
  initial: ProviderInfo;
  savedInfo: (info: ProviderInfo) => Promise<void>;
}) {
  const [saved, setSaved] = useState(initial);
  const [s, set] = useState(initial.settings);
  const [key, setKey] = useState<string | null>(null);
  const [chatKey, setChatKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [profileError, setProfileError] = useState("");
  const edit = (patch: Partial<ProviderSettings>) => {
    set({ ...s, ...patch });
    setMessage("");
    setError("");
  };
  async function submit(action: "save" | "test" | "chat") {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      let next = s;
      let result = "配置已保存";
      if (action !== "save") {
        const chat = action === "chat";
        const probe = await ai.test(s, chat ? chatKey : key, chat);
        next = syncModels(s, probe, chat);
        result = `${chat ? "文本接口" : "主站"}已同步并保存 ${probe.models.length} 个模型` +
          (probe.balance == null ? "" : ` · 可用余额 ¥${probe.balance.toFixed(2)}`);
      }
      const info = await ai.save(next, key, chatKey);
      setSaved(info);
      set(info.settings);
      setKey(null);
      setChatKey(null);
      await savedInfo(info);
      setMessage(result);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const site = (chat: boolean) => {
    const url = chat ? "chatUrl" : "baseUrl";
    const secret = chat ? chatKey : key;
    const update = chat ? setChatKey : setKey;
    const stored = chat ? saved.hasChatKey : saved.hasKey;
    const keep = stored && saved.settings[url] === s[url];
    return (
      <div className="grid items-end gap-3 sm:grid-cols-[1fr_1fr_auto]">
        <label>
          {chat ? "独立文本接口 · 留空共用主站" : "Base URL"}
          <input
            className={field}
            value={s[url]}
            placeholder="https://…/v1"
            onChange={(e) => {
              update(null);
              edit({ [url]: e.target.value, [chat ? "chatModels" : "models"]: [],
                [chat ? "chatCatalog" : "catalog"]: {} });
            }}
          />
        </label>
        <label>
          API Key
          {stored && (
            <button
              type="button"
              className="float-right rounded-full text-muted-foreground hover:text-foreground"
              onClick={() => {
                update(secret === "" ? null : "");
                edit({});
              }}
            >
              {secret === "" ? "撤销移除" : "移除密钥"}
            </button>
          )}
          <input
            type="password"
            autoComplete="new-password"
            disabled={chat && !s.chatUrl.trim()}
            value={secret ?? ""}
            className={field}
            placeholder={
              secret === "" || (stored && !keep)
                ? "保存后移除旧密钥"
                : keep
                  ? "已保存 · 留空保留"
                  : "填写密钥"
            }
            onChange={(e) => {
              update(e.target.value || null);
              edit({});
            }}
          />
        </label>
        <Button
          size="sm"
          variant="outline"
          className="h-9 rounded-full text-xs"
          disabled={!s[url].trim() || (!secret && (!keep || secret === ""))}
          onClick={() => void submit(chat ? "chat" : "test")}
          title="测试并拉取模型，成功后保存当前服务商配置"
        >
          <PlugZap />
          同步模型并保存
        </Button>
      </div>
    );
  };
  return (
    <fieldset disabled={busy} className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <input
          className="node-field w-36"
          aria-label="服务商名称"
          value={s.name}
          maxLength={40}
          onChange={(e) => edit({ name: e.target.value })}
        />
        <div className="flex flex-wrap gap-1 rounded-full bg-muted p-1">
          {[
            ["即客 JIK API", "jik"],
            ["通用兼容站", "openai-compatible"],
            ["AIHUW 嵌套协议", "aihuw"],
          ].map(([name, adapter]) => (
            <Button
              key={name}
              size="xs"
              variant={s.adapter === adapter ? "default" : "ghost"}
              className="rounded-full"
              onClick={() => { if (s.adapter !== adapter) edit({ adapter, jik: adapter === "jik", catalog: {}, models: [] }); }}
            >
              {name}
            </Button>
          ))}
        </div>
        <label className="text-muted-foreground">
          每站并发
          <select
            className="ml-2 rounded-lg border bg-card px-2 py-1 font-mono text-foreground"
            value={s.concurrency}
            onChange={(e) => edit({ concurrency: Number(e.target.value) })}
          >
            {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
      </div>
      {site(false)}
      {site(true)}
      <section className="rounded-lg border p-3">
        <div className="flex flex-wrap items-center gap-2">
          <strong>协议 JSON</strong>
          <input aria-label="导入协议 JSON" type="file" accept=".json,application/json" className="max-w-64"
            onChange={async e => {
              const file = e.currentTarget.files?.[0];
              if (!file) return;
              try {
                const text = await file.text();
                const profile = JSON.parse(text) as { version?: number; name?: string; operations?: Record<string, unknown> };
                if (profile.version !== 1 || !profile.name || !profile.operations || !Object.keys(profile.operations).length) {
                  throw new Error("需要 version 1、name 和 operations");
                }
                edit({ adapter: "profile", jik: false, protocolProfile: JSON.stringify(profile, null, 2), catalog: {}, models: [] });
                setProfileError("");
              } catch (err) {
                setProfileError(`协议 JSON 无效：${String(err)}`);
              } finally {
                e.currentTarget.value = "";
              }
            }} />
          {s.adapter === "profile" && <span className="text-muted-foreground">受限 JSON 模板 · 不执行脚本</span>}
        </div>
        {s.adapter === "profile" && <textarea aria-label="协议描述 JSON" spellCheck={false}
          className={`${field} min-h-48 resize-y font-mono`} value={s.protocolProfile ?? ""}
          onChange={e => edit({ protocolProfile: e.target.value })} />}
        {profileError && <p role="alert" className="mt-2 text-destructive">{profileError}</p>}
      </section>
      <p aria-live="polite" className={error ? "text-destructive" : "text-muted-foreground"}>
        {error || message || (busy ? "正在连接服务商…" : "同步成功后自动保存当前服务商配置，已有默认模型和手动规则会保留。")}
      </p>
      <ModelCatalog site={s} edit={edit} />
      <div className="grid gap-3 rounded-lg border bg-muted/30 p-3 sm:grid-cols-3">
        {routes.map(([kind, label, protocol]) => (
          <label key={kind} className="min-w-0">
            {label}
            <span className="ml-2 font-mono text-[10px] text-muted-foreground">{protocol}</span>
            <input
              list={`models-${kind}`}
              className={field}
              value={s[kind]}
              placeholder="选择或输入模型名"
              onChange={(e) => edit({ [kind]: e.target.value })}
            />
            <datalist id={`models-${kind}`}>
              {availableModels(s, kind).map((id) => (
                <option key={id} value={id} />
              ))}
            </datalist>
            <span className="mt-2 flex items-center gap-2 text-muted-foreground">
              参考图上限
              <select
                disabled={!s[kind].trim()}
                className="rounded-lg border bg-card px-2 py-1 text-foreground"
                value={referenceLimit(s, kind, s[kind].trim())}
                onChange={(e) =>
                  edit({
                    referenceLimits: { ...s.referenceLimits, [s[kind].trim()]: Number(e.target.value) },
                  })
                }
              >
                {Array.from({ length: referenceCap(s, kind, s[kind].trim()) + 1 }, (_, n) => (
                  <option key={n} value={n}>
                    {n ? `${n} 张` : "不支持"}
                  </option>
                ))}
              </select>
            </span>
          </label>
        ))}
      </div>
      <label className="flex items-center gap-2 text-muted-foreground">
        当前图片模型每批上限
        <select
          disabled={!s.image.trim()}
          className="rounded-lg border bg-card px-2 py-1 font-mono text-foreground"
          value={s.imageLimits[s.image.trim()] ?? 8}
          onChange={(e) =>
            edit({ imageLimits: { ...s.imageLimits, [s.image.trim()]: Number(e.target.value) } })
          }
        >
          {[1, 2, 4, 8].map((n) => (
            <option key={n} value={n}>
              {n} 张
            </option>
          ))}
        </select>
        每张独立请求。请按服务商能力填写上限，按模型名保存。
      </label>
      <ModelRules settings={s} edit={edit} />
      <details>
        <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
          高级 · 视频端点与响应字段
        </summary>
        <div className="mt-3 grid grid-cols-3 gap-3">
          {mapping.map(([name, label]) => (
            <label key={name}>
              {label}
              <input className={field} value={s[name]} onChange={(e) => edit({ [name]: e.target.value })} />
            </label>
          ))}
        </div>
        <p className="mt-2 text-muted-foreground">端点相对于 Base URL，嵌套字段示例：/data/video_url。</p>
      </details>
      <div className="flex items-center justify-between gap-3 border-t pt-4">
        <div aria-live="polite">
          {error ? (
            <span role="alert" className="text-destructive">
              {error}
            </span>
          ) : message ? (
            <span className="flex items-center gap-1.5">
              <CheckCircle2 className="size-3.5 text-success" />
              {message}
            </span>
          ) : (
            <span className="text-muted-foreground">
              {busy ? "处理中…" : "更换地址需重新填写密钥。节点可单独指定模型。"}
            </span>
          )}
        </div>
        <Button size="sm" className="rounded-full text-xs" onClick={() => void submit("save")}>
          保存配置
        </Button>
      </div>
    </fieldset>
  );
}
