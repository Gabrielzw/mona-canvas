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
pub fn retry_task(queue: State<'_, Arc<Queue>>, id: String) -> AppResult<()> {
    let _gate = super::updater::submission_guard()?;
    queue.retry(&id)
}

#[tauri::command]
pub fn list_outputs(state: State<'_, AppState>, project_id: String) -> AppResult<Vec<Output>> {
    state.db.outputs(&project_id)
}

#[tauri::command]
pub fn select_output(state: State<'_, AppState>, project_id: String, id: String) -> AppResult<()> {
    state.db.select_output(&project_id, &id)
}
