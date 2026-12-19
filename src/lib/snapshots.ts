import { invoke } from "@tauri-apps/api/core";
import type { ProjectDetail } from "@/types/canvas";

export interface Snapshot {
  id: string;
  name: string;
  createdAt: string;
  nodes: number;
  missing: string[];
}

export const snapshots = {
  list: (projectId: string) => invoke<Snapshot[]>("list_snapshots", { projectId }),
  save: (projectId: string, name?: string) => invoke<void>("save_snapshot", { projectId, name }),
  restore: (projectId: string, id: string) => invoke<ProjectDetail>("restore_snapshot", { projectId, id }),
  remove: (projectId: string, id: string) => invoke<void>("delete_snapshot", { projectId, id }),
};
