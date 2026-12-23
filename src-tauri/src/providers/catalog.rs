//! Whitelist model metadata. Never persist the full probe response (account, links, etc.).
use super::{settings::Settings, Kind};
use crate::config::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

pub type Catalog = BTreeMap<String, Model>;

#[derive(Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ModelKind {
    Llm,
    Image,
    Video,
    Audio,
    Other,
    #[default]
    Unknown,
}

impl ModelKind {
    pub fn accepts(self, kind: Kind) -> bool {
        matches!(
            (self, kind),
            (Self::Unknown, _)
                | (Self::Llm, Kind::Llm)
                | (Self::Image, Kind::Image)
                | (Self::Video, Kind::Video)
                | (Self::Audio, Kind::Audio)
        )
    }
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Model {
    pub kind: ModelKind,
    pub name: String,
    pub ratios: Vec<String>,
    pub seconds: Option<(u32, u32)>,
    pub images: Option<u8>,
    pub videos: Option<u8>,
    pub audios: Option<u8>,
    pub total: Option<u8>,
    pub frames_only: bool,
    pub multi_only: bool,
    pub rate: Option<f64>,
    pub per_second: bool,
    pub video_multiplier: Option<f64>,
}

fn category(row: &Value, id: &str, chat: bool) -> ModelKind {
    use ModelKind::*;
    let ty = row["type"]
        .as_str()
        .unwrap_or_default()
        .to_ascii_lowercase();
    match ty.as_str() {
        "video" | "text-to-video" => Video,
        "image" | "text-to-image" => Image,
        "audio" | "tts" | "speech" => Audio,
        "chat" | "llm" | "text" | "language" => Llm,
        "embedding" | "embeddings" | "rerank" => Other,
        _ if id.starts_with("seed-audio-") => Audio,
        _ if [
            "video-",
            "seedance-",
            "happywan-",
            "magi-",
            "sora-",
            "veo-",
            "kling-",
        ]
        .iter()
        .any(|p| id.starts_with(p)) =>
        {
            Video
        }
        _ if [
            "image-",
            "gpt-image-",
            "qwen-image",
            "dall-e-",
            "seedream-",
            "flux-",
            "nano-banana-",
        ]
        .iter()
        .any(|p| id.starts_with(p)) =>
        {
            Image
        }
        _ if id.contains("embedding") || id.contains("rerank") => Other,
        _ if chat
            || ["gpt-", "deepseek-", "claude-", "qwen-"]
                .iter()
                .any(|p| id.starts_with(p)) =>
        {
            Llm
        }
        _ => Unknown,
    }
}

// JIK omits duration for per-call variants. Only fill gaps for documented families.
fn jik_seconds(id: &str) -> Option<(u32, u32)> {
    let max = if id.contains("happywan-") || id.starts_with("video-kling-4.5-") {
        45
    } else if id.starts_with("magi-2-")
        || (["seedance-", "video-pro-", "video-flash-"]
            .iter()
            .any(|p| id.starts_with(p))
            && (id.contains("-2.5-") || id.contains("-2.6-")))
    {
        30
    } else if id.starts_with("seedance-2-")
        || id.starts_with("seedance-special-2.0-")
        || ["video-pro-", "video-fast-", "video-mini-"]
            .iter()
            .any(|p| id.starts_with(p))
    {
        15
    } else {
        return None;
    };
    Some((4, max))
}

fn parse_model(row: &Value, id: &str, jik: bool, chat: bool) -> Model {
    let id = id.to_ascii_lowercase();
    let kind = category(row, &id, chat);
    let limit = |key: &str| u8::try_from(row["input_limits"][key].as_u64()?).ok();
    let mut model = Model {
        kind,
        name: row["name"]
            .as_str()
            .unwrap_or_default()
            .trim()
            .chars()
            .take(120)
            .collect(),
        images: limit("images"),
        videos: limit("videos"),
        audios: limit("audios"),
        total: limit("total"),
        ..Default::default()
    };
    if kind == ModelKind::Video {
        let duration = &row["duration"];
        if let (Some(min), Some(max)) = (
            duration["min_seconds"].as_u64(),
            duration["max_seconds"].as_u64(),
        ) {
            if min > 0 && min <= max && max <= 60 {
                model.seconds = Some((min as u32, max as u32));
            }
        }
    }
    if !jik || chat {
        return model;
    }
    let ratios = match kind {
        ModelKind::Video => {
            model.seconds = model.seconds.or_else(|| jik_seconds(&id));
            model.frames_only = id.starts_with("video-kling-4.5-");
            model.multi_only = id.starts_with("magi-2-");
            "16:9 9:16 1:1 4:3 3:4 21:9"
        }
        ModelKind::Image if id.starts_with("image-2") => {
            "1:1 16:9 9:16 4:3 3:4 3:2 2:3 21:9 9:21 4:5 5:4 1:2 2:1 1:3 3:1"
        }
        ModelKind::Image => "1:1 16:9 9:16 4:3 3:4 21:9",
        _ => return model,
    };
    model.ratios = ratios.split_whitespace().map(str::to_owned).collect();
    let pricing = &row["pricing"];
    if pricing["currency"] == "CNY"
        && matches!(pricing["billing"].as_str(), Some("per_call" | "per_second"))
    {
        model.rate = pricing["your_price"]
            .as_f64()
            .or_else(|| pricing["standard_price"].as_f64())
            .filter(|p| *p >= 0.);
        model.per_second = pricing["billing"] == "per_second";
        model.video_multiplier = pricing["reference_video_multiplier"]
            .as_f64()
            .filter(|p| *p > 0.);
    }
    model
}

pub fn read(list: &Value, jik: bool, chat: bool) -> AppResult<Catalog> {
    let rows = list["data"]
        .as_array()
        .or_else(|| list.as_array())
        .ok_or_else(|| AppError::Ai("模型列表格式不正确，原有配置未变".into()))?;
    let mut catalog = Catalog::new();
    for row in rows {
        let Some(id) = row["id"].as_str().or_else(|| row.as_str()).map(str::trim) else {
            continue;
        };
        if id.is_empty()
            || id.len() > 512
            || id.chars().any(char::is_control)
            || matches!(id, "__proto__" | "constructor" | "prototype")
        {
            continue;
        }
        let model = parse_model(row, id, jik, chat);
        if catalog.get(id).is_none_or(|m| m.kind == ModelKind::Unknown) {
            catalog.insert(id.to_owned(), model);
        }
    }
    if catalog.is_empty() {
        return Err(AppError::Ai("接口未返回可用模型，原有配置未变".into()));
    }
    Ok(catalog)
}

impl Settings {
    // Older workspaces stored ID lists only. Keep them useful without a network call.
    pub fn hydrate_catalog(&mut self) {
        for (ids, catalog, chat) in [
            (&self.models, &mut self.catalog, false),
            (&self.chat_models, &mut self.chat_catalog, true),
        ] {
            for id in ids {
                if !catalog.contains_key(id) {
                    catalog.insert(id.clone(), parse_model(&Value::Null, id, self.jik, chat));
                }
            }
        }
    }

    pub fn model_info(&self, kind: Kind, id: &str) -> Option<&Model> {
        if kind == Kind::Llm && !self.chat_url.is_empty() {
            self.chat_catalog.get(id)
        } else {
            self.catalog.get(id)
        }
    }

    // Manual prices are per request. JIK rates are CNY and may depend on duration and inputs.
    pub fn estimate(&self, kind: Kind, id: &str, duration: u32, with_video: bool) -> Option<f64> {
        if let Some(price) = self.rules.get(id).and_then(|r| r.price) {
            return Some(price);
        }
        let info = self.model_info(kind, id)?;
        if self.currency != "CNY" || (info.per_second && duration == 0) {
            return None;
        }
        let units = if info.per_second { duration as f64 } else { 1. };
        let factor = if with_video {
            info.video_multiplier.unwrap_or(1.)
        } else {
            1.
        };
        Some((info.rate? * units * factor * 1e6).round() / 1e6)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn sync_preserves_only_model_fields_and_uses_personal_price() {
        let list = json!({"account":{"secret":"never-store"},"data":[
            {"id":" custom ","type":"video","name":"定制","duration":{"min_seconds":3,"max_seconds":20},
            "input_limits":{"images":50,"audios":10,"videos":5,"total":50},
            "pricing":{"currency":"CNY","billing":"per_second","standard_price":0.5,"your_price":0.25,"reference_video_multiplier":2},
            "unknown":"never-store"},
            {"id":"custom"}, {"id":"image-2.5-1K"}, {"id":"seedance-special-2.6-720"},
            {"id":"seed-audio-1.5-video"}, {"id":""}, {"id":"__proto__"}
        ]});
        let mut site = Settings {
            catalog: read(&list, true, false).unwrap(),
            ..Default::default()
        };
        assert_eq!(site.catalog.len(), 4);
        assert_eq!(site.catalog["custom"].seconds, Some((3, 20)));
        assert_eq!(site.catalog["custom"].images, Some(50));
        assert_eq!(
            site.catalog["seedance-special-2.6-720"].seconds,
            Some((4, 30))
        );
        assert!(site.catalog["seed-audio-1.5-video"].kind == ModelKind::Audio);
        assert_eq!(site.estimate(Kind::Video, "custom", 5, true), Some(2.5));
        site.rules.entry("custom".into()).or_default().price = Some(1.7);
        assert_eq!(site.estimate(Kind::Video, "custom", 5, true), Some(1.7));
        assert!(!serde_json::to_string(&site)
            .unwrap()
            .contains("never-store"));
        assert!(read(&json!({"data":[]}), true, false).is_err());
        assert!(read(&json!({"error":"bad response"}), false, false).is_err());
    }

    #[test]
    fn legacy_ids_and_separate_chat_are_isolated() {
        let mut site = Settings {
            models: vec!["happywan-prime-480".into(), "image-nb3-2K".into()],
            chat_url: "https://example.test/v1".into(),
            chat_models: vec!["custom-chat".into()],
            ..Default::default()
        };
        site.hydrate_catalog();
        assert_eq!(site.catalog["happywan-prime-480"].seconds, Some((4, 45)));
        assert!(site.catalog["image-nb3-2K"].kind == ModelKind::Image);
        assert!(site.model_info(Kind::Llm, "custom-chat").unwrap().kind == ModelKind::Llm);
        assert!(site.model_info(Kind::Llm, "image-nb3-2K").is_none());
        assert!(
            read(&json!(["open-model"]), false, false).unwrap()["open-model"].kind
                == ModelKind::Unknown
        );
    }
}
