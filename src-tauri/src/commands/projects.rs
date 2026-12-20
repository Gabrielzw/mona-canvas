use crate::config::{AppError, AppResult};
use crate::db::projects::{AssetRecord, DuplicatedProject, ProjectDetail, ProjectSummary};
use crate::media::{self, ImportedMedia};
use crate::AppState;
use serde_json::Value;
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::State;
use uuid::Uuid;

// Serialize filesystem changes independently from SQLite and the window thread.
pub(super) static MEDIA_IO: Mutex<()> = Mutex::new(());

#[tauri::command]
pub fn list_projects(state: State<'_, AppState>) -> AppResult<Vec<ProjectSummary>> {
    state.db.list_projects()
}

#[tauri::command]
pub fn get_project(state: State<'_, AppState>, id: String) -> AppResult<ProjectDetail> {
    let project = state.db.get_project(&id)?;
    state.data_paths.ensure_project_dirs(&id)?;
    Ok(project)
}

#[tauri::command]
pub fn create_project(state: State<'_, AppState>, name: String) -> AppResult<ProjectDetail> {
    let project = state.db.create_project(&name)?;
    if let Err(err) = state.data_paths.ensure_project_dirs(&project.id) {
        state.db.delete_project(&project.id)?;
        return Err(err);
    }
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
pub async fn duplicate_project(
    state: State<'_, AppState>,
    id: String,
) -> AppResult<ProjectSummary> {
    let db = state.db.clone();
    let data_paths = state.data_paths.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = MEDIA_IO
            .lock()
            .map_err(|_| AppError::Internal("素材操作异常".into()))?;
        duplicate_on_disk(&db, &data_paths, &id)
    })
    .await
    .map_err(|err| AppError::Internal(format!("复制项目任务失败: {err}")))?
}

#[tauri::command]
pub async fn delete_project(state: State<'_, AppState>, id: String) -> AppResult<()> {
    let db = state.db.clone();
    let data_paths = state.data_paths.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = MEDIA_IO
            .lock()
            .map_err(|_| AppError::Internal("素材操作异常".into()))?;
        let root = data_paths.project_root(&id)?;
        db.delete_project(&id)?;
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
    })
    .await
    .map_err(|err| AppError::Internal(format!("删除项目任务失败: {err}")))?
}

#[tauri::command]
pub async fn save_project_canvas(
    state: State<'_, AppState>,
    id: String,
    canvas_json: String,
    viewport_json: String,
    schema_version: i32,
    cover_path: Option<String>,
) -> AppResult<String> {
    let doc: Value =
        serde_json::from_str(&canvas_json).map_err(|e| AppError::InvalidConfig(e.to_string()))?;
    if doc["schema_version"].as_i64() != Some(i64::from(schema_version))
        || schema_version != crate::db::CURRENT_SCHEMA_VERSION
        || !doc["nodes"].is_array()
        || !doc["edges"].is_array()
    {
        return Err(AppError::InvalidConfig("画布格式或版本无效".into()));
    }
    if doc["nodes"].as_array().unwrap().iter().any(|node| {
        ["x", "y"]
            .iter()
            .any(|axis| !node["position"][*axis].as_f64().is_some_and(f64::is_finite))
    }) {
        return Err(AppError::InvalidConfig(
            "节点坐标无效，请重新定位节点".into(),
        ));
    }
    state.db.save_project_canvas(
        &id,
        &canvas_json,
        &viewport_json,
        schema_version,
        cover_path.as_deref(),
    )
}

#[tauri::command]
pub fn save_project_viewport(
    state: State<'_, AppState>,
    id: String,
    viewport_json: String,
) -> AppResult<()> {
    state.db.save_project_viewport(&id, &viewport_json)
}

#[tauri::command]
pub async fn import_project_media(
    state: State<'_, AppState>,
    project_id: String,
    source_path: String,
    expected_kind: Option<String>,
) -> AppResult<ImportedMedia> {
    let db = state.db.clone();
    let data_paths = state.data_paths.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = MEDIA_IO
            .lock()
            .map_err(|_| AppError::Internal("素材操作异常".into()))?;
        let _ = db.get_project(&project_id)?;
        media::import_project_media(
            &data_paths,
            &db,
            &project_id,
            &PathBuf::from(source_path),
            expected_kind.as_deref(),
        )
    })
    .await
    .map_err(|err| AppError::Internal(format!("导入素材任务失败: {err}")))?
}

#[tauri::command]
pub async fn save_asset_thumbnail(
    state: State<'_, AppState>,
    request: tauri::ipc::Request<'_>,
) -> AppResult<String> {
    let read_id = |name: &str| {
        request
            .headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| Uuid::parse_str(v).ok())
            .map(|v| v.to_string())
            .ok_or_else(|| AppError::InvalidConfig(format!("缺少有效的 {name}")))
    };
    let project_id = read_id("x-project-id")?;
    let asset_id = read_id("x-asset-id")?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(AppError::InvalidConfig("需要二进制封面".into()));
    };
    let bytes = bytes.clone();
    let db = state.db.clone();
    let data_paths = state.data_paths.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = MEDIA_IO
            .lock()
            .map_err(|_| AppError::Internal("素材操作异常".into()))?;
        let _ = db.get_project(&project_id)?;
        media::save_asset_thumbnail(&data_paths, &db, &project_id, &asset_id, &bytes)
    })
    .await
    .map_err(|err| AppError::Internal(format!("保存缩略图任务失败: {err}")))?
}

#[tauri::command]
pub fn open_project_folder(state: State<'_, AppState>, id: String) -> AppResult<()> {
    let _ = state.db.get_project(&id)?;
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
        return Err(AppError::Internal(
            "仅支持在 Windows 上打开资源管理器".into(),
        ));
    }
    Ok(())
}

pub(crate) fn rewrite_canvas_value(
    value: &mut Value,
    rewrite_path: &impl Fn(&str) -> String,
    asset_id_map: &std::collections::HashMap<String, String>,
) {
    match value {
        Value::Object(map) => {
            for (key, child) in map.iter_mut() {
                if key == "assetId" {
                    if let Some(old_id) = child.as_str() {
                        if let Some(new_id) = asset_id_map.get(old_id) {
                            *child = Value::String(new_id.clone());
                        }
                    }
                } else if key == "filePath" || key == "thumbPath" {
                    if let Some(path) = child.as_str() {
                        *child = Value::String(rewrite_path(path));
                    }
                } else {
                    rewrite_canvas_value(child, rewrite_path, asset_id_map);
                }
            }
        }
        Value::Array(items) => {
            for item in items {
                rewrite_canvas_value(item, rewrite_path, asset_id_map);
            }
        }
        _ => {}
    }
}

fn duplicate_on_disk(
    db: &crate::db::Database,
    data_paths: &crate::config::DataPaths,
    id: &str,
) -> AppResult<ProjectSummary> {
    let source = db.get_project(id)?;
    let new_id = Uuid::new_v4().to_string();
    let src_root = data_paths.project_root(&source.id)?;
    let dst_root = data_paths.project_root(&new_id)?;
    fs::create_dir(&dst_root)?;

    let result = (|| {
        let dst_dirs = data_paths.ensure_project_dirs(&new_id)?;
        media::copy_dir_recursive(&src_root, &dst_dirs.root)?;

        let rewrite = |text: &str| crate::config::rebase_path(text, &src_root, &dst_dirs.root);
        let source_assets = db.list_project_assets(&source.id)?;
        let mut asset_id_map = std::collections::HashMap::new();
        let mut copied_assets = Vec::with_capacity(source_assets.len());
        for asset in source_assets {
            let new_asset_id = Uuid::new_v4().to_string();
            asset_id_map.insert(asset.id.clone(), new_asset_id.clone());
            copied_assets.push(AssetRecord {
                id: new_asset_id,
                scope: asset.scope,
                project_id: Some(new_id.clone()),
                kind: asset.kind,
                file_path: rewrite(&asset.file_path),
                thumb_path: asset.thumb_path.as_deref().map(rewrite),
                name: asset.name,
                tags_json: asset.tags_json,
                meta_json: asset.meta_json,
                created_at: asset.created_at,
            });
        }

        let mut canvas: Value = serde_json::from_str(&source.canvas_json)
            .map_err(|err| AppError::InvalidConfig(format!("画布数据无效: {err}")))?;
        rewrite_canvas_value(&mut canvas, &rewrite, &asset_id_map);
        let new_canvas = serde_json::to_string(&canvas)
            .map_err(|err| AppError::Internal(format!("序列化画布失败: {err}")))?;
        let new_cover = source.cover_path.as_deref().map(rewrite);
        let suffix = " 副本";
        let max_base = 120usize.saturating_sub(suffix.chars().count());
        let base: String = source.name.chars().take(max_base).collect();
        let new_name = format!("{base}{suffix}");

        db.insert_duplicated_project(DuplicatedProject {
            source_id: &source.id,
            source_root: &src_root,
            target_root: &dst_dirs.root,
            id: &new_id,
            name: &new_name,
            cover_path: new_cover.as_deref(),
            canvas_json: &new_canvas,
            viewport_json: &source.viewport_json,
            schema_version: source.schema_version,
            assets: &copied_assets,
        })
    })();

    if result.is_err() {
        if let Err(err) = fs::remove_dir_all(&dst_root) {
            log::warn!("清理副本失败: {err}");
        }
    }
    let created = result?;
    log::info!(
        "Duplicated project '{}' -> '{}' ({})",
        id,
        created.name,
        created.id
    );
    Ok(created)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::initialize_data_paths;
    use crate::db::Database;
    use serde_json::json;

    #[test]
    fn duplicate_owns_assets_and_thumbnail_even_after_source_deletion() {
        let base = std::env::temp_dir().join(format!("mona-duplicate-{}", Uuid::new_v4()));
        let paths = initialize_data_paths(base.clone()).unwrap();
        let db = Database::open(&paths.db_path).unwrap();
        let original = db.create_project(&"片".repeat(120)).unwrap();
        let video = base.join("clip.mp4");
        fs::write(&video, b"sample").unwrap();
        assert!(
            media::import_project_media(&paths, &db, &original.id, &video, Some("image")).is_err()
        );
        assert!(!paths.project_root(&original.id).unwrap().exists());
        let asset = media::import_project_media(&paths, &db, &original.id, &video, None).unwrap();
        let data =
            json!({"filePath":asset.file_path,"assetId":asset.asset_id,"title":asset.file_path});
        let doc = json!({"schema_version":1,"nodes":[{"data":data},{"data":data}],"edges":[]});
        db.save_project_canvas(
            &original.id,
            &doc.to_string(),
            "{}",
            1,
            Some(&asset.file_path),
        )
        .unwrap();
        let output = paths
            .ensure_project_dirs(&original.id)
            .unwrap()
            .outputs
            .join("scene.txt");
        fs::write(&output, "海边").unwrap();
        db.conn.lock().unwrap().execute(
            "INSERT INTO node_outputs(id,project_id,node_id,type,file_path,text_value,created_at)
             VALUES ('source-version',?1,'scene','text',?2,'海边','now')",
            rusqlite::params![original.id,output.to_string_lossy()],
        ).unwrap();
        let copy = duplicate_on_disk(&db, &paths, &original.id).unwrap();
        assert_eq!(copy.name.chars().count(), 120);
        let assets = db.list_project_assets(&copy.id).unwrap();
        assert_eq!(assets.len(), 1);
        let new = &assets[0];
        assert_ne!(new.id, asset.asset_id);
        let detail = db.get_project(&copy.id).unwrap();
        let canvas: Value = serde_json::from_str(&detail.canvas_json).unwrap();
        for node in canvas["nodes"].as_array().unwrap() {
            assert_eq!(node["data"]["assetId"], new.id);
            assert_eq!(node["data"]["filePath"], new.file_path);
            assert_eq!(node["data"]["title"], asset.file_path);
        }
        assert_eq!(detail.cover_path.as_ref().unwrap(), &new.file_path);
        let fake_jpeg = [0xff, 0xd8, 0xff, 0xd9];
        assert!(
            media::save_asset_thumbnail(&paths, &db, &copy.id, &asset.asset_id, &fake_jpeg)
                .is_err()
        );
        assert!(db.list_project_assets(&original.id).unwrap()[0]
            .thumb_path
            .is_none());
        db.delete_project(&original.id).unwrap();
        fs::remove_dir_all(paths.project_root(&original.id).unwrap()).unwrap();
        let versions = db.outputs(&copy.id).unwrap();
        assert_ne!(versions[0].id, "source-version");
        assert_eq!(fs::read_to_string(&versions[0].file_path).unwrap(), "海边");
        assert_eq!(fs::read(&new.file_path).unwrap(), b"sample");
        media::save_asset_thumbnail(&paths, &db, &copy.id, &new.id, &fake_jpeg).unwrap();
        db.save_project_viewport(&copy.id, "{\"zoom\":2}").unwrap();
        assert_eq!(
            db.get_project(&copy.id).unwrap().updated_at,
            detail.updated_at
        );
        drop(db);
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn failed_asset_insert_rolls_back_copy_and_directory() {
        let base = std::env::temp_dir().join(format!("mona-rollback-{}", Uuid::new_v4()));
        let paths = initialize_data_paths(base.clone()).unwrap();
        let db = Database::open(&paths.db_path).unwrap();
        let project = db.create_project("source").unwrap();
        let source = base.join("sample.mp4");
        fs::write(&source, b"abc").unwrap();
        media::import_project_media(&paths, &db, &project.id, &source, None).unwrap();
        db.conn.lock().unwrap().execute_batch("CREATE TRIGGER fail_copy BEFORE INSERT ON assets BEGIN SELECT RAISE(ABORT, 'full'); END;").unwrap();
        assert!(duplicate_on_disk(&db, &paths, &project.id).is_err());
        assert!(media::import_project_media(&paths, &db, &project.id, &source, None).is_err());
        assert_eq!(db.list_projects().unwrap().len(), 1);
        assert_eq!(fs::read_dir(&paths.projects_dir).unwrap().count(), 1);
        assert_eq!(
            fs::read_dir(paths.ensure_project_dirs(&project.id).unwrap().inputs)
                .unwrap()
                .count(),
            1
        );
        drop(db);
        fs::remove_dir_all(base).unwrap();
    }
}
