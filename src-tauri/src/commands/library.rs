use super::projects::MEDIA_IO;
use crate::db::cards::Card;
use crate::{
    config::{AppError, AppResult, DataPaths},
    db::Database,
    media::{self, ImportedMedia},
    AppState,
};
use rusqlite::params;
use serde::Serialize;
use serde_json::Value;
use std::path::{Path, PathBuf};
use tauri::State;
use uuid::Uuid;

#[tauri::command]
pub fn list_cards(state: State<'_, AppState>) -> AppResult<Vec<Card>> {
    state.db.cards()
}

#[tauri::command]
pub fn save_card(state: State<'_, AppState>, card: Card) -> AppResult<()> {
    state.db.save_card(card)
}

pub(super) async fn with_media<T: Send + 'static>(
    state: &AppState,
    work: impl FnOnce(&DataPaths, &Database) -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    let paths = state.data_paths.clone();
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _lock = MEDIA_IO
            .lock()
            .map_err(|_| AppError::Internal("素材操作异常".into()))?;
        work(&paths, &db)
    })
    .await
    .map_err(|e| AppError::Internal(e.to_string()))?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    id: String,
    name: String,
    kind: String,
    tags: Vec<String>,
    content: Option<String>,
    meta: Value,
    thumb_path: Option<String>,
    file_path: Option<String>,
    created_at: String,
}

fn list(db: &Database, project: Option<&str>) -> AppResult<Vec<Item>> {
    let conn = db.conn.lock().unwrap();
    let mut stmt = conn.prepare(
        "SELECT id,name,type,tags_json,NULL,meta_json,thumb_path,file_path,created_at
         FROM assets WHERE project_id IS ?1 AND type IN ('image','video','audio')
         UNION ALL SELECT id,name,'text',tags_json,content,'{}',NULL,NULL,created_at FROM snippets WHERE ?1 IS NULL
         ORDER BY created_at DESC")?;
    let rows = stmt
        .query_map([project], |r| {
            Ok(Item {
                id: r.get(0)?,
                name: r.get(1)?,
                kind: r.get(2)?,
                tags: serde_json::from_str(&r.get::<_, String>(3)?).unwrap_or_default(),
                content: r.get(4)?,
                meta: serde_json::from_str(&r.get::<_, String>(5)?)
                    .unwrap_or_else(|_| serde_json::json!({})),
                thumb_path: r.get(6)?,
                file_path: r.get(7)?,
                created_at: r.get(8)?,
            })
        })?
        .collect::<Result<_, _>>()?;
    Ok(rows)
}

#[tauri::command]
pub async fn edit_images(
    state: State<'_, AppState>,
    project_id: String,
    ids: Vec<String>,
    edit: media::edit::Edit,
) -> AppResult<Vec<ImportedMedia>> {
    with_media(&state, move |paths, db| {
        if ids.is_empty() || ids.len() > 12 {
            return Err(AppError::InvalidConfig("请选择 1–12 张图片".into()));
        }
        let sources = ids
            .iter()
            .map(|id| source(paths, db, Some(&project_id), id).map(|s| s.0))
            .collect::<AppResult<Vec<_>>>()?;
        media::edit::save(paths, db, &project_id, &sources, edit)
    })
    .await
}

#[tauri::command]
pub async fn list_library(
    state: State<'_, AppState>,
    project_id: Option<String>,
) -> AppResult<Vec<Item>> {
    list(&state.db, project_id.as_deref())
}

fn labels(name: &str, tags: Vec<String>) -> AppResult<String> {
    if name.trim().is_empty() || name.chars().count() > 255 {
        return Err(AppError::InvalidConfig("请填写 1–255 字的名称".into()));
    }
    let mut result = Vec::new();
    for tag in tags {
        let tag = tag.trim().trim_start_matches('#').to_owned();
        if tag.is_empty() || result.contains(&tag) {
            continue;
        }
        if result.len() >= 24 || tag.chars().count() > 32 {
            return Err(AppError::InvalidConfig(
                "最多 24 个标签，每个不超过 32 字".into(),
            ));
        }
        result.push(tag);
    }
    Ok(serde_json::to_string(&result)?)
}

#[tauri::command]
pub fn edit_asset(
    state: State<'_, AppState>,
    project_id: Option<String>,
    id: String,
    name: String,
    tags: Vec<String>,
) -> AppResult<()> {
    let tags = labels(&name, tags)?;
    if state.db.conn.lock().unwrap().execute(
        "UPDATE assets SET name=?1,tags_json=?2 WHERE id=?3 AND project_id IS ?4",
        params![name.trim(), tags, id, project_id],
    )? == 0
    {
        return Err(AppError::NotFound("素材不存在".into()));
    }
    Ok(())
}

#[tauri::command]
pub fn save_snippet(
    state: State<'_, AppState>,
    id: Option<String>,
    name: String,
    content: String,
    tags: Vec<String>,
) -> AppResult<()> {
    let tags = labels(&name, tags)?;
    if content.trim().is_empty() || content.len() > 65536 {
        return Err(AppError::InvalidConfig("请输入 64 KB 以内的提示词".into()));
    }
    state.db.conn.lock().unwrap().execute("INSERT INTO snippets(id,name,content,tags_json,created_at) VALUES(?1,?2,?3,?4,?5)
        ON CONFLICT(id) DO UPDATE SET name=excluded.name,content=excluded.content,tags_json=excluded.tags_json",
        params![id.unwrap_or_else(||Uuid::new_v4().to_string()),name.trim(),content,tags,chrono::Utc::now().to_rfc3339()])?;
    Ok(())
}

#[tauri::command]
pub async fn import_global(
    state: State<'_, AppState>,
    source_path: String,
) -> AppResult<ImportedMedia> {
    with_media(&state, move |paths, db| {
        media::import_media(paths, db, None, Path::new(&source_path), None, None)
    })
    .await
}

pub(crate) fn source(
    paths: &DataPaths,
    db: &Database,
    project: Option<&str>,
    id: &str,
) -> AppResult<(PathBuf, String, String)> {
    let (file, name, tags): (String, String, String) = db.conn.lock().unwrap().query_row(
        "SELECT file_path,name,tags_json FROM assets WHERE project_id IS ?1 AND id=?2",
        params![project, id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )?;
    let root = if let Some(p) = project {
        paths.project_root(p)?
    } else {
        paths.global_assets_dir.clone()
    };
    let path = PathBuf::from(file).canonicalize()?;
    if !path.is_file() || !path.starts_with(root.canonicalize()?) {
        return Err(AppError::NotFound("素材文件不在库中".into()));
    }
    Ok((crate::config::strip_verbatim_prefix(path), name, tags))
}

fn transfer(
    paths: &DataPaths,
    db: &Database,
    project: &str,
    id: &str,
    to_global: bool,
) -> AppResult<ImportedMedia> {
    db.get_project(project)?;
    let (src, name, tags) = source(paths, db, to_global.then_some(project), id)?;
    let media = media::import_media(
        paths,
        db,
        (!to_global).then_some(project),
        &src,
        None,
        Some(&name),
    )?;
    db.conn.lock().unwrap().execute(
        "UPDATE assets SET tags_json=?1 WHERE id=?2",
        params![tags, media.asset_id],
    )?;
    Ok(media)
}

#[tauri::command]
pub async fn transfer_asset(
    state: State<'_, AppState>,
    project_id: String,
    id: String,
    to_global: bool,
) -> AppResult<ImportedMedia> {
    with_media(&state, move |paths, db| {
        transfer(paths, db, &project_id, &id, to_global)
    })
    .await
}

#[tauri::command]
pub fn reveal_asset(
    state: State<'_, AppState>,
    project_id: Option<String>,
    id: String,
) -> AppResult<()> {
    let (file, _, _) = source(&state.data_paths, &state.db, project_id.as_deref(), &id)?;
    std::process::Command::new("explorer.exe")
        .arg("/select,")
        .arg(file)
        .spawn()?;
    Ok(())
}

#[tauri::command]
pub fn favorite_assets(state: State<'_, AppState>, project_id: String) -> AppResult<Vec<String>> {
    let conn = state.db.conn.lock().unwrap();
    let mut stmt = conn.prepare(
        "SELECT id FROM assets WHERE project_id=?1 AND json_extract(meta_json,'$.favorite')=1",
    )?;
    let ids = stmt
        .query_map([project_id], |r| r.get(0))?
        .collect::<Result<_, _>>()?;
    Ok(ids)
}

#[tauri::command]
pub fn set_favorite(
    state: State<'_, AppState>,
    project_id: String,
    id: String,
    favorite: bool,
) -> AppResult<()> {
    if state.db.conn.lock().unwrap().execute(
        "UPDATE assets SET meta_json=json_set(meta_json,'$.favorite',?3) WHERE project_id=?1 AND id=?2",
        params![project_id,id,favorite])? == 0 {
        return Err(AppError::NotFound("素材不存在".into()));
    }
    Ok(())
}

#[tauri::command]
pub async fn save_asset_as(
    state: State<'_, AppState>,
    app: tauri::AppHandle,
    project_id: String,
    id: String,
) -> AppResult<bool> {
    use tauri_plugin_dialog::DialogExt;
    let (src, _, _) = source(&state.data_paths, &state.db, Some(&project_id), &id)?;
    let ext = src
        .extension()
        .and_then(|v| v.to_str())
        .unwrap_or_default()
        .to_owned();
    let dest = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("另存为")
            .set_file_name(format!("Mona Canvas.{ext}"))
            .add_filter("原始文件", &[&ext])
            .blocking_save_file()
    })
    .await
    .map_err(|e| AppError::Internal(e.to_string()))?;
    let Some(dest) = dest else { return Ok(false) };
    let path = dest
        .into_path()
        .map_err(|_| AppError::InvalidConfig("请选择本地文件".into()))?;
    with_media(&state, move |paths, _| {
        if path.extension().map(|s| s.to_ascii_lowercase())
            != src.extension().map(|s| s.to_ascii_lowercase())
        {
            return Err(AppError::InvalidConfig("请保留原文件扩展名".into()));
        }
        if path
            .parent()
            .ok_or_else(|| AppError::InvalidConfig("保存路径无效".into()))?
            .canonicalize()?
            .starts_with(paths.data_root.canonicalize()?)
        {
            return Err(AppError::InvalidConfig("请保存在工作空间以外的目录".into()));
        }
        std::fs::copy(src, path)?;
        Ok(true)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn transfer_preserves_tags_and_survives_deleting_the_source_project() {
        let root = std::env::temp_dir().join(format!("mona-assets-{}", Uuid::new_v4()));
        let paths = crate::config::initialize_data_paths(root.clone()).unwrap();
        let db = Database::open(&paths.db_path).unwrap();
        let a = db.create_project("源").unwrap().id;
        let b = db.create_project("目标").unwrap().id;
        let src = root.join("image.png");
        image::RgbImage::new(4, 4).save(&src).unwrap();
        let item = media::import_project_media(&paths, &db, &a, &src, None).unwrap();
        let tags = labels("角色", vec!["#角色".into(), "角色".into()]).unwrap();
        db.conn
            .lock()
            .unwrap()
            .execute("UPDATE assets SET tags_json=?1", [tags])
            .unwrap();
        assert!(transfer(&paths, &db, &b, &item.asset_id, true).is_err());
        let global = transfer(&paths, &db, &a, &item.asset_id, true).unwrap();
        assert!(Path::new(&global.file_path).starts_with(&paths.global_assets_dir));
        db.delete_project(&a).unwrap();
        fs::remove_dir_all(paths.project_root(&a).unwrap()).unwrap();
        assert!(list(&db, Some(&b)).unwrap().is_empty());
        let copy = transfer(&paths, &db, &b, &global.asset_id, false).unwrap();
        assert_eq!(list(&db, Some(&b)).unwrap()[0].tags, ["角色"]);
        assert!(Path::new(&copy.file_path).starts_with(paths.project_root(&b).unwrap()));
        assert_eq!(fs::read(copy.file_path).unwrap(), fs::read(src).unwrap());
        drop(db);
        fs::remove_dir_all(root).unwrap();
    }
}
