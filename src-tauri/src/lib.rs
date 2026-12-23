pub mod commands;
pub mod config;
pub mod db;
pub mod engine;
pub mod media;
pub mod providers;
pub mod security;
mod workspace;

use crate::commands::ai::*;
use crate::commands::backup::{backup_project, restore_project_backup};
use crate::commands::library::*;
use crate::commands::projects::{
    create_project, delete_project, duplicate_project, get_project, import_project_media,
    list_projects, open_project_folder, rename_project, save_asset_thumbnail, save_project_canvas,
    save_project_viewport,
};
use crate::commands::storage::*;
use crate::commands::storyboard::*;
use crate::commands::system::{
    ensure_probe_file, get_settings, get_system_info, open_data_folder, schedule_workspace,
    temporary_cache, update_settings, write_probe_log,
};
use crate::commands::templates::*;
use crate::commands::updater::*;
use crate::config::{resolve_data_paths, DataPaths};
use crate::db::snapshots::*;
use crate::db::usage::*;
use crate::db::Database;
use tauri::{Emitter, Manager};
use tauri_plugin_log::{RotationStrategy, Target, TargetKind};

pub struct AppState {
    pub data_paths: DataPaths,
    pub db: Database,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let (data_paths, workspace_lock) = match resolve_data_paths() {
        Ok(workspace) => workspace,
        Err(err) => {
            eprintln!("无法打开工作空间：{err}");
            return;
        }
    };
    let logs_dir = data_paths.logs_dir.clone();

    let log_plugin = tauri_plugin_log::Builder::new()
        .level(log::LevelFilter::Info)
        .rotation_strategy(RotationStrategy::KeepSome(5))
        .max_file_size(10 * 1024 * 1024)
        .targets([
            Target::new(TargetKind::Stdout),
            Target::new(TargetKind::Folder {
                path: logs_dir,
                file_name: Some("mona-canvas".into()),
            }),
            Target::new(TargetKind::Webview),
        ])
        .build();

    tauri::Builder::default()
        .plugin(log_plugin)
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(UpdateState::default())
        .setup(move |app| {
            if data_paths.is_fallback {
                log::warn!(
                    "Preferred data dir '{}' is not writable ({}); using fallback '{}'",
                    data_paths.preferred_root.display(),
                    data_paths
                        .fallback_reason
                        .as_deref()
                        .unwrap_or("unknown reason"),
                    data_paths.data_root.display()
                );
            } else {
                log::info!("Using data dir '{}'", data_paths.data_root.display());
            }

            let db = Database::open(&data_paths.db_path)?;
            log::info!("SQLite initialized at '{}'", data_paths.db_path.display());

            // Allow loading local files inside data_root via Tauri's asset:// protocol.
            app.asset_protocol_scope()
                .allow_directory(&data_paths.data_root, true)?;

            if let Err(err) = ensure_probe_file(&data_paths.cache_dir) {
                log::warn!("Failed to write asset protocol probe file: {err}");
            }

            let handle = app.handle().clone();
            let queue = engine::Queue::start_locked(
                db.clone(),
                data_paths.clone(),
                workspace_lock,
                move |task| {
                    let _ = handle.emit("task-changed", task);
                },
            )?;
            app.manage(queue);
            app.manage(ExportState::default());
            app.manage(AppState { data_paths, db });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_provider,
            list_providers,
            compare_models,
            usage_report,
            save_snapshot,
            list_snapshots,
            restore_snapshot,
            delete_snapshot,
            release_preview,
            save_provider,
            get_asset_storage,
            save_asset_storage,
            test_provider,
            run_node,
            run_group,
            review_workflow,
            lock_output,
            assist_prompt,
            edit_images,
            list_tasks,
            task_page,
            cancel_task,
            retry_task,
            list_outputs,
            select_output,
            remove_output,
            notify_generation,
            favorite_assets,
            set_favorite,
            save_asset_as,
            video_frames,
            extract_still,
            get_system_info,
            check_update,
            download_update,
            cancel_update_download,
            install_update,
            temporary_cache,
            storage_report,
            backup_project,
            restore_project_backup,
            relink_asset,
            review_original,
            rebuild_thumbnail,
            video_duration,
            export_storyboard,
            cancel_export,
            get_settings,
            update_settings,
            write_probe_log,
            open_data_folder,
            schedule_workspace,
            list_projects,
            get_project,
            create_project,
            rename_project,
            duplicate_project,
            delete_project,
            save_project_canvas,
            save_project_viewport,
            import_project_media,
            list_library,
            list_cards,
            save_card,
            queue_paused,
            set_queue_paused,
            retry_selected,
            edit_asset,
            save_snippet,
            import_global,
            transfer_asset,
            reveal_asset,
            export_template,
            import_template,
            list_templates,
            unpack_template,
            save_asset_thumbnail,
            open_project_folder
        ])
        .run(tauri::generate_context!())
        .expect("error while running Mona Canvas");
}
