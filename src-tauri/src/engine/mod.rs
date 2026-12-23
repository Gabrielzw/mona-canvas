mod files;
mod graph;
pub(crate) use graph::restored_fingerprints;
pub use graph::Review;
pub mod store;
#[cfg(test)]
mod tests;
use crate::{
    config::{AppError, AppResult, DataPaths},
    db::Database,
    media::MediaKind,
    providers::{
        AudioProvider, ChatProvider, ImageProvider, Kind, Provider, Reply, Request, VideoProvider,
    },
};
use graph::{Job, MediaSource};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};
use store::{Readiness, Task};
use tokio::sync::Notify;
use tokio_util::sync::CancellationToken;

pub struct Queue {
    _workspace_lock: std::fs::File,
    db: Database,
    paths: DataPaths,
    notify: Arc<Notify>,
    running: Mutex<HashMap<String, (String, CancellationToken)>>,
    publish: Box<dyn Fn(Task) + Send + Sync>,
}

impl Drop for Queue {
    fn drop(&mut self) {
        self.notify.notify_one();
    }
}

impl Queue {
    #[cfg(test)]
    fn start(
        db: Database,
        paths: DataPaths,
        publish: impl Fn(Task) + Send + Sync + 'static,
    ) -> AppResult<Arc<Self>> {
        let lock = crate::workspace::lock(&paths.data_root)?;
        Self::start_locked(db, paths, lock, publish)
    }

    pub(crate) fn start_locked(
        db: Database,
        paths: DataPaths,
        workspace_lock: std::fs::File,
        publish: impl Fn(Task) + Send + Sync + 'static,
    ) -> AppResult<Arc<Self>> {
        db.recover()?;
        let notify = Arc::new(Notify::new());
        let queue = Arc::new(Self {
            _workspace_lock: workspace_lock,
            db,
            paths,
            notify: notify.clone(),
            running: Mutex::default(),
            publish: Box::new(publish),
        });
        let weak = Arc::downgrade(&queue);
        tauri::async_runtime::spawn(async move {
            while let Some(q) = weak.upgrade() {
                let result = q.dispatch();
                drop(q);
                if let Err(err) = result {
                    log::error!("调度失败: {err}");
                    tokio::time::sleep(Duration::from_secs(5)).await;
                } else {
                    notify.notified().await;
                }
            }
        });
        Ok(queue)
    }

    fn emit(&self, id: &str) {
        if let Ok(mut task) = self.db.task(id) {
            if task.status == "succeeded" {
                task.output = self
                    .db
                    .output_page(&task.project_id, Some(&task.node_id), i64::MAX, Some(id))
                    .ok()
                    .and_then(|mut rows| rows.pop());
            }
            (self.publish)(task);
        }
    }

    pub fn run(&self, project: &str, node: &str, downstream: bool) -> AppResult<usize> {
        let canvas = self.db.get_project(project)?;
        let plans = graph::plan_sites(
            &canvas.canvas_json,
            &[node.into()],
            downstream,
            &self.db.models()?,
            &self.db.read_outputs(project, true)?,
            &self.db.cards()?,
        )?;
        self.submit(project, plans, None)
    }

    pub fn review(&self, project: &str) -> AppResult<Review> {
        graph::review(
            &self.db.get_project(project)?.canvas_json,
            &self.db.models()?,
            &self.db.read_outputs(project, true)?,
            &self.db.cards()?,
        )
    }

    pub fn run_group(
        &self,
        project: &str,
        members: &[String],
        skip_completed: bool,
        revision: Option<&str>,
    ) -> AppResult<usize> {
        let raw = self.db.get_project(project)?.canvas_json;
        let outputs = self.db.read_outputs(project, true)?;
        let sites = self.db.models()?;
        let cards = self.db.cards()?;
        let review = graph::review(&raw, &sites, &outputs, &cards)?;
        if revision.is_some_and(|id| id != review.revision) {
            return Err(AppError::Ai("清单已变化，请重新核对任务与费用".into()));
        }
        let members: Vec<_> = members
            .iter()
            .filter(|id| match review.states.get(*id) {
                Some(&"locked") => false,
                Some(&"fresh") => !skip_completed,
                _ => true,
            })
            .cloned()
            .collect();
        let plans = graph::plan_sites(&raw, &members, false, &sites, &outputs, &cards)?;
        self.submit(project, plans, Some((&raw, &outputs)))
    }

    pub fn compare(
        &self,
        project: &str,
        node: &str,
        choices: &[(String, String)],
    ) -> AppResult<usize> {
        if !(2..=8).contains(&choices.len())
            || choices
                .iter()
                .collect::<std::collections::HashSet<_>>()
                .len()
                != choices.len()
        {
            return Err(AppError::Ai("请选择 2–8 个不同的模型".into()));
        }
        let mut doc: serde_json::Value =
            serde_json::from_str(&self.db.get_project(project)?.canvas_json)?;
        let index = doc["nodes"]
            .as_array()
            .and_then(|nodes| {
                nodes.iter().position(|n| {
                    n["id"] == node && matches!(n["type"].as_str(), Some("llm" | "image" | "video"))
                })
            })
            .ok_or_else(|| AppError::Ai("请选择生成节点".into()))?;
        let sites = self.db.models()?;
        let outputs = self.db.read_outputs(project, true)?;
        let cards = self.db.cards()?;
        let batch = uuid::Uuid::new_v4().to_string();
        let mut plans = vec![];
        for (slot, (site, model)) in choices.iter().enumerate() {
            if site.is_empty() || model.trim().is_empty() {
                return Err(AppError::Ai("请选择服务商和模型".into()));
            }
            let data = &mut doc["nodes"][index]["data"];
            data["providerId"] = site.clone().into();
            data["model"] = model.clone().into();
            data["count"] = 1.into();
            let mut plan = graph::plan_sites(
                &doc.to_string(),
                &[node.into()],
                false,
                &sites,
                &outputs,
                &cards,
            )?
            .remove(0);
            plan.job.batch = Some(graph::Batch {
                comparison: true,
                id: batch.clone(),
                slot: slot as u8,
                count: choices.len() as u8,
            });
            plans.push(plan);
        }
        self.submit(project, plans, None)
    }

    fn submit(
        &self,
        project: &str,
        plans: Vec<graph::Plan>,
        reviewed: Option<(&str, &[store::Output])>,
    ) -> AppResult<usize> {
        let mut checked = std::collections::HashSet::new();
        for plan in &plans {
            let chat = plan.job.kind == Kind::Llm;
            let id = &plan.job.settings.id;
            if plan.job.frame.is_none() && checked.insert((id, chat)) {
                self.db.site(id)?.key(chat, plan.job.url(), None)?;
            }
        }
        self.db.enqueue_checked(project, &plans, None, reviewed)?;
        for p in &plans {
            self.emit(&p.id);
        }
        self.notify.notify_one();
        Ok(plans.len())
    }

    pub fn cancel(&self, id: &str) -> AppResult<()> {
        self.db.stop(id, None, false)?;
        if let Some((_, token)) = self.running.lock().unwrap().get(id) {
            token.cancel();
        }
        self.emit(id);
        self.notify.notify_one();
        Ok(())
    }

    pub fn retry(&self, id: &str, query_original: bool) -> AppResult<()> {
        let new_id = self.db.retry(id, query_original)?;
        self.emit(&new_id);
        self.notify.notify_one();
        Ok(())
    }

    pub fn retry_selected(&self, project: &str, ids: &[String]) -> AppResult<usize> {
        self.submit(project, self.db.retry_selected(project, ids)?, None)
    }

    pub fn set_paused(&self, project: &str, paused: bool) -> AppResult<()> {
        self.db.set_paused(project, paused)?;
        self.notify.notify_one();
        Ok(())
    }

    fn dispatch(self: &Arc<Self>) -> AppResult<()> {
        // Older queues can list a dependant before its parent. Revisit waiters
        // only when this pass has made a terminal change.
        while self.dispatch_pass()? {}
        Ok(())
    }

    fn dispatch_pass(self: &Arc<Self>) -> AppResult<bool> {
        let mut waiting = false;
        let mut failed = false;
        for t in self.db.tasks(None)? {
            let mut active = self.running.lock().unwrap();
            if active.contains_key(&t.id) {
                continue;
            }
            let job = match self.db.job(&t.id) {
                Ok(job) => job,
                Err(_) => {
                    self.db.stop(&t.id, Some("任务参数损坏"), false)?;
                    failed = true;
                    self.emit(&t.id);
                    continue;
                }
            };
            match self.db.readiness(&job)? {
                Readiness::Waiting => {
                    waiting = true;
                    continue;
                }
                Readiness::Blocked => {
                    self.db
                        .stop(&t.id, Some("上游失败或取消，请从上游重新运行"), false)?;
                    failed = true;
                    self.emit(&t.id);
                    continue;
                }
                Readiness::Ready => (),
            }
            if active
                .values()
                .filter(|(site, _)| site == job.url())
                .count()
                >= job.settings.concurrency
            {
                continue;
            }
            if t.status == "pending" && t.external.is_none() && !self.db.claim(&t.id)? {
                continue;
            }
            let token = CancellationToken::new();
            active.insert(t.id.clone(), (job.url().into(), token.clone()));
            let queue = self.clone();
            tauri::async_runtime::spawn(async move {
                let result = tokio::select! {
                    biased;
                    _ = token.cancelled() => Ok(()),
                    result = queue.execute(&t, &job, token.clone()) => result,
                };
                if let Err(err) = result {
                    if let Err(e) = queue.db.stop(&t.id, Some(&err.to_string()), false) {
                        log::error!("任务状态保存失败: {e}");
                    }
                }
                queue.emit(&t.id);
                queue.running.lock().unwrap().remove(&t.id);
                queue.notify.notify_one();
            });
        }
        Ok(waiting && failed)
    }

    fn media_path(
        &self,
        t: &Task,
        source: &MediaSource,
        media: MediaKind,
    ) -> AppResult<std::path::PathBuf> {
        if let MediaSource::Global(id) = source {
            return crate::commands::library::source(&self.paths, &self.db, None, id).map(|s| s.0);
        }
        let path = self
            .db
            .media_path(&t.project_id, source, media.name())?
            .canonicalize()?;
        if !path.starts_with(self.paths.project_root(&t.project_id)?.canonicalize()?) {
            return Err(AppError::Ai("素材不在当前项目内".into()));
        }
        Ok(path)
    }

    async fn picture(
        &self,
        p: &Provider,
        t: &Task,
        kind: Kind,
        pic: &Option<MediaSource>,
    ) -> AppResult<Option<String>> {
        let Some(pic) = pic else { return Ok(None) };
        let path = self.media_path(t, pic, MediaKind::Image)?;
        Ok(Some(p.prepare_media(&path, kind, MediaKind::Image).await?))
    }

    async fn execute(&self, t: &Task, job: &Job, token: CancellationToken) -> AppResult<()> {
        if let Some((video, mode)) = &job.frame {
            let dirs = self.paths.ensure_project_dirs(&t.project_id)?;
            let src = self.media_path(t, video, MediaKind::Video)?;
            self.db.advance(&t.id, "submitting", -1, None)?;
            self.emit(&t.id);
            let mode = *mode;
            let files = files::Files {
                path: dirs.outputs.join(format!("{}.png", t.id)),
                thumb: Some(dirs.thumbnails.join(format!("{}.jpg", t.id))),
                text: None,
                committed: false,
            };
            let mut result = tauri::async_runtime::spawn_blocking(move || -> AppResult<_> {
                // Clear a possibly incomplete frame from a previous interrupted attempt.
                if files.path.exists() {
                    std::fs::remove_file(&files.path)?;
                }
                crate::media::ffmpeg::extract(&src, &files.path, mode, &token)?;
                crate::media::generate_image_thumbnail(&files.path, files.thumb.as_ref().unwrap())
                    .map_err(AppError::Ai)?;
                Ok(files)
            })
            .await
            .map_err(|e| AppError::Internal(e.to_string()))??;
            self.db.finish(
                t,
                job,
                "",
                &result.path.to_string_lossy(),
                result.thumb.as_ref().and_then(|v| v.to_str()),
                None,
            )?;
            result.committed = true;
            return Ok(());
        }
        let saved = self.db.site(&job.settings.id)?;
        let key = saved.key(job.kind == Kind::Llm, job.url(), None)?;
        let needs_storage = t.external.is_none()
            && (job.reference.is_some()
                || job.first.is_some()
                || job.last.is_some()
                || !job.references.is_empty());
        let storage = if needs_storage {
            let storage_info = self.db.asset_storage()?;
            if storage_info.settings.endpoint.is_empty() {
                None
            } else {
                let credentials = self.db.asset_storage_credentials()?.ok_or_else(|| {
                    AppError::Ai("素材库已填写 R2 端点，但 Access Key 凭据未完整保存".into())
                })?;
                Some((storage_info.settings, credentials))
            }
        } else {
            None
        };
        let provider = Provider::new_with_storage(job.settings.clone(), key, storage)?;
        let result = self.process(t, job, &provider).await;
        provider.cleanup_uploads().await;
        result
    }

    async fn process(&self, t: &Task, job: &Job, p: &Provider) -> AppResult<()> {
        let advance = |status, progress, external: Option<&str>| -> AppResult<()> {
            self.db.advance(&t.id, status, progress, external)?;
            self.emit(&t.id);
            Ok(())
        };
        let mut prompt = job.prompt.render(&|id| self.db.text(&t.project_id, id))?;
        prompt.push_str(&job.card_context);
        if prompt.trim().is_empty() {
            return Err(AppError::Ai("提示词不能为空".into()));
        }
        let mut reply = if let Some(id) = &t.external {
            Reply::Submitted(id.clone())
        } else {
            advance("submitting", -1, None)?;
            let mut references = Vec::with_capacity(job.references.len());
            for (media, source) in &job.references {
                let path = self.media_path(t, source, *media)?;
                references.push((*media, p.prepare_media(&path, job.kind, *media).await?));
            }
            let input = Request {
                request_id: Some(t.id.clone()),
                model: job.model.clone(),
                prompt: prompt.clone(),
                temperature: job.temperature,
                size: job.size.clone(),
                duration: job.duration,
                reference: self.picture(p, t, job.kind, &job.reference).await?,
                references,
                first: self.picture(p, t, job.kind, &job.first).await?,
                last: self.picture(p, t, job.kind, &job.last).await?,
            };
            match job.kind {
                Kind::Llm => p.chat(&input).await?,
                Kind::Image => p.image(&input).await?,
                Kind::Video => p.video(&input).await?,
                Kind::Audio => p.audio(&input).await?,
            }
        };
        if let Reply::Submitted(ref remote) = reply {
            if t.external.is_none() {
                self.db.submitted(&t.id, remote, p.charge())?;
                self.emit(&t.id);
            } else {
                advance("polling", t.progress.map_or(-1, i16::from), Some(remote))?;
            }
            let delay = Duration::from_secs(
                if job.kind == Kind::Video && job.settings.adapter == "aihuw" {
                    20
                } else if job.kind == Kind::Video {
                    9
                } else {
                    5
                },
            );
            let mut failures = 0;
            let mut immediate = t.external.is_some();
            let deadline = tokio::time::Instant::now() + Duration::from_secs(7200);
            reply = loop {
                if tokio::time::Instant::now() > deadline {
                    return Err(AppError::Ai("轮询超时，可继续查询原任务".into()));
                }
                if !immediate {
                    tokio::time::sleep(delay * (1 + failures)).await;
                }
                immediate = false;
                match p.poll(job.kind, remote).await {
                    Ok(Reply::Waiting(value)) => {
                        failures = 0;
                        advance("polling", value.map_or(-1, i16::from), None)?;
                    }
                    Ok(result) => break result,
                    Err(_) if failures < 3 => failures += 1,
                    Err(err) => return Err(err),
                }
            };
        }
        if let Reply::Rejected(reason) = reply {
            return self.db.stop(&t.id, Some(&reason), true);
        }
        advance("downloading", -1, None)?;
        if let Err(e) = self.db.record_usage(
            job.usage_id.as_deref().unwrap_or(&t.id),
            &t.project_id,
            &job.settings,
            &job.model,
            job.settings.estimate(
                job.kind,
                &job.model,
                job.duration,
                job.references
                    .iter()
                    .any(|(m, _)| *m == crate::media::MediaKind::Video),
            ),
            p.charge().or_else(|| job.submitted_charge.clone()),
        ) {
            log::warn!("费用记录失败：{e}");
        }
        let dirs = self.paths.ensure_project_dirs(&t.project_id)?;
        let mut result = files::save(p, dirs, &t.id, job.kind, reply).await?;
        self.db.finish(
            t,
            job,
            &prompt,
            &result.path.to_string_lossy(),
            result.thumb.as_ref().and_then(|v| v.to_str()),
            result.text.as_deref(),
        )?;
        result.committed = true;
        Ok(())
    }
}
