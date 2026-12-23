use super::library::with_media;
use crate::{
    config::{AppError, AppResult, DataPaths},
    db::{Database, CURRENT_SCHEMA_VERSION},
    media::{self, ImportedMedia},
    AppState,
};
use base64::prelude::*;
use regex::Regex;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    io::{Cursor, Read},
    path::{Path, PathBuf},
};
use tauri::State;
use uuid::Uuid;

const MAX_FILE: usize = 48 << 20;
const MAX_IMAGES: usize = 32 << 20;

// Edges and embedded media use document-local indices. Providers and cards
// carry only identifiers and per-node overrides, never the local configuration.
#[derive(Serialize, Deserialize)]
pub struct Workflow {
    schema_version: i32,
    name: String,
    description: String,
    recommended: String,
    nodes: Vec<PortableNode>,
    edges: Vec<Link>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    images: BTreeMap<usize, String>,
}

#[derive(Serialize, Deserialize)]
struct PortableNode {
    #[serde(rename = "type")]
    kind: String,
    x: f64,
    y: f64,
    width: Option<f64>,
    height: Option<f64>,
    data: PortableData,
}

#[derive(Serialize, Deserialize)]
struct PortableData {
    #[serde(
        rename = "promptBindings",
        default,
        skip_serializing_if = "BTreeMap::is_empty"
    )]
    prompt_bindings: BTreeMap<String, usize>,
    #[serde(
        rename = "cardUses",
        default,
        skip_serializing_if = "BTreeMap::is_empty"
    )]
    cards: BTreeMap<String, CardUse>,
    #[serde(flatten)]
    fields: BTreeMap<String, String>,
}

#[derive(Serialize, Deserialize)]
struct CardUse {
    #[serde(skip_serializing_if = "Option::is_none")]
    image: Option<i8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    outfit: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct Link {
    source: usize,
    target: usize,
    port: String,
}

#[derive(Serialize, Deserialize)]
pub struct Summary {
    id: String,
    name: String,
    description: String,
    recommended: String,
    count: usize,
    images: usize,
    missing: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    warning: Option<String>,
}

fn invalid(s: &str) -> AppError {
    AppError::InvalidConfig(s.into())
}

impl Workflow {
    fn sanitize(&mut self, db: &Database) -> AppResult<()> {
        if self.schema_version != CURRENT_SCHEMA_VERSION
            || self.nodes.is_empty()
            || self.nodes.len() > 1000
            || self.edges.len() > 4000
        {
            return Err(invalid("模板为空、过大或版本不受支持"));
        }
        if self.name.trim().is_empty()
            || self.name.chars().count() > 120
            || self.description.len() + self.recommended.len() > 16384
        {
            return Err(invalid("模板名称或说明无效"));
        }
        let mut secrets = Vec::new();
        for site in db.sites()? {
            secrets.extend(site.template_secrets()?);
        }
        let sensitive = Regex::new(concat!(
            r#"(?i)(?:sk-[\w.-]{5,}|\bbearer\s+\S+|"#,
            r#"(?:api[-_ ]?key|access[-_ ]?token|authorization|secret|password|token)["']?\s*[:=：]\s*["']?[^\r\n]+|"#,
            r#"(?:[a-z]:[\\/]|\\\\|file:/+|(?:^|\s)/[^/\s])[^"\r\n]*)"#
        )).unwrap();
        let clean = |s: &mut String| {
            for key in &secrets {
                *s = s.replace(key, "[已脱敏]");
            }
            *s = sensitive.replace_all(s, "[已脱敏]").into_owned();
        };
        clean(&mut self.name);
        clean(&mut self.description);
        clean(&mut self.recommended);
        let token = Regex::new(r"^(image|audio|video)[1-9][0-9]*$").unwrap();
        let size = self.nodes.len();
        for node in &mut self.nodes {
            if node.kind != "video" {
                node.data.prompt_bindings.clear();
            }
            if node
                .data
                .prompt_bindings
                .iter()
                .any(|(key, index)| !token.is_match(key) || *index >= size)
            {
                return Err(invalid("模板素材匹配无效"));
            }
            if node.x.abs() > 1e7
                || node.y.abs() > 1e7
                || [node.width, node.height]
                    .into_iter()
                    .flatten()
                    .any(|v| !(1.0..=100000.).contains(&v))
            {
                return Err(invalid("节点位置或尺寸无效"));
            }
            let allowed: &[&str] = match node.kind.as_str() {
                "text" | "note" => &["text"],
                "llm" | "video" => &[
                    "providerId",
                    "model",
                    "prompt",
                    "temperature",
                    "duration",
                    "size",
                ],
                "image" => &[
                    "providerId",
                    "model",
                    "prompt",
                    "temperature",
                    "duration",
                    "size",
                    "count",
                ],
                "frame" => &["mode", "seconds"],
                "group" => &["color"],
                "imageInput" | "videoInput" | "audioInput" => &[],
                _ => return Err(invalid("模板含未知节点")),
            };
            node.data
                .fields
                .retain(|k, _| k == "title" || allowed.contains(&k.as_str()));
            for s in node.data.fields.values_mut() {
                if s.len() > 1 << 20 {
                    return Err(invalid("单个节点文本超过 1 MB"));
                }
                clean(s);
            }
            if !allowed.contains(&"providerId") {
                node.data.cards.clear();
                continue;
            }
            if node
                .data
                .fields
                .get("providerId")
                .is_some_and(|id| id != "primary" && Uuid::parse_str(id).is_err())
            {
                return Err(invalid("模板服务商编号无效"));
            }
            for (id, options) in &mut node.data.cards {
                if Uuid::parse_str(id).is_err()
                    || secrets.iter().any(|key| id.contains(key))
                    || options.image.is_some_and(|i| !(-1..=2).contains(&i))
                {
                    return Err(invalid("模板设定卡编号或参考图无效"));
                }
                if let Some(outfit) = &mut options.outfit {
                    if outfit.len() > 16384 {
                        return Err(invalid("模板设定卡补充设定超过 16 KB"));
                    }
                    clean(outfit);
                }
            }
        }
        let mut incoming = vec![std::collections::HashSet::new(); self.nodes.len()];
        let mut outgoing = vec![Vec::new(); self.nodes.len()];
        for edge in &self.edges {
            if edge.source >= self.nodes.len()
                || edge.target >= self.nodes.len()
                || edge.source == edge.target
            {
                return Err(invalid("模板连线无效"));
            }
            let from = self.nodes[edge.source].kind.as_str();
            let to = self.nodes[edge.target].kind.as_str();
            let port = edge.port.as_str();
            let ports = &mut incoming[edge.target];
            let valid = match (to, port, from) {
                ("text" | "llm" | "image" | "video", "in", "text" | "llm") => true,
                ("frame", "in", "videoInput" | "video") => ports.is_empty(),
                ("llm" | "image", "reference", "imageInput" | "image" | "frame") => {
                    ports.iter().all(|&(_, p)| p != port)
                }
                ("video", "first" | "last", "imageInput" | "image" | "frame") => ports
                    .iter()
                    .all(|&(_, p)| p != port && matches!(p, "in" | "first" | "last")),
                ("video", _, _) if media::MediaKind::reference(port, from).is_some() => {
                    ports.iter().all(|&(_, p)| !matches!(p, "first" | "last"))
                }
                _ => false,
            };
            if !valid || !ports.insert((edge.source, port)) {
                return Err(invalid("模板端口类型不兼容或重复连线"));
            }
            outgoing[edge.source].push(edge.target);
        }
        let mut degrees: Vec<_> = incoming.iter().map(|p| p.len()).collect();
        let mut ready: Vec<_> = (0..degrees.len()).filter(|&i| degrees[i] == 0).collect();
        while let Some(i) = ready.pop() {
            for &j in &outgoing[i] {
                degrees[j] -= 1;
                if degrees[j] == 0 {
                    ready.push(j);
                }
            }
        }
        if degrees.iter().any(|&n| n > 0) {
            return Err(invalid("模板存在循环连线"));
        }
        if self
            .images
            .keys()
            .any(|&i| self.nodes.get(i).map(|n| n.kind.as_str()) != Some("imageInput"))
        {
            return Err(invalid("参考图索引无效"));
        }
        Ok(())
    }

    fn binding_warning(&self, db: &Database) -> AppResult<Option<String>> {
        let sites = db.models()?;
        let cards = db.cards()?;
        let mut missing = Vec::new();
        for (index, node) in self.nodes.iter().enumerate() {
            let mut fields = Vec::new();
            if node
                .data
                .fields
                .get("providerId")
                .is_some_and(|id| !sites.iter().any(|s| &s.id == id))
            {
                fields.push("服务商");
            }
            if node.data.cards.iter().any(|(id, options)| {
                !cards.iter().any(|card| {
                    &card.id == id
                        && options
                            .image
                            .is_none_or(|i| i == -1 || card.images[i as usize].is_some())
                })
            }) {
                fields.push("设定卡或参考图");
            }
            if !fields.is_empty() {
                let title = node
                    .data
                    .fields
                    .get("title")
                    .map_or(node.kind.as_str(), String::as_str);
                missing.push(format!(
                    "第 {} 个节点「{}」的{}",
                    index + 1,
                    title.chars().take(40).collect::<String>(),
                    fields.join("和")
                ));
            }
        }
        Ok((!missing.is_empty())
            .then(|| format!("本地无法匹配{}，请在运行前重新选择。", missing.join("、"))))
    }

    fn summary(&self, id: String) -> Summary {
        Summary {
            id,
            name: self.name.clone(),
            description: self.description.clone(),
            recommended: self.recommended.clone(),
            count: self.nodes.len(),
            images: self.images.len(),
            warning: None,
            missing: self
                .nodes
                .iter()
                .filter(|n| matches!(n.kind.as_str(), "imageInput" | "videoInput" | "audioInput"))
                .count()
                - self.images.len(),
        }
    }

    fn pack(
        &mut self,
        paths: &DataPaths,
        db: &Database,
        project: &str,
        refs: BTreeMap<usize, String>,
    ) -> AppResult<()> {
        self.images.clear();
        self.sanitize(db)?;
        let root = paths.project_root(project)?.canonicalize()?;
        let mut total = 0;
        for (index, id) in refs {
            if self.nodes.get(index).map(|n| n.kind.as_str()) != Some("imageInput") {
                return Err(invalid("只能打包图片输入"));
            }
            let path: String = db.conn.lock().unwrap().query_row(
                "SELECT file_path FROM assets WHERE project_id=?1 AND id=?2 AND type='image'",
                params![project, id],
                |r| r.get(0),
            )?;
            let file = PathBuf::from(path).canonicalize()?;
            if !file.starts_with(&root) {
                return Err(invalid("参考图不在项目中"));
            }
            let image = media::decode_oriented_image(&file).map_err(AppError::InvalidConfig)?;
            let mut bytes = Cursor::new(Vec::new());
            image
                .write_to(&mut bytes, image::ImageFormat::Png)
                .map_err(|e| invalid(&e.to_string()))?;
            total += bytes.get_ref().len();
            if total > MAX_IMAGES {
                return Err(invalid("参考图合计超过 32 MB，请减少选区或关闭图片打包"));
            }
            self.images
                .insert(index, BASE64_STANDARD.encode(bytes.into_inner()));
        }
        Ok(())
    }
}

fn local(paths: &DataPaths, id: &str) -> AppResult<PathBuf> {
    let id = Uuid::parse_str(id).map_err(|_| invalid("模板编号无效"))?;
    Ok(paths.templates_dir.join(format!("{id}.monacanvas.json")))
}

fn check_extension(path: &Path) -> AppResult<()> {
    if !path
        .to_string_lossy()
        .to_lowercase()
        .ends_with(".monacanvas.json")
    {
        return Err(invalid("请选择 .monacanvas.json 文件"));
    }
    Ok(())
}

fn read(path: &Path, db: &Database) -> AppResult<Workflow> {
    check_extension(path)?;
    let mut bytes = vec![];
    fs::File::open(path)?
        .take(MAX_FILE as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > MAX_FILE {
        return Err(invalid("模板超过 48 MB"));
    }
    let mut graph: Workflow = serde_json::from_slice(&bytes)?;
    graph.sanitize(db)?;
    Ok(graph)
}

fn write(path: &Path, bytes: &[u8]) -> AppResult<()> {
    check_extension(path)?;
    let temp = path.with_file_name(format!("{}.tmp", Uuid::new_v4()));
    if let Err(err) = fs::write(&temp, bytes).and_then(|_| fs::rename(&temp, path)) {
        let _ = fs::remove_file(temp);
        return Err(err.into());
    }
    Ok(())
}

fn archive(
    paths: &DataPaths,
    db: &Database,
    graph: &Workflow,
    dest: Option<&Path>,
) -> AppResult<Summary> {
    let bytes = serde_json::to_vec_pretty(graph)?;
    if bytes.len() > MAX_FILE {
        return Err(invalid("模板超过 48 MB"));
    }
    if let Some(path) = dest {
        write(path, &bytes)?;
    }
    let mut summary = graph.summary(Uuid::new_v4().to_string());
    summary.warning = graph.binding_warning(db)?;
    let file = local(paths, &summary.id)?;
    write(&file, &bytes)?;
    let now = chrono::Utc::now().to_rfc3339();
    db.conn
        .lock()
        .unwrap()
        .execute(
            "INSERT INTO templates(id,name,description,graph_json,created_at,updated_at)
        VALUES(?1,?2,?3,?4,?5,?5)",
            params![
                summary.id,
                summary.name,
                summary.description,
                serde_json::to_string(&summary)?,
                now
            ],
        )
        .inspect_err(|_| {
            let _ = fs::remove_file(file);
        })?;
    Ok(summary)
}

#[tauri::command]
pub async fn export_template(
    state: State<'_, AppState>,
    project_id: String,
    mut graph: Workflow,
    refs: BTreeMap<usize, String>,
    path: PathBuf,
) -> AppResult<Summary> {
    with_media(&state, move |paths, db| {
        graph.pack(paths, db, &project_id, refs)?;
        archive(paths, db, &graph, Some(&path))
    })
    .await
}

fn png(encoded: &str) -> AppResult<Vec<u8>> {
    let bytes = BASE64_STANDARD
        .decode(encoded)
        .map_err(|_| invalid("参考图编码错误"))?;
    let mut reader = image::ImageReader::with_format(Cursor::new(&bytes), image::ImageFormat::Png);
    let mut limits = image::Limits::default();
    limits.max_alloc = Some(128 << 20);
    limits.max_image_width = Some(16384);
    limits.max_image_height = Some(16384);
    reader.limits(limits);
    let image = reader
        .decode()
        .map_err(|_| invalid("参考图损坏或尺寸过大"))?;
    let mut output = Cursor::new(Vec::new());
    image
        .write_to(&mut output, image::ImageFormat::Png)
        .map_err(|_| invalid("无法转换参考图"))?;
    Ok(output.into_inner())
}

#[tauri::command]
pub async fn import_template(state: State<'_, AppState>, path: PathBuf) -> AppResult<Summary> {
    with_media(&state, move |paths, db| {
        let mut graph = read(&path, db)?;
        let mut total = 0;
        for encoded in graph.images.values_mut() {
            let bytes = png(encoded)?;
            total += bytes.len();
            if total > MAX_IMAGES {
                return Err(invalid("参考图合计超过 32 MB"));
            }
            *encoded = BASE64_STANDARD.encode(bytes);
        }
        archive(paths, db, &graph, None)
    })
    .await
}

#[tauri::command]
pub fn list_templates(state: State<'_, AppState>) -> AppResult<Vec<Summary>> {
    let conn = state.db.conn.lock().unwrap();
    let mut stmt = conn.prepare("SELECT graph_json FROM templates ORDER BY updated_at DESC")?;
    let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
    rows.map(|raw| Ok(serde_json::from_str(&raw?)?)).collect()
}

fn unpack(
    paths: &DataPaths,
    db: &Database,
    project: &str,
    graph: &mut Workflow,
) -> AppResult<BTreeMap<usize, ImportedMedia>> {
    db.get_project(project)?;
    let mut restored = BTreeMap::new();
    let result = (|| -> AppResult<()> {
        let mut total = 0;
        for (index, encoded) in std::mem::take(&mut graph.images) {
            let bytes = png(&encoded)?;
            total += bytes.len();
            if total > MAX_IMAGES {
                return Err(invalid("参考图合计超过 32 MB"));
            }
            let temp = paths.cache_dir.join(format!("{}.png", Uuid::new_v4()));
            let label = format!("{} · 参考图 {}.png", graph.name, index + 1);
            let result = fs::write(&temp, bytes)
                .map_err(AppError::from)
                .and_then(|()| {
                    media::import_media(
                        paths,
                        db,
                        Some(project),
                        &temp,
                        Some("image"),
                        Some(&label),
                    )
                });
            let _ = fs::remove_file(temp);
            restored.insert(index, result?);
        }
        Ok(())
    })();
    if let Err(err) = result {
        for media in restored.values() {
            db.conn.lock().unwrap().execute(
                "DELETE FROM assets WHERE project_id=?1 AND id=?2",
                params![project, media.asset_id],
            )?;
            let _ = fs::remove_file(&media.file_path);
            if let Some(path) = &media.thumb_path {
                let _ = fs::remove_file(path);
            }
        }
        return Err(err);
    }
    Ok(restored)
}

#[tauri::command]
pub async fn unpack_template(
    state: State<'_, AppState>,
    project_id: String,
    id: String,
) -> AppResult<(Workflow, BTreeMap<usize, ImportedMedia>, Option<String>)> {
    with_media(&state, move |paths, db| {
        let mut graph = read(&local(paths, &id)?, db)?;
        let warning = graph.binding_warning(db)?;
        let restored = unpack(paths, db, &project_id, &mut graph)?;
        Ok((graph, restored, warning))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn template_keeps_only_portable_card_options_and_reports_missing_bindings() {
        let db = Database::open(Path::new(":memory:")).unwrap();
        let site = Uuid::new_v4().to_string();
        let card = Uuid::new_v4().to_string();
        let mut graph: Workflow = serde_json::from_value(json!({
            "schema_version":1,"name":"测试","description":"","recommended":"","edges":[],
            "nodes":[{"type":"image","x":0,"y":0,"data":{
                "providerId":site, "model":"custom", "apiKey":"private",
                "cardUses":{(card.clone()):{"image":-1,"outfit":"雨衣\nAPI_KEY=private","token":"private"}}
            }}]
        })).unwrap();
        graph.sanitize(&db).unwrap();
        let raw = serde_json::to_string(&graph).unwrap();
        assert!(!raw.contains("private"));
        let mut restored: Workflow = serde_json::from_str(&raw).unwrap();
        let warning = restored.binding_warning(&db).unwrap().unwrap();
        assert!(warning.contains("服务商") && warning.contains("设定卡"));
        let data = &mut restored.nodes[0].data;
        assert_eq!(data.fields["providerId"], site);
        assert_eq!(data.cards[&card].image, Some(-1));
        assert!(data.cards[&card]
            .outfit
            .as_ref()
            .unwrap()
            .starts_with("雨衣"));
        data.cards.get_mut(&card).unwrap().image = Some(3);
        assert!(restored.sanitize(&db).is_err());
    }

    #[test]
    fn portable_template_cleans_credentials_and_restores_only_embedded_images() {
        let root = std::env::temp_dir().join(format!("mona-template-{}", Uuid::new_v4()));
        let paths = crate::config::initialize_data_paths(root.clone()).unwrap();
        let db = Database::open(&paths.db_path).unwrap();
        let a = db.create_project("源").unwrap().id;
        let b = db.create_project("目标").unwrap().id;
        let src = root.join("original.png");
        image::RgbImage::new(8, 4).save(&src).unwrap();
        let item = media::import_project_media(&paths, &db, &a, &src, None).unwrap();
        let mut graph:Workflow=serde_json::from_value(json!({
            "schema_version":1,"name":"测试","description":"密钥 sk-dummydummy","recommended":"16:9",
            "nodes":[
                {"type":"imageInput","x":0,"y":0,"data":{"title":"图","filePath":item.file_path,"assetId":item.asset_id}},
                {"type":"video","x":300,"y":0,"data":{"apiKey":"hidden","prompt":"[image1] 向前\nAPI_KEY=forbidden\nD:\\private\\a.jpg","promptBindings":{"image1":2}}},
                {"type":"imageInput","x":0,"y":500,"data":{"title":"图二"}},
                {"type":"audioInput","x":0,"y":700,"data":{"title":"节奏","assetId":"private"}},
                {"type":"videoInput","x":0,"y":900,"data":{"title":"动作","filePath":"private"}}
            ],"edges":[{"source":0,"target":1,"port":"reference"},
                {"source":2,"target":1,"port":"reference"},
                {"source":3,"target":1,"port":"referenceAudio"},
                {"source":4,"target":1,"port":"referenceVideo"}]
        })).unwrap();
        graph
            .pack(
                &paths,
                &db,
                &a,
                BTreeMap::from([(0, item.asset_id.clone())]),
            )
            .unwrap();
        let dest = root.join("scene.monacanvas.json");
        let summary = archive(&paths, &db, &graph, Some(&dest)).unwrap();
        assert_eq!((summary.images, summary.missing), (1, 3));
        let raw = fs::read_to_string(&dest).unwrap();
        for forbidden in [
            "dummy",
            "private",
            "hidden",
            "forbidden",
            "filePath",
            &item.asset_id,
        ] {
            assert!(!raw.contains(forbidden));
        }
        let mut restored = read(&dest, &db).unwrap();
        assert_eq!(restored.nodes[1].data.prompt_bindings["image1"], 2);
        restored.images.insert(2, "broken".into());
        assert!(unpack(&paths, &db, &b, &mut restored).is_err());
        assert!(db.list_project_assets(&b).unwrap().is_empty());
        let mut restored = read(&local(&paths, &summary.id).unwrap(), &db).unwrap();
        let files = unpack(&paths, &db, &b, &mut restored).unwrap();
        assert_eq!(files[&0].width, Some(8));
        assert_ne!(files[&0].asset_id, item.asset_id);
        restored.edges[0].port = "first".into();
        assert!(restored.sanitize(&db).is_err());
        restored.edges[0].port = "in".into();
        assert!(restored.sanitize(&db).is_err());
        drop(db);
        fs::remove_dir_all(root).unwrap();
    }
}
