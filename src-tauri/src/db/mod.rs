pub mod cards;
pub mod projects;
pub mod snapshots;
pub mod usage;

use crate::config::{AppResult, AppSettings, ThemeMode};
use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::path::Path;
use std::sync::{Arc, Mutex};

pub const CURRENT_SCHEMA_VERSION: i32 = 1;
const DB_VERSION: i32 = 7;

const MIGRATION_V1: &str = r#"
CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    cover_path TEXT,
    canvas_json TEXT NOT NULL DEFAULT '{"schema_version":1,"nodes":[],"edges":[]}',
    viewport_json TEXT NOT NULL DEFAULT '{"x":0,"y":0,"zoom":1}',
    schema_version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS assets (
    id TEXT PRIMARY KEY NOT NULL,
    scope TEXT NOT NULL CHECK (scope IN ('global', 'project')),
    project_id TEXT,
    type TEXT NOT NULL CHECK (type IN ('image', 'video', 'audio')),
    file_path TEXT NOT NULL,
    thumb_path TEXT,
    name TEXT NOT NULL,
    tags_json TEXT NOT NULL DEFAULT '[]',
    meta_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL,
    node_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    task_type TEXT NOT NULL,
    external_task_id TEXT,
    status TEXT NOT NULL CHECK (status IN ('pending', 'submitting', 'polling', 'downloading', 'succeeded', 'failed', 'cancelled')),
    progress REAL NOT NULL DEFAULT 0.0,
    error_msg TEXT,
    input_json TEXT NOT NULL DEFAULT '{}',
    output_path TEXT,
    created_at TEXT NOT NULL,
    finished_at TEXT,
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS node_outputs (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL,
    node_id TEXT NOT NULL,
    task_id TEXT,
    type TEXT NOT NULL,
    file_path TEXT,
    thumb_path TEXT,
    prompt_snapshot TEXT,
    params_json TEXT NOT NULL DEFAULT '{}',
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
    FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE SET NULL
);

-- API keys MUST be stored in Windows Credential Manager (keyring);
-- this table stores only non-secret configuration and keyring reference keys.
CREATE TABLE IF NOT EXISTS provider_configs (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('llm', 'image', 'video')),
    adapter_type TEXT NOT NULL,
    base_url TEXT NOT NULL,
    default_model TEXT,
    config_json TEXT NOT NULL DEFAULT '{}',
    enabled INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS templates (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    description TEXT,
    graph_json TEXT NOT NULL,
    cover_path TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_assets_scope_project ON assets(scope, project_id);
CREATE INDEX IF NOT EXISTS idx_tasks_project_status ON tasks(project_id, status);
CREATE INDEX IF NOT EXISTS idx_node_outputs_project_node ON node_outputs(project_id, node_id);
"#;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DbStatus {
    pub schema_version: i32,
    pub sqlite_version: String,
    pub tables: Vec<String>,
    pub project_count: i64,
}

#[derive(Clone)]
pub struct Database {
    pub(crate) conn: Arc<Mutex<Connection>>,
}

impl Database {
    pub fn open(path: &Path) -> AppResult<Self> {
        let conn = Connection::open(path)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        conn.pragma_update(None, "busy_timeout", 5000)?;

        let db = Self {
            conn: Arc::new(Mutex::new(conn)),
        };
        db.migrate()?;
        Ok(db)
    }

    fn migrate(&self) -> AppResult<()> {
        let mut conn = self.conn.lock().expect("database mutex poisoned");
        let version: i32 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;

        if version < DB_VERSION {
            let tx = conn.transaction()?;
            if version < 1 {
                tx.execute_batch(MIGRATION_V1)?;
            }
            if version < 2 {
                tx.execute_batch(
                    "
                ALTER TABLE node_outputs ADD COLUMN text_value TEXT;
                CREATE UNIQUE INDEX idx_active_task ON tasks(project_id,node_id)
                    WHERE finished_at IS NULL;
                CREATE INDEX idx_output_task ON node_outputs(task_id);
            ",
                )?;
            }
            if version < 3 {
                tx.execute_batch("
                    CREATE TABLE snippets (
                        id TEXT PRIMARY KEY, name TEXT NOT NULL, content TEXT NOT NULL,
                        tags_json TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL
                    );
                    INSERT INTO assets(id,scope,project_id,type,file_path,thumb_path,name,meta_json,created_at)
                    SELECT o.id,'project',o.project_id,o.type,o.file_path,o.thumb_path,
                        COALESCE(json_extract(t.input_json,'$.title'),o.node_id),
                        json_object('nodeId',o.node_id),o.created_at
                    FROM node_outputs o LEFT JOIN tasks t ON t.id=o.task_id
                    WHERE o.type IN ('image','video') AND o.file_path IS NOT NULL
                      AND NOT EXISTS (SELECT 1 FROM assets a WHERE a.project_id=o.project_id AND a.file_path=o.file_path);
                ")?;
            }
            if version < 4 {
                tx.execute_batch(
                    "
                    DROP INDEX IF EXISTS idx_active_task;
                    CREATE UNIQUE INDEX idx_active_task ON tasks(
                        project_id,node_id,COALESCE(json_extract(input_json,'$.batch.slot'),0)
                    ) WHERE finished_at IS NULL;
                    CREATE INDEX IF NOT EXISTS idx_asset_file ON assets(project_id,file_path);
                    UPDATE tasks SET progress=-1 WHERE finished_at IS NULL;
                ",
                )?;
            }
            if version < 5 {
                tx.execute_batch(
                    "
                    CREATE TABLE IF NOT EXISTS reference_cards (
                        id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, data TEXT NOT NULL
                    );
                    CREATE TABLE IF NOT EXISTS paused_projects (
                        project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE
                    );
                ",
                )?;
            }
            if version < 6 {
                tx.execute_batch("
                    CREATE TABLE IF NOT EXISTS snapshots(
                        id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                        name TEXT NOT NULL, automatic INTEGER NOT NULL, created_at TEXT NOT NULL,
                        canvas_json TEXT NOT NULL, viewport_json TEXT NOT NULL, cover_path TEXT,
                        outputs TEXT NOT NULL
                    );
                    CREATE INDEX IF NOT EXISTS idx_snapshots ON snapshots(project_id,created_at);
                    CREATE TABLE IF NOT EXISTS usage_log(
                        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, project_name TEXT NOT NULL,
                        site TEXT NOT NULL, model TEXT NOT NULL, currency TEXT NOT NULL,
                        actual REAL, estimate REAL, created_at TEXT NOT NULL
                    );
                    INSERT OR IGNORE INTO usage_log(id,project_id,project_name,site,model,currency,created_at)
                    SELECT t.id,p.id,p.name,t.provider,t.model,'',t.finished_at FROM tasks t
                    JOIN projects p ON t.project_id=p.id WHERE t.status='succeeded' AND t.task_type!='frame';
                ")?;
            }
            if version < 7 {
                tx.execute_batch("
                    CREATE INDEX IF NOT EXISTS idx_task_project_node ON tasks(project_id,node_id);
                    CREATE INDEX IF NOT EXISTS idx_task_retry ON tasks(project_id,json_extract(input_json,'$.retry_of'));
                    CREATE INDEX IF NOT EXISTS idx_task_batch ON tasks(project_id,json_extract(input_json,'$.batch.id'));
                    CREATE INDEX IF NOT EXISTS idx_task_project ON tasks(project_id);
                ")?;
            }
            tx.pragma_update(None, "user_version", DB_VERSION)?;
            tx.commit()?;
        }

        Ok(())
    }

    pub fn status(&self) -> AppResult<DbStatus> {
        let conn = self.conn.lock().expect("database mutex poisoned");
        let schema_version: i32 =
            conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
        let sqlite_version: String =
            conn.query_row("SELECT sqlite_version()", [], |row| row.get(0))?;

        let mut stmt = conn.prepare(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
        )?;
        let tables = stmt
            .query_map([], |row| row.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?;

        let project_count: i64 =
            conn.query_row("SELECT COUNT(*) FROM projects", [], |row| row.get(0))?;

        Ok(DbStatus {
            schema_version,
            sqlite_version,
            tables,
            project_count,
        })
    }

    pub fn get_settings(&self) -> AppResult<AppSettings> {
        let conn = self.conn.lock().expect("database mutex poisoned");
        let theme_raw: Option<String> = conn
            .query_row(
                "SELECT value FROM app_settings WHERE key = 'theme'",
                [],
                |row| row.get(0),
            )
            .optional()?;

        let theme = theme_raw
            .as_deref()
            .and_then(ThemeMode::parse)
            .unwrap_or_default();

        let auto_update_check = conn
            .query_row(
                "SELECT value != 'false' FROM app_settings WHERE key='auto_update_check'",
                [],
                |row| row.get(0),
            )
            .optional()?
            .unwrap_or(true);
        Ok(AppSettings {
            theme,
            auto_update_check,
        })
    }

    pub fn save_settings(&self, settings: &AppSettings) -> AppResult<()> {
        let conn = self.conn.lock().expect("database mutex poisoned");
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "INSERT INTO app_settings (key, value, updated_at) VALUES ('theme', ?1, ?3), ('auto_update_check', ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            params![settings.theme.as_str(), settings.auto_update_check.to_string(), now],
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn upgrade_v2_indexes_existing_media_without_copying_files_or_text() {
        let db = Database::open(Path::new(":memory:")).unwrap();
        let project = db.create_project("原项目").unwrap();
        {
            let conn = db.conn.lock().unwrap();
            conn.execute_batch("DROP TABLE snippets; PRAGMA user_version=2;")
                .unwrap();
            conn.execute("INSERT INTO node_outputs(id,project_id,node_id,type,file_path,created_at)
                VALUES('one',?1,'clip','video','video.mp4','now'),('two',?1,'llm','text','story.txt','now')",
                [&project.id]).unwrap();
        }
        db.migrate().unwrap();
        db.migrate().unwrap();
        let rows = db.list_project_assets(&project.id).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].file_path, "video.mp4");
        assert_eq!(rows[0].name, "clip");
    }

    #[test]
    fn initializes_schema_and_persists_settings() {
        let conn = Connection::open_in_memory().unwrap();
        let db = Database {
            conn: Arc::new(Mutex::new(conn)),
        };
        db.migrate().unwrap();

        let status = db.status().unwrap();
        assert_eq!(status.schema_version, DB_VERSION);
        assert!(status.tables.contains(&"projects".to_string()));
        assert!(status.tables.contains(&"app_settings".to_string()));
        assert!(status.tables.contains(&"provider_configs".to_string()));

        // Default theme must be dark per project plan.
        assert_eq!(db.get_settings().unwrap().theme, ThemeMode::Dark);
        assert!(db.get_settings().unwrap().auto_update_check);

        db.save_settings(&AppSettings {
            theme: ThemeMode::Light,
            auto_update_check: false,
        })
        .unwrap();
        assert_eq!(db.get_settings().unwrap().theme, ThemeMode::Light);
        assert!(!db.get_settings().unwrap().auto_update_check);
    }
}
