//! Each site gets an opaque credential reference, never a password in SQLite.
use crate::config::{AppError, AppResult};
use keyring::{Entry, Error};

fn unavailable(_: Error) -> AppError {
    AppError::Ai("无法访问 Windows 凭据管理器".into())
}

fn entry(reference: &str) -> AppResult<Entry> {
    if !cfg!(windows) {
        return Err(AppError::Ai("需要 Windows 凭据管理器".into()));
    }
    Entry::new("com.monacanvas.desktop", reference).map_err(unavailable)
}

pub fn read(reference: &str) -> AppResult<Option<String>> {
    if reference.is_empty() {
        return Ok(None);
    }
    match entry(reference)?.get_password() {
        Ok(key) => Ok(Some(key)),
        Err(Error::NoEntry) => Ok(None),
        Err(err) => Err(unavailable(err)),
    }
}

pub fn write(reference: &str, key: &str) -> AppResult<()> {
    entry(reference)?.set_password(key).map_err(unavailable)
}

pub fn remove(reference: &str) -> AppResult<()> {
    if reference.is_empty() {
        return Ok(());
    }
    match entry(reference)?.delete_credential() {
        Ok(()) | Err(Error::NoEntry) => Ok(()),
        Err(err) => Err(unavailable(err)),
    }
}
