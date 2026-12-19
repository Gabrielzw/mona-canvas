use super::{projects::MEDIA_IO, storyboard::ExportState};
use crate::{
    config::{AppError, AppResult},
    db::Database,
    AppState,
};
use serde::Serialize;
use std::{
    sync::{Mutex, MutexGuard},
    time::{Duration, Instant},
};
use tauri::{ipc::Channel, AppHandle, State};
use tauri_plugin_updater::{Error, Update, UpdaterExt};
use tokio_util::sync::CancellationToken;

// Keep task submission and the final idle check + installer handoff mutually exclusive.
static SUBMISSIONS: Mutex<()> = Mutex::new(());
pub(super) fn submission_guard() -> AppResult<MutexGuard<'static, ()>> {
    SUBMISSIONS
        .try_lock()
        .map_err(|_| AppError::Internal("正在提交任务或安装更新，请稍后重试".into()))
}

struct Candidate {
    update: Update,
    verified: Option<Vec<u8>>,
}

#[derive(Default)]
pub struct UpdateState {
    candidate: tokio::sync::Mutex<Option<Candidate>>,
    download: Mutex<Option<CancellationToken>>,
}

#[derive(Serialize)]
pub struct Release {
    version: String,
    notes: String,
    verified: bool,
}

#[derive(Clone, Serialize)]
pub struct Progress {
    downloaded: u64,
    total: Option<u64>,
}

fn failure(e: Error) -> AppError {
    let message = match e {
        Error::ReleaseNotFound => "未找到公开的更新清单，请稍后重试或检查 GitHub Releases。",
        Error::Reqwest(_) | Error::Network(_) => "无法连接 GitHub 或下载中断，请检查网络后重试。",
        Error::Minisign(_)
        | Error::Base64(_)
        | Error::SignatureUtf8(_)
        | Error::SignedVersionMismatch { .. }
        | Error::MissingSignedVersion => "更新包签名或版本校验失败，已阻止安装。请重新检查更新。",
        Error::Io(_) => "无法启动安装程序，请检查磁盘空间和目录权限。",
        Error::TargetNotFound(_) | Error::TargetsNotFound(_) => {
            "此版本未提供适用于当前系统的安装包。"
        }
        _ => "更新配置或发布文件无效，请稍后重新检查更新。",
    };
    AppError::Internal(message.into())
}

fn busy<T>(_: T) -> AppError {
    AppError::Internal("已有更新操作正在进行".into())
}

fn valid_asset(version: &str, url: &str) -> bool {
    url == format!("https://github.com/Gabrielzw/mona-canvas/releases/download/v{version}/Mona-Canvas_{version}_x64-setup.exe")
}

#[tauri::command]
pub async fn check_update(
    app: AppHandle,
    state: State<'_, UpdateState>,
) -> AppResult<Option<Release>> {
    let mut slot = state.candidate.try_lock().map_err(busy)?;
    let updater = app
        .updater_builder()
        .timeout(Duration::from_secs(15))
        .configure_client(|client| {
            client
                .https_only(true)
                .connect_timeout(Duration::from_secs(12))
        })
        .restart_after_install(true)
        .build()
        .map_err(failure)?;
    let Some(mut update) = updater.check().await.map_err(failure)? else {
        *slot = None;
        return Ok(None);
    };
    if !valid_asset(&update.version, update.download_url.as_str()) {
        return Err(AppError::InvalidConfig(
            "更新包地址与 GitHub 发布版本不符".into(),
        ));
    }
    update.timeout = Some(Duration::from_secs(1800));
    let verified = slot
        .take()
        .filter(|old| {
            old.update.version == update.version && old.update.signature == update.signature
        })
        .and_then(|old| old.verified);
    let release = Release {
        version: update.version.clone(),
        verified: verified.is_some(),
        notes: update
            .body
            .as_deref()
            .unwrap_or_default()
            .chars()
            .take(4096)
            .collect(),
    };
    *slot = Some(Candidate { update, verified });
    Ok(Some(release))
}

fn selected<'a>(slot: &'a mut Option<Candidate>, version: &str) -> AppResult<&'a mut Candidate> {
    slot.as_mut()
        .filter(|c| c.update.version == version)
        .ok_or_else(|| AppError::InvalidConfig("版本信息已变化，请重新检查更新".into()))
}

#[tauri::command]
pub async fn download_update(
    state: State<'_, UpdateState>,
    version: String,
    progress: Channel<Progress>,
) -> AppResult<()> {
    let mut slot = state.candidate.try_lock().map_err(busy)?;
    let candidate = selected(&mut slot, &version)?;
    if candidate.verified.is_some() {
        return Ok(());
    }
    let cancel = CancellationToken::new();
    *state.download.lock().unwrap() = Some(cancel.clone());
    let mut downloaded = 0;
    let mut last = Instant::now();
    let download = candidate.update.download(
        |len, total| {
            downloaded += len as u64;
            if last.elapsed() >= Duration::from_millis(100) || total == Some(downloaded) {
                let _ = progress.send(Progress { downloaded, total });
                last = Instant::now();
            }
        },
        || {},
    );
    let bytes = tokio::select! {
        biased;
        _ = cancel.cancelled() => Err(AppError::Internal("已取消下载".into())),
        result = download => result.map_err(failure),
    };
    *state.download.lock().unwrap() = None;
    // The plugin verifies both the signature and its signed version before returning.
    candidate.verified = Some(bytes?);
    Ok(())
}

#[tauri::command]
pub fn cancel_update_download(state: State<'_, UpdateState>) {
    if let Some(cancel) = state.download.lock().unwrap().as_ref() {
        cancel.cancel();
    }
}

fn when_idle<T>(
    db: &Database,
    exports: &ExportState,
    install: impl FnOnce() -> AppResult<T>,
) -> AppResult<T> {
    let _gate = submission_guard()?;
    let export = exports.0.try_lock().map_err(busy)?;
    if export.is_some() {
        return Err(AppError::Internal(
            "分镜正在导出，请完成后再安装更新".into(),
        ));
    }
    let _media = MEDIA_IO
        .try_lock()
        .map_err(|_| AppError::Internal("正在处理项目文件，请稍后重试".into()))?;
    let active: bool = db.conn.lock().unwrap().query_row(
        "SELECT EXISTS(SELECT 1 FROM tasks WHERE finished_at IS NULL)",
        [],
        |row| row.get(0),
    )?;
    if active {
        return Err(AppError::Internal(
            "仍有未完成的项目任务，请完成或取消任务后再安装更新".into(),
        ));
    }
    install()
}

// Only accept the version displayed to the user. Paths, bytes, URLs and the
// verification key never come from a WebView command argument.
#[tauri::command]
pub async fn install_update(
    state: State<'_, UpdateState>,
    app: State<'_, AppState>,
    exports: State<'_, ExportState>,
    version: String,
) -> AppResult<()> {
    let mut slot = state.candidate.try_lock().map_err(busy)?;
    let candidate = selected(&mut slot, &version)?;
    let bytes = candidate
        .verified
        .as_ref()
        .ok_or_else(|| AppError::InvalidConfig("请先下载更新包".into()))?;
    when_idle(&app.db, &exports, || {
        candidate.update.install(bytes).map_err(failure)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, path::Path};

    #[test]
    fn installation_waits_for_exports_and_tasks_in_other_projects() {
        let db = Database::open(Path::new(":memory:")).unwrap();
        let other = db.create_project("后台项目").unwrap();
        let exports = ExportState::default();
        let idle = || when_idle(&db, &exports, || Ok(()));
        *exports.0.lock().unwrap() = Some(CancellationToken::new());
        assert!(idle().is_err());
        *exports.0.lock().unwrap() = None;
        db.conn.lock().unwrap().execute(
            "INSERT INTO tasks(id,project_id,node_id,provider,model,task_type,status,created_at)
             VALUES ('job',?1,'node','local','ffmpeg','frame','pending','now')",
            [&other.id]).unwrap();
        assert!(idle().is_err());
        db.stop("job", None, false).unwrap();
        idle().unwrap();
    }

    fn test_app() -> tauri::App<tauri::test::MockRuntime> {
        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
        context.config_mut().plugins = serde_json::from_value(config["plugins"].clone()).unwrap();
        tauri::test::mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context)
            .unwrap()
    }

    #[test]
    fn skips_current_version_and_rejects_untrusted_assets() {
        let app = test_app();
        let updater = app.updater().unwrap();
        let manifest =
            serde_json::json!({"version": app.package_info().version.to_string(), "platforms": {}});
        assert!(updater.restore_update(manifest).unwrap().is_none());
        assert!(!valid_asset("0.1.1", "https://example.org/payload.exe"));
        assert!(!valid_asset("0.1.2", "https://github.com/Gabrielzw/mona-canvas/releases/download/v0.1.1/Mona-Canvas_0.1.1_x64-setup.exe"));
    }

    // Run on each release before uploading anything. No install or network access.
    #[test]
    #[ignore = "requires the signed NSIS artifact generated by scripts/build-release.ps1"]
    fn verify_release_bundle() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("target/github-release");
        let mut manifest: serde_json::Value =
            serde_json::from_slice(&fs::read(dir.join("latest.json")).unwrap()).unwrap();
        let app = test_app();
        let updater = app
            .updater_builder()
            .version_comparator(|_, _| true)
            .build()
            .unwrap();
        let release = updater.restore_update(manifest.clone()).unwrap().unwrap();
        assert_eq!(release.version, env!("CARGO_PKG_VERSION"));
        assert!(valid_asset(&release.version, release.download_url.as_str()));
        let name = release
            .download_url
            .path_segments()
            .unwrap()
            .next_back()
            .unwrap();
        let mut bytes = fs::read(dir.join(name)).unwrap();
        release.verify(&bytes).unwrap();
        manifest["version"] = serde_json::json!("99999.0.0");
        assert!(matches!(
            updater
                .restore_update(manifest)
                .unwrap()
                .unwrap()
                .verify(&bytes),
            Err(Error::SignedVersionMismatch { .. })
        ));
        bytes[0] ^= 1;
        assert!(release.verify(&bytes).is_err());
    }
}
