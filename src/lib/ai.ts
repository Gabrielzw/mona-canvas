import { invoke } from "@tauri-apps/api/core";
import type { AiKind } from "@/types/canvas";

export interface ModelRule {
  price?: number | null;
  ratios?: string[] | null;
  durations?: number[] | null;
  noTemperature?: boolean;
}
export interface ModelInfo {
  kind: AiKind | "audio" | "other" | "unknown";
  name: string;
  ratios: string[];
  seconds?: [number, number] | null;
  images?: number | null;
  videos?: number | null;
  audios?: number | null;
  total?: number | null;
  framesOnly?: boolean;
  multiOnly?: boolean;
  rate?: number | null;
  perSecond?: boolean;
  videoMultiplier?: number | null;
}
export type ModelCatalog = Record<string, ModelInfo>;
export interface ModelProbe {
  models: string[];
  catalog: ModelCatalog;
  balance: number | null;
}
export interface ProviderSettings {
  id: string;
  name: string;
  currency: string;
  models: string[];
  chatModels: string[];
  catalog?: ModelCatalog;
  chatCatalog?: ModelCatalog;
  favorites: string[];
  rules: Record<string,ModelRule>;
  baseUrl: string;
  chatUrl: string;
  llm: string;
  image: string;
  imageLimits: Record<string,number>;
  referenceLimits?: Record<string,number>;
  video: string;
  audio: string;
  r2Endpoint: string;
  r2Bucket: string;
  r2Region: string;
  r2UrlTtlMinutes: number;
  concurrency: number;
  adapter: string;
  protocolProfile?: string | null;
  aihuwLine?: "auto" | "mcmb" | "qqjy" | "xgxg" | "sjnw" | "zrst" | "ayou" | "xisi" | "daa";
  jik: boolean;
  videoPath: string;
  pollPath: string;
  idField: string;
  statusField: string;
  resultField: string;
}
export interface AssetStorageSettings {
  endpoint: string;
  bucket: string;
  region: string;
  urlTtlMinutes: number;
}
export interface AssetStorageInfo {
  settings: AssetStorageSettings;
  hasCredentials: boolean;
}

export interface ProviderInfo {
  settings: ProviderSettings;
  hasKey: boolean;
  hasChatKey: boolean;
}

export const statusLabels = {
  pending: "等待中", submitting: "提交中", polling: "生成中", downloading: "保存中",
  succeeded: "已完成", failed: "失败", cancelled: "已取消",
};

export interface Task {
  seq?: number;
  output?: Output;
  id: string;
  projectId: string;
  nodeId: string;
  kind: AiKind | "frame";
  title: string;
  model: string;
  status: keyof typeof statusLabels;
  progress: number | null;
  batch: { id: string; slot: number; count: number; comparison?:boolean } | null;
  providerId?:string;
  retryOf: string | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
  resumable: boolean;
  archived?: boolean;
  superseded?: boolean;
}

export type TaskFilter = "all" | "active" | "failed" | "succeeded" | "cancelled";
export interface TaskPage {
  projects: { id:string; name:string; paused:boolean; active:number; failed:number }[];
  rows: Task[];
  total: number;
}

export interface Output {
  ordinal?: number;
  total?: number;
  id: string;
  assetId: string | null;
  prompt: string;
  params: { locked?: boolean; providerId?:string; providerName?:string; template?: string; promptBindings?: Record<string, string> | null; size?: string; count?: number; videoMode?: string; duration?: number; temperature?: number; frame?: "First" | "Last" | { At: number } };
  nodeId: string;
  filePath: string;
  thumbPath: string | null;
  text: string | null;
  model: string;
  createdAt: string;
  active: boolean;
}

export const stateLabels = {
  fresh: "未变化", locked: "已锁定", changed: "已修改", waiting: "上游已变",
  legacy: "待核对", empty: "待生成", missing: "缺失原件",
};
export interface Review {
  revision: string;
  states: Record<string, keyof typeof stateLabels>;
  quotes: Record<string, { provider: string; model: string; currency: string; price: number | null }>;
}

export const ai = {
  page: (projectId: string | null, filter: TaskFilter, page: number) =>
    invoke<TaskPage>("task_page", { projectId, filter, page }),
  review: (projectId: string) => invoke<Review>("review_workflow", { projectId }),
  lock: (projectId: string, id: string, locked: boolean) => invoke<void>("lock_output", { projectId, id, locked }),
  providers: () => invoke<ProviderInfo[]>("list_providers"),
  assetStorage: () => invoke<AssetStorageInfo>("get_asset_storage"),
  saveAssetStorage: (settings: AssetStorageSettings, accessKeyId: string | null, secretAccessKey: string | null) =>
    invoke<AssetStorageInfo>("save_asset_storage", { settings, accessKeyId, secretAccessKey }),
  compare: (projectId:string,nodeId:string,choices:[string,string][])=>invoke<number>("compare_models",{projectId,nodeId,choices}),
  paused: (projectId: string) => invoke<boolean>("queue_paused", { projectId }),
  pause: (projectId: string, paused: boolean) => invoke<void>("set_queue_paused", { projectId, paused }),
  retrySelected: (projectId: string, ids: string[]) => invoke<number>("retry_selected", { projectId, ids }),
  assist: (projectId: string, prompt: string, assetId?: string) =>
    invoke<string>("assist_prompt",{ projectId,prompt,assetId:assetId ?? null }),
  group: (projectId: string, members: string[], skipCompleted: boolean, revision: string) =>
    invoke<number>("run_group",{projectId,members,skipCompleted,revision}),
  settings: () => invoke<ProviderInfo>("get_provider"),
  save: (settings: ProviderSettings, key: string | null, chatKey: string | null) =>
    invoke<ProviderInfo>("save_provider", { settings, key, chatKey }),
  test: (settings: ProviderSettings, key: string | null, chat: boolean) =>
    invoke<ModelProbe>("test_provider", { settings, key, chat }),
  tasks: (projectId: string, batchId?: string) => invoke<Task[]>("list_tasks", { projectId, batchId }),
  outputs: (projectId: string, nodeId?: string, limit?: number) => invoke<Output[]>("list_outputs", { projectId, nodeId, limit }),
  run: (projectId: string, nodeId: string, downstream: boolean) =>
    invoke<number>("run_node", { projectId, nodeId, downstream }),
  cancel: (id: string) => invoke<void>("cancel_task", { id }),
  retry: (id: string, queryOriginal: boolean) => invoke<void>("retry_task", { id, queryOriginal }),
  select: (projectId: string, id: string) => invoke<void>("select_output", { projectId, id }),
  remove: (projectId: string, id: string) => invoke<void>("remove_output", { projectId, id }),
  notify: (succeeded: number, failed: number) => invoke<void>("notify_generation", { succeeded, failed }),
};

// Task events and list_tasks are newest first. Retries replace only their slot.
export function currentBatch(tasks: Task[], latest: Task) {
  const batch = latest.batch;
  if (!batch) return [latest];
  const slots = new Map<number, Task>();
  for (const task of tasks) {
    if (task.batch?.id === batch.id && !slots.has(task.batch.slot)) slots.set(task.batch.slot, task);
  }
  return [...slots.values()].sort((a,b) => a.batch!.slot - b.batch!.slot);
}

export function taskHint(error: string) {
  if (/审核|敏感|违规|safety|content.?policy|moderation|nsfw/i.test(error))
    return "服务商未通过这次请求，请检查提示词和参考素材。";
  if (/余额|402|insufficient|quota|balance|credit/i.test(error))
    return "服务商账户余额不足，请检查余额或更换服务商。";
  if (/密钥|401|403|api.?key|unauthorized/i.test(error))
    return "密钥不可用，请到设置里检查。";
  if (/频繁|429|rate.?limit|too many requests/i.test(error))
    return "服务商暂时限制了请求，请稍后重试。";
  if (/超时|中断|timeout|timed out|408|504/i.test(error))
    return "暂时没收到结果。请先查询原任务或核对服务商记录。";
  return /上游|磁盘|抽帧|缺少|请先|提示词不能为空/.test(error) ? error : "任务未完成，请检查网络和生成参数后重试。";
}

export function elapsedTime(task: Task, now: number) {
  const seconds = Math.max(0, Math.floor(((task.finishedAt ? Date.parse(task.finishedAt) : now) - Date.parse(task.createdAt)) / 1000));
  return [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, "0")).join(":");
}
