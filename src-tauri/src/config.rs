use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use thiserror::Error;

pub const APP_DIR_NAME: &str = "mona-canvas";
pub const DATA_DIR_NAME: &str = "data";

#[derive(Debug, Error)]
pub enum AppError {
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("Database error: {0}")]
    Db(#[from] rusqlite::Error),
    #[error("Invalid configuration: {0}")]
    InvalidConfig(String),
    #[error("Not found: {0}")]
    NotFound(String),
    #[error("Internal error: {0}")]
    Internal(String),
}

impl Serialize for AppError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_str(&self.to_string())
    }
}

pub type AppResult<T> = Result<T, AppError>;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DataPaths {
    pub data_root: PathBuf,
    #[serde(skip)]
    pub bootstrap_root: PathBuf,
    pub migration_error: Option<String>,
    pub preferred_root: PathBuf,
    pub is_fallback: bool,
    pub fallback_reason: Option<String>,
    pub db_path: PathBuf,
    pub logs_dir: PathBuf,
    pub projects_dir: PathBuf,
    pub global_assets_dir: PathBuf,
    pub cache_dir: PathBuf,
    pub templates_dir: PathBuf,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ThemeMode {
    #[default]
    Dark,
    Light,
    System,
}

impl ThemeMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Dark => "dark",
            Self::Light => "light",
            Self::System => "system",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value.trim().to_ascii_lowercase().as_str() {
            "dark" => Some(Self::Dark),
            "light" => Some(Self::Light),
            "system" => Some(Self::System),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub theme: ThemeMode,
}

fn is_dir_writable(dir: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dir)?;
    let probe = dir.join(format!(".mona-write-probe-{}", uuid::Uuid::new_v4()));
    fs::write(&probe, b"ok")?;
    let _ = fs::remove_file(&probe);
    Ok(())
}

/// Resolve the data root following the spec:
/// 1. `MONA_CANVAS_DATA_DIR` override (if set and writable)
/// 2. `<exe_dir>/data` when writable (workspace data/ for debug builds)
/// 3. Fallback to `%LOCALAPPDATA%/mona-canvas/data` (e.g. when installed under `C:\Program Files\`)
pub fn resolve_data_paths() -> AppResult<DataPaths> {
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(Path::to_path_buf))
        .unwrap_or_else(|| PathBuf::from("."));

    let preferred_root = match std::env::var_os("MONA_CANVAS_DATA_DIR").filter(|v| !v.is_empty()) {
        Some(path) => PathBuf::from(path),
        None if cfg!(debug_assertions) => {
            let dev = Path::new(env!("CARGO_MANIFEST_DIR"))
                .parent()
                .unwrap()
                .join(DATA_DIR_NAME);
            let legacy = exe_dir.join(DATA_DIR_NAME);
            if !dev.try_exists()? && legacy.join("app.db").is_file() {
                let source = strip_verbatim_prefix(fs::canonicalize(legacy)?);
                crate::workspace::copy_workspace(&source, &dev)?;
            }
            dev
        }
        None => exe_dir.join(DATA_DIR_NAME),
    };

    initialize_data_paths(preferred_root)
}

pub(crate) fn initialize_data_paths(preferred_root: PathBuf) -> AppResult<DataPaths> {
    let (data_root, is_fallback, fallback_reason) = match is_dir_writable(&preferred_root) {
        Ok(()) => (preferred_root.clone(), false, None),
        Err(err) => {
            let local_app_data = dirs::data_local_dir().ok_or_else(|| {
                AppError::Internal(format!(
                    "Preferred data dir '{}' is not writable ({err}) and LOCALAPPDATA could not be resolved",
                    preferred_root.display()
                ))
            })?;
            let fallback = local_app_data.join(APP_DIR_NAME).join(DATA_DIR_NAME);
            is_dir_writable(&fallback)?;
            (fallback, true, Some(err.to_string()))
        }
    };

    let data_root = fs::canonicalize(&data_root).unwrap_or(data_root);
    // Strip Windows extended-length prefix (\\?\) so frontend paths and asset URLs stay clean.
    let data_root = strip_verbatim_prefix(data_root);

    let bootstrap_root = data_root;
    let (data_root, migration_error) = crate::workspace::resolve(&bootstrap_root)?;
    is_dir_writable(&data_root)?;
    let paths = DataPaths {
        bootstrap_root,
        migration_error,
        db_path: data_root.join("app.db"),
        logs_dir: data_root.join("logs"),
        projects_dir: data_root.join("projects"),
        global_assets_dir: data_root.join("assets").join("global"),
        cache_dir: data_root.join("cache"),
        templates_dir: data_root.join("templates"),
        data_root,
        preferred_root,
        is_fallback,
        fallback_reason,
    };

    for dir in [
        &paths.logs_dir,
        &paths.projects_dir,
        &paths.global_assets_dir,
        &paths.cache_dir,
        &paths.templates_dir,
    ] {
        fs::create_dir_all(dir)?;
    }

    Ok(paths)
}

#[cfg(windows)]
pub(crate) fn strip_verbatim_prefix(path: PathBuf) -> PathBuf {
    let s = path.to_string_lossy();
    if let Some(unc) = s.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{unc}"))
    } else if let Some(stripped) = s.strip_prefix(r"\\?\") {
        PathBuf::from(stripped)
    } else {
        path
    }
}

#[cfg(not(windows))]
pub(crate) fn strip_verbatim_prefix(path: PathBuf) -> PathBuf {
    path
}

pub(crate) fn rebase_path(value: &str, old: &Path, new: &Path) -> String {
    Path::new(value)
        .strip_prefix(old)
        .map(|relative| new.join(relative).to_string_lossy().into_owned())
        .unwrap_or_else(|_| value.to_string())
}

impl DataPaths {
    pub fn project_root(&self, project_id: &str) -> AppResult<PathBuf> {
        if uuid::Uuid::parse_str(project_id).is_err() {
            return Err(AppError::InvalidConfig("invalid project id".into()));
        }
        Ok(self.projects_dir.join(project_id))
    }

    pub fn ensure_project_dirs(&self, project_id: &str) -> AppResult<ProjectDirs> {
        let root = self.project_root(project_id)?;
        let inputs = root.join("inputs");
        let outputs = root.join("outputs");
        let thumbnails = root.join("thumbnails");
        for dir in [&root, &inputs, &outputs, &thumbnails] {
            fs::create_dir_all(dir)?;
        }
        Ok(ProjectDirs {
            root,
            inputs,
            outputs,
            thumbnails,
        })
    }
}

#[derive(Debug, Clone)]
pub struct ProjectDirs {
    pub root: PathBuf,
    pub inputs: PathBuf,
    pub outputs: PathBuf,
    pub thumbnails: PathBuf,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn creates_data_subdirectories_in_writable_dir() {
        let temp_root =
            std::env::temp_dir().join(format!("mona-canvas-test-{}", uuid::Uuid::new_v4()));
        let paths = initialize_data_paths(temp_root.clone()).unwrap();

        assert!(!paths.is_fallback);
        assert!(paths.logs_dir.is_dir());
        assert!(paths.projects_dir.is_dir());
        assert!(paths.global_assets_dir.is_dir());
        assert!(paths.cache_dir.is_dir());
        assert!(paths.templates_dir.is_dir());

        let _ = fs::remove_dir_all(&temp_root);
    }
}
