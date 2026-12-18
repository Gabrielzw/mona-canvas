import { convertFileSrc, invoke, isTauri } from "@tauri-apps/api/core";
import type { AppSettings, SystemInfo } from "@/types/system";

export function isDesktopRuntime(): boolean {
  return isTauri();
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

export function toAssetUrl(localPath: string): string {
  if (!isDesktopRuntime() || !localPath) return "";
  return convertFileSrc(localPath);
}
