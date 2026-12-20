//! Local media import, thumbnail generation, and file helpers.
pub mod edit;
pub mod ffmpeg;
pub mod storyboard;

use crate::config::{strip_verbatim_prefix, AppError, AppResult, DataPaths};
use crate::db::projects::NewAssetRecord;
use crate::db::Database;
use image::imageops::FilterType;
use image::{DynamicImage, ImageDecoder, ImageReader, Rgba, RgbaImage};
use serde::Serialize;
use serde_json::json;
use std::fs;
use std::path::{Path, PathBuf};
use uuid::Uuid;

const THUMB_MAX_DIM: u32 = 480;

#[derive(Clone, Copy, Serialize, serde::Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum MediaKind {
    Image,
    Audio,
    Video,
}

impl MediaKind {
    pub fn name(self) -> &'static str {
        match self {
            Self::Image => "image",
            Self::Audio => "audio",
            Self::Video => "video",
        }
    }

    pub fn reference(port: &str, source: &str) -> Option<Self> {
        match (port, source) {
            ("reference", "imageInput" | "image" | "frame") => Some(Self::Image),
            ("referenceAudio", "audioInput") => Some(Self::Audio),
            ("referenceVideo", "videoInput" | "video") => Some(Self::Video),
            _ => None,
        }
    }
}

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
    pub duration_sec: Option<f64>,
    pub size_bytes: u64,
}

pub(crate) fn classify_extension(ext: &str) -> Option<&'static str> {
    match ext.to_ascii_lowercase().as_str() {
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" => Some("image"),
        "mp4" | "mov" | "webm" | "mkv" | "avi" | "m4v" => Some("video"),
        "mp3" | "wav" | "m4a" | "aac" => Some("audio"),
        _ => None,
    }
}

pub fn import_project_media(
    data_paths: &DataPaths,
    db: &Database,
    project_id: &str,
    source_path: &Path,
    expected_kind: Option<&str>,
) -> AppResult<ImportedMedia> {
    import_media(
        data_paths,
        db,
        Some(project_id),
        source_path,
        expected_kind,
        None,
    )
}

pub fn import_media(
    data_paths: &DataPaths,
    db: &Database,
    project_id: Option<&str>,
    source_path: &Path,
    expected_kind: Option<&str>,
    label: Option<&str>,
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
        AppError::InvalidConfig(format!(
            "不支持的文件格式: .{ext}（仅支持常见图片、音频与视频）"
        ))
    })?;
    if let Some(expected) = expected_kind {
        if expected != kind {
            return Err(AppError::InvalidConfig(format!(
                "文件类型不匹配：需要 {expected}，实际为 {kind}"
            )));
        }
    }

    let display_name = label
        .or_else(|| source_path.file_name().and_then(|n| n.to_str()))
        .unwrap_or("untitled")
        .to_string();

    let (inputs, thumbnails) = if let Some(id) = project_id {
        let dirs = data_paths.ensure_project_dirs(id)?;
        (dirs.inputs, dirs.thumbnails)
    } else {
        let dir = &data_paths.global_assets_dir;
        fs::create_dir_all(dir.join("thumbnails"))?;
        (dir.clone(), dir.join("thumbnails"))
    };
    let asset_id = Uuid::new_v4().to_string();
    let dest_filename = format!("{asset_id}.{}", ext.to_ascii_lowercase());
    let dest_path = strip_verbatim_prefix(inputs.join(&dest_filename));

    let size_bytes = fs::copy(source_path, &dest_path).inspect_err(|_| {
        let _ = fs::remove_file(&dest_path);
    })?;
    let thumbnail = thumbnails.join(format!("{asset_id}.jpg"));
    let mut duration_sec = None;
    let (width, height, thumb_path) = if kind == "image" {
        let (w, h, saved) = generate_image_thumbnail(&dest_path, &thumbnail).map_err(|err| {
            let _ = fs::remove_file(&dest_path);
            let _ = fs::remove_file(&thumbnail);
            AppError::InvalidConfig(format!("无法生成图片缩略图: {err}"))
        })?;
        (Some(w), Some(h), Some(saved.to_string_lossy().into_owned()))
    } else if kind == "audio" {
        (None, None, None)
    } else if let Some(poster) = ffmpeg::poster(&dest_path, &thumbnail) {
        duration_sec = poster.duration;
        (
            Some(poster.width),
            Some(poster.height),
            Some(thumbnail.to_string_lossy().into_owned()),
        )
    } else {
        (None, None, None)
    };

    let file_path_str = dest_path.to_string_lossy().into_owned();
    let meta_json = json!({
        "width": width,
        "height": height,
        "durationSec": duration_sec,
        "sizeBytes": size_bytes,
        "ext": ext.to_ascii_lowercase(),
    })
    .to_string();

    let insert_result = db.insert_asset(NewAssetRecord {
        id: &asset_id,
        scope: if project_id.is_some() {
            "project"
        } else {
            "global"
        },
        project_id,
        kind,
        file_path: &file_path_str,
        thumb_path: thumb_path.as_deref(),
        name: &display_name,
        meta_json: &meta_json,
    });
    if let Err(err) = insert_result {
        let _ = fs::remove_file(&dest_path);
        if let Some(thumb) = &thumb_path {
            let _ = fs::remove_file(thumb);
        }
        return Err(err);
    }

    Ok(ImportedMedia {
        asset_id,
        kind: kind.to_string(),
        name: display_name,
        file_path: file_path_str,
        thumb_path,
        width,
        height,
        duration_sec,
        size_bytes,
    })
}

pub(crate) fn generate_image_thumbnail(
    src: &Path,
    dst: &Path,
) -> Result<(u32, u32, PathBuf), String> {
    let img = decode_oriented_image(src)?;
    let (w, h) = (img.width(), img.height());
    let resized = if w > THUMB_MAX_DIM || h > THUMB_MAX_DIM {
        img.resize(THUMB_MAX_DIM, THUMB_MAX_DIM, FilterType::Triangle)
    } else {
        img
    };
    let rgba = resized.to_rgba8();
    let mut background =
        RgbaImage::from_pixel(rgba.width(), rgba.height(), Rgba([255, 255, 255, 255]));
    image::imageops::overlay(&mut background, &rgba, 0, 0);
    let rgb = image::DynamicImage::ImageRgba8(background).to_rgb8();
    let dst_clean = strip_verbatim_prefix(dst.to_path_buf());
    rgb.save_with_format(&dst_clean, image::ImageFormat::Jpeg)
        .map_err(|e| e.to_string())?;
    Ok((w, h, dst_clean))
}

pub(crate) fn decode_oriented_image(src: &Path) -> Result<DynamicImage, String> {
    let mut decoder = ImageReader::open(src)
        .map_err(|err| err.to_string())?
        .into_decoder()
        .map_err(|err| err.to_string())?;
    let orientation = decoder.orientation().map_err(|err| err.to_string())?;
    let mut image = DynamicImage::from_decoder(decoder).map_err(|err| err.to_string())?;
    image.apply_orientation(orientation);
    Ok(image)
}

pub fn save_asset_thumbnail(
    data_paths: &DataPaths,
    db: &Database,
    project_id: &str,
    asset_id: &str,
    bytes: &[u8],
) -> AppResult<String> {
    db.require_project_video(project_id, asset_id)?;
    if bytes.len() > 2 * 1024 * 1024 || !bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        return Err(AppError::InvalidConfig("无效的 JPEG 封面".into()));
    }
    let dirs = data_paths.ensure_project_dirs(project_id)?;
    let dst = dirs.thumbnails.join(format!("{asset_id}.jpg"));
    let temp = dirs.thumbnails.join(format!("{}.tmp", Uuid::new_v4()));
    if let Err(err) = fs::write(&temp, bytes).and_then(|()| fs::rename(&temp, &dst)) {
        let _ = fs::remove_file(&temp);
        return Err(err.into());
    }
    let dst_str = dst.to_string_lossy().into_owned();
    db.update_asset_thumb(project_id, asset_id, &dst_str)?;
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
