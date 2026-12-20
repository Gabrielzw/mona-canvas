//! Workspace switches are applied before SQLite and the logger open on the next launch.
use crate::commands::projects::rewrite_canvas_value;
use crate::config::{rebase_path, strip_verbatim_prefix, AppError, AppResult};
use crate::media::copy_dir_recursive;
use rusqlite::{params, Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use uuid::Uuid;

#[derive(Default, Serialize, Deserialize)]
struct Workspace {
    active: Option<PathBuf>,
    pending: Option<PathBuf>,
}

fn read_config(base: &Path) -> AppResult<Workspace> {
    let config = base.join("workspace.json");
    if !config.try_exists()? {
        return Ok(Workspace::default());
    }
    serde_json::from_slice(&fs::read(config)?)
        .map_err(|e| AppError::InvalidConfig(format!("工作空间配置无效: {e}")))
}

fn write_config(base: &Path, config: &Workspace) -> AppResult<()> {
    let tmp = base.join(format!("workspace-{}.tmp", Uuid::new_v4()));
    let bytes = serde_json::to_vec(config).map_err(|e| AppError::InvalidConfig(e.to_string()))?;
    fs::write(&tmp, bytes)?;
    fs::rename(tmp, base.join("workspace.json"))?;
    Ok(())
}

fn validate_target(src: &Path, dst: &Path) -> AppResult<()> {
    let parent = dst
        .parent()
        .ok_or_else(|| AppError::InvalidConfig("请选择工作空间的上级目录".into()))?;
    let resolved = strip_verbatim_prefix(fs::canonicalize(parent)?);
    if resolved.starts_with(src) || dst.try_exists()? || parent != resolved {
        return Err(AppError::InvalidConfig(
            "目标目录已存在或位于当前工作空间内，请另选位置".into(),
        ));
    }
    Ok(())
}

pub fn schedule(
    base: &Path,
    current: &Path,
    parent: Option<PathBuf>,
) -> AppResult<Option<PathBuf>> {
    let mut config = read_config(base)?;
    config.pending = if let Some(parent) = parent {
        let parent = strip_verbatim_prefix(fs::canonicalize(parent)?);
        let dst = parent.join("Mona Canvas Data");
        validate_target(current, &dst)?;
        Some(dst)
    } else {
        None
    };
    write_config(base, &config)?;
    Ok(config.pending)
}

pub fn pending(base: &Path) -> AppResult<Option<PathBuf>> {
    Ok(read_config(base)?.pending)
}

pub fn lock(root: &Path) -> AppResult<fs::File> {
    let mut options = fs::OpenOptions::new();
    options.create(true).write(true).truncate(false);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(0);
    }
    let busy = || AppError::Ai("无法锁定任务队列，请检查工作空间是否已在另一个窗口打开".into());
    let file = options.open(root.join("queue.lock")).map_err(|_| busy())?;
    #[cfg(not(windows))]
    file.try_lock().map_err(|_| busy())?;
    Ok(file)
}

pub fn resolve(base: &Path) -> AppResult<(PathBuf, Option<String>, fs::File)> {
    // Serialize reading the pointer with publishing its replacement. Never retry
    // a stale source path after another launcher has switched the workspace.
    let bootstrap = lock(base)?;
    let mut config = read_config(base)?;
    let active = config.active.as_deref().unwrap_or(base);
    if config.active.is_some() && !active.join("app.db").is_file() {
        return Err(AppError::NotFound(format!(
            "工作空间不可用：{}",
            active.display()
        )));
    }
    let source = if active == base {
        bootstrap
    } else {
        lock(active)?
    };
    let Some(dst) = config.pending.take() else {
        return Ok((active.into(), None, source));
    };
    if let Err(err) = copy_workspace(active, &dst) {
        write_config(base, &config)?;
        return Ok((
            active.into(),
            Some(format!("迁移失败，继续使用原目录：{err}")),
            source,
        ));
    }
    let target = lock(&dst)?;
    write_config(
        base,
        &Workspace {
            active: Some(dst.clone()),
            pending: None,
        },
    )?;
    Ok((dst, None, target))
}

pub fn copy_workspace(src: &Path, dst: &Path) -> AppResult<()> {
    validate_target(src, dst)?;
    let staging = dst.with_file_name(format!(".mona-copy-{}", Uuid::new_v4()));
    fs::create_dir(&staging).map_err(|e| {
        AppError::Internal(format!("创建迁移临时目录 {} 失败：{e}", staging.display()))
    })?;
    let result = (|| {
        for dir in ["assets", "projects", "templates", "logs", "cache"] {
            copy_dir_recursive(&src.join(dir), &staging.join(dir)).map_err(|e| {
                AppError::Internal(format!(
                    "复制 {} 到 {} 失败：{e}",
                    src.join(dir).display(),
                    staging.display()
                ))
            })?;
        }
        // VACUUM INTO includes committed WAL changes without copying live SQLite sidecars.
        let snapshot = staging.join("app.db");
        let source =
            Connection::open_with_flags(src.join("app.db"), OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        source.execute("VACUUM INTO ?1", [snapshot.to_string_lossy().as_ref()])?;
        drop(source);
        rebase_database(&snapshot, src, dst)?;
        publish_workspace(&staging, dst).map_err(|e| {
            AppError::Internal(format!(
                "将迁移临时目录 {} 重命名为 {} 失败：{e}",
                staging.display(),
                dst.display()
            ))
        })?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(&staging);
    }
    result
}

fn publish_workspace(staging: &Path, dst: &Path) -> std::io::Result<()> {
    // Indexers and directory watchers can briefly hold handles without FILE_SHARE_DELETE.
    #[cfg(windows)]
    for delay_ms in [40, 100, 250, 500] {
        match fs::rename(staging, dst) {
            Err(e) if matches!(e.raw_os_error(), Some(5 | 32)) && !dst.try_exists()? => {
                std::thread::sleep(std::time::Duration::from_millis(delay_ms));
            }
            result => return result,
        }
    }
    fs::rename(staging, dst)
}

fn rebase_database(file: &Path, src: &Path, dst: &Path) -> AppResult<()> {
    let mut db = Connection::open(file)?;
    let tx = db.transaction()?;
    let rewrite = |path: &str| rebase_path(path, src, dst);
    for table in ["projects", "snapshots"] {
        if !tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
            [table],
            |row| row.get::<_, bool>(0),
        )? {
            continue;
        }
        let projects = {
            let mut stmt =
                tx.prepare(&format!("SELECT id, canvas_json,cover_path FROM {table}"))?;
            let rows = stmt.query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                ))
            })?;
            rows.collect::<Result<Vec<_>, _>>()?
        };
        for (id, raw, cover) in projects {
            let mut canvas =
                serde_json::from_str(&raw).map_err(|e| AppError::InvalidConfig(e.to_string()))?;
            rewrite_canvas_value(&mut canvas, &rewrite, &Default::default());
            tx.execute(
                &format!("UPDATE {table} SET canvas_json=?1,cover_path=?3 WHERE id=?2"),
                params![canvas.to_string(), id, cover.as_deref().map(rewrite)],
            )?;
        }
    }
    for (table, column) in [
        ("assets", "file_path"),
        ("assets", "thumb_path"),
        ("node_outputs", "file_path"),
        ("node_outputs", "thumb_path"),
        ("tasks", "output_path"),
    ] {
        let mut stmt = tx.prepare(&format!(
            "SELECT id, {column} FROM {table} WHERE {column} IS NOT NULL"
        ))?;
        let paths = stmt
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let mut update = tx.prepare(&format!("UPDATE {table} SET {column}=?1 WHERE id=?2"))?;
        for (id, path) in paths {
            update.execute(params![rewrite(&path), id])?;
        }
    }
    tx.commit()?;
    let check: String = db.query_row("PRAGMA integrity_check", [], |row| row.get(0))?;
    if check != "ok" {
        return Err(AppError::InvalidConfig(check));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{config::initialize_data_paths, db::Database, media::import_project_media};
    use serde_json::json;

    #[test]
    fn migration_includes_wal_and_rebases_only_paths() {
        let temp = std::env::temp_dir().join(format!("mona-workspace-{}", Uuid::new_v4()));
        let paths = initialize_data_paths(temp.join("old")).unwrap();
        let src = &paths.data_root;
        let original = Database::open(&paths.db_path).unwrap();
        let project = original.create_project("迁移测试").unwrap();
        let file = temp.join("clip.mp4");
        fs::write(&file, b"video").unwrap();
        let video = import_project_media(&paths, &original, &project.id, &file, None).unwrap();
        let canvas = json!({"schema_version":1,"nodes":[{"data":{"filePath":video.file_path,"text":video.file_path}}],"edges":[]});
        original
            .save_project_canvas(
                &project.id,
                &canvas.to_string(),
                "{}",
                1,
                Some(&video.file_path),
            )
            .unwrap();
        assert!(schedule(src, src, Some(paths.projects_dir.clone())).is_err());
        let dest = schedule(src, src, Some(temp.clone())).unwrap().unwrap();
        assert!(!dest.exists());
        assert_eq!(resolve(src).unwrap().0, dest);
        assert_eq!(resolve(src).unwrap().0, dest);
        let migrated = Database::open(&dest.join("app.db")).unwrap();
        let copy = migrated.get_project(&project.id).unwrap();
        let new_path = copy.cover_path.unwrap();
        assert!(Path::new(&new_path).starts_with(&dest));
        assert_eq!(
            migrated.list_project_assets(&project.id).unwrap()[0].file_path,
            new_path
        );
        let doc: serde_json::Value = serde_json::from_str(&copy.canvas_json).unwrap();
        assert_eq!(doc["nodes"][0]["data"]["filePath"], new_path);
        assert_eq!(doc["nodes"][0]["data"]["text"], video.file_path);
        assert_eq!(
            fs::read(new_path).unwrap(),
            fs::read(video.file_path).unwrap()
        );
        drop(migrated);
        drop(original);
        fs::remove_dir_all(temp).unwrap();
    }

    #[test]
    fn cancelled_or_occupied_target_keeps_current_workspace() {
        let temp = std::env::temp_dir().join(format!("mona-cancel-{}", Uuid::new_v4()));
        let paths = initialize_data_paths(temp.join("source")).unwrap();
        let src = &paths.data_root;
        schedule(src, src, Some(temp.clone())).unwrap();
        schedule(src, src, None).unwrap();
        assert_eq!(resolve(src).unwrap().0, *src);
        let dest = schedule(src, src, Some(temp.clone())).unwrap().unwrap();
        fs::write(&dest, b"existing").unwrap();
        let (active, error, _) = resolve(src).unwrap();
        assert!(error.is_some());
        assert_eq!(active, *src);
        assert_eq!(fs::read(dest).unwrap(), b"existing");
        fs::remove_dir_all(temp).unwrap();
    }
}
