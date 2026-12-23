use super::store::Output;
use crate::{
    config::{AppError, AppResult},
    db::cards::Card,
    media::{ffmpeg::Frame, MediaKind},
    providers::{settings::Settings, Kind},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

#[derive(Deserialize)]
struct Graph {
    nodes: Vec<Node>,
    edges: Vec<Edge>,
}
#[derive(Deserialize)]
struct Node {
    id: String,
    #[serde(rename = "type")]
    ty: String,
    data: Value,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Edge {
    source: String,
    target: String,
    target_handle: Option<String>,
    source_handle: Option<String>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct BoundPrompt {
    pub template: String,
    pub bindings: HashMap<String, String>,
}

impl Node {
    // Resolve only this node's own template. Upstream text and card descriptions
    // must not inherit the video's local placeholder bindings.
    fn bind_media(
        &self,
        prompt: &mut Text,
        labels: &HashMap<&str, (MediaKind, String)>,
    ) -> AppResult<Option<BoundPrompt>> {
        let Some(bindings) = self.data["promptBindings"].as_object() else {
            return Ok(None);
        };
        let Text::Template(template, _) = prompt else {
            return Ok(None);
        };
        static TOKEN: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
            regex::Regex::new(r"(?i-u)\[(image|audio|video)([1-9][0-9]*)\]").unwrap()
        });
        let mut result = String::new();
        let mut used = HashMap::new();
        let mut start = 0;
        for token in TOKEN.captures_iter(template) {
            let kind = token[1].to_ascii_lowercase();
            let key = format!("{}{}", kind, &token[2]);
            let Some(source) = bindings.get(&key) else {
                continue;
            };
            let (id, (_, label)) = source
                .as_str()
                .and_then(|id| labels.get_key_value(id))
                .filter(|(_, (media, _))| media.name() == kind)
                .ok_or_else(|| {
                    AppError::Ai(format!(
                        "「{}」的 [{key}] 连线已失效，请重新匹配素材",
                        self.string("title")
                    ))
                })?;
            used.insert(key, (*id).to_owned());
            let span = token.get(0).unwrap();
            result.push_str(&template[start..span.start()]);
            result.push_str(label);
            start = span.end();
        }
        if used.is_empty() {
            return Ok(None);
        }
        result.push_str(&template[start..]);
        Ok(Some(BoundPrompt {
            template: std::mem::replace(template, result),
            bindings: used,
        }))
    }

    fn kind(&self) -> Option<Kind> {
        match self.ty.as_str() {
            "llm" => Some(Kind::Llm),
            "image" | "frame" => Some(Kind::Image),
            "video" => Some(Kind::Video),
            "audio" => Some(Kind::Audio),
            _ => None,
        }
    }
    fn string(&self, k: &str) -> &str {
        self.data[k].as_str().unwrap_or("").trim()
    }
}

// Use immutable output IDs (the producing task's ID), never "latest" at dispatch.
#[derive(Serialize, Deserialize, Clone)]
pub enum MediaSource {
    Asset(String),
    Output(String),
    Global(String),
}
#[derive(Serialize, Deserialize, Clone)]
pub enum Text {
    Result(String),
    Template(String, Vec<Text>),
}

impl Text {
    pub fn render(&self, read: &impl Fn(&str) -> AppResult<String>) -> AppResult<String> {
        match self {
            Self::Result(id) => read(id),
            Self::Template(template, inputs) => {
                let mut lines = Vec::new();
                for item in inputs {
                    lines.push(item.render(read)?);
                }
                let input = lines.join("\n");
                let count = template.matches("{{input}}").count();
                if template.len() + input.len().saturating_mul(count.max(1)) > 1024 * 1024 {
                    return Err(AppError::Ai("拼接后的提示词超过 1 MB".into()));
                }
                Ok(if count > 0 {
                    template.replace("{{input}}", &input)
                } else {
                    format!("{input}\n{template}").trim().to_owned()
                })
            }
        }
    }
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Batch {
    #[serde(default)]
    pub comparison: bool,
    pub id: String,
    pub slot: u8,
    pub count: u8,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Job {
    #[serde(default)]
    pub usage_id: Option<String>,
    #[serde(default)]
    pub submitted_charge: Option<(f64, String)>,
    #[serde(default)]
    pub retry_of: Option<String>,
    #[serde(default)]
    pub batch: Option<Batch>,
    #[serde(default)]
    pub frame: Option<(MediaSource, Frame)>,
    pub settings: Settings,
    pub kind: Kind,
    pub model: String,
    pub title: String,
    pub prompt: Text,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bound_prompt: Option<BoundPrompt>,
    #[serde(default)]
    pub card_context: String,
    pub temperature: f64,
    pub size: String,
    pub duration: u32,
    // Retain the single-image field for chat, images and previously queued videos.
    pub reference: Option<MediaSource>,
    #[serde(default)]
    pub references: Vec<(MediaKind, MediaSource)>,
    pub first: Option<MediaSource>,
    pub last: Option<MediaSource>,
    pub dependencies: Vec<String>,
}

impl Job {
    // Compare the frozen request, including immutable input versions. Layout,
    // queue parameters, pricing and display names do not affect generation.
    pub fn fingerprint(&self, count: u8) -> String {
        digest(
            &serde_json::json!([
                self.settings.id,
                self.url(),
                self.settings.jik,
                self.kind,
                self.model,
                (self.kind == Kind::Video).then_some(&self.settings.video_path),
                self.prompt,
                self.card_context,
                self.temperature,
                self.size,
                self.duration,
                self.frame,
                self.reference,
                self.references,
                self.first,
                self.last,
                count
            ])
            .to_string(),
        )
    }

    pub fn remap_dependencies(&mut self, ids: &HashMap<String, String>) {
        fn update(id: &mut String, ids: &HashMap<String, String>) {
            if let Some(new) = ids.get(id) {
                *id = new.clone();
            }
        }
        fn text(t: &mut Text, ids: &HashMap<String, String>) {
            match t {
                Text::Result(id) => update(id, ids),
                Text::Template(_, inputs) => inputs.iter_mut().for_each(|input| text(input, ids)),
            }
        }
        text(&mut self.prompt, ids);
        for dep in &mut self.dependencies {
            update(dep, ids);
        }
        for src in self
            .first
            .iter_mut()
            .chain(&mut self.last)
            .chain(&mut self.reference)
            .chain(self.references.iter_mut().map(|(_, s)| s))
            .chain(self.frame.iter_mut().map(|(s, _)| s))
        {
            if let MediaSource::Output(id) = src {
                update(id, ids);
            }
        }
    }
    // Resolve only mentions written on the canvas, never text returned by a model.
    // Freeze the chosen media IDs and descriptions before the job enters the queue.
    fn bind_cards(&mut self, node: &Node, cards: &[Card]) -> AppResult<()> {
        if self.frame.is_some() {
            return Ok(());
        }
        let raw = self.prompt.render(&|_| Ok(String::new()))?;
        let mut used = HashSet::new();
        let mut pictures = vec![];
        for part in raw.split('@').skip(1) {
            let name = part
                .split(|c: char| !(c.is_alphanumeric() || c == '_' || c == '-'))
                .next()
                .unwrap_or_default();
            let Some(card) = cards.iter().find(|c| c.name == name) else {
                continue;
            };
            if !used.insert(&card.id) {
                continue;
            }
            let options = &node.data["cardUses"][&card.id];
            let outfit = options["outfit"].as_str().unwrap_or(&card.outfit);
            self.card_context
                .push_str(&format!("\n{} @{}：{}", card.kind, name, card.description));
            if !outfit.trim().is_empty() {
                self.card_context.push_str(&format!("；补充设定：{outfit}"));
            }
            if self.card_context.len() > 131072 {
                return Err(AppError::Ai("卡片设定过长，请减少引用".into()));
            }
            let index = options["image"].as_i64().unwrap_or_else(|| {
                if self.first.is_some() {
                    -1
                } else {
                    card.images
                        .iter()
                        .position(Option::is_some)
                        .map_or(-1, |i| i as i64)
                }
            });
            if index == -1 {
                continue;
            }
            let id = card
                .images
                .get(index as usize)
                .and_then(Option::as_ref)
                .ok_or_else(|| AppError::Ai(format!("请重新选择 @{name} 的参考图")))?;
            if !pictures.contains(&id) {
                pictures.push(id);
            }
        }
        let count = pictures.len()
            + self
                .references
                .iter()
                .filter(|(k, _)| *k == MediaKind::Image)
                .count()
            + usize::from(self.reference.is_some())
            + usize::from(self.first.is_some())
            + usize::from(self.last.is_some());
        let info = self.settings.model_info(self.kind, &self.model);
        let max = if self.kind == Kind::Video {
            info.and_then(|m| m.images).unwrap_or(32).min(50)
        } else {
            info.and_then(|m| m.images).unwrap_or(1).min(1)
        };
        let limit = self
            .settings
            .reference_limits
            .get(&self.model)
            .copied()
            .unwrap_or(max)
            .min(max);
        if count > usize::from(limit) {
            let reason = if limit == 0 {
                "不支持参考图".into()
            } else {
                format!("最多支持 {limit} 张参考图")
            };
            return Err(AppError::Ai(format!(
                "「{}」模型 {} {reason}，当前 {count} 张，请减少连线或将卡片设为仅文字",
                self.title, self.model
            )));
        }
        if self.first.is_some() && !pictures.is_empty() {
            return Err(AppError::Ai(format!(
                "「{}」已使用首尾帧，请将卡片设为仅文字",
                self.title
            )));
        }
        for id in pictures {
            let pic = MediaSource::Global(id.clone());
            if self.kind == Kind::Video {
                self.references.push((MediaKind::Image, pic));
            } else {
                self.reference = Some(pic);
            }
        }
        if let Some(info) = info.filter(|_| self.kind == Kind::Video) {
            let invalid = |reason: &str| {
                AppError::Ai(format!("「{}」模型 {} {}", self.title, self.model, reason))
            };
            if info.frames_only && !self.references.is_empty() {
                return Err(invalid("仅支持文生视频和首尾帧，请改用首帧端口或切换模型"));
            }
            if info.multi_only && self.first.is_some() {
                return Err(invalid("不支持首尾帧，请改用多参考"));
            }
            let count = |kind| self.references.iter().filter(|(k, _)| *k == kind).count();
            for (limit, used, label) in [
                (info.videos, count(MediaKind::Video), "个参考视频"),
                (info.audios, count(MediaKind::Audio), "个参考音频"),
                (info.total, self.references.len(), "个参考素材"),
            ] {
                if let Some(n) = limit.filter(|n| used > usize::from(*n)) {
                    return Err(invalid(&format!("最多支持 {n} {label}，当前 {used} 个")));
                }
            }
        }
        Ok(())
    }
    pub fn url(&self) -> &str {
        if self.frame.is_some() {
            return "local:ffmpeg";
        }
        self.settings.url(self.kind == Kind::Llm)
    }
}

pub struct Plan {
    pub id: String,
    pub node: String,
    pub job: Job,
}

pub fn digest(raw: &str) -> String {
    let bytes = Sha256::digest(raw.as_bytes());
    bytes.iter().map(|v| format!("{v:02x}")).collect()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Review {
    pub revision: String,
    pub states: std::collections::BTreeMap<String, &'static str>,
    quotes: HashMap<String, Quote>,
}

#[derive(Serialize)]
struct Quote {
    provider: String,
    model: String,
    currency: String,
    price: Option<f64>,
}

pub(crate) fn restored_fingerprints(
    raw: &str,
    sites: &[Settings],
    outputs: HashMap<&str, &str>,
    cards: &[Card],
) -> AppResult<HashMap<String, String>> {
    let graph: Graph = serde_json::from_str(raw)?;
    fingerprints(&graph, sites, outputs, cards)
}

fn fingerprints(
    graph: &Graph,
    sites: &[Settings],
    outputs: HashMap<&str, &str>,
    cards: &[Card],
) -> AppResult<HashMap<String, String>> {
    let mut planner = Planner {
        nodes: graph.nodes.iter().map(|n| (n.id.as_str(), n)).collect(),
        incoming: HashMap::new(),
        scheduled: HashMap::new(),
        outputs,
        dependencies: vec![],
        remaining: 4096,
    };
    for edge in &graph.edges {
        if !planner.nodes.contains_key(edge.source.as_str())
            || !planner.nodes.contains_key(edge.target.as_str())
        {
            return Err(AppError::Ai("画布连线无效".into()));
        }
        planner.incoming.entry(&edge.target).or_default().push(edge);
    }
    let mut fingerprints = HashMap::new();
    for node in &graph.nodes {
        if !planner.outputs.contains_key(node.id.as_str()) {
            continue;
        }
        let Some(kind) = node.kind() else { continue };
        let site = match node.string("providerId") {
            "" => "primary",
            id => id,
        };
        let Some(settings) = sites.iter().find(|s| s.id == site) else {
            continue;
        };
        planner.remaining = 4096;
        let Ok(job) = planner.job(node, kind, settings, cards) else {
            continue;
        };
        let count = if node.ty == "image" {
            node.data["count"].as_u64().unwrap_or(1) as u8
        } else {
            1
        };
        fingerprints.insert(node.id.clone(), job.fingerprint(count));
    }
    Ok(fingerprints)
}

pub fn review(
    raw: &str,
    sites: &[Settings],
    outputs: &[Output],
    cards: &[Card],
) -> AppResult<Review> {
    let graph: Graph = serde_json::from_str(raw)?;
    let active: HashMap<_, _> = outputs
        .iter()
        .filter(|o| o.active)
        .map(|o| (o.node_id.as_str(), o))
        .collect();
    let hashes = fingerprints(
        &graph,
        sites,
        active.iter().map(|(&id, o)| (id, o.id.as_str())).collect(),
        cards,
    )?;
    let mut children = HashMap::<_, Vec<_>>::new();
    let mut video_targets = HashSet::new();
    for edge in &graph.edges {
        if edge.target_handle.as_deref() == Some("referenceVideo") {
            video_targets.insert(edge.target.as_str());
        }
        children
            .entry(edge.source.as_str())
            .or_default()
            .push(edge.target.as_str());
    }
    let mut states = std::collections::BTreeMap::new();
    let mut quotes = HashMap::new();
    let mut changed = vec![];
    for node in &graph.nodes {
        let Some(kind) = node.kind() else { continue };
        let site = match node.string("providerId") {
            "" => "primary",
            id => id,
        };
        let settings = sites.iter().find(|s| s.id == site);
        if let Some(s) = settings.filter(|_| node.ty != "frame") {
            let model = match node.string("model") {
                "" => match kind {
                    Kind::Llm => &s.llm,
                    Kind::Image => &s.image,
                    Kind::Video => &s.video,
                    Kind::Audio => &s.audio,
                }
                .trim(),
                name => name,
            };
            quotes.insert(
                node.id.clone(),
                Quote {
                    provider: s.name.clone(),
                    model: model.into(),
                    currency: s.currency.clone(),
                    price: s.estimate(
                        kind,
                        model,
                        node.string("duration").parse().unwrap_or_default(),
                        video_targets.contains(node.id.as_str()),
                    ),
                },
            );
        }
        let state = match active.get(node.id.as_str()) {
            None => "empty",
            Some(o) if o.params["locked"] == true => "locked",
            Some(o) => {
                let current = hashes.get(&node.id).map(String::as_str);
                if o.text.is_none() && !std::path::Path::new(&o.file_path).is_file() {
                    "missing"
                } else if o.params["fingerprint"].is_null() {
                    "legacy"
                } else if current.is_some() && current == o.params["fingerprint"].as_str() {
                    "fresh"
                } else {
                    "changed"
                }
            }
        };
        if !matches!(state, "fresh" | "locked") {
            changed.push(node.id.as_str());
        }
        states.insert(node.id.clone(), state);
    }
    // Text pass-through nodes also carry invalidation. Locks stop it.
    let mut visited = HashSet::new();
    while let Some(id) = changed.pop() {
        if !visited.insert(id) {
            continue;
        }
        for &child in children.get(id).into_iter().flatten() {
            if let Some(state) = states.get_mut(child) {
                if *state == "locked" {
                    continue;
                }
                if *state == "fresh" {
                    *state = "waiting";
                }
            }
            changed.push(child);
        }
    }
    let versions: std::collections::BTreeMap<_, _> =
        active.iter().map(|(id, o)| (id, &o.id)).collect();
    let revision = digest(&serde_json::to_string(&(
        raw, versions, &states, sites, cards,
    ))?);
    Ok(Review {
        revision,
        states,
        quotes,
    })
}

struct Planner<'a> {
    nodes: HashMap<&'a str, &'a Node>,
    incoming: HashMap<&'a str, Vec<&'a Edge>>,
    outputs: HashMap<&'a str, &'a str>,
    scheduled: HashMap<&'a str, String>,
    dependencies: Vec<String>,
    remaining: usize,
}

impl<'a> Planner<'a> {
    fn result(&mut self, node: &Node) -> AppResult<String> {
        if let Some(id) = self.scheduled.get(node.id.as_str()) {
            if !self.dependencies.contains(id) {
                self.dependencies.push(id.clone());
            }
            return Ok(id.clone());
        }
        self.outputs
            .get(node.id.as_str())
            .map(|s| s.to_string())
            .ok_or_else(|| AppError::Ai(format!("请先运行上游节点「{}」", node.string("title"))))
    }
    fn text(&mut self, node: &Node, depth: usize) -> AppResult<Text> {
        if depth > 40 || self.remaining == 0 {
            return Err(AppError::Ai("文本连线过深或存在循环".into()));
        }
        self.remaining -= 1;
        if depth > 0 && node.ty == "llm" {
            return Ok(Text::Result(self.result(node)?));
        }
        if depth > 0 && node.ty != "text" {
            return Err(AppError::Ai("提示词输入必须是文本".into()));
        }
        let mut inputs = Vec::new();
        for edge in self
            .incoming
            .get(node.id.as_str())
            .cloned()
            .unwrap_or_default()
        {
            if edge.target_handle.as_deref().unwrap_or("in") == "in" {
                let src = self.nodes[edge.source.as_str()];
                inputs.push(self.text(src, depth + 1)?);
            }
        }
        let template = node
            .string(if node.ty == "text" { "text" } else { "prompt" })
            .replace("{{ input }}", "{{input}}");
        Ok(Text::Template(template, inputs))
    }

    fn media(&mut self, src: &Node) -> AppResult<MediaSource> {
        if src.kind().is_some() {
            return Ok(MediaSource::Output(self.result(src)?));
        }
        let asset = src.string("assetId");
        if asset.is_empty() {
            return Err(AppError::Ai(format!(
                "请为「{}」添加本地素材",
                src.string("title")
            )));
        }
        Ok(MediaSource::Asset(asset.into()))
    }

    fn job(&mut self, node: &Node, kind: Kind, s: &Settings, cards: &[Card]) -> AppResult<Job> {
        let invalid = |msg: &str| AppError::Ai(format!("「{}」{msg}", node.string("title")));
        if node.ty == "frame" {
            let edges = self
                .incoming
                .get(node.id.as_str())
                .map(Vec::as_slice)
                .unwrap_or_default();
            let [edge] = edges else {
                return Err(invalid("请连接一个视频"));
            };
            if edge.target_handle.as_deref().unwrap_or("in") != "in" {
                return Err(invalid("视频端口无效"));
            }
            let src = self.nodes[edge.source.as_str()];
            if !matches!(src.ty.as_str(), "videoInput" | "video") {
                return Err(invalid("请连接有效视频"));
            }
            let video = self.media(src)?;
            let frame = match node.string("mode") {
                "first" => Frame::First,
                "last" => Frame::Last,
                "at" => Frame::At(
                    node.string("seconds")
                        .parse::<f64>()
                        .ok()
                        .filter(|v| v.is_finite() && *v >= 0.)
                        .ok_or_else(|| invalid("秒数必须为非负数"))?,
                ),
                _ => return Err(invalid("抽帧模式无效")),
            };
            return Ok(Job {
                usage_id: None,
                submitted_charge: None,
                retry_of: None,
                batch: None,
                frame: Some((video, frame)),
                kind,
                settings: Settings::default(),
                model: "FFmpeg".into(),
                title: node.string("title").into(),
                prompt: Text::Template(String::new(), vec![]),
                bound_prompt: None,
                card_context: String::new(),
                temperature: 0.,
                size: String::new(),
                duration: 0,
                reference: None,
                references: vec![],
                first: None,
                last: None,
                dependencies: std::mem::take(&mut self.dependencies),
            });
        }
        let mut model = node.string("model");
        if model.is_empty() {
            model = match kind {
                Kind::Llm => &s.llm,
                Kind::Image => &s.image,
                Kind::Video => &s.video,
                Kind::Audio => &s.audio,
            }
            .trim();
        }
        if model.is_empty() {
            return Err(invalid("请填写模型名或设置默认模型"));
        }
        let info = s.model_info(kind, model);
        if info.is_some_and(|m| !m.kind.accepts(kind)) {
            return Err(invalid("模型类型与节点不匹配，请重新选择模型"));
        }
        let prompt = self.text(node, 0)?;
        if prompt.render(&|_| Ok("上游文本".into()))?.trim().is_empty() {
            return Err(invalid("请填写提示词或连接文本"));
        }
        let mut reference = None;
        let mut references = Vec::new();
        let mut labels = HashMap::new();
        let mut counts = HashMap::new();
        let mut seen = HashSet::new();
        let mut first = None;
        let mut last = None;
        for edge in self
            .incoming
            .get(node.id.as_str())
            .cloned()
            .unwrap_or_default()
        {
            let port = edge.target_handle.as_deref().unwrap_or("in");
            let src = self.nodes[edge.source.as_str()];
            if kind == Kind::Video {
                if let Some(media) = MediaKind::reference(port, &src.ty) {
                    if !seen.insert(&src.id) {
                        return Err(invalid("参考素材重复连线"));
                    }
                    references.push((media, self.media(src)?));
                    let name = match media {
                        MediaKind::Image => "Image",
                        MediaKind::Audio => "Audio",
                        MediaKind::Video => "Video",
                    };
                    let index = counts.entry(name).or_insert(0);
                    *index += 1;
                    labels.insert(src.id.as_str(), (media, format!("@{name}{index}")));
                    continue;
                }
            }
            let slot = match port {
                "in" => continue,
                "reference" if kind != Kind::Video => &mut reference,
                "first" if kind == Kind::Video => &mut first,
                "last" if kind == Kind::Video => &mut last,
                _ => return Err(invalid("输入端口无效")),
            };
            if slot.is_some() {
                return Err(invalid("每个图片端口只能连接一张图片"));
            }
            if !matches!(src.ty.as_str(), "image" | "frame" | "imageInput") {
                return Err(invalid("请连接有效图片"));
            }
            *slot = Some(self.media(src)?);
        }
        if last.is_some() && first.is_none() {
            return Err(invalid("尾帧需要配合首帧使用"));
        }
        if first.is_some() && !references.is_empty() {
            return Err(invalid("多参考与首尾帧不能同时使用"));
        }
        let rule = s.rules.get(model);
        let durations = rule.and_then(|r| r.durations.as_ref());
        let ratios = rule.and_then(|r| r.ratios.as_ref());
        let mut duration = node.string("duration").parse().unwrap_or(0);
        let mut temperature = node.string("temperature").parse().unwrap_or(-1.);
        let mut size = node.string("size");
        if kind == Kind::Video {
            if let Some(allowed) = durations {
                if allowed.is_empty() {
                    duration = 0;
                } else if !allowed.contains(&duration) {
                    return Err(invalid("当前模型不支持所选时长，请调整视频参数"));
                }
            } else if let Some((min, max)) = info.and_then(|m| m.seconds) {
                if !(min..=max).contains(&duration) {
                    return Err(invalid(&format!("当前模型支持 {min}–{max} 秒，请调整时长")));
                }
            }
        }
        if kind != Kind::Llm && first.is_none() {
            if let Some(allowed) = ratios {
                if allowed.is_empty() {
                    size = "";
                } else if !allowed.iter().any(|s| s == size) {
                    return Err(invalid("当前模型不支持所选画幅，请调整比例"));
                }
            } else if !size.is_empty()
                && (kind == Kind::Video || size.contains(':'))
                && info.is_some_and(|m| !m.ratios.is_empty() && !m.ratios.iter().any(|r| r == size))
            {
                return Err(invalid("当前模型不支持所选画幅，请调整比例"));
            }
        }
        if rule.is_some_and(|r| r.no_temperature) {
            temperature = 0.;
        }
        if kind == Kind::Video
            && !durations.is_some_and(Vec::is_empty)
            && !(1..=60).contains(&duration)
        {
            return Err(invalid("时长应为 1–60 秒的整数"));
        }
        if kind == Kind::Llm && !(0.0..=2.0).contains(&temperature) {
            return Err(invalid("温度范围为 0–2"));
        }
        let mut job = Job {
            usage_id: None,
            submitted_charge: None,
            retry_of: None,
            batch: None,
            frame: None,
            settings: s.clone(),
            kind,
            model: model.into(),
            title: node.string("title").into(),
            prompt,
            bound_prompt: None,
            card_context: String::new(),
            temperature,
            size: size.into(),
            duration,
            reference,
            references,
            first,
            last,
            dependencies: std::mem::take(&mut self.dependencies),
        };
        job.bind_cards(node, cards)?;
        if kind == Kind::Video {
            job.bound_prompt = node.bind_media(&mut job.prompt, &labels)?;
        }
        Ok(job)
    }
}

#[cfg(test)]
pub fn plan(
    raw: &str,
    start: &str,
    downstream: bool,
    settings: &Settings,
    outputs: &[Output],
) -> AppResult<Vec<Plan>> {
    plan_scope(raw, &[start.to_owned()], downstream, settings, outputs, &[])
}

#[cfg(test)]
pub fn plan_scope(
    raw: &str,
    starts: &[String],
    downstream: bool,
    settings: &Settings,
    outputs: &[Output],
    cards: &[Card],
) -> AppResult<Vec<Plan>> {
    plan_sites(
        raw,
        starts,
        downstream,
        std::slice::from_ref(settings),
        outputs,
        cards,
    )
}

pub fn plan_sites(
    raw: &str,
    starts: &[String],
    downstream: bool,
    sites: &[Settings],
    outputs: &[Output],
    cards: &[Card],
) -> AppResult<Vec<Plan>> {
    let graph: Graph = serde_json::from_str(raw)?;
    let nodes: HashMap<_, _> = graph.nodes.iter().map(|n| (n.id.as_str(), n)).collect();
    if nodes.len() != graph.nodes.len() || starts.iter().any(|id| !nodes.contains_key(id.as_str()))
    {
        return Err(AppError::Ai("节点不存在或编号重复".into()));
    }
    let mut incoming = HashMap::<_, Vec<_>>::new();
    let mut outgoing = HashMap::<_, Vec<_>>::new();
    for e in &graph.edges {
        if !nodes.contains_key(e.source.as_str())
            || !nodes.contains_key(e.target.as_str())
            || e.source_handle.as_deref().unwrap_or("out") != "out"
        {
            return Err(AppError::Ai("画布连线无效".into()));
        }
        incoming.entry(e.target.as_str()).or_default().push(e);
        outgoing
            .entry(e.source.as_str())
            .or_default()
            .push(e.target.as_str());
    }
    let mut scope = HashSet::new();
    let mut stack: Vec<_> = starts.iter().map(String::as_str).collect();
    while let Some(id) = stack.pop() {
        if scope.insert(id) && downstream {
            stack.extend(outgoing.get(id).into_iter().flatten().copied());
        }
    }
    let scheduled = graph
        .nodes
        .iter()
        .filter(|n| scope.contains(n.id.as_str()) && n.kind().is_some())
        .map(|n| (n.id.as_str(), Uuid::new_v4().to_string()))
        .collect();
    let mut planner = Planner {
        nodes,
        incoming,
        scheduled,
        outputs: outputs
            .iter()
            .filter(|o| o.active)
            .map(|o| (o.node_id.as_str(), o.id.as_str()))
            .collect(),
        dependencies: vec![],
        remaining: 4096,
    };
    let mut plans = Vec::new();
    for node in &graph.nodes {
        if let Some(id) = planner.scheduled.get(node.id.as_str()).cloned() {
            let site = match node.string("providerId") {
                "" => "primary",
                id => id,
            };
            let settings = sites
                .iter()
                .find(|s| s.id == site)
                .ok_or_else(|| AppError::Ai("服务商不存在，请重新选择".into()))?;
            let mut job = planner.job(node, node.kind().unwrap(), settings, cards)?;
            job.settings.models.clear();
            job.settings.chat_models.clear();
            job.settings.catalog.retain(|id, _| id == &job.model);
            job.settings.chat_catalog.retain(|id, _| id == &job.model);
            job.settings.favorites.clear();
            job.settings.rules.retain(|id, _| id == &job.model);
            let count = if node.ty == "image" && !node.data["count"].is_null() {
                node.data["count"].as_u64().unwrap_or(0)
            } else {
                1
            };
            if !matches!(count, 1 | 2 | 4 | 8) {
                return Err(AppError::Ai("生成数量仅支持 1、2、4 或 8 张".into()));
            }
            if count > u64::from(*settings.image_limits.get(&job.model).unwrap_or(&8)) {
                return Err(AppError::Ai("超出该模型的每批图片上限，请减少张数".into()));
            }
            if count > 1 && downstream {
                return Err(AppError::Ai(format!(
                    "请单独运行「{}」并挑选图片后再运行下游，或将数量设为 1 张",
                    job.title
                )));
            }
            // Both current adapters generate one image per request. Each slot
            // has its own durable remote ID, cancellation and retry lifecycle.
            if count > 1 {
                for slot in 0..count as u8 {
                    job.batch = Some(Batch {
                        comparison: false,
                        id: id.clone(),
                        slot,
                        count: count as u8,
                    });
                    plans.push(Plan {
                        id: Uuid::new_v4().to_string(),
                        node: node.id.clone(),
                        job: job.clone(),
                    });
                }
            } else {
                plans.push(Plan {
                    id,
                    node: node.id.clone(),
                    job,
                });
            }
        }
    }
    if plans.is_empty() {
        return Err(AppError::Ai("没有可运行的生成节点".into()));
    }
    let batches: HashSet<_> = plans
        .iter()
        .filter_map(|p| p.job.batch.as_ref().map(|b| &b.id))
        .collect();
    if plans
        .iter()
        .flat_map(|p| &p.job.dependencies)
        .any(|id| batches.contains(id))
    {
        return Err(AppError::Ai(
            "组内多图节点有下游任务，请先单独生成并选图，或将数量改为 1 张".into(),
        ));
    }
    dependency_order(plans, HashSet::new())
}

pub(super) fn dependency_order(
    mut plans: Vec<Plan>,
    mut ready: HashSet<String>,
) -> AppResult<Vec<Plan>> {
    let mut ordered = Vec::new();
    while !plans.is_empty() {
        let i = plans
            .iter()
            .position(|p| p.job.dependencies.iter().all(|id| ready.contains(id)))
            .ok_or_else(|| AppError::Ai("不能运行循环连线".into()))?;
        let p = plans.remove(i);
        ready.insert(p.id.clone());
        ordered.push(p);
    }
    Ok(ordered)
}
