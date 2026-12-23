//! JIK and OpenAI-compatible protocols. No raw HTTP error bodies or signed URLs in logs.
pub mod catalog;
pub mod settings;
use crate::config::{AppError, AppResult};
use crate::media::MediaKind;
use base64::prelude::*;
use reqwest::{Client, RequestBuilder, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use settings::{valid_origin, Settings};
use std::{path::Path, time::Duration};

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Llm,
    Image,
    Video,
}

impl Kind {
    pub fn name(self) -> &'static str {
        match self {
            Self::Llm => "llm",
            Self::Image => "image",
            Self::Video => "video",
        }
    }
}

pub struct Request {
    pub model: String,
    pub prompt: String,
    pub temperature: f64,
    pub size: String,
    pub duration: u32,
    pub reference: Option<String>,
    pub references: Vec<(MediaKind, String)>,
    pub first: Option<String>,
    pub last: Option<String>,
}

pub enum Reply {
    Text(String),
    Url(String),
    Bytes(Vec<u8>),
    Submitted(String),
    Waiting(Option<u8>),
    Rejected(String),
}

pub(crate) trait ChatProvider {
    async fn chat(&self, input: &Request) -> AppResult<Reply>;
}
pub(crate) trait ImageProvider {
    async fn image(&self, input: &Request) -> AppResult<Reply>;
}
pub(crate) trait VideoProvider {
    async fn video(&self, input: &Request) -> AppResult<Reply>;
}
pub struct Provider {
    charge: std::sync::Mutex<Option<(f64, String)>>,
    client: Client,
    settings: Settings,
    key: String,
}

#[derive(Serialize)]
pub struct Probe {
    models: Vec<String>,
    catalog: catalog::Catalog,
    balance: Option<f64>,
}

fn network(err: reqwest::Error) -> AppError {
    let msg = if err.is_timeout() {
        "请求超时"
    } else if err.is_connect() {
        "无法连接服务，请检查地址和网络"
    } else {
        "网络传输失败"
    };
    AppError::Ai(msg.into())
}

fn http_error(code: u16) -> AppError {
    let hint = match code {
        401 | 403 => "请检查密钥与模型权限",
        402 => "余额不足",
        404 => "接口或模型不存在",
        429 => "请求过于频繁，请稍后重试",
        400 | 422 => "请核对模型、提示词与参数",
        _ => "服务请求失败",
    };
    AppError::Ai(format!("HTTP {code} · {hint}"))
}

fn field<'a>(v: &'a Value, path: &str) -> Option<&'a str> {
    v.pointer(path)?.as_str().filter(|s| !s.trim().is_empty())
}

fn contains_key(value: &Value, key: &str) -> bool {
    match value {
        Value::String(s) => s.contains(key),
        Value::Array(values) => values.iter().any(|v| contains_key(v, key)),
        Value::Object(map) => map.values().any(|v| contains_key(v, key)),
        _ => false,
    }
}

impl Provider {
    pub fn new(settings: Settings, key: String) -> AppResult<Self> {
        let client = Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(300))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(network)?;
        Ok(Self {
            charge: Default::default(),
            client,
            settings,
            key,
        })
    }

    fn get(&self, chat: bool, path: &str) -> RequestBuilder {
        self.client
            .get(format!("{}/{path}", self.settings.url(chat)))
            .bearer_auth(&self.key)
            .timeout(Duration::from_secs(30))
    }
    fn post(&self, chat: bool, path: &str) -> RequestBuilder {
        self.client
            .post(format!("{}/{path}", self.settings.url(chat)))
            .bearer_auth(&self.key)
    }

    async fn json(&self, request: RequestBuilder) -> AppResult<Value> {
        let mut res = request.send().await.map_err(network)?;
        if !res.status().is_success() {
            let code = res.status().as_u16();
            // Only return known categories. Never log or persist an HTTP error body.
            let mut body = Vec::new();
            while let Ok(Some(chunk)) = res.chunk().await {
                if body.len() + chunk.len() > 16384 {
                    break;
                }
                body.extend_from_slice(&chunk);
            }
            let body = String::from_utf8_lossy(&body).to_lowercase();
            for (markers, reason) in [
                (
                    &[
                        "content_policy",
                        "moderation",
                        "safety",
                        "内容审核",
                        "敏感词",
                    ][..],
                    "内容审核未通过",
                ),
                (
                    &["insufficient_quota", "insufficient balance", "余额不足"],
                    "余额不足",
                ),
                (&["invalid_api_key", "invalid api key"], "密钥无效"),
            ] {
                if markers.iter().any(|m| body.contains(m)) {
                    return Err(AppError::Ai(format!("HTTP {code} · {reason}")));
                }
            }
            return Err(http_error(code));
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = res.chunk().await.map_err(network)? {
            if bytes.len() + chunk.len() > 64 * 1024 * 1024 {
                return Err(AppError::Ai("接口返回数据过大".into()));
            }
            bytes.extend_from_slice(&chunk);
        }
        let value: Value = serde_json::from_slice(&bytes)
            .map_err(|_| AppError::Ai("接口未返回有效 JSON，请检查 Base URL".into()))?;
        if contains_key(&value, &self.key) {
            return Err(AppError::Ai("服务响应包含敏感信息，已拦截".into()));
        }
        Ok(value)
    }

    pub async fn probe(&self, chat: bool) -> AppResult<Probe> {
        // JIK's /models is public, so authenticate against /account as well.
        let balance = if self.settings.jik && !chat {
            let account = self.json(self.get(false, "account")).await?;
            Some(
                account["balance"]
                    .as_f64()
                    .ok_or_else(|| AppError::Ai("未能验证即客账户".into()))?
                    / 100.,
            )
        } else {
            None
        };
        let list = self.json(self.get(chat, "models")).await?;
        let catalog = catalog::read(&list, self.settings.jik, chat)?;
        Ok(Probe {
            models: catalog.keys().cloned().collect(),
            catalog,
            balance,
        })
    }

    pub async fn prepare_media(
        &self,
        path: &Path,
        kind: Kind,
        media: MediaKind,
    ) -> AppResult<String> {
        let upload = kind != Kind::Llm && self.settings.jik;
        let limit = if upload { 60 } else { 32 };
        if tokio::fs::metadata(path).await?.len() > limit * 1024 * 1024 {
            return Err(AppError::Ai(format!("单个参考素材不能超过 {limit} MB")));
        }
        let bytes = tokio::fs::read(path).await?;
        let ext = path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let mime = match (media, ext.as_str()) {
            (MediaKind::Image, _) => image::guess_format(&bytes)
                .map_err(|_| AppError::Ai("输入图片格式无效".into()))?
                .to_mime_type(),
            (MediaKind::Audio, "mp3") => "audio/mpeg",
            (MediaKind::Audio, "m4a") => "audio/mp4",
            (MediaKind::Audio, "aac") => "audio/aac",
            (MediaKind::Audio, "wav") => "audio/wav",
            (MediaKind::Video, "mp4" | "m4v") => "video/mp4",
            (MediaKind::Video, "mov") => "video/quicktime",
            (MediaKind::Video, "webm") if !upload => "video/webm",
            (MediaKind::Video, "mkv") if !upload => "video/x-matroska",
            (MediaKind::Video, "avi") if !upload => "video/x-msvideo",
            (MediaKind::Video, _) => return Err(AppError::Ai("请使用 MP4 或 MOV 参考视频".into())),
            _ => return Err(AppError::Ai("参考音频格式无效".into())),
        };
        if !upload {
            return Ok(format!(
                "data:{mime};base64,{}",
                BASE64_STANDARD.encode(bytes)
            ));
        }
        let v = self
            .json(
                self.post(false, "upload")
                    .header("Content-Type", mime)
                    .body(bytes),
            )
            .await?;
        field(&v, "/url")
            .map(str::to_owned)
            .ok_or_else(|| AppError::Ai("上传参考素材失败".into()))
    }

    pub fn charge(&self) -> Option<(f64, String)> {
        self.charge.lock().unwrap().clone()
    }

    fn capture_charge(&self, v: &Value) {
        for path in [
            "/usage/total_cost",
            "/usage/cost",
            "/total_cost",
            "/cost",
            "/data/cost",
            "/billing/amount",
            "/cost_cents",
        ] {
            let Some(value) = v.pointer(path) else {
                continue;
            };
            let Some(amount) = value
                .as_f64()
                .or_else(|| value.as_str()?.parse::<f64>().ok())
                .filter(|p| p.is_finite() && *p >= 0.)
            else {
                continue;
            };
            let unit = [
                "/usage/currency",
                "/currency",
                "/billing/currency",
                "/data/currency",
            ]
            .iter()
            .find_map(|p| field(v, p))
            .filter(|s| s.len() <= 12 && s.chars().all(char::is_alphabetic))
            .unwrap_or(&self.settings.currency);
            *self.charge.lock().unwrap() = Some((
                if path == "/cost_cents" {
                    amount / 100.
                } else {
                    amount
                },
                unit.to_uppercase(),
            ));
            break;
        }
    }

    fn parse(&self, kind: Kind, v: &Value, submitting: bool) -> AppResult<Reply> {
        self.capture_charge(v);
        let video = kind == Kind::Video;
        let s = &self.settings;
        let status = field(v, if video { &s.status_field } else { "/status" })
            .unwrap_or("")
            .to_ascii_lowercase();
        if matches!(
            status.as_str(),
            "failed" | "failure" | "error" | "canceled" | "cancelled" | "expired"
        ) || !v["error"].is_null()
        {
            let reason = field(v, "/error/message")
                .or_else(|| field(v, "/error"))
                .unwrap_or("模型未能完成生成");
            let safe = if reason.contains("://") || reason.contains("Bearer ") {
                "请在服务商后台查看失败原因"
            } else {
                reason
            };
            return Ok(Reply::Rejected(safe.chars().take(240).collect()));
        }
        if let Some(url) = if video {
            field(v, &s.result_field).or_else(|| field(v, "/url"))
        } else {
            field(v, "/data/0/url")
        } {
            return Ok(Reply::Url(url.into()));
        }
        if !video {
            if let Some(b64) = field(v, "/data/0/b64_json") {
                return Ok(Reply::Bytes(
                    BASE64_STANDARD
                        .decode(b64)
                        .map_err(|_| AppError::Ai("图片编码无效".into()))?,
                ));
            }
        }
        if submitting {
            if let Some(id) =
                field(v, if video { &s.id_field } else { "/task_id" }).or_else(|| field(v, "/id"))
            {
                if id.len() <= 256
                    && id != "."
                    && id != ".."
                    && id
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || "_-.".contains(c))
                {
                    return Ok(Reply::Submitted(id.into()));
                }
            }
        } else if matches!(
            status.as_str(),
            "queued"
                | "pending"
                | "submitted"
                | "dispatched"
                | "processing"
                | "in_progress"
                | "running"
        ) {
            let progress = v["progress"]
                .as_f64()
                .or_else(|| field(v, "/progress")?.trim_end_matches('%').parse().ok())
                .filter(|p| (0.0..=100.0).contains(p))
                .map(|p| p as u8);
            return Ok(Reply::Waiting(progress));
        }
        Err(AppError::Ai(
            "未找到任务编号、有效状态或生成结果，请检查接口字段".into(),
        ))
    }

    pub async fn poll(&self, kind: Kind, id: &str) -> AppResult<Reply> {
        let path = if kind == Kind::Video {
            self.settings.poll_path.replace("{id}", id)
        } else {
            format!("images/generations/{id}")
        };
        self.parse(kind, &self.json(self.get(false, &path)).await?, false)
    }

    pub async fn download(&self, raw: &str) -> AppResult<reqwest::Response> {
        let invalid = || AppError::Ai("产物下载地址不正确".into());
        let mut url = Url::parse(raw).map_err(|_| invalid())?;
        for _ in 0..5 {
            if !valid_origin(&url) {
                return Err(invalid());
            }
            // Never forward the bearer token to a CDN.
            let res = self.client.get(url.clone()).send().await.map_err(network)?;
            if res.status().is_success() {
                return Ok(res);
            }
            if !res.status().is_redirection() {
                return Err(http_error(res.status().as_u16()));
            }
            let location = res
                .headers()
                .get("location")
                .and_then(|h| h.to_str().ok())
                .ok_or_else(invalid)?;
            url = url.join(location).map_err(|_| invalid())?;
        }
        Err(invalid())
    }
}

impl ChatProvider for Provider {
    async fn chat(&self, r: &Request) -> AppResult<Reply> {
        let content = match &r.reference {
            Some(url) => {
                json!([{"type":"text","text":r.prompt},{"type":"image_url","image_url":{"url":url}}])
            }
            None => json!(r.prompt),
        };
        let mut body =
            json!({"model":r.model,"messages":[{"role":"user","content":content}],"stream":false});
        if !self
            .settings
            .rules
            .get(&r.model)
            .is_some_and(|rule| rule.no_temperature)
        {
            body["temperature"] = json!(r.temperature);
        }
        let v = self
            .json(self.post(true, "chat/completions").json(&body))
            .await?;
        self.capture_charge(&v);
        field(&v, "/choices/0/message/content")
            .map(|text| Reply::Text(text.into()))
            .ok_or_else(|| AppError::Ai("未返回文本内容，请检查聊天模型".into()))
    }
}

impl ImageProvider for Provider {
    async fn image(&self, r: &Request) -> AppResult<Reply> {
        let mut body = json!({"model":r.model,"prompt":r.prompt});
        if self.settings.jik {
            body["async"] = json!(true);
        }
        if !r.size.is_empty() {
            body[if r.size.contains(':') {
                "aspect_ratio"
            } else {
                "size"
            }] = json!(r.size);
        }
        if let Some(url) = &r.reference {
            body["image_url"] = json!(url);
        }
        self.parse(
            Kind::Image,
            &self
                .json(self.post(false, "images/generations").json(&body))
                .await?,
            true,
        )
    }
}

impl VideoProvider for Provider {
    async fn video(&self, r: &Request) -> AppResult<Reply> {
        let mut body = json!({"model":r.model,"prompt":r.prompt});
        if r.duration > 0 {
            body["duration"] = json!(r.duration);
        }
        if r.first.is_none() && !r.size.is_empty() {
            body["aspect_ratio"] = json!(r.size);
        }
        for (name, url) in [
            ("image_url", &r.reference),
            ("first_frame_url", &r.first),
            ("last_frame_url", &r.last),
        ] {
            if let Some(url) = url {
                body[name] = json!(url);
            }
        }
        let single = match r.references.as_slice() {
            [(MediaKind::Image, url)]
                if !self
                    .settings
                    .catalog
                    .get(&r.model)
                    .is_some_and(|m| m.multi_only) =>
            {
                Some(url)
            }
            _ => None,
        };
        if let Some(url) = single {
            body["image_url"] = json!(url);
        } else {
            for (media, field) in [
                (MediaKind::Image, "extra_images"),
                (MediaKind::Audio, "extra_audios"),
                (MediaKind::Video, "extra_videos"),
            ] {
                let urls: Vec<_> = r
                    .references
                    .iter()
                    .filter(|(m, _)| *m == media)
                    .map(|(_, url)| url)
                    .collect();
                if !urls.is_empty() {
                    body[field] = json!(urls);
                }
            }
        }
        self.parse(
            Kind::Video,
            &self
                .json(self.post(false, &self.settings.video_path).json(&body))
                .await?,
            true,
        )
    }
}
