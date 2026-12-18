import { convertFileSrc, invoke, isTauri } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import type { ImportedMedia, ProjectDetail, ProjectSummary } from "@/types/canvas";
import type { AppSettings, SystemInfo } from "@/types/system";

export function isDesktopRuntime(): boolean {
  return isTauri();
}

function assertDesktop(): void {
  if (!isDesktopRuntime()) {
    throw new Error("请在 Tauri 桌面端（pnpm tauri dev）中执行此操作");
  }
}

export async function getSystemInfo(): Promise<SystemInfo | null> {
  if (!isDesktopRuntime()) return null;
  return invoke<SystemInfo>("get_system_info");
}

export async function getSettings(): Promise<AppSettings | null> {
  if (!isDesktopRuntime()) return null;
  return invoke<AppSettings>("get_settings");
}

export async function updateSettings(settings: AppSettings): Promise<AppSettings> {
  if (!isDesktopRuntime()) return settings;
  return invoke<AppSettings>("update_settings", { settings });
}

export async function writeProbeLog(message: string): Promise<void> {
  if (!isDesktopRuntime()) return;
  await invoke("write_probe_log", { message });
}

export function toAssetUrl(localPath: string | null | undefined): string {
  if (!isDesktopRuntime() || !localPath) return "";
  return convertFileSrc(localPath);
}

// --- Projects ---

export async function listProjects(): Promise<ProjectSummary[]> {
  if (!isDesktopRuntime()) return [];
  return invoke<ProjectSummary[]>("list_projects");
}

export async function getProject(id: string): Promise<ProjectDetail> {
  assertDesktop();
  return invoke<ProjectDetail>("get_project", { id });
}

export async function createProject(name: string): Promise<ProjectDetail> {
  assertDesktop();
  return invoke<ProjectDetail>("create_project", { name });
}

export async function renameProject(id: string, name: string): Promise<ProjectSummary> {
  assertDesktop();
  return invoke<ProjectSummary>("rename_project", { id, name });
}

export async function duplicateProject(id: string): Promise<ProjectSummary> {
  assertDesktop();
  return invoke<ProjectSummary>("duplicate_project", { id });
}

export async function deleteProject(id: string): Promise<void> {
  assertDesktop();
  await invoke("delete_project", { id });
}

export async function saveProjectCanvas(params: {
  id: string;
  canvasJson: string;
  viewportJson: string;
  schemaVersion: number;
  coverPath: string | null;
}): Promise<string> {
  assertDesktop();
  return invoke<string>("save_project_canvas", params);
}

export async function openProjectFolder(id: string): Promise<void> {
  assertDesktop();
  await invoke("open_project_folder", { id });
}

// --- Local media import ---

export async function importProjectMedia(
  projectId: string,
  sourcePath: string,
): Promise<ImportedMedia> {
  assertDesktop();
  return invoke<ImportedMedia>("import_project_media", { projectId, sourcePath });
}

export async function saveAssetThumbnail(
  projectId: string,
  assetId: string,
  bytes: number[],
): Promise<string> {
  assertDesktop();
  return invoke<string>("save_asset_thumbnail", { projectId, assetId, bytes });
}

export async function pickMediaFiles(
  kind: "image" | "video" | "all",
  multiple = false,
): Promise<string[]> {
  if (!isDesktopRuntime()) return [];
  const filters =
    kind === "image"
      ? [{ name: "图片", extensions: ["png", "jpg", "jpeg", "webp", "gif", "bmp"] }]
      : kind === "video"
        ? [{ name: "视频", extensions: ["mp4", "mov", "webm", "mkv", "avi", "m4v"] }]
        : [
            {
              name: "图片与视频",
              extensions: ["png", "jpg", "jpeg", "webp", "gif", "bmp", "mp4", "mov", "webm", "mkv", "avi", "m4v"],
            },
          ];

  const selected = await openDialog({
    multiple,
    directory: false,
    filters,
  });

  if (!selected) return [];
  return Array.isArray(selected) ? selected : [selected];
}
