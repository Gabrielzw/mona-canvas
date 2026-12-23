use crate::{
    config::{AppError, AppResult, ProjectDirs},
    media::{ffmpeg, generate_image_thumbnail},
    providers::{Kind, Provider, Reply},
};
use std::path::PathBuf;
use tokio::{fs, io::AsyncWriteExt};

// Drop partial files when cancellation interrupts the download future.
pub(super) struct Files {
    pub path: PathBuf,
    pub thumb: Option<PathBuf>,
    pub text: Option<String>,
    pub committed: bool,
}

impl Drop for Files {
    fn drop(&mut self) {
        if !self.committed {
            let _ = std::fs::remove_file(&self.path);
            if let Some(thumb) = &self.thumb {
                let _ = std::fs::remove_file(thumb);
            }
        }
    }
}

pub(super) async fn save(
    provider: &Provider,
    dirs: ProjectDirs,
    id: &str,
    kind: Kind,
    reply: Reply,
) -> AppResult<Files> {
    let mut files = Files {
        path: dirs.outputs.join(format!("{id}.part")),
        thumb: None,
        text: None,
        committed: false,
    };
    let mut head = Vec::new();
    match reply {
        Reply::Text(text) => {
            fs::write(&files.path, &text).await?;
            files.text = Some(text);
        }
        Reply::Bytes(bytes) => {
            head.extend_from_slice(&bytes[..bytes.len().min(32)]);
            fs::write(&files.path, bytes).await?;
        }
        Reply::Url(url) => {
            let mut response = provider.download(&url).await?;
            let mut file = fs::File::create(&files.path).await?;
            let mut total = 0usize;
            let limit = if kind == Kind::Image {
                64 << 20
            } else {
                2usize << 30
            };
            while let Some(chunk) = response
                .chunk()
                .await
                .map_err(|_| AppError::Ai("下载中断".into()))?
            {
                total += chunk.len();
                if total > limit {
                    return Err(AppError::Ai("下载文件超出大小限制".into()));
                }
                head.extend_from_slice(&chunk[..chunk.len().min(32 - head.len())]);
                file.write_all(&chunk).await?;
            }
            file.flush().await?;
        }
        _ => return Err(AppError::Ai("没有可保存的结果".into())),
    }
    let ext = match kind {
        Kind::Llm => "txt",
        Kind::Video if head.get(4..8) == Some(b"ftyp") => "mp4",
        Kind::Video if head.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]) => "webm",
        Kind::Video => return Err(AppError::Ai("下载内容不是 MP4 或 WebM 视频".into())),
        Kind::Audio if head.starts_with(b"ID3") => "mp3",
        Kind::Audio if head.starts_with(b"RIFF") => "wav",
        Kind::Audio if head.starts_with(b"OggS") => "ogg",
        Kind::Audio if head.starts_with(b"fLaC") => "flac",
        Kind::Audio => return Err(AppError::Ai("无法识别返回的音频".into())),
        Kind::Image => match image::guess_format(&head) {
            Ok(image::ImageFormat::Png) => "png",
            Ok(image::ImageFormat::Jpeg) => "jpg",
            Ok(image::ImageFormat::WebP) => "webp",
            Ok(image::ImageFormat::Gif) => "gif",
            _ => return Err(AppError::Ai("无法识别返回的图片".into())),
        },
    };
    let path = files.path.with_extension(ext);
    std::fs::rename(&files.path, &path)?;
    files.path = path;
    if kind == Kind::Image {
        let src = files.path.clone();
        let dst = dirs.thumbnails.join(format!("{id}.jpg"));
        files.thumb = Some(dst.clone());
        tauri::async_runtime::spawn_blocking(move || generate_image_thumbnail(&src, &dst))
            .await
            .map_err(|_| AppError::Ai("生成缩略图失败".into()))?
            .map_err(AppError::Ai)?;
    } else if kind == Kind::Video {
        let src = files.path.clone();
        let dst = dirs.thumbnails.join(format!("{id}.jpg"));
        files.thumb =
            tauri::async_runtime::spawn_blocking(move || ffmpeg::poster(&src, &dst).map(|_| dst))
                .await
                .ok()
                .flatten();
    }
    Ok(files)
}
