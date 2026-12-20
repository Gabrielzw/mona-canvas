//! A versioned, length-delimited manifest followed by streaming media and a
//! SHA-256 checksum. Restores never open a supplied database or trust its paths.
use super::{library::with_media, projects::rewrite_canvas_value, storage::safe};
use crate::{
    config::{AppError, AppResult, DataPaths},
    db::{cards::Card, projects::AssetRecord, Database, CURRENT_SCHEMA_VERSION},
    AppState,
};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
};
use tauri::State;
use uuid::Uuid;

const MAGIC: &[u8; 8] = b"MONABK01";
const MAX_MANIFEST: u64 = 256 << 20;
fn invalid() -> AppError {
    AppError::InvalidConfig("备份损坏、引用缺失或版本不受支持".into())
}
fn uid() -> String {
    Uuid::new_v4().to_string()
}

#[derive(Serialize, Deserialize)]
struct Document {
    name: String,
    canvas: String,
    viewport: String,
    cover: Option<String>,
    created: String,
    automatic: bool,
    outputs: Vec<String>,
}
#[derive(Serialize, Deserialize)]
struct Version {
    id: String,
    node: String,
    kind: String,
    file: String,
    thumb: Option<String>,
    prompt: Option<String>,
    params: String,
    active: bool,
    created: String,
    text: Option<String>,
}
#[derive(Serialize, Deserialize)]
struct Manifest {
    project: Document,
    snapshots: Vec<Document>,
    assets: Vec<AssetRecord>,
    versions: Vec<Version>,
    cards: Vec<Card>,
    history: Vec<Value>,
    files: Vec<Media>,
}
#[derive(Serialize, Deserialize)]
struct Media {
    key: String,
    folder: String,
    ext: String,
    size: u64,
}

fn validate(data: &Manifest) -> AppResult<()> {
    let mut used = HashSet::new();
    let mut check_file = |key: &str, folders: &[&str], kind: &str| -> AppResult<()> {
        let entry = data
            .files
            .get(key.parse::<usize>().map_err(|_| invalid())?)
            .ok_or_else(invalid)?;
        let actual = if entry.ext == "txt" {
            Some("text")
        } else {
            crate::media::classify_extension(&entry.ext)
        };
        if entry.key != key || !folders.contains(&entry.folder.as_str()) || actual != Some(kind) {
            return Err(invalid());
        }
        used.insert(entry.key.as_str());
        Ok(())
    };
    let mut assets = HashMap::new();
    for a in &data.assets {
        let global = a.project_id.is_none();
        if assets.insert(&a.id, a).is_some()
            || a.id.is_empty()
            || !matches!(a.kind.as_str(), "image" | "video" | "audio")
            || !serde_json::from_str::<Value>(&a.meta_json)?.is_object()
        {
            return Err(invalid());
        }
        let _: Vec<String> = serde_json::from_str(&a.tags_json)?;
        check_file(
            &a.file_path,
            if global {
                &["global"]
            } else {
                &["inputs", "outputs"]
            },
            &a.kind,
        )?;
        if let Some(thumb) = &a.thumb_path {
            check_file(
                thumb,
                if global {
                    &["globalThumb"]
                } else {
                    &["thumbnails"]
                },
                "image",
            )?;
        }
    }
    let mut versions = HashMap::new();
    let mut active = HashSet::new();
    for v in &data.versions {
        let params: Value = serde_json::from_str(&v.params)?;
        if versions.insert(v.id.as_str(), v.node.as_str()).is_some()
            || v.id.is_empty()
            || !params.is_object()
            || !matches!(v.kind.as_str(), "text" | "image" | "video")
            || (v.active && (!active.insert(&v.node) || params["removed"] == true))
            || assets
                .get(&v.id)
                .is_some_and(|a| a.file_path != v.file || a.project_id.is_none())
        {
            return Err(invalid());
        }
        check_file(&v.file, &["inputs", "outputs"], &v.kind)?;
        if let Some(thumb) = &v.thumb {
            check_file(thumb, &["thumbnails"], "image")?;
        }
    }
    if used.len() != data.files.len()
        || data
            .files
            .iter()
            .enumerate()
            .any(|(i, m)| m.key != i.to_string())
    {
        return Err(invalid());
    }
    let mut cards = HashSet::new();
    let mut names = HashSet::new();
    for card in &data.cards {
        Database::validate_card(card)?;
        if !cards.insert(&card.id)
            || !names.insert(&card.name)
            || assets.contains_key(&card.id)
            || versions.contains_key(card.id.as_str())
            || card.images.iter().flatten().any(|id| {
                !assets
                    .get(id)
                    .is_some_and(|a| a.project_id.is_none() && a.kind == "image")
            })
        {
            return Err(invalid());
        }
    }
    let project_assets: HashSet<_> = data
        .assets
        .iter()
        .filter(|a| a.project_id.is_some())
        .map(|a| a.id.as_str())
        .chain(versions.keys().copied())
        .collect();
    for doc in std::iter::once(&data.project).chain(&data.snapshots) {
        let graph: Value = serde_json::from_str(&doc.canvas)?;
        let mut selected = HashSet::new();
        for id in &doc.outputs {
            if !selected.insert(versions.get(id.as_str()).ok_or_else(invalid)?) {
                return Err(invalid());
            }
        }
        if graph["schema_version"] != CURRENT_SCHEMA_VERSION
            || !serde_json::from_str::<Value>(&doc.viewport)?.is_object()
        {
            return Err(invalid());
        }
        let mut nodes = HashSet::new();
        for n in graph["nodes"].as_array().ok_or_else(invalid)? {
            if !nodes.insert(n["id"].as_str().ok_or_else(invalid)?)
                || !n["data"].is_object()
                || !matches!(
                    n["type"].as_str(),
                    Some(
                        "text"
                            | "note"
                            | "group"
                            | "video"
                            | "image"
                            | "llm"
                            | "frame"
                            | "videoInput"
                            | "audioInput"
                            | "imageInput"
                    )
                )
                || !n["data"]["title"].is_string()
                || ["x", "y"]
                    .iter()
                    .any(|axis| !n["position"][*axis].is_number())
                || n["data"]["assetId"]
                    .as_str()
                    .is_some_and(|id| !project_assets.contains(id))
            {
                return Err(invalid());
            }
        }
        for edge in graph["edges"].as_array().ok_or_else(invalid)? {
            if ["source", "target"]
                .iter()
                .any(|key| !edge[*key].as_str().is_some_and(|id| nodes.contains(id)))
            {
                return Err(invalid());
            }
        }
        if let Some(plan) = graph.get("storyPlan") {
            if !plan["story"].is_string() || !plan["seconds"].is_i64() || !plan["ratio"].is_string()
            {
                return Err(invalid());
            }
            for row in plan["rows"].as_array().ok_or_else(invalid)? {
                if ["id", "scale", "scene", "motion"]
                    .iter()
                    .any(|k| !row[*k].is_string())
                    || !row["duration"].is_i64()
                    || row["cards"]
                        .as_array()
                        .ok_or_else(invalid)?
                        .iter()
                        .any(|s| !s.is_string())
                {
                    return Err(invalid());
                }
            }
        }
        if let Some(board) = graph.get("storyboard") {
            if !board["portrait"].is_boolean()
                || (!board["narration"].is_null()
                    && !board["narration"]["assetId"]
                        .as_str()
                        .is_some_and(|id| project_assets.contains(id)))
            {
                return Err(invalid());
            }
            for s in board["shots"].as_array().ok_or_else(invalid)? {
                if !s["id"].is_string()
                    || !s["assetId"]
                        .as_str()
                        .is_some_and(|id| project_assets.contains(id))
                    || !s["muted"].is_boolean()
                    || !s["start"].is_number()
                    || !(s["end"].is_null() || s["end"].is_number())
                {
                    return Err(invalid());
                }
            }
        }
        if graph["cover"]["assetId"]
            .as_str()
            .is_some_and(|id| !project_assets.contains(id))
        {
            return Err(invalid());
        }
    }
    Ok(())
}

fn collect(db: &Database, id: &str) -> AppResult<Manifest> {
    let conn = db.conn.lock().unwrap();
    if conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM tasks WHERE project_id=?1 AND finished_at IS NULL)",
        [id],
        |r| r.get::<_, bool>(0),
    )? {
        return Err(AppError::Ai("请等待项目任务结束或取消后再备份".into()));
    }
    let project = conn.query_row(
        "SELECT name,canvas_json,viewport_json,cover_path,created_at FROM projects WHERE id=?1",
        [id],
        |r| {
            Ok(Document {
                name: r.get(0)?,
                canvas: r.get(1)?,
                viewport: r.get(2)?,
                cover: r.get(3)?,
                created: r.get(4)?,
                automatic: false,
                outputs: vec![],
            })
        },
    )?;
    let mut snapshots = vec![];
    let mut stmt=conn.prepare("SELECT name,canvas_json,viewport_json,cover_path,created_at,automatic,outputs FROM snapshots WHERE project_id=?1 ORDER BY rowid")?;
    let mut rows = stmt.query([id])?;
    while let Some(r) = rows.next()? {
        snapshots.push(Document {
            name: r.get(0)?,
            canvas: r.get(1)?,
            viewport: r.get(2)?,
            cover: r.get(3)?,
            created: r.get(4)?,
            automatic: r.get(5)?,
            outputs: serde_json::from_str(&r.get::<_, String>(6)?)?,
        });
    }
    let mentions = regex::Regex::new(r"@([\p{L}\p{N}_-]+)").unwrap();
    let mut names = HashSet::new();
    for doc in std::iter::once(&project).chain(&snapshots) {
        for m in mentions.captures_iter(&doc.canvas) {
            names.insert(m[1].to_owned());
        }
        let canvas: Value = serde_json::from_str(&doc.canvas)?;
        for row in canvas["storyPlan"]["rows"].as_array().into_iter().flatten() {
            names.extend(
                row["cards"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|v| v.as_str().map(str::to_owned)),
            );
        }
    }
    let mut cards = vec![];
    let mut global = HashSet::new();
    for data in conn
        .prepare("SELECT data FROM reference_cards")?
        .query_map([], |r| r.get::<_, String>(0))?
    {
        let card: Card = serde_json::from_str(&data?)?;
        if names.contains(&card.name) {
            global.extend(card.images.iter().flatten().cloned());
            cards.push(card);
        }
    }
    let assets=conn.prepare("SELECT id,scope,project_id,type,file_path,thumb_path,name,tags_json,meta_json,created_at FROM assets WHERE project_id=?1 OR (project_id IS NULL AND id IN (SELECT value FROM json_each(?2))) ORDER BY rowid")?
        .query_map(params![id,serde_json::to_string(&global)?],|r|Ok(AssetRecord{id:r.get(0)?,scope:r.get(1)?,project_id:r.get(2)?,kind:r.get(3)?,file_path:r.get(4)?,thumb_path:r.get(5)?,name:r.get(6)?,tags_json:r.get(7)?,meta_json:r.get(8)?,created_at:r.get(9)?}))?.collect::<Result<Vec<_>,_>>()?;
    let versions=conn.prepare("SELECT id,node_id,type,file_path,thumb_path,prompt_snapshot,params_json,is_active,created_at,text_value FROM node_outputs WHERE project_id=?1 ORDER BY rowid")?
        .query_map([id],|r|Ok(Version{id:r.get(0)?,node:r.get(1)?,kind:r.get(2)?,file:r.get(3)?,thumb:r.get(4)?,prompt:r.get(5)?,params:r.get(6)?,active:r.get(7)?,created:r.get(8)?,text:r.get(9)?}))?.collect::<Result<Vec<_>,_>>()?;
    // Archive display history only. No provider configuration, remote IDs or executable requests.
    let history=conn.prepare("SELECT id,node_id,model,task_type,status,progress,created_at,finished_at,input_json->>'$.title',input_json->>'$.settings.id' FROM tasks WHERE project_id=?1 ORDER BY rowid")?
        .query_map([id],|r|Ok(serde_json::json!({"id":r.get::<_,String>(0)?,"node":r.get::<_,String>(1)?,"model":r.get::<_,String>(2)?,"kind":r.get::<_,String>(3)?,"status":r.get::<_,String>(4)?,"progress":r.get::<_,f64>(5)?,"created":r.get::<_,String>(6)?,"finished":r.get::<_,String>(7)?,"title":r.get::<_,Option<String>>(8)?,"site":r.get::<_,Option<String>>(9)?})))?.collect::<Result<Vec<_>,_>>()?;
    Ok(Manifest {
        project,
        snapshots,
        assets,
        versions,
        cards,
        history,
        files: vec![],
    })
}

fn transfer(
    mut source: impl Read,
    mut target: impl Write,
    n: u64,
    hash: &mut Sha256,
) -> AppResult<()> {
    let mut buf = vec![0; 256 * 1024];
    let mut left = n;
    while left > 0 {
        let bytes = &mut buf[..left.min(256 * 1024) as usize];
        source.read_exact(bytes)?;
        hash.update(&*bytes);
        target.write_all(bytes)?;
        left -= bytes.len() as u64;
    }
    Ok(())
}

fn pack(paths: &DataPaths, db: &Database, id: &str, dest: &Path) -> AppResult<()> {
    if dest.extension().and_then(|s| s.to_str()) != Some("monabackup") {
        return Err(AppError::InvalidConfig("请保留 .monabackup 后缀".into()));
    }
    let mut data = collect(db, id)?;
    let root = paths.project_root(id)?;
    let mut sources = vec![];
    let mut keys = HashMap::<String, String>::new();
    let mut register = |file: &mut String, thumbnail: bool| -> AppResult<()> {
        if let Some(key) = keys.get(file) {
            *file = key.clone();
            return Ok(());
        }
        let path = Path::new(file);
        let folder = if path.parent() == Some(&paths.global_assets_dir) {
            "global"
        } else if path.parent() == Some(&paths.global_assets_dir.join("thumbnails")) {
            "globalThumb"
        } else if path.parent() == Some(&root.join("inputs")) {
            "inputs"
        } else if path.parent() == Some(&root.join("outputs")) {
            "outputs"
        } else if path.parent() == Some(&root.join("thumbnails")) {
            "thumbnails"
        } else {
            return Err(invalid());
        };
        if !safe(paths, path) && (!thumbnail || path.try_exists()?) {
            return Err(AppError::NotFound(format!(
                "请先在存储管理中重新关联：{file}"
            )));
        }
        let key = sources.len().to_string();
        let ext = path
            .extension()
            .and_then(|s| s.to_str())
            .ok_or_else(invalid)?
            .to_ascii_lowercase();
        data.files.push(Media {
            key: key.clone(),
            folder: folder.into(),
            ext,
            size: if path.try_exists()? {
                path.metadata()?.len()
            } else {
                0
            },
        });
        sources.push(path.to_owned());
        keys.insert(file.clone(), key.clone());
        *file = key;
        Ok(())
    };
    for asset in &mut data.assets {
        register(&mut asset.file_path, false)?;
        if let Some(thumb) = &mut asset.thumb_path {
            register(thumb, true)?;
        }
    }
    for output in &mut data.versions {
        register(&mut output.file, false)?;
        if let Some(thumb) = &mut output.thumb {
            register(thumb, true)?;
        }
    }
    for doc in std::iter::once(&mut data.project).chain(&mut data.snapshots) {
        let mut graph: Value = serde_json::from_str(&doc.canvas)?;
        rewrite_canvas_value(
            &mut graph,
            &|p| keys.get(p).cloned().unwrap_or_default(),
            &HashMap::new(),
        );
        doc.canvas = graph.to_string();
        doc.cover = doc.cover.as_ref().and_then(|p| keys.get(p).cloned());
    }
    validate(&data)?;
    let raw = serde_json::to_vec(&data)?;
    if raw.len() as u64 > MAX_MANIFEST {
        return Err(AppError::InvalidConfig("项目元数据超过 256 MB".into()));
    }
    let tmp = dest.with_file_name(format!("{}.tmp", uid()));
    let result = (|| {
        let mut out = File::create_new(&tmp)?;
        out.write_all(MAGIC)?;
        out.write_all(&(raw.len() as u64).to_le_bytes())?;
        out.write_all(&raw)?;
        let mut hash = Sha256::new();
        hash.update(raw);
        for (entry, path) in data.files.iter().zip(sources) {
            if entry.size > 0 {
                transfer(File::open(path)?, &mut out, entry.size, &mut hash)?;
            }
        }
        out.write_all(&hash.finalize())?;
        out.sync_all()?;
        drop(out);
        fs::rename(&tmp, dest)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result
}

fn map_id(map: &HashMap<String, String>, old: &str) -> AppResult<String> {
    map.get(old).cloned().ok_or_else(invalid)
}

fn restore_graph(
    doc: &mut Document,
    files: &HashMap<String, String>,
    ids: &HashMap<String, String>,
    names: &HashMap<String, String>,
) -> AppResult<()> {
    let mut graph: Value = serde_json::from_str(&doc.canvas)?;
    if graph["schema_version"] != CURRENT_SCHEMA_VERSION || !graph["edges"].is_array() {
        return Err(invalid());
    }
    let _: Value = serde_json::from_str(&doc.viewport)?;
    rewrite_canvas_value(
        &mut graph,
        &|p| files.get(p).cloned().unwrap_or_default(),
        ids,
    );
    let mentions = regex::Regex::new(r"@([\p{L}\p{N}_-]+)").unwrap();
    let rename = |value: &mut Value| {
        if let Some(text) = value.as_str() {
            *value = mentions
                .replace_all(text, |caps: &regex::Captures| {
                    names
                        .get(&caps[1])
                        .map_or_else(|| caps[0].to_string(), |s| format!("@{s}"))
                })
                .into_owned()
                .into();
        }
    };
    for node in graph["nodes"].as_array_mut().ok_or_else(invalid)? {
        let data = &mut node["data"];
        if let Some(uses) = data.get_mut("cardUses").and_then(Value::as_object_mut) {
            for (key, item) in std::mem::take(uses) {
                uses.insert(ids.get(&key).cloned().unwrap_or(key), item);
            }
        }
        for k in ["text", "prompt"] {
            if let Some(value) = data.get_mut(k) {
                rename(value);
            }
        }
    }
    if let Some(plan) = graph.get_mut("storyPlan") {
        rename(&mut plan["story"]);
        for row in plan["rows"].as_array_mut().ok_or_else(invalid)? {
            rename(&mut row["scene"]);
            for card in row["cards"].as_array_mut().into_iter().flatten() {
                if let Some(name) = card.as_str().and_then(|n| names.get(n)) {
                    *card = name.clone().into();
                }
            }
        }
    }
    doc.canvas = graph.to_string();
    doc.cover = doc.cover.as_deref().map(|p| map_id(files, p)).transpose()?;
    for id in &mut doc.outputs {
        *id = map_id(ids, id)?;
    }
    Ok(())
}

fn unpack(paths: &DataPaths, db: &Database, path: &Path) -> AppResult<String> {
    let mut input = File::open(path)?;
    let mut buf = [0; 8];
    input.read_exact(&mut buf)?;
    if &buf != MAGIC {
        return Err(invalid());
    }
    input.read_exact(&mut buf)?;
    let len = u64::from_le_bytes(buf);
    if len > MAX_MANIFEST || len + 48 > input.metadata()?.len() {
        return Err(invalid());
    }
    let mut raw = vec![0; len as usize];
    input.read_exact(&mut raw)?;
    let mut data: Manifest = serde_json::from_slice(&raw)?;
    validate(&data)?;
    let total = data
        .files
        .iter()
        .try_fold(len + 48, |n, m| n.checked_add(m.size))
        .ok_or_else(invalid)?;
    if total != input.metadata()?.len() {
        return Err(invalid());
    }
    let mut hash = Sha256::new();
    hash.update(raw);
    let project = uid();
    let root = paths.project_root(&project)?;
    fs::create_dir(&root)?;
    let mut created = vec![];
    let result = (|| {
        let dirs = paths.ensure_project_dirs(&project)?;
        let thumbs = paths.global_assets_dir.join("thumbnails");
        fs::create_dir_all(&thumbs)?;
        let mut files = HashMap::new();
        for m in &data.files {
            let folder = match m.folder.as_str() {
                "inputs" => &dirs.inputs,
                "outputs" => &dirs.outputs,
                "thumbnails" => &dirs.thumbnails,
                "global" => &paths.global_assets_dir,
                "globalThumb" => &thumbs,
                _ => return Err(invalid()),
            };
            if !matches!(
                m.ext.as_str(),
                "png"
                    | "jpg"
                    | "jpeg"
                    | "webp"
                    | "bmp"
                    | "gif"
                    | "mp4"
                    | "m4v"
                    | "webm"
                    | "mov"
                    | "mkv"
                    | "avi"
                    | "mp3"
                    | "aac"
                    | "wav"
                    | "m4a"
                    | "txt"
            ) || crate::config::strip_verbatim_prefix(folder.canonicalize()?) != *folder
            {
                return Err(invalid());
            }
            let dest = folder.join(format!("{}.{}", uid(), m.ext));
            if files
                .insert(m.key.clone(), dest.to_string_lossy().into_owned())
                .is_some()
            {
                return Err(invalid());
            }
            if m.size == 0 && matches!(m.folder.as_str(), "thumbnails" | "globalThumb") {
                continue;
            }
            let mut out = File::create_new(&dest)?;
            created.push(dest);
            transfer(&mut input, &mut out, m.size, &mut hash)?;
            out.sync_all()?;
        }
        let mut checksum = [0; 32];
        input.read_exact(&mut checksum)?;
        if hash.finalize()[..] != checksum {
            return Err(invalid());
        }
        install(db, &project, &mut data, &files)?;
        Ok(project)
    })();
    if result.is_err() {
        for file in created {
            let _ = fs::remove_file(file);
        }
        let _ = fs::remove_dir_all(root);
    }
    result
}

fn install(
    db: &Database,
    project: &str,
    data: &mut Manifest,
    files: &HashMap<String, String>,
) -> AppResult<()> {
    let sites = db.models()?;
    let before = crate::engine::restored_fingerprints(
        &data.project.canvas,
        &sites,
        data.versions
            .iter()
            .filter(|v| v.active)
            .map(|v| (v.node.as_str(), v.id.as_str()))
            .collect(),
        &data.cards,
    )?;
    let mut conn = db.conn.lock().unwrap();
    let tx = conn.transaction()?;
    let mut ids = HashMap::new();
    for item in data
        .assets
        .iter()
        .map(|a| &a.id)
        .chain(data.versions.iter().map(|o| &o.id))
    {
        ids.entry(item.clone()).or_insert_with(uid);
    }
    let mut names = HashMap::new();
    for card in &mut data.cards {
        let original = card.name.clone();
        if tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM reference_cards WHERE name=?1)",
            [&original],
            |r| r.get::<_, bool>(0),
        )? {
            card.name = format!(
                "{}_{}",
                original.chars().take(30).collect::<String>(),
                &uid()[..8]
            );
            names.insert(original, card.name.clone());
        }
        let new = uid();
        ids.insert(card.id.clone(), new.clone());
        card.id = new;
        for image in card.images.iter_mut().flatten() {
            *image = map_id(&ids, image)?;
        }
        tx.execute(
            "INSERT INTO reference_cards(id,name,data) VALUES(?1,?2,?3)",
            params![card.id, card.name, serde_json::to_string(&card)?],
        )?;
    }
    let now = chrono::Utc::now().to_rfc3339();
    let doc = &mut data.project;
    restore_graph(doc, files, &ids, &names)?;
    let after = crate::engine::restored_fingerprints(
        &doc.canvas,
        &sites,
        data.versions
            .iter()
            .filter(|v| v.active)
            .map(|v| (v.node.as_str(), ids[&v.id].as_str()))
            .collect(),
        &data.cards,
    )?;
    let name = format!("{} · 恢复", doc.name.chars().take(114).collect::<String>());
    tx.execute("INSERT INTO projects(id,name,canvas_json,viewport_json,cover_path,created_at,updated_at,schema_version) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
        params![project,name,doc.canvas,doc.viewport,doc.cover,doc.created,now,CURRENT_SCHEMA_VERSION])?;
    for a in &data.assets {
        let global = a.project_id.is_none();
        tx.execute("INSERT INTO assets(id,scope,project_id,type,file_path,thumb_path,name,tags_json,meta_json,created_at) VALUES(?1,?2,?3,?4,?5,?6,?7,json(?8),json(?9),?10)",
            params![map_id(&ids,&a.id)?,if global {"global"}else{"project"},(!global).then_some(project),a.kind,map_id(files,&a.file_path)?,a.thumb_path.as_deref().map(|p|map_id(files,p)).transpose()?,a.name,a.tags_json,a.meta_json,a.created_at])?;
    }
    let mut tasks = HashSet::new();
    for t in &data.history {
        let old = t["id"].as_str().ok_or_else(invalid)?;
        let id = ids.entry(old.to_owned()).or_insert_with(uid);
        if !matches!(
            t["status"].as_str(),
            Some("succeeded" | "failed" | "cancelled")
        ) {
            return Err(invalid());
        }
        let input =
            serde_json::json!({"title":t["title"],"archived":true,"settings":{"id":t["site"]}});
        tx.execute("INSERT INTO tasks(id,project_id,node_id,provider,model,task_type,status,progress,created_at,finished_at,input_json)
            VALUES(?1,?2,?3,'',?4,?5,?6,?7,?8,?9,?10)",params![id.as_str(),project,t["node"].as_str(),t["model"].as_str(),t["kind"].as_str(),t["status"].as_str(),t["progress"].as_f64(),t["created"].as_str(),t["finished"].as_str().ok_or_else(invalid)?,input.to_string()])?;
        tasks.insert(id.clone());
    }
    for v in &data.versions {
        let id = map_id(&ids, &v.id)?;
        let mut params: Value = serde_json::from_str(&v.params)?;
        // Only translate a verified match. Already stale and legacy versions
        // must not become current just because the project was restored.
        if v.active {
            if let (Some(old), Some(new)) = (before.get(&v.node), after.get(&v.node)) {
                if params["fingerprint"].as_str() == Some(old.as_str()) {
                    params["fingerprint"] = new.clone().into();
                }
            }
        }
        tx.execute("INSERT INTO node_outputs(id,project_id,node_id,task_id,type,file_path,thumb_path,prompt_snapshot,params_json,is_active,created_at,text_value)
        VALUES(?1,?2,?3,?4,?5,?6,?7,?8,json(?9),?10,?11,?12)",
        params![id,project,v.node,tasks.contains(&id).then_some(&id),v.kind,map_id(files,&v.file)?,v.thumb.as_deref().map(|p|map_id(files,p)).transpose()?,v.prompt,params.to_string(),v.active,v.created,v.text])?;
    }
    for s in &mut data.snapshots {
        restore_graph(s, files, &ids, &names)?;
        tx.execute("INSERT INTO snapshots(id,project_id,name,automatic,created_at,canvas_json,viewport_json,cover_path,outputs)
            VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",params![uid(),project,s.name,s.automatic,s.created,s.canvas,s.viewport,s.cover,serde_json::to_string(&s.outputs)?])?;
    }
    tx.commit()?;
    Ok(())
}

#[tauri::command]
pub async fn backup_project(
    state: State<'_, AppState>,
    project_id: String,
    path: PathBuf,
) -> AppResult<()> {
    with_media(&state, move |paths, db| pack(paths, db, &project_id, &path)).await
}

#[tauri::command]
pub async fn restore_project_backup(
    state: State<'_, AppState>,
    path: PathBuf,
) -> AppResult<String> {
    with_media(&state, move |paths, db| unpack(paths, db, &path)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restores_independent_assets_versions_and_snapshots_and_rolls_back_corrupt_media() {
        let root = std::env::temp_dir().join(uid());
        let paths = crate::config::initialize_data_paths(root.clone()).unwrap();
        let db = Database::open(&paths.db_path).unwrap();
        let p = db.create_project("雾").unwrap().id;
        let src = root.join("source.png");
        image::RgbImage::new(16, 8).save(&src).unwrap();
        let a = crate::media::import_project_media(&paths, &db, &p, &src, None).unwrap();
        let global = crate::media::import_media(&paths, &db, None, &src, None, None).unwrap();
        db.save_card(Card {
            id: String::new(),
            name: "主角".into(),
            kind: "角色".into(),
            description: "短发".into(),
            outfit: String::new(),
            images: [Some(global.asset_id.clone()), None, None],
        })
        .unwrap();
        let old = db.cards().unwrap().remove(0);
        let doc = serde_json::json!({"schema_version":1,"nodes":[
            {"id":"input","type":"imageInput","position":{"x":5,"y":0},"data":{"assetId":a.asset_id,"filePath":a.file_path,"thumbPath":a.thumb_path,"title":"参考"}},
            {"id":"image","type":"image","position":{"x":500,"y":0},"data":{"title":"画面","prompt":"@主角 过街","model":"","cardUses":{(old.id.clone()):{"image":-1}}}},
            {"id":"changed","type":"image","position":{"x":500,"y":500},"data":{"title":"改动","prompt":"黄昏","model":""}}
        ],"edges":[{"id":"e","source":"input","target":"image","targetHandle":"reference"}],
        "storyPlan":{"story":"@主角 过街","rows":[{"id":"r","scale":"中景","motion":"跟拍","scene":"@主角 过街","cards":["主角"],"duration":4}],"seconds":4,"ratio":"16:9"},
        "cover":{"assetId":a.asset_id,"thumbPath":a.thumb_path}});
        db.save_project_canvas(&p, &doc.to_string(), "{}", 1, a.thumb_path.as_deref())
            .unwrap();
        let sites = db.models().unwrap();
        let hashes = crate::engine::restored_fingerprints(
            &doc.to_string(),
            &sites,
            HashMap::from([("image", a.asset_id.as_str())]),
            &db.cards().unwrap(),
        )
        .unwrap();
        for (id, node, hash) in [
            (a.asset_id.clone(), "image", hashes["image"].as_str()),
            (uid(), "changed", "old"),
        ] {
            db.conn.lock().unwrap().execute("INSERT INTO node_outputs(id,project_id,node_id,type,file_path,is_active,created_at,params_json) VALUES(?1,?2,?3,'image',?4,1,'now',json_object('fingerprint',?5))",params![id,p,node,a.file_path,hash]).unwrap();
        }
        db.lock_output(&p, &a.asset_id, true).unwrap();
        db.snapshot(&p, Some("镜头一")).unwrap();
        let backup = root.join("project.monabackup");
        pack(&paths, &db, &p, &backup).unwrap();
        let new = unpack(&paths, &db, &backup).unwrap();
        let copy = db.get_project(&new).unwrap();
        assert!(!copy.canvas_json.contains(&p));
        let assets = db.list_project_assets(&new).unwrap();
        assert_ne!(a.asset_id, assets[0].id);
        assert!(copy.canvas_json.contains(&assets[0].id));
        let outputs = db.outputs(&new).unwrap();
        let image = outputs.iter().find(|o| o.node_id == "image").unwrap();
        assert_eq!(image.id, assets[0].id);
        assert_eq!(image.params["locked"], true);
        let cards = db.cards().unwrap();
        assert_eq!(cards.len(), 2);
        assert_ne!(cards[0].name, old.name);
        assert_ne!(cards[0].images, old.images);
        assert!(copy.canvas_json.contains(&cards[0].id));
        assert!(copy.canvas_json.contains(&cards[0].name));
        let hashes = crate::engine::restored_fingerprints(
            &copy.canvas_json,
            &sites,
            outputs
                .iter()
                .map(|o| (o.node_id.as_str(), o.id.as_str()))
                .collect(),
            &cards,
        )
        .unwrap();
        assert_eq!(image.params["fingerprint"], hashes["image"]);
        assert_ne!(
            outputs
                .iter()
                .find(|o| o.node_id == "changed")
                .unwrap()
                .params["fingerprint"],
            hashes["changed"]
        );
        assert_eq!(
            fs::read(&assets[0].file_path).unwrap(),
            fs::read(src).unwrap()
        );
        assert_eq!(db.snapshots(&new).unwrap().len(), 1);
        assert_eq!(
            serde_json::to_value(db.snapshots(&new).unwrap()).unwrap()[0]["missing"],
            serde_json::json!([])
        );
        let mut bytes = fs::read(&backup).unwrap();
        let end = bytes.len() - 33;
        bytes[end] ^= 1;
        fs::write(&backup, bytes).unwrap();
        assert!(unpack(&paths, &db, &backup).is_err());
        assert_eq!(db.list_projects().unwrap().len(), 2);
        assert_eq!(db.cards().unwrap().len(), 2);
        assert_eq!(paths.projects_dir.read_dir().unwrap().count(), 2);
        drop(db);
        fs::remove_dir_all(root).unwrap();
    }
}
