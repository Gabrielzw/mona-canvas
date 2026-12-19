import { invoke } from "@tauri-apps/api/core";
import type { AiKind } from "@/types/canvas";

export interface ProviderSettings {
  baseUrl: string;
  chatUrl: string;
  llm: string;
  image: string;
  video: string;
  concurrency: number;
  jik: boolean;
  videoPath: string;
  pollPath: string;
  idField: string;
  statusField: string;
  resultField: string;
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
  id: string;
  projectId: string;
  nodeId: string;
  kind: AiKind | "frame";
  title: string;
  model: string;
  status: keyof typeof statusLabels;
  progress: number;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
  resumable: boolean;
}

export interface Output {
  id: string;
  nodeId: string;
  filePath: string;
  thumbPath: string | null;
  text: string | null;
  model: string;
  createdAt: string;
  active: boolean;
}

export const ai = {
  settings: () => invoke<ProviderInfo>("get_provider"),
  save: (settings: ProviderSettings, key: string | null, chatKey: string | null) =>
    invoke<ProviderInfo>("save_provider", { settings, key, chatKey }),
  test: (settings: ProviderSettings, key: string | null, chat: boolean) =>
    invoke<{ models: string[]; balance: number | null }>("test_provider", { settings, key, chat }),
  tasks: (projectId: string) => invoke<Task[]>("list_tasks", { projectId }),
  outputs: (projectId: string) => invoke<Output[]>("list_outputs", { projectId }),
  run: (projectId: string, nodeId: string, downstream: boolean) =>
    invoke<number>("run_node", { projectId, nodeId, downstream }),
  cancel: (id: string) => invoke<void>("cancel_task", { id }),
  retry: (id: string) => invoke<void>("retry_task", { id }),
  select: (projectId: string, id: string) => invoke<void>("select_output", { projectId, id }),
};
