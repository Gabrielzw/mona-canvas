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
    #[serde(default)]
    pub r2_endpoint: String,
    #[serde(default)]
    pub r2_bucket: String,
    #[serde(default = "default_r2_region")]
    pub r2_region: String,
    #[serde(default = "default_r2_url_ttl_minutes")]
    pub r2_url_ttl_minutes: u32,
    pub concurrency: usize,
    #[serde(default)]
    pub adapter: String,
    #[serde(default = "auto_aihuw_line")]
    pub aihuw_line: String,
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

fn auto_aihuw_line() -> String {
    "auto".into()
}

fn default_audio_path() -> String {
    "audio/speech".into()
}

fn default_r2_region() -> String {
    "auto".into()
}

fn default_r2_url_ttl_minutes() -> u32 {
    24 * 60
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
            r2_endpoint: String::new(),
            r2_bucket: String::new(),
            r2_region: default_r2_region(),
            r2_url_ttl_minutes: default_r2_url_ttl_minutes(),
            concurrency: 2,
            adapter: "jik".into(),
            aihuw_line: auto_aihuw_line(),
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
        if !matches!(
            self.aihuw_line.as_str(),
            "auto" | "mcmb" | "qqjy" | "xgxg" | "sjnw" | "zrst" | "ayou" | "xisi" | "daa"
        ) {
            return Err(AppError::Ai("请选择受支持的 AIHUW 视频线路".into()));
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
        let has_r2_config = !self.r2_endpoint.trim().is_empty()
            || !self.r2_bucket.trim().is_empty()
            || self.r2_region.trim() != "auto";
        if has_r2_config {
            if self.r2_endpoint.trim().is_empty()
                || self.r2_bucket.trim().is_empty()
                || !(3..=63).contains(&self.r2_bucket.len())
                || !self
                    .r2_bucket
                    .bytes()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || b".-".contains(&c))
                || self.r2_bucket.starts_with(['.', '-'])
                || self.r2_bucket.ends_with(['.', '-'])
                || self.r2_bucket.contains("..")
                || self.r2_region.trim().is_empty()
                || self
                    .r2_region
                    .chars()
                    .any(|c| !c.is_ascii_alphanumeric() && !"-".contains(c))
            {
                return Err(AppError::Ai(
                    "请检查 R2 端点、桶名和区域；桶名使用 3–63 位小写字母、数字、点或连字符".into(),
                ));
            }
            let endpoint = Url::parse(self.r2_endpoint.trim())
                .map_err(|_| AppError::Ai("请输入有效的 R2 S3 API 端点".into()))?;
            if !valid_origin(&endpoint)
                || endpoint.scheme() != "https"
                || endpoint.path() != "/"
                || endpoint.query().is_some()
                || endpoint.fragment().is_some()
            {
                return Err(AppError::Ai("R2 端点必须是 HTTPS 根地址".into()));
            }
            self.r2_endpoint = endpoint.as_str().trim_end_matches('/').to_owned();
            self.r2_region = self.r2_region.trim().to_owned();
            if !(360..=10_080).contains(&self.r2_url_ttl_minutes) {
                return Err(AppError::Ai(
                    "R2 临时链接有效期应为 6 小时至 7 天，以覆盖视频排队时间".into(),
                ));
            }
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
    #[serde(default)]
    r2_access_ref: String,
    #[serde(default)]
    r2_secret_ref: String,
}

#[derive(Clone)]
pub struct R2Credentials {
    pub access_key_id: String,
    pub secret_access_key: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct AssetStorageSettings {
    pub endpoint: String,
    pub bucket: String,
    pub region: String,
    pub url_ttl_minutes: u32,
}

impl Default for AssetStorageSettings {
    fn default() -> Self {
        Self {
            endpoint: String::new(),
            bucket: String::new(),
            region: default_r2_region(),
            url_ttl_minutes: default_r2_url_ttl_minutes(),
        }
    }
}

#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct SavedAssetStorage {
    settings: AssetStorageSettings,
    access_ref: String,
    secret_ref: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicAssetStorage {
    pub settings: AssetStorageSettings,
    pub has_credentials: bool,
}

impl AssetStorageSettings {
    pub fn validate(&mut self) -> AppResult<()> {
        if self.endpoint.trim().is_empty() && self.bucket.trim().is_empty() {
            return Ok(());
        }
        if self.endpoint.trim().is_empty()
            || !(3..=63).contains(&self.bucket.len())
            || !self
                .bucket
                .bytes()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || b".-".contains(&c))
            || self.bucket.starts_with(['.', '-'])
            || self.bucket.ends_with(['.', '-'])
            || self.bucket.contains("..")
            || self.region.trim().is_empty()
            || !(360..=10_080).contains(&self.url_ttl_minutes)
        {
            return Err(AppError::Ai(
                "请检查素材库的 R2 端点、桶名、区域和链接有效期".into(),
            ));
        }
        let endpoint = Url::parse(self.endpoint.trim())
            .map_err(|_| AppError::Ai("请输入有效的 R2 S3 API 端点".into()))?;
        if !valid_origin(&endpoint)
            || endpoint.scheme() != "https"
            || endpoint.path() != "/"
            || endpoint.query().is_some()
            || endpoint.fragment().is_some()
        {
            return Err(AppError::Ai("R2 端点必须是 HTTPS 根地址".into()));
        }
        self.endpoint = endpoint.as_str().trim_end_matches('/').to_owned();
        self.bucket = self.bucket.trim().to_owned();
        self.region = self.region.trim().to_owned();
        Ok(())
    }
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
            security::read(&self.r2_access_ref)?,
            security::read(&self.r2_secret_ref)?,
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
    pub fn r2_credentials(&self) -> AppResult<Option<R2Credentials>> {
        let access_key_id = security::read(&self.r2_access_ref)?.unwrap_or_default();
        let secret_access_key = security::read(&self.r2_secret_ref)?.unwrap_or_default();
        match (access_key_id.is_empty(), secret_access_key.is_empty()) {
            (true, true) => Ok(None),
            (false, false) => Ok(Some(R2Credentials {
                access_key_id,
                secret_access_key,
            })),
            _ => Err(AppError::Ai(
                "R2 凭据未填写完整，请同时保存 Access Key ID 和 Secret Access Key".into(),
            )),
        }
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
    pub fn asset_storage(&self) -> AppResult<PublicAssetStorage> {
        let raw: Option<String> = self
            .conn
            .lock()
            .unwrap()
            .query_row(
                "SELECT value FROM app_settings WHERE key='asset_storage'",
                [],
                |row| row.get(0),
            )
            .optional()?;
        let saved = raw
            .map(|v| serde_json::from_str::<SavedAssetStorage>(&v))
            .transpose()?
            .unwrap_or_else(SavedAssetStorage::default);
        if saved.settings.endpoint.is_empty() {
            if let Ok(legacy) = self.site("primary") {
                let old = &legacy.settings;
                if !old.r2_endpoint.is_empty() && !old.r2_bucket.is_empty() {
                    if let Some(credentials) = legacy.r2_credentials()? {
                        return self.save_asset_storage(
                            AssetStorageSettings {
                                endpoint: old.r2_endpoint.clone(),
                                bucket: old.r2_bucket.clone(),
                                region: old.r2_region.clone(),
                                url_ttl_minutes: old.r2_url_ttl_minutes,
                            },
                            Some(credentials.access_key_id),
                            Some(credentials.secret_access_key),
                        );
                    }
                }
            }
        }
        Ok(PublicAssetStorage {
            settings: saved.settings,
            has_credentials: !saved.access_ref.is_empty()
                && !saved.secret_ref.is_empty()
                && security::read(&saved.access_ref)?.is_some()
                && security::read(&saved.secret_ref)?.is_some(),
        })
    }

    pub fn save_asset_storage(
        &self,
        mut settings: AssetStorageSettings,
        access_key_id: Option<String>,
        secret_access_key: Option<String>,
    ) -> AppResult<PublicAssetStorage> {
        settings.validate()?;
        let conn = self.conn.lock().unwrap();
        let raw: Option<String> = conn
            .query_row(
                "SELECT value FROM app_settings WHERE key='asset_storage'",
                [],
                |row| row.get(0),
            )
            .optional()?;
        let old = raw
            .map(|v| serde_json::from_str::<SavedAssetStorage>(&v))
            .transpose()?
            .unwrap_or_default();
        let configured = !settings.endpoint.is_empty() && !settings.bucket.is_empty();
        if !configured
            && (access_key_id
                .as_deref()
                .is_some_and(|v| !v.trim().is_empty())
                || secret_access_key
                    .as_deref()
                    .is_some_and(|v| !v.trim().is_empty()))
        {
            return Err(AppError::Ai("请先填写素材库的 R2 端点和存储桶".into()));
        }
        let replace = |previous: &str, value: Option<String>| -> AppResult<String> {
            match value {
                None => Ok(previous.to_owned()),
                Some(value) if value.trim().is_empty() => Ok(String::new()),
                Some(value) => {
                    if value.trim().chars().any(char::is_whitespace) {
                        return Err(AppError::Ai("R2 凭据不能包含空白字符".into()));
                    }
                    let reference = Uuid::new_v4().to_string();
                    security::write(&reference, value.trim())?;
                    Ok(reference)
                }
            }
        };
        let (access_ref, secret_ref) = if configured {
            (
                replace(&old.access_ref, access_key_id)?,
                replace(&old.secret_ref, secret_access_key)?,
            )
        } else {
            (String::new(), String::new())
        };
        let saved = SavedAssetStorage {
            settings,
            access_ref,
            secret_ref,
        };
        conn.execute(
            "INSERT OR REPLACE INTO app_settings(key,value,updated_at) VALUES('asset_storage',?1,?2)",
            params![serde_json::to_string(&saved)?, chrono::Utc::now().to_rfc3339()],
        )?;
        for (previous, next) in [
            (&old.access_ref, &saved.access_ref),
            (&old.secret_ref, &saved.secret_ref),
        ] {
            if previous != next && !previous.is_empty() {
                security::remove(previous)?;
            }
        }
        drop(conn);
        self.asset_storage()
    }

    pub fn asset_storage_credentials(&self) -> AppResult<Option<R2Credentials>> {
        let raw: Option<String> = self
            .conn
            .lock()
            .unwrap()
            .query_row(
                "SELECT value FROM app_settings WHERE key='asset_storage'",
                [],
                |row| row.get(0),
            )
            .optional()?;
        let Some(raw) = raw else { return Ok(None) };
        let saved: SavedAssetStorage = serde_json::from_str(&raw)?;
        let access_key_id = security::read(&saved.access_ref)?.unwrap_or_default();
        let secret_access_key = security::read(&saved.secret_ref)?.unwrap_or_default();
        match (access_key_id.is_empty(), secret_access_key.is_empty()) {
            (true, true) => Ok(None),
            (false, false) => Ok(Some(R2Credentials {
                access_key_id,
                secret_access_key,
            })),
            _ => Err(AppError::Ai("素材库 R2 凭据未填写完整".into())),
        }
    }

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
        settings: Settings,
        key: Option<String>,
        chat_key: Option<String>,
    ) -> AppResult<PublicSettings> {
        self.save_provider_with_r2(settings, key, chat_key, None, None)
    }

    pub fn save_provider_with_r2(
        &self,
        mut settings: Settings,
        key: Option<String>,
        chat_key: Option<String>,
        r2_access_key_id: Option<String>,
        r2_secret_access_key: Option<String>,
    ) -> AppResult<PublicSettings> {
        settings.validate()?;
        let conn = self.conn.lock().unwrap();
        let old = match load(&conn, &settings.id) {
            Err(AppError::Ai(_)) => Saved::default(),
            other => other?,
        };
        let has_r2_endpoint = !settings.r2_endpoint.is_empty() && !settings.r2_bucket.is_empty();
        let has_new_r2_credentials = r2_access_key_id
            .as_deref()
            .into_iter()
            .chain(r2_secret_access_key.as_deref())
            .any(|value| !value.trim().is_empty());
        if !has_r2_endpoint && has_new_r2_credentials {
            return Err(AppError::Ai(
                "请先填写 R2 端点和存储桶，再保存访问凭据".into(),
            ));
        }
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
            let (r2_access_ref, r2_secret_ref) = if has_r2_endpoint {
                (
                    replace(&old.r2_access_ref, false, r2_access_key_id)?,
                    replace(&old.r2_secret_ref, false, r2_secret_access_key)?,
                )
            } else {
                (String::new(), String::new())
            };
            let saved = Saved {
                settings,
                key_ref,
                chat_ref,
                r2_access_ref,
                r2_secret_ref,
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
            (&old.r2_access_ref, &saved.r2_access_ref),
            (&old.r2_secret_ref, &saved.r2_secret_ref),
        ] {
            if prev != next {
                security::remove(prev)?;
            }
        }
        saved.public()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn r2_configuration_requires_a_secure_root_endpoint_and_valid_bucket() {
        let valid = Settings {
            r2_endpoint: "https://account-id.r2.cloudflarestorage.com".into(),
            r2_bucket: "mona-canvas-media".into(),
            ..Settings::default()
        };
        assert!(valid.clone().validate().is_ok());

        for (endpoint, bucket) in [
            ("http://r2.example.com", "mona-canvas-media"),
            ("https://r2.example.com/path", "mona-canvas-media"),
            ("https://r2.example.com", "BadBucket"),
            ("https://r2.example.com", "../private"),
        ] {
            let mut settings = Settings {
                r2_endpoint: endpoint.into(),
                r2_bucket: bucket.into(),
                ..Settings::default()
            };
            assert!(settings.validate().is_err(), "{endpoint} / {bucket}");
        }
    }

    #[test]
    fn r2_signed_url_ttl_is_limited_to_s3_presign_range() {
        for ttl in [359, 10_081] {
            let mut settings = Settings {
                r2_endpoint: "https://account-id.r2.cloudflarestorage.com".into(),
                r2_bucket: "mona-canvas-media".into(),
                r2_url_ttl_minutes: ttl,
                ..Settings::default()
            };
            assert!(settings.validate().is_err(), "{ttl}");
        }
    }
}
