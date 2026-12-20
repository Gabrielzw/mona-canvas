use super::{
    library::{source, with_media},
    system::linked,
};
use crate::{
    config::{AppError, AppResult, DataPaths},
    db::Database,
    media, AppState,
};
use rusqlite::Connection;
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::Read,
    path::{Path, PathBuf},
};
use tauri::State;
use uuid::Uuid;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FileRow {
    id: String,
    name: String,
    kind: String,
    project_id: Option<String>,
    project: String,
    path: String,
    bytes: u64,
    duplicate: Option<usize>,
    missing: bool,
}
#[derive(Default, Serialize)]
pub struct Report {
    projects: u64,
    images: u64,
    videos: u64,
    audio: u64,
    thumbnails: u64,
    files: Vec<FileRow>,
}

// Only visit regular entries below data/, including on Windows with junctions.
pub(super) fn safe(paths: &DataPaths, path: &Path) -> bool {
    let Ok(relative) = path.strip_prefix(&paths.data_root) else {
        return false;
    };
    let mut here = paths.data_root.clone();
    for part in relative.components() {
        if !matches!(part, std::path::Component::Normal(_)) {
            return false;
        }
        here.push(part);
        if !here.symlink_metadata().is_ok_and(|m| !linked(&m)) {
            return false;
        }
    }
    path.is_file()
}

// Keep all node, shot, version and snapshot references intact. A file that
// reappears between inspection and publication must never be overwritten.
fn relink(paths: &DataPaths, db: &Database, id: &str, original: &Path) -> AppResult<()> {
    let (file,thumb,project,kind,size):(String,Option<String>,Option<String>,String,Option<u64>)=db.conn.lock().unwrap().query_row(
        "SELECT file_path,thumb_path,project_id,type,json_extract(meta_json,'$.sizeBytes') FROM assets WHERE id=?1",
        [id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?)))?;
    let dest = Path::new(&file);
    let root = match project.as_deref() {
        Some(p) => paths.project_root(p)?,
        None => paths.global_assets_dir.clone(),
    };
    let parent = dest
        .parent()
        .ok_or_else(|| AppError::InvalidConfig("素材路径无效".into()))?;
    let allowed = if project.is_some() {
        parent == root.join("inputs") || parent == root.join("outputs")
    } else {
        parent == root
    };
    if !allowed || dest.try_exists()? || !original.is_file() {
        return Err(AppError::InvalidConfig(
            "请检查原件，目标已存在或路径无效".into(),
        ));
    }
    let ext = dest.extension().and_then(|e| e.to_str()).unwrap_or("");
    if ext.is_empty()
        || !original
            .extension()
            .and_then(|v| v.to_str())
            .is_some_and(|v| v.eq_ignore_ascii_case(ext))
        || size.is_some_and(|n| original.metadata().map_or(true, |m| m.len() != n))
    {
        return Err(AppError::InvalidConfig(
            "原件格式或文件大小不符，请选择原始文件".into(),
        ));
    }
    let mut dir = paths.data_root.clone();
    for part in parent
        .strip_prefix(&paths.data_root)
        .map_err(|_| AppError::InvalidConfig("素材目录无效".into()))?
        .components()
    {
        dir.push(part);
        if !dir.try_exists()? {
            fs::create_dir(&dir)?;
        }
        if linked(&dir.symlink_metadata()?) {
            return Err(AppError::InvalidConfig("素材目录不能是链接".into()));
        }
    }
    let temp = parent.join(format!("{}.{}", Uuid::new_v4(), ext));
    let poster = parent.join(format!("{}.jpg", Uuid::new_v4()));
    let result = (|| {
        fs::copy(original, &temp)?;
        match kind.as_str() {
            "image" => {
                media::generate_image_thumbnail(&temp, &poster).map_err(AppError::InvalidConfig)?;
            }
            "video" => {
                media::ffmpeg::poster(&temp, &poster)
                    .ok_or_else(|| AppError::Ai("无法读取所选视频".into()))?;
            }
            "audio" => media::ffmpeg::check_audio(&temp)?,
            _ => return Err(AppError::Ai("素材类型无效".into())),
        }
        let conn = db.conn.lock().unwrap();
        if !conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM assets WHERE id=?1 AND file_path=?2)",
            [id, &file],
            |r| r.get::<_, bool>(0),
        )? {
            return Err(AppError::NotFound("素材已被移除".into()));
        }
        if fs::hard_link(&temp, dest).is_err() {
            let mut source = fs::File::open(&temp)?;
            let mut output = fs::File::create_new(dest)?;
            if let Err(err) =
                std::io::copy(&mut source, &mut output).and_then(|_| output.sync_all())
            {
                drop(output);
                let _ = fs::remove_file(dest);
                return Err(err.into());
            }
        }
        if let Some(thumb) = thumb.as_deref().map(Path::new) {
            let dir = root.join("thumbnails");
            if thumb.parent() == Some(&dir)
                && dir.symlink_metadata().is_ok_and(|m| !linked(&m))
                && poster.is_file()
            {
                let _ = fs::rename(&poster, thumb);
            }
        }
        Ok(())
    })();
    let _ = fs::remove_file(temp);
    let _ = fs::remove_file(poster);
    result
}

#[tauri::command]
pub async fn relink_asset(state: State<'_, AppState>, id: String, path: PathBuf) -> AppResult<()> {
    with_media(&state, move |paths, db| relink(paths, db, &id, &path)).await
}
fn thumb_file(paths: &DataPaths, path: &Path) -> bool {
    path.parent()
        .and_then(Path::file_name)
        .is_some_and(|n| n == "thumbnails")
        && path.extension().is_some_and(|e| e == "jpg")
        && path
            .file_stem()
            .and_then(|s| s.to_str())
            .is_some_and(|s| Uuid::parse_str(s).is_ok())
        && safe(paths, path)
}
fn same(a: &str, b: &str) -> std::io::Result<bool> {
    let (mut a, mut b) = (fs::File::open(a)?, fs::File::open(b)?);
    let mut left = vec![0; 128 * 1024];
    let mut right = vec![0; left.len()];
    loop {
        let n = a.read(&mut left)?;
        if n == 0 {
            return Ok(b.read(&mut right)? == 0);
        }
        b.read_exact(&mut right[..n])?;
        if left[..n] != right[..n] {
            return Ok(false);
        }
    }
}
fn duplicates(files: &mut [FileRow]) -> AppResult<()> {
    let mut groups: HashMap<u64, Vec<usize>> = HashMap::new();
    let mut number = 0;
    for i in 0..files.len() {
        if files[i].missing {
            continue;
        }
        let matches = groups.entry(files[i].bytes).or_default();
        for &j in matches.iter() {
            if same(&files[i].path, &files[j].path)? {
                if files[j].duplicate.is_none() {
                    number += 1;
                    files[j].duplicate = Some(number);
                }
                files[i].duplicate = files[j].duplicate;
                break;
            }
        }
        if files[i].duplicate.is_none() {
            matches.push(i);
        }
    }
    Ok(())
}
fn scan(paths: &DataPaths, db: &Database, find: bool, clear: bool) -> AppResult<Report> {
    let mut report = Report::default();
    let mut indexed = HashSet::new();
    {
        let conn = db.conn.lock().unwrap();
        let mut stmt=conn.prepare("SELECT a.id,a.name,a.type,a.project_id,COALESCE(p.name,'全局资产'),a.file_path FROM assets a LEFT JOIN projects p ON p.id=a.project_id ORDER BY a.created_at DESC")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let path: String = row.get(5)?;
            if !indexed.insert(PathBuf::from(&path)) {
                continue;
            }
            report.files.push(FileRow {
                id: row.get(0)?,
                name: row.get(1)?,
                kind: row.get(2)?,
                project_id: row.get(3)?,
                project: row.get(4)?,
                path,
                bytes: 0,
                missing: false,
                duplicate: None,
            });
        }
    }
    for file in &mut report.files {
        file.missing = !safe(paths, Path::new(&file.path));
        if file.missing {
            continue;
        }
        file.bytes = fs::metadata(&file.path)?.len();
        match file.kind.as_str() {
            "image" => report.images += file.bytes,
            "video" => report.videos += file.bytes,
            _ => report.audio += file.bytes,
        }
    }
    for name in ["app.db", "app.db-wal", "app.db-shm"] {
        report.projects += paths
            .data_root
            .join(name)
            .metadata()
            .map(|m| m.len())
            .unwrap_or(0);
    }
    let mut dirs = vec![paths.projects_dir.clone(), paths.data_root.join("assets")];
    while let Some(dir) = dirs.pop() {
        if linked(&dir.symlink_metadata()?) {
            continue;
        }
        for entry in fs::read_dir(&dir)? {
            let path = entry?.path();
            let Ok(meta) = path.symlink_metadata() else {
                continue;
            };
            if linked(&meta) {
                continue;
            }
            if meta.is_dir() {
                dirs.push(path);
                continue;
            }
            if !meta.is_file() || indexed.contains(&path) {
                continue;
            }
            if thumb_file(paths, &path) {
                if clear {
                    // Never remove a poster that has no readable original to rebuild it from.
                    let owner = db.conn.lock().unwrap().query_row(
                        "SELECT file_path FROM assets WHERE thumb_path=?1 LIMIT 1",
                        [path.to_string_lossy()],
                        |r| r.get::<_, String>(0),
                    );
                    if let Ok(file) = owner {
                        if safe(paths, Path::new(&file)) && fs::remove_file(&path).is_ok() {
                            continue;
                        }
                    }
                }
                report.thumbnails += meta.len();
            } else {
                report.projects += meta.len();
            }
        }
    }
    if find {
        duplicates(&mut report.files)?;
    }
    Ok(report)
}

#[tauri::command]
pub async fn storage_report(
    state: State<'_, AppState>,
    find: bool,
    clear: bool,
) -> AppResult<Report> {
    with_media(&state, move |paths, db| scan(paths, db, find, clear)).await
}

#[tauri::command]
pub async fn rebuild_thumbnail(state: State<'_, AppState>, path: String) -> AppResult<()> {
    with_media(&state, move |paths, db| {
        let (id, project, kind): (String, Option<String>, String) =
            db.conn.lock().unwrap().query_row(
                "SELECT id,project_id,type FROM assets WHERE thumb_path=?1",
                [&path],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )?;
        let root = match project.as_deref() {
            Some(p) => paths.project_root(p)?,
            None => paths.global_assets_dir.clone(),
        };
        let dest = Path::new(&path);
        if dest.parent() != Some(root.join("thumbnails").as_path())
            || dest.extension().is_none_or(|ext| ext != "jpg")
            || dest.exists()
        {
            return Ok(());
        }
        let src = source(paths, db, project.as_deref(), &id)?.0;
        if !safe(paths, &src) || linked(&root.join("thumbnails").symlink_metadata()?) {
            return Err(AppError::Ai("无法重建封面".into()));
        }
        let tmp = dest.with_file_name(format!("{}.jpg", Uuid::new_v4()));
        let result = (|| {
            if kind == "image" {
                media::generate_image_thumbnail(&src, &tmp).map_err(AppError::Ai)?;
            } else if kind != "video" || media::ffmpeg::poster(&src, &tmp).is_none() {
                return Err(AppError::Ai("无法生成封面".into()));
            }
            fs::rename(&tmp, dest)?;
            Ok(())
        })();
        if result.is_err() {
            let _ = fs::remove_file(tmp);
        }
        result
    })
    .await
}

fn references(conn: &Connection, id: &str, file: &str) -> AppResult<Vec<String>> {
    let mut result = vec![];
    // A copied project may assign different IDs to the asset and its output.
    let queries=[
        "SELECT name||' · 项目封面' FROM projects WHERE canvas_json->>'$.cover.assetId'=?1",
        "SELECT p.name||' · 节点「'||COALESCE(n.value->>'$.data.title',n.value->>'$.id')||'」' FROM projects p,json_each(p.canvas_json,'$.nodes') n
         WHERE n.value->>'$.data.assetId'=?1 OR n.value->>'$.data.filePath'=?2 OR EXISTS(SELECT 1 FROM node_outputs o WHERE o.project_id=p.id AND o.node_id=n.value->>'$.id' AND o.file_path=?2 AND json_extract(o.params_json,'$.removed') IS NOT 1)",
        "SELECT p.name||' · 分镜 '||(s.key+1) FROM projects p,json_each(p.canvas_json,'$.storyboard.shots') s WHERE s.value->>'$.assetId'=?1",
        "SELECT name||' · 旁白' FROM projects WHERE canvas_json->>'$.storyboard.narration.assetId'=?1",
        "SELECT p.name||' · 快照「'||s.name||'」 '||datetime(s.created_at,'localtime') FROM snapshots s JOIN projects p ON p.id=s.project_id WHERE
           EXISTS(SELECT 1 FROM json_tree(s.canvas_json) WHERE (key='assetId' AND value=?1) OR (key='filePath' AND value=?2)) OR
           EXISTS(SELECT 1 FROM json_each(s.outputs) v JOIN node_outputs o ON v.value=o.id WHERE o.file_path=?2)",
        "SELECT '设定卡 · @'||name FROM reference_cards WHERE EXISTS(SELECT 1 FROM json_each(data,'$.images') WHERE value=?1)",
        "SELECT '运行中 · '||COALESCE(input_json->>'$.title',node_id) FROM tasks WHERE finished_at IS NULL AND EXISTS(SELECT 1 FROM json_tree(input_json) WHERE value=?1 OR value IN (SELECT id FROM node_outputs WHERE file_path=?2))",
        "SELECT '其他素材 · '||name FROM assets WHERE file_path=?2 AND id!=?1",
    ];
    for sql in queries {
        let mut stmt = conn.prepare(sql)?;
        let args = [id, file];
        let count = stmt.parameter_count();
        for row in stmt.query_map(rusqlite::params_from_iter(&args[..count]), |r| {
            r.get::<_, String>(0)
        })? {
            result.push(row?);
        }
    }
    Ok(result)
}

fn review(paths: &DataPaths, db: &Database, id: &str, delete: bool) -> AppResult<Vec<String>> {
    let mut conn = db.conn.lock().unwrap();
    let tx = conn.transaction()?;
    let (file, thumb, project): (String, Option<String>, Option<String>) = tx.query_row(
        "SELECT file_path,thumb_path,project_id FROM assets WHERE id=?1",
        [id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    let refs = references(&tx, id, &file)?;
    if !delete || !refs.is_empty() {
        return Ok(refs);
    }
    let path = Path::new(&file);
    let allowed = if let Some(p) = &project {
        let root = paths.project_root(p)?;
        [root.join("inputs"), root.join("outputs")]
            .iter()
            .any(|d| Some(d.as_path()) == path.parent())
    } else {
        path.parent() == Some(&paths.global_assets_dir)
    };
    if !allowed || !safe(paths, path) {
        return Err(AppError::InvalidConfig(
            "原文件缺失或路径不在素材目录".into(),
        ));
    }
    tx.execute("DELETE FROM node_outputs WHERE file_path=?1", [&file])?;
    tx.execute("DELETE FROM assets WHERE id=?1", [id])?;
    let staged = path.with_file_name(format!("{}.tmp", Uuid::new_v4()));
    fs::rename(path, &staged)?;
    if let Err(e) = tx.commit() {
        fs::rename(&staged, path)?;
        return Err(e.into());
    }
    fs::remove_file(staged)?;
    if let Some(thumb) = thumb {
        let thumb = Path::new(&thumb);
        if thumb_file(paths, thumb) {
            let _ = fs::remove_file(thumb);
        }
    }
    Ok(refs)
}

#[tauri::command]
pub async fn review_original(
    state: State<'_, AppState>,
    id: String,
    delete: bool,
) -> AppResult<Vec<String>> {
    with_media(&state, move |paths, db| review(paths, db, &id, delete)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{config::initialize_data_paths, media::import_project_media};
    use serde_json::json;
    #[test]
    fn original_deletion_rechecks_storyboard_nodes_snapshots_and_exact_duplicates() {
        let root = std::env::temp_dir().join(format!("mona-storage-{}", Uuid::new_v4()));
        let paths = initialize_data_paths(root.clone()).unwrap();
        let db = Database::open(&paths.db_path).unwrap();
        let project = db.create_project("雨夜").unwrap().id;
        let wav = root.join("test.wav");
        let import = |data: &[u8]| {
            fs::write(&wav, data).unwrap();
            import_project_media(&paths, &db, &project, &wav, Some("audio")).unwrap()
        };
        let a = import(b"sound");
        let b = import(b"sound");
        let c = import(b"other");
        let report = scan(&paths, &db, true, false).unwrap();
        assert_eq!(report.audio, 15);
        assert_eq!(
            report
                .files
                .iter()
                .filter(|r| r.duplicate.is_some())
                .count(),
            2
        );
        assert!(report
            .files
            .iter()
            .find(|r| r.id == c.asset_id)
            .unwrap()
            .duplicate
            .is_none());
        let id = &a.asset_id;
        assert!(review(&paths, &db, id, false).unwrap().is_empty());
        let doc = json!({"schema_version":1,"nodes":[{"id":"a","data":{"title":"声轨","assetId":id}}],"edges":[],"storyboard":{"shots":[{"assetId":id}],"narration":{"assetId":id}}});
        db.save_project_canvas(&project, &doc.to_string(), "{}", 1, None)
            .unwrap();
        db.snapshot(&project, Some("初版")).unwrap();
        assert_eq!(review(&paths, &db, id, true).unwrap().len(), 4);
        db.save_project_canvas(
            &project,
            crate::db::projects::DEFAULT_CANVAS_JSON,
            "{}",
            1,
            None,
        )
        .unwrap();
        let refs = review(&paths, &db, id, true).unwrap();
        assert_eq!(refs.len(), 1);
        assert!(refs[0].contains("初版"));
        assert!(review(&paths, &db, &b.asset_id, true).unwrap().is_empty());
        assert!(Path::new(&a.file_path).exists() && !Path::new(&b.file_path).exists());
        let img = root.join("pic.png");
        image::RgbImage::new(2, 2).save(&img).unwrap();
        let pic = import_project_media(&paths, &db, &project, &img, None).unwrap();
        assert!(scan(&paths, &db, false, false).unwrap().thumbnails > 0);
        assert_eq!(scan(&paths, &db, false, true).unwrap().thumbnails, 0);
        assert!(Path::new(&pic.file_path).exists());
        fs::remove_file(&pic.file_path).unwrap();
        assert!(relink(&paths, &db, &pic.asset_id, &wav).is_err());
        assert!(!Path::new(&pic.file_path).exists());
        relink(&paths, &db, &pic.asset_id, &img).unwrap();
        assert!(same(&pic.file_path, img.to_str().unwrap()).unwrap());
        assert!(Path::new(pic.thumb_path.as_ref().unwrap()).is_file());
        assert!(relink(&paths, &db, &pic.asset_id, &img).is_err());
        drop(db);
        fs::remove_dir_all(root).unwrap();
    }
}
