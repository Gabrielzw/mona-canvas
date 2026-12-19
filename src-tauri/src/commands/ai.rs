use crate::{
    config::AppResult,
    engine::{
        store::{Output, Task},
        Queue,
    },
    providers::{
        settings::{PublicSettings, Settings},
        Probe, Provider,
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
pub fn save_provider(
    state: State<'_, AppState>,
    settings: Settings,
    key: Option<String>,
    chat_key: Option<String>,
) -> AppResult<PublicSettings> {
    state.db.save_provider(settings, key, chat_key)
}

#[tauri::command]
pub async fn test_provider(
    state: State<'_, AppState>,
    mut settings: Settings,
    key: Option<String>,
    chat: bool,
) -> AppResult<Probe> {
    settings.validate()?;
    let key = state
        .db
        .provider()?
        .key(chat, settings.url(chat), key.as_deref())?;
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
pub fn list_tasks(state: State<'_, AppState>, project_id: String) -> AppResult<Vec<Task>> {
    state.db.tasks(Some(&project_id))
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
pub fn list_outputs(state: State<'_, AppState>, project_id: String) -> AppResult<Vec<Output>> {
    state.db.outputs(&project_id)
}

#[tauri::command]
pub fn select_output(state: State<'_, AppState>, project_id: String, id: String) -> AppResult<()> {
    state.db.select_output(&project_id, &id)
}
