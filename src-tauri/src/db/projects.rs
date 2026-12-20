use crate::config::{AppError, AppResult};
use crate::db::{Database, CURRENT_SCHEMA_VERSION};
use chrono::Utc;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub const DEFAULT_CANVAS_JSON: &str = r#"{"schema_version":1,"nodes":[],"edges":[]}"#;
pub const DEFAULT_VIEWPORT_JSON: &str = r#"{"x":0,"y":0,"zoom":1}"#;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSummary {
    pub id: String,
    pub name: String,
    pub cover_path: Option<String>,
    pub node_count: usize,
    pub edge_count: usize,
    pub schema_version: i32,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectDetail {
    pub id: String,
    pub name: String,
    pub cover_path: Option<String>,
    pub canvas_json: String,
    pub viewport_json: String,
    pub schema_version: i32,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone)]
pub struct NewAssetRecord<'a> {
    pub id: &'a str,
    pub scope: &'a str,
    pub project_id: Option<&'a str>,
    pub kind: &'a str,
    pub file_path: &'a str,
    pub thumb_path: Option<&'a str>,
    pub name: &'a str,
    pub meta_json: &'a str,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssetRecord {
    pub id: String,
    pub scope: String,
    pub project_id: Option<String>,
    pub kind: String,
    pub file_path: String,
    pub thumb_path: Option<String>,
    pub name: String,
    pub tags_json: String,
    pub meta_json: String,
    pub created_at: String,
}

pub struct DuplicatedProject<'a> {
    pub source_id: &'a str,
    pub source_root: &'a std::path::Path,
    pub target_root: &'a std::path::Path,
    pub id: &'a str,
    pub name: &'a str,
    pub cover_path: Option<&'a str>,
    pub canvas_json: &'a str,
    pub viewport_json: &'a str,
    pub schema_version: i32,
    pub assets: &'a [AssetRecord],
}

fn count_graph_elements(canvas_json: &str) -> (usize, usize) {
    let Ok(val) = serde_json::from_str::<serde_json::Value>(canvas_json) else {
        return (0, 0);
    };
    let nodes = val
        .get("nodes")
        .and_then(|v| v.as_array())
        .map(Vec::len)
        .unwrap_or(0);
    let edges = val
        .get("edges")
        .and_then(|v| v.as_array())
        .map(Vec::len)
        .unwrap_or(0);
    (nodes, edges)
}

fn normalize_name(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidConfig("项目名称不能为空".into()));
    }
    if trimmed.chars().count() > 120 {
        return Err(AppError::InvalidConfig(
            "项目名称不能超过 120 个字符".into(),
        ));
    }
    Ok(trimmed.to_string())
}

impl Database {
    pub fn list_projects(&self) -> AppResult<Vec<ProjectSummary>> {
        let conn = self.conn.lock().expect("database mutex poisoned");
        let mut stmt = conn.prepare(
            "SELECT id, name, COALESCE(cover_path,(SELECT thumb_path FROM node_outputs o
                WHERE o.project_id=projects.id AND is_active=1 AND thumb_path IS NOT NULL
                AND node_id IN (SELECT value->>'$.id' FROM json_each(projects.canvas_json,'$.nodes'))
                ORDER BY o.rowid DESC LIMIT 1)), canvas_json, schema_version, created_at, updated_at
             FROM projects
             ORDER BY updated_at DESC",
        )?;

        let rows = stmt
            .query_map([], |row| {
                let canvas_json: String = row.get(3)?;
                let (node_count, edge_count) = count_graph_elements(&canvas_json);
                Ok(ProjectSummary {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    cover_path: row.get(2)?,
                    node_count,
                    edge_count,
                    schema_version: row.get(4)?,
                    created_at: row.get(5)?,
                    updated_at: row.get(6)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;

        Ok(rows)
    }

    pub fn get_project(&self, id: &str) -> AppResult<ProjectDetail> {
        let conn = self.conn.lock().expect("database mutex poisoned");
        conn.query_row(
            "SELECT id, name, cover_path, canvas_json, viewport_json, schema_version, created_at, updated_at
             FROM projects WHERE id = ?1",
            params![id],
            |row| {
                Ok(ProjectDetail {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    cover_path: row.get(2)?,
                    canvas_json: row.get(3)?,
                    viewport_json: row.get(4)?,
                    schema_version: row.get(5)?,
                    created_at: row.get(6)?,
                    updated_at: row.get(7)?,
                })
            },
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("Project '{id}' not found")))
    }

    pub fn create_project(&self, name: &str) -> AppResult<ProjectDetail> {
        let name = normalize_name(name)?;
        let id = Uuid::new_v4().to_string();
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().expect("database mutex poisoned");
        conn.execute(
            "INSERT INTO projects (id, name, cover_path, canvas_json, viewport_json, schema_version, created_at, updated_at)
             VALUES (?1, ?2, NULL, ?3, ?4, ?5, ?6, ?7)",
            params![
                id,
                name,
                DEFAULT_CANVAS_JSON,
                DEFAULT_VIEWPORT_JSON,
                CURRENT_SCHEMA_VERSION,
                now,
                now
            ],
        )?;

        Ok(ProjectDetail {
            id,
            name,
            cover_path: None,
            canvas_json: DEFAULT_CANVAS_JSON.to_string(),
            viewport_json: DEFAULT_VIEWPORT_JSON.to_string(),
            schema_version: CURRENT_SCHEMA_VERSION,
            created_at: now.clone(),
            updated_at: now,
        })
    }

    pub fn rename_project(&self, id: &str, name: &str) -> AppResult<ProjectSummary> {
        let name = normalize_name(name)?;
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().expect("database mutex poisoned");
        let changed = conn.execute(
            "UPDATE projects SET name = ?1, updated_at = ?2 WHERE id = ?3",
            params![name, now, id],
        )?;
        if changed == 0 {
            return Err(AppError::NotFound(format!("Project '{id}' not found")));
        }

        conn.query_row(
            "SELECT id, name, cover_path, canvas_json, schema_version, created_at, updated_at
             FROM projects WHERE id = ?1",
            params![id],
            |row| {
                let canvas_json: String = row.get(3)?;
                let (node_count, edge_count) = count_graph_elements(&canvas_json);
                Ok(ProjectSummary {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    cover_path: row.get(2)?,
                    node_count,
                    edge_count,
                    schema_version: row.get(4)?,
                    created_at: row.get(5)?,
                    updated_at: row.get(6)?,
                })
            },
        )
        .map_err(Into::into)
    }

    pub fn insert_duplicated_project(
        &self,
        input: DuplicatedProject<'_>,
    ) -> AppResult<ProjectSummary> {
        let name = normalize_name(input.name)?;
        let now = Utc::now().to_rfc3339();
        let mut conn = self.conn.lock().expect("database mutex poisoned");
        let tx = conn.transaction()?;
        tx.execute(
            "INSERT INTO projects (id, name, cover_path, canvas_json, viewport_json, schema_version, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                input.id,
                name,
                input.cover_path,
                input.canvas_json,
                input.viewport_json,
                input.schema_version,
                now,
                now
            ],
        )?;
        for asset in input.assets {
            tx.execute(
                "INSERT INTO assets (id, scope, project_id, type, file_path, thumb_path, name, tags_json, meta_json, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                params![
                    asset.id,
                    asset.scope,
                    asset.project_id,
                    asset.kind,
                    asset.file_path,
                    asset.thumb_path,
                    asset.name,
                    asset.tags_json,
                    asset.meta_json,
                    asset.created_at,
                ],
            )?;
        }
        // A copy owns its versions, but never inherits live remote jobs.
        {
            let mut query=tx.prepare("SELECT id,file_path,thumb_path FROM node_outputs WHERE project_id=?1 ORDER BY rowid")?;
            let mut rows = query.query([input.source_id])?;
            let rewrite = |path: String| {
                crate::config::rebase_path(&path, input.source_root, input.target_root)
            };
            while let Some(row) = rows.next()? {
                let file = rewrite(row.get(1)?);
                let thumb = row.get::<_, Option<String>>(2)?.map(rewrite);
                if !std::path::Path::new(&file).is_file() {
                    return Err(AppError::Ai("生成结果缺失，请检查源项目后重试".into()));
                }
                tx.execute("INSERT INTO node_outputs(id,project_id,node_id,type,file_path,thumb_path,prompt_snapshot,params_json,is_active,created_at,text_value)
                  SELECT ?1,?2,node_id,type,?3,?4,prompt_snapshot,params_json,is_active,created_at,text_value
                  FROM node_outputs WHERE id=?5",params![Uuid::new_v4().to_string(),input.id,file,thumb,row.get::<_,String>(0)?])?;
            }
        }
        tx.commit()?;
        let (node_count, edge_count) = count_graph_elements(input.canvas_json);
        Ok(ProjectSummary {
            id: input.id.to_string(),
            name,
            cover_path: input.cover_path.map(str::to_string),
            node_count,
            edge_count,
            schema_version: input.schema_version,
            created_at: now.clone(),
            updated_at: now,
        })
    }

    pub fn delete_project(&self, id: &str) -> AppResult<()> {
        let conn = self.conn.lock().expect("database mutex poisoned");
        if conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM tasks WHERE project_id=?1 AND finished_at IS NULL)",
            [id],
            |row| row.get::<_, bool>(0),
        )? {
            return Err(AppError::Ai(
                "此项目还有生成任务，请先取消或等待完成".into(),
            ));
        }
        let changed = conn.execute("DELETE FROM projects WHERE id = ?1", params![id])?;
        if changed == 0 {
            return Err(AppError::NotFound(format!("Project '{id}' not found")));
        }
        Ok(())
    }

    pub fn save_project_canvas(
        &self,
        id: &str,
        canvas_json: &str,
        viewport_json: &str,
        schema_version: i32,
        cover_path: Option<&str>,
    ) -> AppResult<String> {
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().expect("database mutex poisoned");
        let changed = conn.execute(
            "UPDATE projects
             SET canvas_json = ?1, viewport_json = ?2, schema_version = ?3, cover_path = ?4, updated_at = ?5
             WHERE id = ?6",
            params![canvas_json, viewport_json, schema_version, cover_path, now, id],
        )?;
        if changed == 0 {
            return Err(AppError::NotFound(format!("Project '{id}' not found")));
        }
        Ok(now)
    }

    pub fn save_project_viewport(&self, id: &str, viewport_json: &str) -> AppResult<()> {
        let conn = self.conn.lock().expect("database mutex poisoned");
        let changed = conn.execute(
            "UPDATE projects SET viewport_json = ?1 WHERE id = ?2",
            params![viewport_json, id],
        )?;
        if changed == 0 {
            return Err(AppError::NotFound(format!("Project '{id}' not found")));
        }
        Ok(())
    }

    pub fn insert_asset(&self, record: NewAssetRecord<'_>) -> AppResult<()> {
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().expect("database mutex poisoned");
        conn.execute(
            "INSERT INTO assets (id, scope, project_id, type, file_path, thumb_path, name, tags_json, meta_json, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, '[]', ?8, ?9)",
            params![
                record.id,
                record.scope,
                record.project_id,
                record.kind,
                record.file_path,
                record.thumb_path,
                record.name,
                record.meta_json,
                now
            ],
        )?;
        Ok(())
    }

    pub fn list_project_assets(&self, project_id: &str) -> AppResult<Vec<AssetRecord>> {
        let conn = self.conn.lock().expect("database mutex poisoned");
        let mut stmt = conn.prepare(
            "SELECT id, scope, project_id, type, file_path, thumb_path, name, tags_json, meta_json, created_at
             FROM assets WHERE scope = 'project' AND project_id = ?1",
        )?;
        let rows = stmt
            .query_map(params![project_id], |row| {
                Ok(AssetRecord {
                    id: row.get(0)?,
                    scope: row.get(1)?,
                    project_id: row.get(2)?,
                    kind: row.get(3)?,
                    file_path: row.get(4)?,
                    thumb_path: row.get(5)?,
                    name: row.get(6)?,
                    tags_json: row.get(7)?,
                    meta_json: row.get(8)?,
                    created_at: row.get(9)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn require_project_video(&self, project_id: &str, asset_id: &str) -> AppResult<()> {
        let conn = self.conn.lock().expect("database mutex poisoned");
        let found: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM assets WHERE id=?1 AND scope='project' AND project_id=?2 AND type='video'
               UNION ALL SELECT 1 FROM node_outputs WHERE id=?1 AND project_id=?2 AND type='video')",
            params![asset_id, project_id], |row| row.get(0))?;
        if !found {
            return Err(AppError::NotFound("当前项目中不存在此视频".into()));
        }
        Ok(())
    }

    pub fn update_asset_thumb(
        &self,
        project_id: &str,
        asset_id: &str,
        thumb_path: &str,
    ) -> AppResult<()> {
        let conn = self.conn.lock().expect("database mutex poisoned");
        let changed = conn.execute(
            "UPDATE assets SET thumb_path = ?1 WHERE id = ?2 AND scope = 'project' AND project_id = ?3",
            params![thumb_path, asset_id, project_id],
        )?;
        let outputs = conn.execute(
            "UPDATE node_outputs SET thumb_path=?1 WHERE project_id=?3 AND type='video'
              AND (id=?2 OR file_path=(SELECT file_path FROM assets WHERE id=?2 AND project_id=?3))",
            params![thumb_path,asset_id,project_id],
        )?;
        if changed + outputs == 0 {
            return Err(AppError::NotFound(format!(
                "Asset '{asset_id}' not found in project '{project_id}'"
            )));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;
    use std::sync::{Arc, Mutex};

    fn test_db() -> Database {
        let conn = Connection::open_in_memory().unwrap();
        let db = Database {
            conn: Arc::new(Mutex::new(conn)),
        };
        db.migrate().unwrap();
        db
    }

    #[test]
    fn project_crud_and_canvas_save() {
        let db = test_db();
        let created = db.create_project("  雨夜霓虹  ").unwrap();
        assert_eq!(created.name, "雨夜霓虹");
        assert_eq!(created.schema_version, 1);

        let renamed = db.rename_project(&created.id, "第01集").unwrap();
        assert_eq!(renamed.name, "第01集");

        let sample_canvas = r#"{"schema_version":1,"nodes":[{"id":"n1"}],"edges":[{"id":"e1"}]}"#;
        db.save_project_canvas(
            &created.id,
            sample_canvas,
            r#"{"x":10,"y":20,"zoom":1.2}"#,
            1,
            None,
        )
        .unwrap();

        let list = db.list_projects().unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].node_count, 1);
        assert_eq!(list[0].edge_count, 1);

        let detail = db.get_project(&created.id).unwrap();
        assert_eq!(detail.canvas_json, sample_canvas);

        db.delete_project(&created.id).unwrap();
        assert!(db.list_projects().unwrap().is_empty());
    }
}
