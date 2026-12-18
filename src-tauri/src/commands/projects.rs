use crate::config::{AppError, AppResult};
use crate::db::projects::{ProjectDetail, ProjectSummary};
use crate::media::{self, ImportedMedia};
use crate::AppState;
use std::fs;
use std::path::PathBuf;
use tauri::State;
use uuid::Uuid;

#[tauri::command]
pub fn list_projects(state: State<'_, AppState>) -> AppResult<Vec<ProjectSummary>> {
    state.db.list_projects()
}

#[tauri::command]
pub fn get_project(state: State<'_, AppState>, id: String) -> AppResult<ProjectDetail> {
    state.data_paths.ensure_project_dirs(&id)?;
    state.db.get_project(&id)
}

#[tauri::command]
pub fn create_project(state: State<'_, AppState>, name: String) -> AppResult<ProjectDetail> {
    let project = state.db.create_project(&name)?;
    state.data_paths.ensure_project_dirs(&project.id)?;
    log::info!("Created project '{}' ({})", project.name, project.id);
    Ok(project)
}

#[tauri::command]
pub fn rename_project(
    state: State<'_, AppState>,
    id: String,
    name: String,
) -> AppResult<ProjectSummary> {
    let updated = state.db.rename_project(&id, &name)?;
    log::info!("Renamed project '{}' to '{}'", updated.id, updated.name);
    Ok(updated)
}

#[tauri::command]
pub fn duplicate_project(state: State<'_, AppState>, id: String) -> AppResult<ProjectSummary> {
    let source = state.db.get_project(&id)?;
    let new_id = Uuid::new_v4().to_string();
    let src_root = state.data_paths.project_root(&source.id)?;
    let dst_dirs = state.data_paths.ensure_project_dirs(&new_id)?;

    media::copy_dir_recursive(&src_root, &dst_dirs.root)?;

    let old_path = src_root.to_string_lossy().into_owned();
    let new_path = dst_dirs.root.to_string_lossy().into_owned();
    let old_escaped = old_path.replace('\\', "\\\\");
    let new_escaped = new_path.replace('\\', "\\\\");
    let old_slash = old_path.replace('\\', "/");
    let new_slash = new_path.replace('\\', "/");

    let rewrite = |text: &str| {
        text.replace(&old_escaped, &new_escaped)
            .replace(&old_path, &new_path)
            .replace(&old_slash, &new_slash)
    };

    let new_canvas = rewrite(&source.canvas_json);
    let new_cover = source.cover_path.as_deref().map(rewrite);
    let new_name = format!("{} 副本", source.name);

    let created = state.db.insert_duplicated_project(
        &new_id,
        &new_name,
        new_cover.as_deref(),
        &new_canvas,
        &source.viewport_json,
        source.schema_version,
    )?;

    log::info!(
        "Duplicated project '{}' -> '{}' ({})",
        source.id,
        created.name,
        created.id
    );
    Ok(created)
}

#[tauri::command]
pub fn delete_project(state: State<'_, AppState>, id: String) -> AppResult<()> {
    let root = state.data_paths.project_root(&id)?;
    state.db.delete_project(&id)?;
    if root.exists() {
        if let Err(err) = fs::remove_dir_all(&root) {
            log::warn!(
                "Deleted project '{}' from DB, but failed to remove '{}': {err}",
                id,
                root.display()
            );
        }
    }
    log::info!("Deleted project '{id}'");
    Ok(())
}

#[tauri::command]
pub fn save_project_canvas(
    state: State<'_, AppState>,
    id: String,
    canvas_json: String,
    viewport_json: String,
    schema_version: i32,
    cover_path: Option<String>,
) -> AppResult<String> {
    state.db.save_project_canvas(
        &id,
        &canvas_json,
        &viewport_json,
        schema_version,
        cover_path.as_deref(),
    )
}

#[tauri::command]
pub fn import_project_media(
    state: State<'_, AppState>,
    project_id: String,
    source_path: String,
) -> AppResult<ImportedMedia> {
    // Ensure project exists before copying files.
    let _ = state.db.get_project(&project_id)?;
    media::import_project_media(
        &state.data_paths,
        &state.db,
        &project_id,
        &PathBuf::from(source_path),
    )
}

#[tauri::command]
pub fn save_asset_thumbnail(
    state: State<'_, AppState>,
    project_id: String,
    asset_id: String,
    bytes: Vec<u8>,
) -> AppResult<String> {
    let _ = state.db.get_project(&project_id)?;
    media::save_asset_thumbnail(&state.data_paths, &state.db, &project_id, &asset_id, &bytes)
}

#[tauri::command]
pub fn open_project_folder(state: State<'_, AppState>, id: String) -> AppResult<()> {
    let dirs = state.data_paths.ensure_project_dirs(&id)?;
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(&dirs.root)
            .spawn()
            .map_err(|e| AppError::Internal(format!("无法打开资源管理器: {e}")))?;
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = dirs;
        return Err(AppError::Internal("仅支持在 Windows 上打开资源管理器".into()));
    }
    Ok(())
}
