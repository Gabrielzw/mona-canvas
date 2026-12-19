use crate::config::{AppError, AppResult, AppSettings, DataPaths};
use crate::db::DbStatus;
use crate::AppState;
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, State};

const ASSET_PROBE_FILENAME: &str = "asset-probe.svg";
const ASSET_PROBE_SVG: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" width="320" height="120" viewBox="0 0 320 120">
  <rect width="320" height="120" rx="16" fill="#18181b"/>
  <rect x="1" y="1" width="318" height="118" rx="15" fill="none" stroke="rgba(255,255,255,0.14)"/>
  <g transform="translate(24, 34)">
    <rect x="2" y="6" width="24" height="24" rx="6" fill="none" stroke="#f4f4f5" stroke-width="2.4"/>
    <rect x="14" y="14" width="24" height="24" rx="6" fill="none" stroke="#a1a1aa" stroke-width="2.4"/>
  </g>
  <text x="82" y="54" fill="#f4f4f5" font-family="Inter, Segoe UI, sans-serif" font-size="16" font-weight="600">Mona Canvas</text>
  <text x="82" y="76" fill="#34d399" font-family="JetBrains Mono, Consolas, monospace" font-size="11">asset:// protocol verified</text>
  <text x="82" y="94" fill="#71717a" font-family="JetBrains Mono, Consolas, monospace" font-size="10">local disk • zero base64</text>
</svg>"##;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemInfo {
    pub app_name: String,
    pub app_version: String,
    pub os: String,
    pub arch: String,
    pub data_paths: DataPaths,
    pub log_file: String,
    pub asset_probe_path: String,
    pub db: DbStatus,
    pub pending_workspace: Option<PathBuf>,
}

pub fn ensure_probe_file(cache_dir: &Path) -> AppResult<PathBuf> {
    let path = cache_dir.join(ASSET_PROBE_FILENAME);
    if !path.exists() {
        fs::write(&path, ASSET_PROBE_SVG)?;
    }
    Ok(path)
}

#[tauri::command]
pub fn get_system_info(app: AppHandle, state: State<'_, AppState>) -> AppResult<SystemInfo> {
    let pkg = app.package_info();
    let db = state.db.status()?;
    let probe_path = ensure_probe_file(&state.data_paths.cache_dir)?;
    let log_file = state.data_paths.logs_dir.join("mona-canvas.log");

    Ok(SystemInfo {
        app_name: pkg.name.clone(),
        app_version: pkg.version.to_string(),
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        data_paths: state.data_paths.clone(),
        log_file: log_file.to_string_lossy().into_owned(),
        asset_probe_path: probe_path.to_string_lossy().into_owned(),
        db,
        pending_workspace: crate::workspace::pending(&state.data_paths.bootstrap_root)?,
    })
}

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> AppResult<AppSettings> {
    state.db.get_settings()
}

#[tauri::command]
pub fn update_settings(
    state: State<'_, AppState>,
    settings: AppSettings,
) -> AppResult<AppSettings> {
    state.db.save_settings(&settings)?;
    log::info!("Updated app settings: theme={}", settings.theme.as_str());
    Ok(settings)
}

#[tauri::command]
pub fn write_probe_log(message: String) -> AppResult<()> {
    let sanitized = message.trim();
    if sanitized.is_empty() {
        log::info!("Frontend diagnostic probe ping");
    } else {
        log::info!("Frontend diagnostic probe: {sanitized}");
    }
    Ok(())
}

#[tauri::command]
pub fn open_data_folder(state: State<'_, AppState>) -> AppResult<()> {
    let path = &state.data_paths.data_root;
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(path)
            .spawn()
            .map_err(|e| crate::config::AppError::Internal(format!("无法打开数据目录: {e}")))?;
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = path;
        Err(crate::config::AppError::Internal(
            "仅支持在 Windows 上打开资源管理器".into(),
        ))
    }
}

#[tauri::command]
pub fn schedule_workspace(
    state: State<'_, AppState>,
    parent: Option<PathBuf>,
) -> AppResult<Option<PathBuf>> {
    let paths = &state.data_paths;
    crate::workspace::schedule(&paths.bootstrap_root, &paths.data_root, parent)
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheReport {
    files: usize,
    bytes: u64,
    skipped: usize,
}

pub(super) fn linked(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // Includes junctions, which must not be followed outside the cache.
        meta.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    meta.is_symlink()
}

fn scan_cache(root: &Path, clear: bool) -> AppResult<CacheReport> {
    if linked(&root.symlink_metadata()?) {
        return Err(AppError::InvalidConfig("缓存目录是链接，已停止清理".into()));
    }
    let mut report = CacheReport::default();
    let mut dirs = vec![root.to_owned()];
    while let Some(dir) = dirs.pop() {
        for entry in fs::read_dir(&dir)? {
            let path = entry?.path();
            let meta = path.symlink_metadata()?;
            if linked(&meta) {
                continue;
            }
            let name = path.file_name().unwrap().to_string_lossy();
            let is_uuid = |s: &str| uuid::Uuid::parse_str(s).is_ok();
            if meta.is_dir() && dir == root && name.strip_prefix("export-").is_some_and(is_uuid) {
                dirs.push(path);
                continue;
            }
            let known = if dir == root {
                name.ends_with(".tmp")
                    || name
                        .strip_prefix("preview-")
                        .and_then(|n| n.strip_suffix(".mp4"))
                        .is_some_and(is_uuid)
                    || name.ends_with(".part")
                    || name.strip_suffix(".png").is_some_and(is_uuid)
            } else {
                matches!(name.as_ref(), "movie.mp4" | "clips.txt" | "cover.jpg")
                    || name
                        .strip_suffix(".mov")
                        .is_some_and(|s| s.parse::<usize>().is_ok())
            };
            if !known || !meta.is_file() {
                continue;
            }
            if clear && fs::remove_file(&path).is_err() {
                report.skipped += 1;
            } else {
                report.files += 1;
                report.bytes += meta.len();
            }
        }
        if clear && dir != root {
            let _ = fs::remove_dir(dir);
        }
    }
    Ok(report)
}

#[tauri::command]
pub async fn temporary_cache(state: State<'_, AppState>, clear: bool) -> AppResult<CacheReport> {
    // Exports and template imports hold the same lock while writing temporary files.
    super::library::with_media(&state, move |paths, _| scan_cache(&paths.cache_dir, clear)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cleanup_preserves_probe_unknown_files_and_other_directories() {
        let root = std::env::temp_dir().join(format!("mona-cache-{}", uuid::Uuid::new_v4()));
        let dir = root.join(format!("export-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let probe = ensure_probe_file(&root).unwrap();
        fs::write(root.join("orphan.tmp"), b"xx").unwrap();
        fs::write(dir.join("0.mov"), b"1234").unwrap();
        fs::write(dir.join("keep.txt"), b"untouched").unwrap();
        fs::create_dir(root.join("projects")).unwrap();
        fs::write(root.join("projects/video.part"), b"active").unwrap();
        assert_eq!(scan_cache(&root, false).unwrap().bytes, 6);
        assert_eq!(scan_cache(&root, true).unwrap().files, 2);
        assert_eq!(scan_cache(&root, false).unwrap().files, 0);
        assert!(
            probe.exists()
                && dir.join("keep.txt").exists()
                && root.join("projects/video.part").exists()
        );
        fs::remove_dir_all(root).unwrap();
    }
}
