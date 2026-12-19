import { convertFileSrc, invoke, isTauri } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import type { ImportedMedia, MediaKind, ProjectDetail, ProjectSummary } from "@/types/canvas";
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

export async function openDataFolder(): Promise<void> {
  assertDesktop();
  await invoke("open_data_folder");
}

export function temporaryCache(clear = false) {
  return invoke<{ bytes: number; files: number; skipped: number }>("temporary_cache", { clear });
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

export async function saveProjectViewport(params: {
  id: string;
  viewportJson: string;
}): Promise<void> {
  assertDesktop();
  await invoke("save_project_viewport", params);
}

export async function openProjectFolder(id: string): Promise<void> {
  assertDesktop();
  await invoke("open_project_folder", { id });
}

// --- Local media import ---

export async function importProjectMedia(
  projectId: string,
  sourcePath: string,
  expectedKind?: MediaKind,
): Promise<ImportedMedia> {
  assertDesktop();
  return invoke<ImportedMedia>("import_project_media", { projectId, sourcePath, expectedKind });
}

export async function saveAssetThumbnail(
  projectId: string,
  assetId: string,
  bytes: Uint8Array,
): Promise<string> {
  assertDesktop();
  return invoke<string>("save_asset_thumbnail", bytes, {
    headers: { "x-project-id": projectId, "x-asset-id": assetId },
  });
}

export async function pickMediaFiles(
  kind: MediaKind | "all",
  multiple = false,
): Promise<string[]> {
  if (!isDesktopRuntime()) return [];
  const media = {
    image: { name: "图片", extensions: ["png", "jpg", "jpeg", "webp", "gif", "bmp"] },
    video: { name: "视频", extensions: ["mp4", "mov", "webm", "mkv", "avi", "m4v"] },
    audio: { name: "音频", extensions: ["mp3", "wav", "m4a", "aac"] },
  };
  const filters = [kind === "all"
    ? { name: "图片、音频与视频", extensions: Object.values(media).flatMap(f => f.extensions) }
    : media[kind]];

  const selected = await openDialog({
    multiple,
    directory: false,
    filters,
  });

  if (!selected) return [];
  return Array.isArray(selected) ? selected : [selected];
}

export async function scheduleWorkspace(cancel: boolean) {
  assertDesktop();
  const parent = cancel ? null : await openDialog({ directory: true, multiple: false, title: "选择新工作空间的上级目录" });
  if (!cancel && !parent) return;
  await invoke("schedule_workspace", { parent });
}
