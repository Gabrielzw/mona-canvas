use super::graph::{Batch, Job, MediaSource, Plan, Text};
use crate::{
    config::{AppError, AppResult},
    db::Database,
    providers::Kind,
};
use chrono::Utc;
use rusqlite::{params, OptionalExtension, Row};
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
};
use uuid::Uuid;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: String,
    pub project_id: String,
    pub node_id: String,
    pub status: String,
    pub progress: Option<u8>,
    pub batch: Option<Batch>,
    pub retry_of: Option<String>,
    pub error: Option<String>,
    pub created_at: String,
    pub finished_at: Option<String>,
    pub model: String,
    pub provider_id: String,
    pub title: String,
    pub kind: String,
    #[serde(skip)]
    pub external: Option<String>,
    pub resumable: bool,
    pub archived: bool,
    pub superseded: bool,
    pub seq: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output: Option<Output>,
}

const SELECT: &str =
    "SELECT id,project_id,node_id,status,progress,error_msg,created_at,finished_at,model,
    json_extract(input_json,'$.title'), task_type,external_task_id,
    json_extract(input_json,'$.batch'),json_extract(input_json,'$.retry_of'),COALESCE(json_extract(input_json,'$.settings.id'),'primary'), COALESCE(json_extract(input_json,'$.archived'),0),rowid,
    CASE WHEN status IN ('failed','cancelled') THEN EXISTS(SELECT 1 FROM tasks r WHERE r.project_id=tasks.project_id AND json_extract(r.input_json,'$.retry_of')=tasks.id) ELSE 0 END FROM tasks";
fn task(row: &Row) -> rusqlite::Result<Task> {
    let external: Option<String> = row.get(11)?;
    Ok(Task {
        id: row.get(0)?,
        project_id: row.get(1)?,
        node_id: row.get(2)?,
        status: row.get(3)?,
        progress: u8::try_from(row.get::<_, f64>(4)? as i32).ok(),
        batch: row
            .get::<_, Option<String>>(12)?
            .and_then(|raw| serde_json::from_str(&raw).ok()),
        retry_of: row.get(13)?,
        error: row.get(5)?,
        created_at: row.get(6)?,
        finished_at: row.get(7)?,
        model: row.get(8)?,
        provider_id: row.get(14)?,
        archived: row.get(15)?,
        seq: row.get(16)?,
        superseded: row.get(17)?,
        output: None,
        title: row.get::<_, Option<String>>(9)?.unwrap_or_default(),
        kind: row.get(10)?,
        resumable: external.is_some(),
        external,
    })
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Output {
    pub ordinal: usize,
    pub total: usize,
    pub id: String,
    pub asset_id: Option<String>,
    pub prompt: String,
    pub params: serde_json::Value,
    pub node_id: String,
    pub active: bool,
    pub file_path: String,
    pub thumb_path: Option<String>,
    pub text: Option<String>,
    pub created_at: String,
    pub model: String,
}

pub enum Readiness {
    Ready,
    Waiting,
    Blocked,
}

#[derive(Serialize)]
pub struct ProjectQueue {
    pub id: String,
    pub name: String,
    pub paused: bool,
    pub active: usize,
    pub failed: usize,
}

#[derive(Serialize)]
pub struct TaskPage {
    pub projects: Vec<ProjectQueue>,
    pub rows: Vec<Task>,
    pub total: usize,
}

const RETRYABLE: &str = "status='failed' AND json_extract(input_json,'$.archived') IS NOT 1
    AND NOT EXISTS(SELECT 1 FROM tasks r WHERE r.project_id=tasks.project_id AND json_extract(r.input_json,'$.retry_of')=tasks.id)";

impl Database {
    pub fn task_page(&self, project: Option<&str>, filter: &str, page: u32) -> AppResult<TaskPage> {
        let condition = match filter {
            "all" => "1",
            "active" => "finished_at IS NULL",
            "failed" => RETRYABLE,
            "succeeded" => "status='succeeded'",
            "cancelled" => "status='cancelled'",
            _ => return Err(AppError::Ai("不支持的任务筛选条件".into())),
        };
        let conn = self.conn.lock().unwrap();
        let mut stmt=conn.prepare(&format!("SELECT p.id,p.name,q.project_id IS NOT NULL,
            (SELECT COUNT(*) FROM tasks WHERE project_id=p.id AND finished_at IS NULL),
            (SELECT COUNT(*) FROM tasks WHERE project_id=p.id AND {RETRYABLE})
            FROM projects p LEFT JOIN paused_projects q ON q.project_id=p.id ORDER BY 4 DESC,p.updated_at DESC"))?;
        let projects = stmt
            .query_map([], |r| {
                Ok(ProjectQueue {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    paused: r.get(2)?,
                    active: r.get(3)?,
                    failed: r.get(4)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let scope = if project.is_some() {
            "project_id=?1"
        } else {
            "?1 IS NULL"
        };
        let clause = format!("WHERE {scope} AND {condition}");
        let total = conn.query_row(
            &format!("SELECT COUNT(*) FROM tasks {clause}"),
            [project],
            |r| r.get(0),
        )?;
        let mut stmt = conn.prepare(&format!(
            "{SELECT} {clause} ORDER BY rowid DESC LIMIT 30 OFFSET ?2"
        ))?;
        let rows = stmt
            .query_map(params![project, i64::from(page) * 30], task)?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(TaskPage {
            projects,
            rows,
            total,
        })
    }

    // A canvas needs the current batch per node, including earlier slots after a retry.
    pub fn canvas_tasks(&self, project: &str) -> AppResult<Vec<Task>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt=conn.prepare(&format!("WITH latest AS (
            SELECT max(rowid) AS seq FROM tasks WHERE project_id=?1 GROUP BY node_id
        ) {SELECT} WHERE rowid IN (
            SELECT seq FROM latest UNION
            SELECT rowid FROM tasks WHERE project_id=?1 AND finished_at IS NULL UNION
            SELECT rowid FROM tasks WHERE project_id=?1 AND json_extract(input_json,'$.batch.id') IN (
                SELECT json_extract(input_json,'$.batch.id') FROM tasks WHERE rowid IN (SELECT seq FROM latest)
            )
        ) ORDER BY rowid DESC"))?;
        let rows = stmt
            .query_map([project], task)?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }
    pub fn batch_tasks(&self, project: &str, batch: &str) -> AppResult<Vec<Task>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt=conn.prepare(&format!("{SELECT} WHERE project_id=?1 AND json_extract(input_json,'$.batch.id')=?2 ORDER BY rowid DESC"))?;
        let rows = stmt
            .query_map(params![project, batch], task)?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }
    pub fn tasks(&self, project: Option<&str>) -> AppResult<Vec<Task>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(&format!(
            "{SELECT} WHERE {0} ORDER BY rowid {1}",
            if project.is_some() {
                "project_id=?1"
            } else {
                "finished_at IS NULL AND (status!='pending' OR external_task_id IS NOT NULL
                    OR project_id NOT IN (SELECT project_id FROM paused_projects))"
            },
            if project.is_some() { "DESC" } else { "ASC" }
        ))?;
        let result = stmt
            .query_map(rusqlite::params_from_iter(project), task)?
            .collect::<Result<_, _>>()?;
        Ok(result)
    }

    pub fn task(&self, id: &str) -> AppResult<Task> {
        Ok(self
            .conn
            .lock()
            .unwrap()
            .query_row(&format!("{SELECT} WHERE id=?1"), [id], task)?)
    }

    pub fn job(&self, id: &str) -> AppResult<Job> {
        let raw: String = self.conn.lock().unwrap().query_row(
            "SELECT input_json FROM tasks WHERE id=?1",
            [id],
            |r| r.get(0),
        )?;
        Ok(serde_json::from_str(&raw)?)
    }

    pub fn enqueue(&self, project: &str, plans: &[Plan], resume: Option<&str>) -> AppResult<()> {
        self.enqueue_checked(project, plans, resume, None)
    }

    pub fn enqueue_checked(
        &self,
        project: &str,
        plans: &[Plan],
        resume: Option<&str>,
        reviewed: Option<(&str, &[Output])>,
    ) -> AppResult<()> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        if let Some((raw, outputs)) = reviewed {
            let current: String = tx.query_row(
                "SELECT canvas_json FROM projects WHERE id=?1",
                [project],
                |r| r.get(0),
            )?;
            let mut stmt=tx.prepare("SELECT id,COALESCE(json_extract(params_json,'$.locked'),0) FROM node_outputs WHERE project_id=?1 AND is_active=1")?;
            let flags = stmt
                .query_map([project], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?))
                })?
                .collect::<Result<HashMap<_, _>, _>>()?;
            if current != raw
                || flags.len() != outputs.len()
                || outputs
                    .iter()
                    .any(|o| flags.get(&o.id) != Some(&(o.params["locked"] == true)))
            {
                return Err(AppError::Ai("画布或选定版本已变化，请重新核对清单".into()));
            }
        }
        for p in plans {
            check_unlocked(&tx, project, &p.node)?;
            let batch = p.job.batch.as_ref().map(|b| &b.id);
            if tx.query_row("SELECT EXISTS(SELECT 1 FROM tasks WHERE project_id=?1 AND node_id=?2 AND finished_at IS NULL
                AND (?3 IS NULL OR json_extract(input_json,'$.batch.id') IS NOT ?3))",
                params![project,p.node,batch],|r|r.get::<_,bool>(0))? {return Err(AppError::Ai("节点已有任务，请等待完成或先取消".into()));}
            if let Some(original) = &p.job.retry_of {
                if tx.query_row("SELECT EXISTS(SELECT 1 FROM tasks WHERE project_id=?1 AND json_extract(input_json,'$.retry_of')=?2)",
                    params![project,original], |r| r.get::<_,bool>(0))? {
                    return Err(AppError::Ai("该任务已经重试，请查看最新一次记录".into()));
                }
            }
            tx.execute("INSERT INTO tasks(id,project_id,node_id,provider,model,task_type,status,input_json,created_at,external_task_id,progress)
                VALUES (?1,?2,?3,?4,?5,?6,'pending',?7,?8,?9,-1)",params![p.id,project,p.node,p.job.url(),p.job.model,if p.job.frame.is_some() {"frame"} else {p.job.kind.name()},serde_json::to_string(&p.job)?,Utc::now().to_rfc3339(),resume])?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn paused(&self, project: &str) -> AppResult<bool> {
        Ok(self.conn.lock().unwrap().query_row(
            "SELECT EXISTS(SELECT 1 FROM paused_projects WHERE project_id=?1)",
            [project],
            |r| r.get(0),
        )?)
    }

    pub fn set_paused(&self, project: &str, paused: bool) -> AppResult<()> {
        self.conn.lock().unwrap().execute(
            if paused {
                "INSERT OR IGNORE INTO paused_projects(project_id) VALUES(?1)"
            } else {
                "DELETE FROM paused_projects WHERE project_id=?1"
            },
            [project],
        )?;
        Ok(())
    }

    // The dispatch list may predate a pause. Claim the next local submission
    // atomically with the pause check, leaving remote polls entirely alone.
    pub fn claim(&self, id: &str) -> AppResult<bool> {
        Ok(self.conn.lock().unwrap().execute(
            "UPDATE tasks SET status='submitting'
            WHERE id=?1 AND status='pending' AND finished_at IS NULL
            AND project_id NOT IN (SELECT project_id FROM paused_projects)",
            [id],
        )? == 1)
    }

    // Only "query original" carries the original usage ID across retries.
    // A new generation of the same node must never satisfy a pinned input.
    fn retry_inputs(
        &self,
        project: &str,
        job: &mut Job,
        selected: &HashMap<String, String>,
        ready: &mut HashSet<String>,
    ) -> AppResult<()> {
        let mut replacements = HashMap::new();
        let conn = self.conn.lock().unwrap();
        let mut recovered = conn.prepare(
            "SELECT result.id FROM tasks original JOIN tasks result
             ON result.project_id=original.project_id AND result.node_id=original.node_id
             AND result.provider=original.provider AND result.external_task_id=original.external_task_id
             AND json_extract(result.input_json,'$.usage_id')=COALESCE(json_extract(original.input_json,'$.usage_id'),original.id)
             JOIN node_outputs o ON o.id=result.id AND json_extract(o.params_json,'$.removed') IS NOT 1
             WHERE original.id=?1 AND original.project_id=?2 AND result.status='succeeded'"
        )?;
        for dep in &job.dependencies {
            if let Some(new) = selected.get(dep) {
                replacements.insert(dep.clone(), new.clone());
            } else if conn.query_row("SELECT EXISTS(SELECT 1 FROM tasks WHERE id=?1 AND project_id=?2 AND status='succeeded')",
                params![dep,project], |r| r.get::<_,bool>(0))? {
                ready.insert(dep.clone());
            } else if let Some(found) = recovered.query_row(params![dep,project], |r| r.get::<_, String>(0)).optional()? {
                ready.insert(found.clone());
                replacements.insert(dep.clone(), found);
            } else {
                return Err(AppError::Ai(format!("「{}」需要先找回上游结果、同时勾选失败的上游，或从画布重新运行", job.title)));
            }
        }
        job.remap_dependencies(&replacements);
        Ok(())
    }

    pub fn retry_selected(&self, project: &str, ids: &[String]) -> AppResult<Vec<Plan>> {
        let replacements: HashMap<_, _> = ids
            .iter()
            .map(|id| (id.clone(), Uuid::new_v4().to_string()))
            .collect();
        if ids.is_empty() || replacements.len() != ids.len() {
            return Err(AppError::Ai("请选择要重试的失败任务".into()));
        }
        let mut plans = Vec::new();
        let mut ready = HashSet::new();
        for id in ids {
            let task = self.task(id)?;
            if task.project_id != project || task.status != "failed" || task.archived {
                return Err(AppError::Ai("只能重试当前项目的失败项".into()));
            }
            let mut job = self.job(id)?;
            job.usage_id = None;
            job.submitted_charge = None;
            if job.frame.is_none() {
                let current = self.site(&job.settings.id)?.settings;
                if job.url() != current.url(job.kind == Kind::Llm) {
                    return Err(AppError::Ai(
                        "服务地址已更改，请切回原站点或在画布上重新运行".into(),
                    ));
                }
                job.settings = current.clone();
            }
            self.retry_inputs(project, &mut job, &replacements, &mut ready)?;
            job.retry_of = Some(id.clone());
            plans.push(Plan {
                id: replacements[id].clone(),
                node: task.node_id,
                job,
            });
        }
        super::graph::dependency_order(plans, ready)
    }

    pub fn retry(&self, id: &str, query_original: bool) -> AppResult<String> {
        let t = self.task(id)?;
        if t.archived {
            return Err(AppError::Ai("备份任务仅供查看，请在画布上重新运行".into()));
        }
        if t.status != "failed" && t.status != "cancelled" {
            return Err(AppError::Ai("仅可重试失败或已取消的任务".into()));
        }
        let mut job = self.job(id)?;
        job.usage_id = if query_original {
            Some(job.usage_id.unwrap_or_else(|| id.to_owned()))
        } else {
            job.submitted_charge = None;
            None
        };
        job.retry_of = Some(id.into());
        if query_original && t.external.is_none() {
            return Err(AppError::Ai("没有可查询的原任务编号".into()));
        }
        self.retry_inputs(
            &t.project_id,
            &mut job,
            &HashMap::new(),
            &mut HashSet::new(),
        )?;
        let current = self.site(&job.settings.id)?.settings;
        if job.frame.is_none() && current.url(job.kind == Kind::Llm) != job.url() {
            return Err(AppError::Ai(
                "服务地址已更改，请切回原站点重试，或在画布上重新运行".into(),
            ));
        }
        if !query_original && job.frame.is_none() {
            job.settings = current;
        }
        let id = Uuid::new_v4().to_string();
        self.enqueue(
            &t.project_id,
            &[Plan {
                id: id.clone(),
                node: t.node_id,
                job,
            }],
            if query_original {
                t.external.as_deref()
            } else {
                None
            },
        )?;
        Ok(id)
    }

    pub fn readiness(&self, job: &Job) -> AppResult<Readiness> {
        let conn = self.conn.lock().unwrap();
        let mut waiting = false;
        for id in &job.dependencies {
            let status: String =
                conn.query_row("SELECT status FROM tasks WHERE id=?1", [id], |r| r.get(0))?;
            match status.as_str() {
                "succeeded" => (),
                "failed" | "cancelled" => return Ok(Readiness::Blocked),
                _ => waiting = true,
            }
        }
        Ok(if waiting {
            Readiness::Waiting
        } else {
            Readiness::Ready
        })
    }

    pub fn recover(&self) -> AppResult<()> {
        self.conn.lock().unwrap().execute(
            "UPDATE tasks SET status='pending',progress=-1 WHERE finished_at IS NULL AND task_type='frame'", [])?;
        // Never repeat a possibly billed POST if the process died before the ID was committed.
        self.conn.lock().unwrap().execute(
            "UPDATE tasks SET status='failed',finished_at=?1,
          error_msg='上次请求中断，未取得可恢复的任务编号。请先核对服务商记录，重试可能再次计费。'
          WHERE finished_at IS NULL AND status!='pending' AND external_task_id IS NULL",
            [Utc::now().to_rfc3339()],
        )?;
        Ok(())
    }

    pub fn submitted(
        &self,
        id: &str,
        remote: &str,
        charge: Option<(f64, String)>,
    ) -> AppResult<()> {
        let changed=self.conn.lock().unwrap().execute("UPDATE tasks SET status='polling',external_task_id=?2,
          input_json=json_set(input_json,'$.submitted_charge',json(?3)) WHERE id=?1 AND finished_at IS NULL",
          params![id,remote,serde_json::to_string(&charge)?])?;
        if changed == 0 {
            return Err(AppError::Ai("任务已停止".into()));
        }
        Ok(())
    }

    pub fn advance(
        &self,
        id: &str,
        status: &str,
        progress: i16,
        external: Option<&str>,
    ) -> AppResult<()> {
        let changed = self.conn.lock().unwrap().execute(
            "UPDATE tasks SET status=?2, progress=?3,external_task_id=COALESCE(?4,external_task_id)
             WHERE id=?1 AND finished_at IS NULL",
            params![id, status, progress, external],
        )?;
        if changed == 0 {
            return Err(AppError::Ai("任务已停止".into()));
        }
        Ok(())
    }

    pub fn stop(&self, id: &str, error: Option<&str>, rejected: bool) -> AppResult<()> {
        self.conn.lock().unwrap().execute("UPDATE tasks SET status=?2,error_msg=?3,finished_at=?4,
            external_task_id=CASE WHEN ?5 THEN NULL ELSE external_task_id END WHERE id=?1 AND finished_at IS NULL",
            params![id,if error.is_some(){"failed"}else{"cancelled"},error,Utc::now().to_rfc3339(),rejected])?;
        Ok(())
    }

    pub fn finish(
        &self,
        t: &Task,
        job: &Job,
        prompt: &str,
        path: &str,
        thumb: Option<&str>,
        text: Option<&str>,
    ) -> AppResult<()> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        let now = Utc::now().to_rfc3339();
        if tx.execute("UPDATE tasks SET status='succeeded',progress=100,output_path=?2,finished_at=?3 WHERE id=?1 AND finished_at IS NULL",params![t.id,path,now])?==0 {
            return Err(AppError::Ai("任务已停止".into()));
        }
        // The first successful slot becomes the default. Later completions
        // (including retries) must never undo a choice made while waiting.
        let active = if let Some(batch) = &job.batch {
            tx.query_row("SELECT NOT EXISTS(SELECT 1 FROM node_outputs WHERE project_id=?1 AND node_id=?2
                AND is_active=1) OR NOT EXISTS(SELECT 1 FROM tasks WHERE project_id=?1 AND node_id=?2
                AND json_extract(input_json,'$.batch.id')=?3 AND
                ((id!=?4 AND status='succeeded') OR json_extract(input_json,'$.picked')=1))",
                params![t.project_id,t.node_id,batch.id,t.id], |r| r.get::<_,bool>(0))?
        } else {
            true
        };
        if active {
            tx.execute("UPDATE node_outputs SET is_active=0 WHERE project_id=?1 AND node_id=?2 AND is_active=1",params![t.project_id,t.node_id])?;
        }
        let template = match &job.prompt {
            Text::Template(s, _) => s,
            _ => prompt,
        };
        let mode = if job.first.is_some() {
            "首尾帧"
        } else if job.reference.is_some() || !job.references.is_empty() {
            "多参考"
        } else {
            "文生视频"
        };
        let count = job
            .batch
            .as_ref()
            .filter(|b| !b.comparison)
            .map_or(1, |b| b.count);
        let snapshot = serde_json::json!({
            "fingerprint":job.fingerprint(count),
            "model":job.model,"providerId":job.settings.id,"providerName":job.settings.name, "temperature":job.temperature,
            "template":job.bound_prompt.as_ref().map_or(template, |p| p.template.as_str()),
            "promptBindings":job.bound_prompt.as_ref().map(|p| &p.bindings),
            "duration":job.duration, "size":job.size, "count":count,
            "videoMode":(job.kind==Kind::Video).then_some(mode),
            "frame":job.frame.as_ref().map(|(_,mode)|mode)
        });
        tx.execute("INSERT INTO node_outputs(id,project_id,node_id,task_id,type,file_path,thumb_path,prompt_snapshot,params_json,created_at,text_value,is_active)
            VALUES(?1,?2,?3,?1,?4,?5,?6,?7,?8,?9,?10,?11)",params![t.id,t.project_id,t.node_id,if job.kind==Kind::Llm {"text"}else{job.kind.name()},path,thumb,prompt,snapshot.to_string(),now,text,active])?;
        if job.kind != Kind::Llm {
            tx.execute("INSERT INTO assets(id,scope,project_id,type,file_path,thumb_path,name,meta_json,created_at)
                VALUES(?1,'project',?2,?3,?4,?5,?6,json_object('nodeId',?7),?8)",
                params![t.id,t.project_id,job.kind.name(),path,thumb,job.title,t.node_id,now])?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn outputs(&self, project: &str) -> AppResult<Vec<Output>> {
        self.read_outputs(project, false)
    }

    pub fn read_outputs(&self, project: &str, active_only: bool) -> AppResult<Vec<Output>> {
        self.output_page(project, None, if active_only { 0 } else { i64::MAX }, None)
    }

    pub fn output_page(
        &self,
        project: &str,
        node: Option<&str>,
        limit: i64,
        exact: Option<&str>,
    ) -> AppResult<Vec<Output>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt=conn.prepare("WITH ranked AS (
            SELECT rowid AS seq, row_number() OVER (PARTITION BY node_id ORDER BY rowid DESC) AS pos,
            count(*) OVER (PARTITION BY node_id) AS total
            FROM node_outputs WHERE project_id=?1 AND (?2 IS NULL OR node_id=?2)
            AND (?3<>0 OR is_active=1) AND json_extract(params_json,'$.removed') IS NOT 1)
            SELECT id,node_id,is_active,file_path,thumb_path,text_value,created_at,json_extract(params_json,'$.model'),
            prompt_snapshot,params_json,(SELECT a.id FROM assets a WHERE a.project_id=o.project_id AND a.file_path=o.file_path LIMIT 1),total-pos+1,total
            FROM ranked JOIN node_outputs o ON o.rowid=ranked.seq WHERE (pos<=?3 OR is_active=1) AND (?4 IS NULL OR o.id=?4) ORDER BY seq DESC")?;
        let rows = stmt
            .query_map(params![project, node, limit, exact], |r| {
                Ok(Output {
                    ordinal: r.get(11)?,
                    total: r.get(12)?,
                    id: r.get(0)?,
                    node_id: r.get(1)?,
                    active: r.get(2)?,
                    file_path: r.get(3)?,
                    thumb_path: r.get(4)?,
                    text: r.get(5)?,
                    created_at: r.get(6)?,
                    model: r.get::<_, Option<String>>(7)?.unwrap_or_default(),
                    prompt: r.get::<_, Option<String>>(8)?.unwrap_or_default(),
                    params: serde_json::from_str(&r.get::<_, String>(9)?).unwrap_or_default(),
                    asset_id: r.get(10)?,
                })
            })?
            .collect::<Result<_, _>>()?;
        Ok(rows)
    }

    pub fn lock_output(&self, project: &str, id: &str, locked: bool) -> AppResult<()> {
        let changed=self.conn.lock().unwrap().execute("UPDATE node_outputs SET params_json=json_set(params_json,'$.locked',json(?3))
            WHERE project_id=?1 AND id=?2 AND is_active=1 AND NOT EXISTS(
                SELECT 1 FROM tasks t WHERE t.project_id=?1 AND t.node_id=node_outputs.node_id AND t.finished_at IS NULL)",
            params![project,id,if locked {"true"} else {"false"}])?;
        if changed == 0 {
            return Err(AppError::Ai("请等待生成结束并确认当前选定版本".into()));
        }
        Ok(())
    }

    pub fn select_output(&self, project: &str, id: &str) -> AppResult<()> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        let node: String = tx.query_row("SELECT node_id FROM node_outputs WHERE project_id=?1 AND id=?2 AND json_extract(params_json,'$.removed') IS NOT 1",params![project,id],|r|r.get(0))?;
        check_unlocked(&tx, project, &node)?;
        tx.execute(
            "UPDATE node_outputs SET is_active=(id=?2) WHERE project_id=?1 AND node_id=?3",
            params![project, id, node],
        )?;
        tx.execute("UPDATE tasks SET input_json=json_set(input_json,'$.picked',1)
            WHERE project_id=?1 AND node_id=?2 AND finished_at IS NULL AND json_extract(input_json,'$.batch') IS NOT NULL", params![project,node])?;
        tx.commit()?;
        Ok(())
    }

    // Keep the underlying asset and immutable output accessible to existing
    // storyboard shots, queued jobs and retries. Only remove it from history.
    pub fn remove_output(&self, project: &str, id: &str) -> AppResult<()> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        let (node, active): (String, bool) = tx.query_row(
            "SELECT node_id,is_active FROM node_outputs WHERE project_id=?1 AND id=?2",
            params![project, id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        if active {
            check_unlocked(&tx, project, &node)?;
        }
        tx.execute("UPDATE node_outputs SET is_active=0,params_json=json_set(params_json,'$.removed',1) WHERE id=?1",[id])?;
        if active {
            tx.execute("UPDATE node_outputs SET is_active=1 WHERE id=(SELECT id FROM node_outputs WHERE project_id=?1 AND node_id=?2 AND json_extract(params_json,'$.removed') IS NOT 1 ORDER BY rowid DESC LIMIT 1)", params![project,node])?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn text(&self, project: &str, id: &str) -> AppResult<String> {
        Ok(self.conn.lock().unwrap().query_row(
            "SELECT text_value FROM node_outputs WHERE project_id=?1 AND id=?2 AND type='text'",
            params![project, id],
            |r| r.get(0),
        )?)
    }

    pub fn media_path(&self, project: &str, pic: &MediaSource, kind: &str) -> AppResult<PathBuf> {
        let (table, id) = match pic {
            MediaSource::Global(_) => {
                return Err(AppError::Ai("请从全局素材库读取卡片图片".into()))
            }
            MediaSource::Asset(id) => ("assets", id),
            MediaSource::Output(id) => ("node_outputs", id),
        };
        let path: Option<String> = self
            .conn
            .lock()
            .unwrap()
            .query_row(
                &format!("SELECT file_path FROM {table} WHERE project_id=?1 AND id=?2 AND type=?3"),
                params![project, id, kind],
                |r| r.get(0),
            )
            .optional()?;
        path.map(PathBuf::from)
            .ok_or_else(|| AppError::Ai("找不到当前项目中的素材".into()))
    }
}

fn check_unlocked(conn: &rusqlite::Connection, project: &str, node: &str) -> AppResult<()> {
    if conn.query_row("SELECT EXISTS(SELECT 1 FROM node_outputs WHERE project_id=?1 AND node_id=?2 AND is_active=1 AND json_extract(params_json,'$.locked')=1)",
        params![project,node], |row|row.get::<_,bool>(0))? {
        return Err(AppError::Ai("当前版本已锁定，请先在节点上解锁".into()));
    }
    Ok(())
}
