//! JIK and OpenAI-compatible protocols. No raw HTTP error bodies or signed URLs in logs.
pub mod catalog;
pub mod protocol;
mod r2;
pub mod settings;
use crate::config::{AppError, AppResult};
use crate::media::MediaKind;
use base64::prelude::*;
use reqwest::{Client, RequestBuilder, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use settings::{valid_origin, R2Credentials, Settings};
use std::{path::Path, time::Duration};

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Llm,
    Image,
    Video,
    Audio,
}

impl Kind {
    pub fn name(self) -> &'static str {
        match self {
            Self::Llm => "llm",
            Self::Image => "image",
            Self::Video => "video",
            Self::Audio => "audio",
        }
    }
}

pub struct Request {
    pub request_id: Option<String>,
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
pub(crate) trait AudioProvider {
    async fn audio(&self, input: &Request) -> AppResult<Reply>;
}
pub struct Provider {
    charge: std::sync::Mutex<Option<(f64, String)>>,
    client: Client,
    settings: Settings,
    key: String,
    r2: Option<r2::R2Storage>,
}

fn profile_kind(kind: Kind) -> &'static str {
    match kind {
        Kind::Llm => "llm",
        Kind::Image => "image",
        Kind::Video => "video",
        Kind::Audio => "audio",
    }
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

fn http_response_error(code: u16, bytes: &[u8], secret: &str) -> AppError {
    let base = http_error(code).to_string();
    let Ok(body) = serde_json::from_slice::<Value>(bytes) else {
        return AppError::Ai(base);
    };
    let message = [
        "/error/message",
        "/detail/0/msg",
        "/detail/0/message",
        "/detail",
        "/message",
    ]
    .iter()
    .find_map(|path| body.pointer(path).and_then(Value::as_str))
    .map(str::trim)
    .filter(|message| {
        !message.is_empty()
            && message.len() <= 500
            && !message.contains("://")
            && !message.contains("Bearer ")
            && !message.to_ascii_lowercase().contains("x-amz-signature")
            && !message.to_ascii_lowercase().contains("x-amz-credential")
            && (secret.is_empty() || !message.contains(secret))
    })
    .map(|message| {
        message
            .chars()
            .filter(|c| !c.is_control())
            .take(220)
            .collect::<String>()
    });
    match message {
        Some(message) => AppError::Ai(format!("{base}：{message}")),
        None => AppError::Ai(base),
    }
}

fn valid_task_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 256
        && id != "."
        && id != ".."
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "_-.".contains(c))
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
        Self::new_with_r2(settings, key, None)
    }

    pub fn new_with_r2(
        settings: Settings,
        key: String,
        r2_credentials: Option<R2Credentials>,
    ) -> AppResult<Self> {
        let client = Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(300))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(network)?;
        let r2 = r2_credentials
            .map(|credentials| r2::R2Storage::new(&settings, credentials))
            .transpose()?;
        Ok(Self {
            charge: Default::default(),
            client,
            settings,
            key,
            r2,
        })
    }

    fn get(&self, chat: bool, path: &str) -> RequestBuilder {
        self.client
            .get(format!("{}/{path}", self.settings.url(chat)))
            .bearer_auth(&self.key)
            .timeout(Duration::from_secs(30))
    }

    fn adapter(&self) -> &str {
        self.settings.adapter.as_str()
    }

    fn profile_operation(&self, kind: Kind) -> AppResult<Option<protocol::Operation>> {
        if self.adapter() != "profile" {
            return Ok(None);
        }
        let raw = self
            .settings
            .protocol_profile
            .as_deref()
            .ok_or_else(|| AppError::Ai("请导入协议 JSON 文件".into()))?;
        let profile: protocol::ProtocolProfile =
            serde_json::from_str(raw).map_err(|_| AppError::Ai("协议 JSON 无法解析".into()))?;
        profile.validate()?;
        profile
            .operations
            .get(profile_kind(kind))
            .cloned()
            .map(Some)
            .ok_or_else(|| AppError::Ai(format!("导入的协议未配置 {} 操作", kind.name())))
    }

    fn request_vars(r: &Request) -> serde_json::Map<String, Value> {
        let mut vars = serde_json::Map::new();
        vars.insert("model".into(), json!(r.model));
        vars.insert("prompt".into(), json!(r.prompt));
        vars.insert("temperature".into(), json!(r.temperature));
        vars.insert("size".into(), json!(r.size));
        vars.insert("duration".into(), json!(r.duration));
        vars.insert("reference".into(), json!(r.reference));
        vars.insert("first".into(), json!(r.first));
        vars.insert("last".into(), json!(r.last));
        let references: Vec<Value> = r
            .references
            .iter()
            .map(|(kind, url)| json!({"type":kind.name(),"url":url}))
            .collect();
        vars.insert("references".into(), Value::Array(references.clone()));

        let mut media = Vec::new();
        for (role, url) in [
            ("reference_image", r.reference.as_ref()),
            ("first_frame", r.first.as_ref()),
            ("last_frame", r.last.as_ref()),
        ] {
            if let Some(url) = url {
                media.push(json!({"type": role, "url": url}));
            }
        }
        media.extend(references);
        vars.insert("media".into(), Value::Array(media));
        vars.insert(
            "resolution".into(),
            Value::String(resolution_for_model(&r.model).into()),
        );
        vars
    }

    async fn profile_submit(&self, kind: Kind, r: &Request) -> AppResult<Reply> {
        let op = self
            .profile_operation(kind)?
            .expect("profile adapter has operation");
        let vars = Self::request_vars(r);
        let body = protocol::render(&op.body, &vars);
        let value = self
            .json(
                self.client
                    .post(format!("{}/{}", self.settings.url(false), op.submit_path))
                    .bearer_auth(&self.key)
                    .json(&body),
            )
            .await?;
        self.capture_charge(&value);
        self.parse_profile(kind, &op, &value, true)
    }

    fn parse_profile(
        &self,
        kind: Kind,
        op: &protocol::Operation,
        value: &Value,
        submitting: bool,
    ) -> AppResult<Reply> {
        self.capture_charge(value);
        if let Some(status) = op
            .status
            .as_deref()
            .and_then(|p| field(value, p))
            .map(str::to_ascii_lowercase)
        {
            if matches!(
                status.as_str(),
                "failed" | "failure" | "error" | "cancelled" | "canceled" | "expired"
            ) {
                return Ok(Reply::Rejected(
                    field(value, "/error/message")
                        .unwrap_or("服务商任务失败")
                        .chars()
                        .take(240)
                        .collect(),
                ));
            }
            if matches!(
                status.as_str(),
                "pending" | "queued" | "processing" | "running" | "in_progress" | "submitted"
            ) {
                if submitting {
                    if let Some(id) = field(value, &op.task_id).filter(|id| valid_task_id(id)) {
                        return Ok(Reply::Submitted(id.to_owned()));
                    }
                }
                return Ok(Reply::Waiting(
                    value
                        .pointer("/progress")
                        .and_then(Value::as_u64)
                        .and_then(|n| u8::try_from(n).ok()),
                ));
            }
        }
        if let Some(path) = op.result_url.as_deref().and_then(|p| field(value, p)) {
            return Ok(Reply::Url(path.into()));
        }
        if let Some(path) = op.result_base64.as_deref().and_then(|p| field(value, p)) {
            return Ok(Reply::Bytes(
                BASE64_STANDARD
                    .decode(path)
                    .map_err(|_| AppError::Ai("结果 Base64 无效".into()))?,
            ));
        }
        if let Some(path) = op.result_text.as_deref().and_then(|p| field(value, p)) {
            return Ok(Reply::Text(path.into()));
        }
        if submitting {
            if let Some(id) = field(value, &op.task_id) {
                if !valid_task_id(id) {
                    return Err(AppError::Ai("服务商返回的任务编号格式无效".into()));
                }
                return Ok(Reply::Submitted(id.into()));
            }
        }
        let _ = kind;
        Err(AppError::Ai(
            "协议响应未匹配到结果、任务编号或状态字段".into(),
        ))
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
            let searchable = String::from_utf8_lossy(&body).to_lowercase();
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
                if markers.iter().any(|m| searchable.contains(m)) {
                    return Err(AppError::Ai(format!("HTTP {code} · {reason}")));
                }
            }
            return Err(http_response_error(code, &body, &self.key));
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
        let use_r2 = self.adapter() == "aihuw" && kind == Kind::Video;
        if use_r2 && self.r2.is_none() {
            return Err(AppError::Ai(
                "AIHUW 视频参考素材需要可公开读取的 HTTPS 地址。请先配置 Cloudflare R2 端点、桶名和 Access Key 凭据。".into(),
            ));
        }
        let upload = kind != Kind::Llm && self.settings.jik;
        let limit = if upload {
            60
        } else if use_r2 {
            100
        } else {
            32
        };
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
            if use_r2 {
                let storage = self.r2.as_ref().ok_or_else(|| {
                    AppError::Ai("AIHUW 视频参考素材需要配置 Cloudflare R2".into())
                })?;
                return storage.upload(bytes, mime).await;
            }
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

    pub async fn cleanup_uploads(&self) {
        if let Some(r2) = &self.r2 {
            r2.cleanup().await;
        }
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
        let media = matches!(kind, Kind::Video | Kind::Audio);
        let s = &self.settings;
        let status = [
            if media {
                Some(s.status_field.as_str())
            } else {
                None
            },
            Some("/status"),
            Some("/object/status"),
        ]
        .into_iter()
        .flatten()
        .find_map(|path| field(v, path))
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
        let result_paths: &[&str] = match kind {
            Kind::Video => &[
                s.result_field.as_str(),
                "/download_url",
                "/video_url",
                "/object/video_url",
                "/url",
            ],
            Kind::Audio => &["/audio_url", "/object/audio_url", "/url", "/data/0/url"],
            Kind::Image => &["/data/0/url", "/url"],
            Kind::Llm => &[],
        };
        if let Some(url) = result_paths.iter().find_map(|path| field(v, path)) {
            return Ok(Reply::Url(url.into()));
        }
        if matches!(kind, Kind::Image | Kind::Audio) {
            if let Some(b64) = field(v, "/data/0/b64_json") {
                return Ok(Reply::Bytes(
                    BASE64_STANDARD
                        .decode(b64)
                        .map_err(|_| AppError::Ai("图片编码无效".into()))?,
                ));
            }
        }
        if submitting {
            if let Some(id) = field(v, &s.id_field)
                .or_else(|| field(v, "/task_id"))
                .or_else(|| field(v, "/object/task_id"))
                .or_else(|| field(v, "/id"))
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
        if let Some(op) = self.profile_operation(kind)? {
            let path = op
                .poll_path
                .as_deref()
                .ok_or_else(|| AppError::Ai("协议未配置轮询路径".into()))?
                .replace("{{task_id}}", id);
            let value = self
                .json(
                    self.client
                        .get(format!("{}/{}", self.settings.url(false), path))
                        .bearer_auth(&self.key),
                )
                .await?;
            return self.parse_profile(kind, &op, &value, false);
        }
        let path = match kind {
            Kind::Video | Kind::Audio => self.settings.poll_path.replace("{id}", id),
            Kind::Image => format!("images/generations/{id}"),
            Kind::Llm => return Err(AppError::Ai("文本任务不支持轮询".into())),
        };
        let path = if self.adapter() == "aihuw" && kind == Kind::Video {
            format!("videos/{id}")
        } else {
            path
        };
        self.parse(kind, &self.json(self.get(false, &path)).await?, false)
    }

    pub async fn download(&self, raw: &str) -> AppResult<reqwest::Response> {
        let invalid = || AppError::Ai("产物下载地址不正确".into());
        let mut url = Url::parse(raw).map_err(|_| invalid())?;
        let base = Url::parse(self.settings.url(false)).map_err(|_| invalid())?;
        for _ in 0..5 {
            if !valid_origin(&url) {
                return Err(invalid());
            }
            // Never forward the bearer token to a CDN.
            let mut request = self.client.get(url.clone());
            if url.origin() == base.origin() {
                request = request.bearer_auth(&self.key);
            }
            let res = request.send().await.map_err(network)?;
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
        if self.adapter() == "profile" {
            return self.profile_submit(Kind::Llm, r).await;
        }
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
        if self.adapter() == "profile" {
            return self.profile_submit(Kind::Image, r).await;
        }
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
        if self.adapter() == "profile" {
            return self.profile_submit(Kind::Video, r).await;
        }
        if self.adapter() == "aihuw" {
            let body = aihuw_video_body(r, &self.settings.aihuw_line)?;
            let mut request = self.post(false, "videos").json(&body);
            if let Some(idempotency_key) = &r.request_id {
                request = request.header("Idempotency-Key", idempotency_key);
            }
            return self.parse(Kind::Video, &self.json(request).await?, true);
        }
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

impl AudioProvider for Provider {
    async fn audio(&self, r: &Request) -> AppResult<Reply> {
        if self.adapter() == "profile" {
            return self.profile_submit(Kind::Audio, r).await;
        }
        let path = if self.settings.audio_path.trim().is_empty() {
            "audio/speech"
        } else {
            self.settings.audio_path.as_str()
        };
        let body = if self.adapter() == "aihuw" {
            json!({"model": r.model, "input": {"text": r.prompt}})
        } else {
            json!({"model": r.model, "input": r.prompt, "voice": "alloy", "response_format": "mp3"})
        };
        let response = self
            .client
            .post(format!("{}/{path}", self.settings.url(false)))
            .bearer_auth(&self.key)
            .json(&body)
            .send()
            .await
            .map_err(network)?;
        if response.status().is_success() {
            let bytes = response.bytes().await.map_err(network)?.to_vec();
            if bytes.starts_with(b"ID3") || bytes.starts_with(b"RIFF") || bytes.starts_with(b"OggS")
            {
                return Ok(Reply::Bytes(bytes));
            }
            let value: Value = serde_json::from_slice(&bytes)
                .map_err(|_| AppError::Ai("音频接口返回了无法识别的数据".into()))?;
            return self.parse(Kind::Audio, &value, true);
        }
        Err(http_error(response.status().as_u16()))
    }
}

fn resolution_for_model(model: &str) -> &'static str {
    if model.contains("-1080") {
        "1080p"
    } else if model.contains("-480") {
        "480p"
    } else {
        "720p"
    }
}

fn aihuw_line(model: &str, configured: &str) -> Option<&'static str> {
    if configured != "auto" {
        return matches!(
            configured,
            "mcmb" | "qqjy" | "xgxg" | "sjnw" | "zrst" | "ayou" | "xisi" | "daa"
        )
        .then_some(match configured {
            "mcmb" => "mcmb",
            "qqjy" => "qqjy",
            "xgxg" => "xgxg",
            "sjnw" => "sjnw",
            "zrst" => "zrst",
            "ayou" => "ayou",
            "xisi" => "xisi",
            "daa" => "daa",
            _ => return None,
        });
    }
    let id = model.to_ascii_lowercase();
    if id.starts_with("macc-") {
        Some("xisi")
    } else if id.starts_with("qqjy-") {
        Some("qqjy")
    } else if id.starts_with("dada-") {
        Some("daa")
    } else if id.starts_with("xgxg-") || id.starts_with("seedance2") || id == "seedance-933" {
        Some("xgxg")
    } else if id.starts_with("sjnw-")
        || id.starts_with("a-2.5-hs-")
        || id.starts_with("bh-")
        || id.starts_with("j-")
        || id.starts_with("m-kling")
        || id.starts_with("mj-")
        || id.starts_with("ml-")
        || id.starts_with("my-")
        || id.starts_with("s-2")
        || id.starts_with("sh-")
        || id.starts_with("xinyao-")
    {
        Some("sjnw")
    } else if id.starts_with("zrst-")
        || id.starts_with("happywan-q")
        || id.starts_with("happywan-sec")
        || id.starts_with("seedance-2.")
    {
        Some("zrst")
    } else if id.starts_with("sd2.")
        || id.starts_with("sd-2.")
        || id.starts_with("euyou-")
        || id.starts_with("ayou-")
    {
        Some("ayou")
    } else if id.starts_with("gemini-omni-")
        || id.starts_with("mcmb-")
        || id.starts_with("happywan-1080")
        || id.starts_with("wan3.0-")
        || id.starts_with("mc-")
    {
        Some("mcmb")
    } else {
        None
    }
}

fn media_url(url: &str) -> AppResult<()> {
    let parsed = Url::parse(url).map_err(|_| {
        AppError::Ai(
            "AIHUW 视频参考素材需要可公开读取的 HTTPS 地址；当前素材还是本地文件，已取消提交。"
                .into(),
        )
    })?;
    if parsed.scheme() != "https" || !parsed.has_host() {
        return Err(AppError::Ai(
            "AIHUW 视频参考素材需要可公开读取的 HTTPS 地址；当前素材还是本地文件，已取消提交。"
                .into(),
        ));
    }
    Ok(())
}

fn aihuw_prompt(prompt: &str, line: &str) -> String {
    let image = if matches!(line, "mcmb" | "zrst" | "ayou" | "xisi") {
        "@图片"
    } else {
        "@图"
    };
    prompt
        .replace("@Image", image)
        .replace("@image", image)
        .replace("@Audio", "@音频")
        .replace("@audio", "@音频")
        .replace("@Video", "@视频")
        .replace("@video", "@视频")
}

fn aihuw_video_body(r: &Request, configured_line: &str) -> AppResult<Value> {
    let line = aihuw_line(&r.model, configured_line).ok_or_else(|| {
        AppError::Ai(format!(
            "无法从模型 ID「{}」识别 AIHUW 视频线路，请在服务商设置中手动选择线路。",
            r.model
        ))
    })?;

    let mut images: Vec<String> = Vec::new();
    let mut videos: Vec<String> = Vec::new();
    let mut audios: Vec<String> = Vec::new();
    let mut all: Vec<(&'static str, String)> = Vec::new();
    let mut push = |kind: MediaKind, role: &'static str, url: &str| -> AppResult<()> {
        media_url(url)?;
        match kind {
            MediaKind::Image => images.push(url.to_owned()),
            MediaKind::Video => videos.push(url.to_owned()),
            MediaKind::Audio => audios.push(url.to_owned()),
        }
        all.push((role, url.to_owned()));
        Ok(())
    };
    if let Some(url) = &r.reference {
        push(MediaKind::Image, "reference_image", url)?;
    }
    if let Some(url) = &r.first {
        push(MediaKind::Image, "first_frame", url)?;
    }
    if let Some(url) = &r.last {
        push(MediaKind::Image, "last_frame", url)?;
    }
    for (kind, url) in &r.references {
        let role = match kind {
            MediaKind::Image => "reference_image",
            MediaKind::Video => "reference_video",
            MediaKind::Audio => "reference_voice",
        };
        push(*kind, role, url)?;
    }
    let prompt = aihuw_prompt(&r.prompt, line);
    let ratio = if r.size.is_empty() { "16:9" } else { &r.size };
    let duration = if r.duration > 0 { r.duration } else { 5 };
    let resolution = resolution_for_model(&r.model);
    let mut body = json!({"model":r.model});
    match line {
        "mcmb" => {
            body["prompt"] = json!(prompt);
            body["duration"] = json!(duration);
            body["aspect"] = json!(ratio);
            for (field, values) in [
                ("images", &images),
                ("videos", &videos),
                ("audios", &audios),
            ] {
                if !values.is_empty() {
                    body[field] = json!(values);
                }
            }
        }
        "qqjy" => {
            body["prompt"] = json!(prompt);
            body["seconds"] = json!(duration);
            body["aspect_ratio"] = json!(ratio);
            body["resolution"] = json!(resolution);
            for (field, values) in [
                ("reference_images", &images),
                ("reference_videos", &videos),
                ("reference_audios", &audios),
            ] {
                if !values.is_empty() {
                    body[field] = json!(values);
                }
            }
        }
        "xgxg" => {
            body["prompt"] = json!(prompt);
            body["duration"] = json!(duration);
            body["ratio"] = json!(ratio);
            body["resolution"] = json!(resolution.to_ascii_uppercase());
            for (field, values) in [
                ("images", &images),
                ("videos", &videos),
                ("audios", &audios),
            ] {
                if !values.is_empty() {
                    body[field] = json!(values);
                }
            }
        }
        "sjnw" => {
            body["prompt"] = json!(prompt);
            body["duration"] = json!(duration);
            body["aspect_ratio"] = json!(ratio);
            body["resolution"] = json!(resolution);
            for (field, values) in [
                ("reference_images", &images),
                ("reference_videos", &videos),
                ("reference_audios", &audios),
            ] {
                if !values.is_empty() {
                    body[field] = json!(values);
                }
            }
        }
        "zrst" => {
            body["prompt"] = json!(prompt);
            body["duration_sec"] = json!(duration);
            body["aspect_ratio"] = json!(ratio);
            body["resolution"] = json!(resolution);
            if r.first.is_some() || r.last.is_some() {
                body["reference_mode"] = json!("start_end");
                if let Some(url) = &r.first {
                    body["first_frame_image"] = json!(url);
                }
                if let Some(url) = &r.last {
                    body["last_frame_image"] = json!(url);
                }
            } else if !all.is_empty() {
                body["reference_mode"] = json!("omni");
                for (field, values) in [
                    ("reference_images", &images),
                    ("reference_videos", &videos),
                    ("reference_audios", &audios),
                ] {
                    if !values.is_empty() {
                        body[field] = json!(values);
                    }
                }
            }
        }
        "ayou" => {
            body["prompt"] = json!(prompt);
            body["duration"] = json!(duration);
            body["aspect_ratio"] = json!(ratio);
            body["resolution"] = json!(resolution);
            if !all.is_empty() {
                body["references"] = Value::Array(
                    all.iter()
                        .enumerate()
                        .map(|(index, (kind, url))| json!({"type":kind,"url":url,"name":format!("{}{}", if *kind == "reference_image" {"图片"} else if *kind == "reference_video" {"视频"} else {"音频"}, index + 1)}))
                        .collect(),
                );
            }
        }
        "xisi" => {
            body["input"] = json!({"prompt":prompt});
            if !all.is_empty() {
                body["input"]["media"] = Value::Array(
                    all.iter()
                        .map(|(kind, url)| json!({"type":kind,"url":url}))
                        .collect(),
                );
            }
            body["parameters"] = json!({"resolution":resolution,"ratio":ratio,"duration":duration});
        }
        "daa" => {
            body["prompt"] = json!(prompt);
            body["duration"] = json!(duration);
            body["aspect_ratio"] = json!(ratio);
            body["resolution"] = json!(resolution);
            for (field, values) in [
                ("images", &images),
                ("videos", &videos),
                ("audios", &audios),
            ] {
                if !values.is_empty() {
                    body[field] = json!(values);
                }
            }
        }
        _ => unreachable!("validated AIHUW route"),
    }
    Ok(body)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn aihuw_request() -> Request {
        Request {
            request_id: Some("local-test-job".into()),
            model: "test-model".into(),
            prompt: "镜头推进 @Image".into(),
            temperature: 0.7,
            size: "16:9".into(),
            duration: 10,
            reference: None,
            references: vec![
                (MediaKind::Image, "https://example.test/image".into()),
                (MediaKind::Video, "https://example.test/video".into()),
                (MediaKind::Audio, "https://example.test/audio".into()),
            ],
            first: None,
            last: None,
        }
    }

    #[test]
    fn aihuw_builds_each_of_the_eight_line_shapes() {
        let cases = [
            ("mcmb", "duration", "aspect", "images"),
            ("qqjy", "seconds", "aspect_ratio", "reference_images"),
            ("xgxg", "duration", "ratio", "images"),
            ("sjnw", "duration", "aspect_ratio", "reference_images"),
            ("zrst", "duration_sec", "aspect_ratio", "reference_images"),
            ("daa", "duration", "aspect_ratio", "images"),
        ];
        for (line, duration_key, ratio_key, image_key) in cases {
            let request = aihuw_request();
            let body = aihuw_video_body(&request, line).unwrap();
            let image_tag = if matches!(line, "mcmb" | "zrst") {
                "@图片"
            } else {
                "@图"
            };
            assert_eq!(body["model"], "test-model", "line {line}");
            assert_eq!(
                body["prompt"],
                format!("镜头推进 {image_tag}"),
                "line {line}"
            );
            assert_eq!(body[duration_key], 10, "line {line}");
            assert_eq!(body[ratio_key], "16:9", "line {line}");
            assert_eq!(
                body[image_key][0], "https://example.test/image",
                "line {line}"
            );
            assert!(body.get("videos").is_some() || body.get("reference_videos").is_some());
            assert!(body.get("audios").is_some() || body.get("reference_audios").is_some());
        }

        let request = aihuw_request();
        let body = aihuw_video_body(&request, "ayou").unwrap();
        assert_eq!(body["references"][0]["type"], "reference_image");
        assert_eq!(body["references"][0]["url"], "https://example.test/image");
        assert_eq!(body["references"][1]["type"], "reference_video");
        assert_eq!(body["references"][2]["type"], "reference_voice");

        let body = aihuw_video_body(&request, "xisi").unwrap();
        assert_eq!(body["input"]["prompt"], "镜头推进 @图片");
        assert_eq!(body["parameters"]["duration"], 10);
        assert_eq!(body["parameters"]["ratio"], "16:9");
        assert_eq!(body["input"]["media"][0]["type"], "reference_image");
        assert_eq!(body["input"]["media"][1]["type"], "reference_video");
        assert_eq!(body["input"]["media"][2]["type"], "reference_voice");
    }

    #[test]
    fn aihuw_zrst_uses_start_end_mode_when_frames_are_present() {
        let mut request = aihuw_request();
        request.first = Some("https://example.test/first".into());
        request.last = Some("https://example.test/last".into());
        let body = aihuw_video_body(&request, "zrst").unwrap();
        assert_eq!(body["reference_mode"], "start_end");
        assert_eq!(body["first_frame_image"], "https://example.test/first");
        assert_eq!(body["last_frame_image"], "https://example.test/last");
    }

    #[test]
    fn aihuw_requires_a_known_line_and_public_https_media() {
        let mut request = aihuw_request();
        assert!(aihuw_video_body(&request, "not-a-line").is_err());
        request.references[0].1 = "file:///local/image.png".into();
        assert!(aihuw_video_body(&request, "xisi").is_err());
        request.references[0].1 = "http://example.test/image".into();
        assert!(aihuw_video_body(&request, "xisi").is_err());
    }

    #[tokio::test]
    async fn aihuw_local_video_reference_is_rejected_before_file_read_or_submission() {
        let provider = Provider::new(
            Settings {
                adapter: "aihuw".into(),
                jik: false,
                ..Settings::default()
            },
            "test-key".into(),
        )
        .unwrap();
        let error = provider
            .prepare_media(
                Path::new("file-that-must-not-be-read.mp4"),
                Kind::Video,
                MediaKind::Video,
            )
            .await
            .unwrap_err();
        assert!(error.to_string().contains("Cloudflare R2"));
    }

    #[test]
    fn aihuw_auto_line_selection_recognizes_all_known_families() {
        for (model, expected) in [
            ("MACC-sd2.6-flash-720", "xisi"),
            ("qqjy-seedance-2", "qqjy"),
            ("xgxg-seedance-2", "xgxg"),
            ("sjnw-kling-2", "sjnw"),
            ("zrst-happywan-q2", "zrst"),
            ("euyou-veo-3", "ayou"),
            ("mcmb-wan-3", "mcmb"),
            ("dada-video-1", "daa"),
        ] {
            assert_eq!(aihuw_line(model, "auto"), Some(expected), "{model}");
        }
        assert_eq!(aihuw_line("unknown-model", "auto"), None);
        assert_eq!(aihuw_line("anything", "daa"), Some("daa"));
    }

    #[test]
    fn queued_submission_with_task_id_is_accepted_for_polling() {
        let provider = Provider::new(Settings::default(), "test-key".into()).unwrap();
        let reply = provider
            .parse(
                Kind::Video,
                &json!({"status":"queued","task_id":"task-123"}),
                true,
            )
            .unwrap();
        assert!(matches!(reply, Reply::Submitted(id) if id == "task-123"));
    }

    #[test]
    fn http_400_exposes_safe_original_error_details() {
        let error = http_response_error(
            400,
            br#"{"detail":[{"msg":"field aspect_ratio is required"}]}"#,
            "test-key",
        )
        .to_string();
        assert!(error.contains("field aspect_ratio is required"));
        assert!(!error.contains("FIELD ASPECT_RATIO"));

        let secret_error = http_response_error(
            400,
            br#"{"error":{"message":"authorization failed for test-key"}}"#,
            "test-key",
        )
        .to_string();
        assert!(!secret_error.contains("test-key"));
    }

    #[tokio::test]
    async fn download_sends_credentials_only_to_the_configured_origin() {
        use std::{
            io::{BufRead, BufReader, Write},
            net::TcpListener,
            thread,
        };

        fn serve_once(listener: TcpListener, expect_auth: bool) -> thread::JoinHandle<()> {
            thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(&stream);
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                let mut has_auth = false;
                loop {
                    line.clear();
                    reader.read_line(&mut line).unwrap();
                    if line.trim().is_empty() {
                        break;
                    }
                    if line.split_once(':').is_some_and(|(name, value)| {
                        name.eq_ignore_ascii_case("authorization")
                            && value.trim() == "Bearer test-key"
                    }) {
                        has_auth = true;
                    }
                }
                assert_eq!(has_auth, expect_auth);
                stream
                    .write_all(
                        b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok",
                    )
                    .unwrap();
            })
        }

        let base_listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", base_listener.local_addr().unwrap());
        let external_listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let external = format!("http://{}", external_listener.local_addr().unwrap());
        let base_server = serve_once(base_listener, true);
        let external_server = serve_once(external_listener, false);
        let provider = Provider::new(
            Settings {
                base_url: format!("{base}/v1"),
                ..Settings::default()
            },
            "test-key".into(),
        )
        .unwrap();

        provider
            .download(&format!("{base}/protected"))
            .await
            .unwrap()
            .bytes()
            .await
            .unwrap();
        provider
            .download(&format!("{external}/public"))
            .await
            .unwrap()
            .bytes()
            .await
            .unwrap();
        base_server.join().unwrap();
        external_server.join().unwrap();
    }

    #[test]
    fn profile_request_vars_merge_video_roles_and_infer_resolution() {
        let request = Request {
            request_id: None,
            model: "MACC-sd2.6-flash-1080".into(),
            prompt: "镜头推进".into(),
            temperature: 0.7,
            size: "9:16".into(),
            duration: 8,
            reference: Some("https://example.test/reference".into()),
            references: vec![(MediaKind::Audio, "https://example.test/audio".into())],
            first: Some("https://example.test/first".into()),
            last: Some("https://example.test/last".into()),
        };
        let vars = Provider::request_vars(&request);
        assert_eq!(vars["resolution"], "1080p");
        assert_eq!(
            vars["media"],
            serde_json::json!([
                {"type":"reference_image","url":"https://example.test/reference"},
                {"type":"first_frame","url":"https://example.test/first"},
                {"type":"last_frame","url":"https://example.test/last"},
                {"type":"audio","url":"https://example.test/audio"}
            ])
        );
    }
}
