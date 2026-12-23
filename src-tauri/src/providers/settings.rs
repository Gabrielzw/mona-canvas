use super::catalog::Catalog;
use crate::{
    config::{AppError, AppResult},
    db::Database,
    security,
};
use reqwest::Url;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct ModelRule {
    pub price: Option<f64>,
    pub ratios: Option<Vec<String>>,
    pub durations: Option<Vec<u32>>,
    pub no_temperature: bool,
}

fn primary() -> String {
    "primary".into()
}
fn default_name() -> String {
    "主站".into()
}
fn currency() -> String {
    "CNY".into()
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Settings {
    #[serde(default = "primary")]
    pub id: String,
    #[serde(default = "default_name")]
    pub name: String,
    #[serde(default = "currency")]
    pub currency: String,
    #[serde(default)]
    pub rules: std::collections::BTreeMap<String, ModelRule>,
    #[serde(default)]
    pub favorites: Vec<String>,
    #[serde(default)]
    pub models: Vec<String>,
    #[serde(default)]
    pub chat_models: Vec<String>,
    #[serde(default, skip_serializing_if = "Catalog::is_empty")]
    pub catalog: Catalog,
    #[serde(default, skip_serializing_if = "Catalog::is_empty")]
    pub chat_catalog: Catalog,
    pub base_url: String,
    pub chat_url: String,
    pub llm: String,
    pub image: String,
    #[serde(default)]
    pub image_limits: std::collections::BTreeMap<String, u8>,
    #[serde(default)]
    pub reference_limits: std::collections::BTreeMap<String, u8>,
    pub video: String,
    #[serde(default)]
    pub audio: String,
    pub concurrency: usize,
    #[serde(default)]
    pub adapter: String,
    #[serde(default)]
    pub protocol_profile: Option<String>,
    pub jik: bool,
    pub video_path: String,
    pub poll_path: String,
    pub id_field: String,
    pub status_field: String,
    pub result_field: String,
    #[serde(default = "default_audio_path")]
    pub audio_path: String,
}

fn default_audio_path() -> String {
    "audio/speech".into()
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            id: primary(),
            name: default_name(),
            currency: currency(),
            rules: Default::default(),
            favorites: vec![],
            models: vec![],
            chat_models: vec![],
            catalog: Catalog::default(),
            chat_catalog: Catalog::default(),
            base_url: "https://gzydjh.top/v1".into(),
            chat_url: String::new(),
            llm: String::new(),
            image: "image-2.5-1K".into(),
            image_limits: Default::default(),
            reference_limits: Default::default(),
            video: "seedance-2.5-flash-480".into(),
            audio: String::new(),
            concurrency: 2,
            adapter: "jik".into(),
            protocol_profile: None,
            jik: true,
            video_path: "videos".into(),
            poll_path: "videos/{id}".into(),
            id_field: "/task_id".into(),
            status_field: "/status".into(),
            result_field: "/video_url".into(),
            audio_path: default_audio_path(),
        }
    }
}

fn normalize(raw: &str) -> AppResult<String> {
    let invalid = || {
        AppError::Ai("请输入 HTTPS 接口根地址（不含账号、查询参数或片段），本机可用 HTTP".into())
    };
    let mut url = Url::parse(raw.trim()).map_err(|_| invalid())?;
    if !valid_origin(&url) || url.query().is_some() || url.fragment().is_some() {
        return Err(invalid());
    }
    if url.path() == "/" {
        url.set_path("/v1");
    }
    Ok(url.as_str().trim_end_matches('/').to_owned())
}

pub fn valid_origin(url: &Url) -> bool {
    url.has_host()
        && url.username().is_empty()
        && url.password().is_none()
        && (url.scheme() == "https"
            || (url.scheme() == "http"
                && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))))
}

impl Settings {
    pub fn validate(&mut self) -> AppResult<()> {
        if self.adapter.trim().is_empty() {
            self.adapter = if self.jik { "jik" } else { "openai-compatible" }.into();
        }
        if !matches!(
            self.adapter.as_str(),
            "jik" | "openai-compatible" | "aihuw" | "profile"
        ) {
            return Err(AppError::Ai("不支持的协议适配器".into()));
        }
        self.jik = self.adapter == "jik";
        if self.adapter == "profile" {
            let raw = self
                .protocol_profile
                .as_deref()
                .ok_or_else(|| AppError::Ai("请导入协议 JSON 文件".into()))?;
            let profile: super::protocol::ProtocolProfile =
                serde_json::from_str(raw).map_err(|_| AppError::Ai("协议 JSON 无法解析".into()))?;
            profile.validate()?;
        }
        if (self.id != "primary" && Uuid::parse_str(&self.id).is_err())
            || self.name.trim().is_empty()
            || self.name.len() > 160
            || !matches!(self.currency.as_str(), "CNY" | "USD" | "EUR" | "积分")
        {
            return Err(AppError::Ai("请检查服务商名称和计费单位".into()));
        }
        for rule in self.rules.values() {
            if rule.price.is_some_and(|p| !p.is_finite() || p < 0.)
                || rule
                    .durations
                    .iter()
                    .flatten()
                    .any(|v| !(1..=60).contains(v))
                || rule.ratios.iter().flatten().any(|v| {
                    !matches!(
                        v.as_str(),
                        "16:9" | "9:16" | "4:3" | "3:4" | "1:1" | "2:3" | "3:2" | "21:9"
                    )
                })
            {
                return Err(AppError::Ai("请检查模型单价、画幅和时长（1–60 秒）".into()));
            }
        }
        if self.reference_limits.values().any(|limit| *limit > 50) {
            return Err(AppError::Ai("参考图上限应为 0–50 张".into()));
        }
        if self
            .image_limits
            .values()
            .any(|v| !matches!(v, 1 | 2 | 4 | 8))
        {
            return Err(AppError::Ai("每批图片上限应为 1、2、4 或 8 张".into()));
        }
        self.base_url = normalize(&self.base_url)?;
        self.chat_url = if self.chat_url.trim().is_empty() {
            String::new()
        } else {
            normalize(&self.chat_url)?
        };
        for path in [&mut self.video_path, &mut self.poll_path] {
            *path = path.trim().trim_start_matches('/').to_string();
            if path.is_empty()
                || path.contains("..")
                || !path
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || "/_-.{}".contains(c))
            {
                return Err(AppError::Ai("视频端点必须是相对路径".into()));
            }
        }
        if !(1..=8).contains(&self.concurrency)
            || !self.poll_path.contains("{id}")
            || [&self.id_field, &self.status_field, &self.result_field]
                .iter()
                .any(|p| !p.starts_with('/'))
        {
            return Err(AppError::Ai(
                "并发范围 1–8，轮询路径需包含 {id}，响应字段使用 / 开头的 JSON Pointer".into(),
            ));
        }
        Ok(())
    }
    pub fn url(&self, chat: bool) -> &str {
        if chat && !self.chat_url.is_empty() {
            &self.chat_url
        } else {
            &self.base_url
        }
    }
}

#[derive(Default, Serialize, Deserialize)]
pub struct Saved {
    pub settings: Settings,
    key_ref: String,
    chat_ref: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicSettings {
    settings: Settings,
    has_key: bool,
    has_chat_key: bool,
}

impl Saved {
    pub(crate) fn template_secrets(&self) -> AppResult<Vec<String>> {
        Ok([
            security::read(&self.key_ref)?,
            security::read(&self.chat_ref)?,
        ]
        .into_iter()
        .flatten()
        .filter(|s| !s.is_empty())
        .collect())
    }

    pub fn public(&self) -> AppResult<PublicSettings> {
        Ok(PublicSettings {
            settings: self.settings.clone(),
            has_key: security::read(&self.key_ref)?.is_some(),
            has_chat_key: security::read(&self.chat_ref)?.is_some(),
        })
    }
    pub fn key(&self, chat: bool, url: &str, draft: Option<&str>) -> AppResult<String> {
        if let Some(key) = draft.map(str::trim).filter(|k| !k.is_empty()) {
            return Ok(key.into());
        }
        let separate = chat && !self.settings.chat_url.is_empty();
        if url == self.settings.url(chat) {
            if let Some(key) = security::read(if separate {
                &self.chat_ref
            } else {
                &self.key_ref
            })? {
                return Ok(key);
            }
        }
        Err(AppError::Ai("请在设置中为此地址填写 API Key".into()))
    }
}

fn load(conn: &rusqlite::Connection, id: &str) -> AppResult<Saved> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT config_json FROM provider_configs WHERE id=?1",
            [id],
            |r| r.get(0),
        )
        .optional()?;
    Ok(match raw {
        Some(text) => {
            let mut saved: Saved = serde_json::from_str(&text)?;
            saved.settings.hydrate_catalog();
            saved
        }
        None if id == "primary" => Saved::default(),
        None => return Err(AppError::Ai("服务商未配置，请重新选择".into())),
    })
}

impl Database {
    pub fn provider(&self) -> AppResult<Saved> {
        self.site("primary")
    }
    pub fn site(&self, id: &str) -> AppResult<Saved> {
        load(&self.conn.lock().unwrap(), id)
    }
    pub fn sites(&self) -> AppResult<Vec<Saved>> {
        let conn = self.conn.lock().unwrap();
        let mut sites = vec![load(&conn, "primary")?];
        let mut query =
            conn.prepare("SELECT id FROM provider_configs WHERE id!='primary' ORDER BY name,id")?;
        for id in query.query_map([], |r| r.get::<_, String>(0))? {
            sites.push(load(&conn, &id?)?);
        }
        Ok(sites)
    }
    pub fn models(&self) -> AppResult<Vec<Settings>> {
        Ok(self.sites()?.into_iter().map(|v| v.settings).collect())
    }

    // None keeps the credential for an unchanged URL; an empty string explicitly removes it.
    pub fn save_provider(
        &self,
        mut settings: Settings,
        key: Option<String>,
        chat_key: Option<String>,
    ) -> AppResult<PublicSettings> {
        settings.validate()?;
        let conn = self.conn.lock().unwrap();
        let old = match load(&conn, &settings.id) {
            Err(AppError::Ai(_)) => Saved::default(),
            other => other?,
        };
        let mut created = Vec::new();
        let mut replace =
            |previous: &str, changed: bool, value: Option<String>| -> AppResult<String> {
                match value {
                    None if !changed => Ok(previous.to_owned()),
                    Some(k) if !k.trim().is_empty() => {
                        if k.trim().chars().any(char::is_whitespace) {
                            return Err(AppError::Ai("密钥不能包含空白字符".into()));
                        }
                        let id = Uuid::new_v4().to_string();
                        security::write(&id, k.trim())?;
                        created.push(id.clone());
                        Ok(id)
                    }
                    _ => Ok(String::new()),
                }
            };
        let result = (|| {
            let key_ref = replace(
                &old.key_ref,
                old.settings.base_url != settings.base_url,
                key,
            )?;
            let chat_ref = if settings.chat_url.is_empty() {
                String::new()
            } else {
                replace(
                    &old.chat_ref,
                    old.settings.chat_url != settings.chat_url,
                    chat_key,
                )?
            };
            let saved = Saved {
                settings,
                key_ref,
                chat_ref,
            };
            let s = &saved.settings;
            conn.execute(
                "INSERT OR REPLACE INTO provider_configs
              (id,name,kind,adapter_type,base_url,default_model,config_json,updated_at)
              VALUES (?6,?7,'image',?1,?2,?3,?4,?5)",
                params![
                    if s.jik { "jik" } else { "compatible" },
                    s.base_url,
                    s.image,
                    serde_json::to_string(&saved)?,
                    chrono::Utc::now().to_rfc3339(),
                    s.id,
                    s.name
                ],
            )?;
            Ok::<_, AppError>(saved)
        })();
        let saved = result.inspect_err(|_| {
            for id in &created {
                let _ = security::remove(id);
            }
        })?;
        for (prev, next) in [
            (&old.key_ref, &saved.key_ref),
            (&old.chat_ref, &saved.chat_ref),
        ] {
            if prev != next {
                security::remove(prev)?;
            }
        }
        saved.public()
    }
}
