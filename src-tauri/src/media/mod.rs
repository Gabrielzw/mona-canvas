//! Local media import, thumbnail generation, and file helpers.
//! FFmpeg sidecar integration (video frame extraction / export) is planned for Phase 3.

use crate::config::{strip_verbatim_prefix, AppError, AppResult, DataPaths};
use crate::db::projects::NewAssetRecord;
use crate::db::Database;
use image::imageops::FilterType;
use serde::Serialize;
use serde_json::json;
use std::fs;
use std::path::{Path, PathBuf};
use uuid::Uuid;

const THUMB_MAX_DIM: u32 = 480;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedMedia {
    pub asset_id: String,
    pub kind: String,
    pub name: String,
    pub file_path: String,
    pub thumb_path: Option<String>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub size_bytes: u64,
}

fn classify_extension(ext: &str) -> Option<&'static str> {
    match ext.to_ascii_lowercase().as_str() {
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" => Some("image"),
        "mp4" | "mov" | "webm" | "mkv" | "avi" | "m4v" => Some("video"),
        _ => None,
    }
}

pub fn import_project_media(
    data_paths: &DataPaths,
    db: &Database,
    project_id: &str,
    source_path: &Path,
) -> AppResult<ImportedMedia> {
    if !source_path.is_file() {
        return Err(AppError::NotFound(format!(
            "源文件不存在: {}",
            source_path.display()
        )));
    }

    let ext = source_path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("");
    let kind = classify_extension(ext).ok_or_else(|| {
        AppError::InvalidConfig(format!("不支持的文件格式: .{ext}（仅支持常见图片与视频）"))
    })?;

    let display_name = source_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("untitled")
        .to_string();

    let dirs = data_paths.ensure_project_dirs(project_id)?;
    let asset_id = Uuid::new_v4().to_string();
    let dest_filename = format!("{asset_id}.{}", ext.to_ascii_lowercase());
    let dest_path = strip_verbatim_prefix(dirs.inputs.join(&dest_filename));

    fs::copy(source_path, &dest_path)?;
    let size_bytes = fs::metadata(&dest_path)?.len();

    let mut width: Option<u32> = None;
    let mut height: Option<u32> = None;
    let mut thumb_path: Option<String> = None;

    if kind == "image" {
        if let Ok((w, h)) = image::image_dimensions(&dest_path) {
            width = Some(w);
            height = Some(h);
        }
        match generate_image_thumbnail(&dest_path, &dirs.thumbnails.join(format!("{asset_id}.jpg")))
        {
            Ok((tw, th, saved)) => {
                if width.is_none() || height.is_none() {
                    width = Some(tw);
                    height = Some(th);
                }
                thumb_path = Some(saved.to_string_lossy().into_owned());
            }
            Err(err) => {
                log::warn!(
                    "Failed to generate thumbnail for '{}': {err}",
                    dest_path.display()
                );
            }
        }
    }

    let file_path_str = dest_path.to_string_lossy().into_owned();
    let meta_json = json!({
        "width": width,
        "height": height,
        "sizeBytes": size_bytes,
        "ext": ext.to_ascii_lowercase(),
    })
    .to_string();

    db.insert_asset(NewAssetRecord {
        id: &asset_id,
        scope: "project",
        project_id: Some(project_id),
        kind,
        file_path: &file_path_str,
        thumb_path: thumb_path.as_deref(),
        name: &display_name,
        meta_json: &meta_json,
    })?;

    Ok(ImportedMedia {
        asset_id,
        kind: kind.to_string(),
        name: display_name,
        file_path: file_path_str,
        thumb_path,
        width,
        height,
        size_bytes,
    })
}

fn generate_image_thumbnail(src: &Path, dst: &Path) -> Result<(u32, u32, PathBuf), String> {
    let img = image::open(src).map_err(|e| e.to_string())?;
    let (w, h) = (img.width(), img.height());
    let resized = if w > THUMB_MAX_DIM || h > THUMB_MAX_DIM {
        img.resize(THUMB_MAX_DIM, THUMB_MAX_DIM, FilterType::Triangle)
    } else {
        img
    };
    let rgb = resized.to_rgb8();
    let dst_clean = strip_verbatim_prefix(dst.to_path_buf());
    rgb.save_with_format(&dst_clean, image::ImageFormat::Jpeg)
        .map_err(|e| e.to_string())?;
    Ok((w, h, dst_clean))
}

pub fn save_asset_thumbnail(
    data_paths: &DataPaths,
    db: &Database,
    project_id: &str,
    asset_id: &str,
    bytes: &[u8],
) -> AppResult<String> {
    if asset_id.is_empty()
        || asset_id.contains('/')
        || asset_id.contains('\\')
        || asset_id.contains("..")
    {
        return Err(AppError::InvalidConfig("invalid asset id".into()));
    }
    let dirs = data_paths.ensure_project_dirs(project_id)?;
    let dst = strip_verbatim_prefix(dirs.thumbnails.join(format!("{asset_id}.jpg")));
    fs::write(&dst, bytes)?;
    let dst_str = dst.to_string_lossy().into_owned();
    db.update_asset_thumb(asset_id, &dst_str)?;
    Ok(dst_str)
}

pub fn copy_dir_recursive(src: &Path, dst: &Path) -> AppResult<()> {
    if !src.exists() {
        return Ok(());
    }
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        let target = dst.join(entry.file_name());
        if file_type.is_dir() {
            copy_dir_recursive(&entry.path(), &target)?;
        } else if file_type.is_file() {
            fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_scaled_jpeg_thumbnail() {
        let dir = std::env::temp_dir().join(format!("mona-media-test-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let src = dir.join("sample.png");
        let dst = dir.join("sample_thumb.jpg");

        let img = image::RgbImage::from_pixel(960, 540, image::Rgb([30, 120, 210]));
        img.save(&src).unwrap();

        let (w, h, saved) = generate_image_thumbnail(&src, &dst).unwrap();
        assert_eq!((w, h), (960, 540));
        assert!(saved.is_file());
        let (tw, th) = image::image_dimensions(&saved).unwrap();
        assert!(tw <= THUMB_MAX_DIM && th <= THUMB_MAX_DIM);
        assert_eq!(tw, 480);
        assert_eq!(th, 270);

        assert_eq!(classify_extension("PNG"), Some("image"));
        assert_eq!(classify_extension("mp4"), Some("video"));
        assert_eq!(classify_extension("exe"), None);

        let _ = fs::remove_dir_all(&dir);
    }
}
