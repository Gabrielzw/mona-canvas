use crate::{
    config::{AppError, AppResult},
    engine::{
        store::{Output, Task},
        Queue,
    },
    providers::{
        settings::{AssetStorageSettings, PublicAssetStorage, PublicSettings, Settings},
        ChatProvider, Kind, Probe, Provider, Reply, Request,
    },
    AppState,
};
use std::sync::Arc;
use tauri::State;

#[tauri::command]
pub fn notify_generation(_app: tauri::AppHandle, succeeded: u32, failed: u32) -> AppResult<()> {
    #[cfg(windows)]
    fn toast(id: &str, succeeded: u32, failed: u32) -> windows::core::Result<()> {
        use windows::{
            core::HSTRING,
            Data::Xml::Dom::XmlDocument,
            UI::Notifications::{ToastNotification, ToastNotificationManager},
        };
        let xml = XmlDocument::new()?;
        xml.LoadXml(&HSTRING::from(format!(r#"<toast><visual><binding template="ToastGeneric"><text>Mona Canvas</text><text>任务结束 · 完成 {succeeded} 项，失败 {failed} 项</text></binding></visual><audio silent="true"/></toast>"#)))?;
        ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(id))?
            .Show(&ToastNotification::CreateToastNotification(&xml)?)
    }
    #[cfg(windows)]
    toast(&_app.config().identifier, succeeded, failed)
        .map_err(|e| crate::config::AppError::Internal(e.to_string()))?;
    Ok(())
}

#[tauri::command]
pub fn get_provider(state: State<'_, AppState>) -> AppResult<PublicSettings> {
    state.db.provider()?.public()
}

#[tauri::command]
pub fn list_providers(state: State<'_, AppState>) -> AppResult<Vec<PublicSettings>> {
    state.db.sites()?.iter().map(|site| site.public()).collect()
}

#[tauri::command]
pub fn compare_models(
    queue: State<'_, Arc<Queue>>,
    project_id: String,
    node_id: String,
    choices: Vec<(String, String)>,
) -> AppResult<usize> {
    let _gate = super::updater::submission_guard()?;
    queue.compare(&project_id, &node_id, &choices)
}

#[tauri::command]
pub fn save_provider(
    state: State<'_, AppState>,
    settings: Settings,
    key: Option<String>,
    chat_key: Option<String>,
) -> AppResult<PublicSettings> {
    state.db.save_provider(settings, key, chat_key)
}

#[tauri::command]
pub fn get_asset_storage(state: State<'_, AppState>) -> AppResult<PublicAssetStorage> {
    state.db.asset_storage()
}

#[tauri::command]
pub fn save_asset_storage(
    state: State<'_, AppState>,
    settings: AssetStorageSettings,
    access_key_id: Option<String>,
    secret_access_key: Option<String>,
) -> AppResult<PublicAssetStorage> {
    state
        .db
        .save_asset_storage(settings, access_key_id, secret_access_key)
}

#[tauri::command]
pub async fn test_provider(
    state: State<'_, AppState>,
    mut settings: Settings,
    key: Option<String>,
    chat: bool,
) -> AppResult<Probe> {
    settings.validate()?;
    let key = if let Some(k) = key.filter(|v| !v.trim().is_empty()) {
        k.trim().to_owned()
    } else {
        state
            .db
            .site(&settings.id)?
            .key(chat, settings.url(chat), None)?
    };
    Provider::new(settings, key)?.probe(chat).await
}

#[tauri::command]
pub fn run_node(
    queue: State<'_, Arc<Queue>>,
    project_id: String,
    node_id: String,
    downstream: bool,
) -> AppResult<usize> {
    let _gate = super::updater::submission_guard()?;
    queue.run(&project_id, &node_id, downstream)
}

#[tauri::command]
pub async fn run_group(
    queue: State<'_, Arc<Queue>>,
    project_id: String,
    members: Vec<String>,
    skip_completed: Option<bool>,
    revision: String,
) -> AppResult<usize> {
    let queue = queue.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _gate = super::updater::submission_guard()?;
        queue.run_group(
            &project_id,
            &members,
            skip_completed.unwrap_or(false),
            Some(&revision),
        )
    })
    .await
    .map_err(|err| AppError::Internal(err.to_string()))?
}

#[tauri::command]
pub async fn review_workflow(
    queue: State<'_, Arc<Queue>>,
    project_id: String,
) -> AppResult<crate::engine::Review> {
    let queue = queue.inner().clone();
    tauri::async_runtime::spawn_blocking(move || queue.review(&project_id))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?
}

#[tauri::command]
pub fn lock_output(
    state: State<'_, AppState>,
    project_id: String,
    id: String,
    locked: bool,
) -> AppResult<()> {
    state.db.lock_output(&project_id, &id, locked)
}

#[tauri::command]
pub async fn assist_prompt(
    state: State<'_, AppState>,
    project_id: String,
    prompt: String,
    asset_id: Option<String>,
) -> AppResult<String> {
    if prompt.trim().is_empty() || prompt.len() > 131072 {
        return Err(AppError::InvalidConfig("请输入 128 KB 以内的内容".into()));
    }
    let saved = state.db.provider()?;
    let model = saved.settings.llm.trim().to_owned();
    if model.is_empty() {
        return Err(AppError::Ai("请在设置中填写默认聊天模型".into()));
    }
    if saved
        .settings
        .model_info(Kind::Llm, &model)
        .is_some_and(|m| !m.kind.accepts(Kind::Llm))
    {
        return Err(AppError::Ai("请为提示词助手配置文本模型".into()));
    }
    let key = saved.key(true, saved.settings.url(true), None)?;
    if asset_id.is_some() && saved.settings.reference_limits.get(&model) == Some(&0) {
        return Err(AppError::Ai("默认聊天模型不支持参考图".into()));
    }
    let provider = Provider::new(saved.settings.clone(), key)?;
    let reference = if let Some(id) = asset_id {
        let (path, _, _) =
            super::library::source(&state.data_paths, &state.db, Some(&project_id), &id)?;
        image::image_dimensions(&path)
            .map_err(|_| AppError::Ai("请选择可读取的参考图片".into()))?;
        Some(
            provider
                .prepare_media(&path, Kind::Llm, crate::media::MediaKind::Image)
                .await?,
        )
    } else {
        None
    };
    let request = Request {
        request_id: None,
        model,
        prompt,
        reference,
        temperature: 0.7,
        size: String::new(),
        duration: 0,
        references: vec![],
        first: None,
        last: None,
    };
    match provider.chat(&request).await? {
        Reply::Text(text) if !text.trim().is_empty() => {
            if let Err(e) = state.db.record_usage(
                &uuid::Uuid::new_v4().to_string(),
                &project_id,
                &saved.settings,
                &request.model,
                saved.settings.estimate(Kind::Llm, &request.model, 0, false),
                provider.charge(),
            ) {
                log::warn!("费用记录失败：{e}");
            }
            Ok(text.trim().to_owned())
        }
        _ => Err(AppError::Ai("聊天模型未返回建议，请重试".into())),
    }
}

#[tauri::command]
pub fn queue_paused(state: State<'_, AppState>, project_id: String) -> AppResult<bool> {
    state.db.paused(&project_id)
}

#[tauri::command]
pub fn set_queue_paused(
    queue: State<'_, Arc<Queue>>,
    project_id: String,
    paused: bool,
) -> AppResult<()> {
    queue.set_paused(&project_id, paused)
}

#[tauri::command]
pub fn retry_selected(
    queue: State<'_, Arc<Queue>>,
    project_id: String,
    ids: Vec<String>,
) -> AppResult<usize> {
    let _gate = super::updater::submission_guard()?;
    queue.retry_selected(&project_id, &ids)
}

#[tauri::command]
pub async fn list_tasks(
    state: State<'_, AppState>,
    project_id: String,
    batch_id: Option<String>,
) -> AppResult<Vec<Task>> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || match batch_id {
        Some(id) => db.batch_tasks(&project_id, &id),
        None => db.canvas_tasks(&project_id),
    })
    .await
    .map_err(|err| AppError::Internal(err.to_string()))?
}

#[tauri::command]
pub async fn task_page(
    state: State<'_, AppState>,
    project_id: Option<String>,
    filter: String,
    page: u32,
) -> AppResult<crate::engine::store::TaskPage> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || db.task_page(project_id.as_deref(), &filter, page))
        .await
        .map_err(|err| AppError::Internal(err.to_string()))?
}

#[tauri::command]
pub fn cancel_task(queue: State<'_, Arc<Queue>>, id: String) -> AppResult<()> {
    queue.cancel(&id)
}

#[tauri::command]
pub fn retry_task(queue: State<'_, Arc<Queue>>, id: String, query_original: bool) -> AppResult<()> {
    let _gate = super::updater::submission_guard()?;
    queue.retry(&id, query_original)
}

#[tauri::command]
pub fn remove_output(state: State<'_, AppState>, project_id: String, id: String) -> AppResult<()> {
    state.db.remove_output(&project_id, &id)
}

#[tauri::command]
pub async fn list_outputs(
    state: State<'_, AppState>,
    project_id: String,
    node_id: Option<String>,
    limit: Option<u32>,
) -> AppResult<Vec<Output>> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        db.output_page(
            &project_id,
            node_id.as_deref(),
            i64::from(limit.unwrap_or(8)),
            None,
        )
    })
    .await
    .map_err(|err| AppError::Internal(err.to_string()))?
}

#[tauri::command]
pub fn select_output(state: State<'_, AppState>, project_id: String, id: String) -> AppResult<()> {
    state.db.select_output(&project_id, &id)
}
