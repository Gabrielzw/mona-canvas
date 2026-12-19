use super::{projects::ProjectDetail, Database, CURRENT_SCHEMA_VERSION};
use crate::{
    config::{AppError, AppResult},
    AppState,
};
use chrono::Utc;
use rusqlite::{params, Connection};
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    path::Path,
};
use tauri::State;
use uuid::Uuid;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    id: String,
    name: String,
    created_at: String,
    nodes: usize,
    missing: Vec<String>,
}

// Capture the graph and immutable version IDs in the same write transaction.
fn capture(conn: &Connection, project: &str, name: Option<&str>) -> AppResult<()> {
    let automatic = name.is_none();
    let label = name.unwrap_or("自动快照").trim();
    if label.is_empty() || label.chars().count() > 80 {
        return Err(AppError::InvalidConfig("请输入 1–80 字的快照名称".into()));
    }
    let inserted=conn.execute("INSERT INTO snapshots(id,project_id,name,automatic,created_at,canvas_json,viewport_json,cover_path,outputs)
      SELECT ?1,id,?2,?3,?4,canvas_json,viewport_json,cover_path,
        (SELECT json_group_array(o.id ORDER BY o.id) FROM node_outputs o WHERE project_id=p.id AND is_active=1
        AND node_id IN (SELECT json_extract(value,'$.id') FROM json_each(p.canvas_json,'$.nodes')))
      FROM projects p WHERE id=?5 AND (NOT ?3 OR (json_array_length(canvas_json,'$.nodes')>0 OR json_type(canvas_json,'$.storyboard') IS NOT NULL OR json_type(canvas_json,'$.storyPlan') IS NOT NULL))",
      params![Uuid::new_v4().to_string(),label,automatic,Utc::now().to_rfc3339(),project])?;
    if !automatic && inserted == 0 {
        return Err(AppError::NotFound("项目不存在".into()));
    }
    if automatic && inserted > 0 {
        conn.execute("DELETE FROM snapshots WHERE rowid=last_insert_rowid() AND EXISTS(
          SELECT 1 FROM (SELECT canvas_json,outputs FROM snapshots WHERE project_id=?1 ORDER BY rowid DESC LIMIT 1 OFFSET 1) prev
          WHERE prev.canvas_json=snapshots.canvas_json AND prev.outputs=snapshots.outputs)",[project])?;
        conn.execute("DELETE FROM snapshots WHERE rowid IN (SELECT rowid FROM snapshots WHERE project_id=?1 AND automatic=1 ORDER BY rowid DESC LIMIT -1 OFFSET 30)",[project])?;
    }
    Ok(())
}

impl Database {
    pub fn snapshot(&self, project: &str, name: Option<&str>) -> AppResult<()> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        capture(&tx, project, name)?;
        tx.commit()?;
        Ok(())
    }
    pub fn snapshots(&self, project: &str) -> AppResult<Vec<Snapshot>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt=conn.prepare("SELECT id,file_path FROM assets WHERE project_id=?1 UNION ALL SELECT id,file_path FROM node_outputs WHERE project_id=?1")?;
        let files = stmt
            .query_map([project], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })?
            .collect::<Result<HashMap<_, _>, _>>()?;
        let mut stmt=conn.prepare("SELECT id,name,created_at,canvas_json,outputs FROM snapshots WHERE project_id=?1 ORDER BY rowid DESC")?;
        let mut rows = stmt.query([project])?;
        let mut result = vec![];
        let mut exists = HashMap::new();
        while let Some(r) = rows.next()? {
            let doc: Value = serde_json::from_str(&r.get::<_, String>(3)?)?;
            let outputs: Vec<String> = serde_json::from_str(&r.get::<_, String>(4)?)?;
            let nodes = doc["nodes"]
                .as_array()
                .ok_or_else(|| AppError::InvalidConfig("快照结构无效".into()))?;
            let board = &doc["storyboard"];
            let refs = nodes
                .iter()
                .filter_map(|n| n["data"]["assetId"].as_str())
                .chain(
                    board["shots"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|s| s["assetId"].as_str()),
                )
                .chain(board["narration"]["assetId"].as_str())
                .chain(doc["cover"]["assetId"].as_str())
                .chain(outputs.iter().map(String::as_str));
            let mut missing = HashSet::new();
            for id in refs {
                let path = files.get(id);
                if !path.is_some_and(|p| *exists.entry(p).or_insert_with(|| Path::new(p).is_file()))
                {
                    missing.insert(path.cloned().unwrap_or_else(|| id.to_owned()));
                }
            }
            result.push(Snapshot {
                id: r.get(0)?,
                name: r.get(1)?,
                created_at: r.get(2)?,
                nodes: nodes.len(),
                missing: missing.into_iter().collect(),
            });
        }
        Ok(result)
    }
    pub fn restore(&self, project: &str, id: &str) -> AppResult<ProjectDetail> {
        {
            let mut conn = self.conn.lock().unwrap();
            let tx = conn.transaction()?;
            if tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM tasks WHERE project_id=?1 AND finished_at IS NULL)",
                [project],
                |r| r.get::<_, bool>(0),
            )? {
                return Err(AppError::Ai("请等待项目任务完成或取消后再恢复".into()));
            }
            let (raw, outputs): (String, String) = tx.query_row(
                "SELECT canvas_json,outputs FROM snapshots WHERE project_id=?1 AND id=?2",
                params![project, id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            let doc: Value = serde_json::from_str(&raw)?;
            if doc["schema_version"] != CURRENT_SCHEMA_VERSION
                || !doc["nodes"].is_array()
                || !doc["edges"].is_array()
            {
                return Err(AppError::InvalidConfig("快照版本或格式不受支持".into()));
            }
            capture(&tx, project, Some("恢复前的画布"))?;
            tx.execute("UPDATE projects SET (canvas_json,viewport_json,cover_path)=(SELECT canvas_json,viewport_json,cover_path FROM snapshots WHERE id=?2),updated_at=?3 WHERE id=?1",params![project,id,Utc::now().to_rfc3339()])?;
            tx.execute(
                "UPDATE node_outputs SET is_active=0 WHERE project_id=?1 AND is_active=1",
                [project],
            )?;
            tx.execute("UPDATE node_outputs SET is_active=1,params_json=json_remove(params_json,'$.removed') WHERE project_id=?1 AND id IN (SELECT value FROM json_each(?2))",params![project,outputs])?;
            tx.commit()?;
        }
        self.get_project(project)
    }
}

#[tauri::command]
pub fn save_snapshot(
    state: State<'_, AppState>,
    project_id: String,
    name: Option<String>,
) -> AppResult<()> {
    state.db.snapshot(&project_id, name.as_deref())
}
#[tauri::command]
pub async fn list_snapshots(
    state: State<'_, AppState>,
    project_id: String,
) -> AppResult<Vec<Snapshot>> {
    crate::commands::library::with_media(&state, move |_, db| db.snapshots(&project_id)).await
}
#[tauri::command]
pub fn restore_snapshot(
    state: State<'_, AppState>,
    project_id: String,
    id: String,
) -> AppResult<ProjectDetail> {
    state.db.restore(&project_id, &id)
}
#[tauri::command]
pub fn delete_snapshot(
    state: State<'_, AppState>,
    project_id: String,
    id: String,
) -> AppResult<()> {
    state.db.conn.lock().unwrap().execute(
        "DELETE FROM snapshots WHERE project_id=?1 AND id=?2",
        params![project_id, id],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn restoring_recovers_active_versions_and_preserves_the_previous_canvas() {
        let db = Database::open(Path::new(":memory:")).unwrap();
        let project = db.create_project("电影").unwrap().id;
        let doc=json!({"schema_version":1,"nodes":[{"id":"v"}],"edges":[],"storyboard":{"shots":[{"assetId":"missing"}]}}).to_string();
        db.save_project_canvas(&project, &doc, "{\"zoom\":1}", 1, None)
            .unwrap();
        db.conn.lock().unwrap().execute("INSERT INTO node_outputs(id,project_id,node_id,type,file_path,is_active,created_at) VALUES('one',?1,'v','video','missing.mp4',1,'now'),('two',?1,'v','video','new.mp4',0,'now')",[&project]).unwrap();
        db.snapshot(&project, None).unwrap();
        db.snapshot(&project, None).unwrap();
        let rows = db.snapshots(&project).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].missing.len(), 2);
        db.select_output(&project, "two").unwrap();
        db.snapshot(&project, None).unwrap();
        assert_eq!(db.snapshots(&project).unwrap().len(), 2);
        db.remove_output(&project, "one").unwrap();
        let other = db.create_project("另一项目").unwrap().id;
        assert!(db.restore(&other, &rows[0].id).is_err());
        assert_eq!(db.restore(&project, &rows[0].id).unwrap().canvas_json, doc);
        let active = || {
            db.outputs(&project)
                .unwrap()
                .into_iter()
                .find(|v| v.active)
                .unwrap()
                .id
        };
        assert_eq!(active(), "one");
        let before = db.snapshots(&project).unwrap().remove(0);
        assert_eq!(before.name, "恢复前的画布");
        db.restore(&project, &before.id).unwrap();
        assert_eq!(active(), "two");
    }
}
