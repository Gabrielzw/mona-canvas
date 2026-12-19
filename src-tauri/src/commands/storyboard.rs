use super::library::{source, with_media};
use crate::{
    config::{AppError, AppResult, DataPaths},
    db::{projects::NewAssetRecord, Database},
    media::{
        ffmpeg,
        storyboard::{combine, inspect, Shot},
    },
    AppState,
};
use serde::{Deserialize, Serialize};
use std::{fs, path::PathBuf, sync::Mutex};
use tauri::{ipc::Channel, State};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

#[derive(Default)]
pub struct ExportState(pub(super) Mutex<Option<CancellationToken>>);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Storyboard {
    #[serde(default)]
    preview: bool,
    shots: Vec<Shot>,
    portrait: bool,
    narration: Option<Audio>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Audio {
    asset_id: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Movie {
    asset_id: String,
    file_path: String,
    name: String,
}

fn media_file(
    paths: &DataPaths,
    db: &Database,
    project: &str,
    id: &str,
    kind: &str,
) -> AppResult<PathBuf> {
    let valid: bool = db.conn.lock().unwrap().query_row(
        "SELECT EXISTS(SELECT 1 FROM assets WHERE project_id=?1 AND id=?2 AND type=?3 AND scope='project')",
        [project, id, kind], |r| r.get(0))?;
    if !valid {
        return Err(AppError::NotFound("请选择当前项目中的对应素材".into()));
    }
    source(paths, db, Some(project), id)
        .map(|(path, _, _)| path)
        .map_err(|_| AppError::NotFound("素材文件缺失或不在项目目录，请重新导入".into()))
}

#[tauri::command]
pub async fn video_frames(
    state: State<'_, AppState>,
    project_id: String,
    asset_id: String,
) -> AppResult<Vec<f64>> {
    with_media(&state, move |paths, db| {
        let src = media_file(paths, db, &project_id, &asset_id, "video")?;
        ffmpeg::frame_times(&src, &paths.cache_dir)
    })
    .await
}

#[tauri::command]
pub async fn extract_still(
    state: State<'_, AppState>,
    project_id: String,
    asset_id: String,
    seconds: f64,
) -> AppResult<crate::media::ImportedMedia> {
    with_media(&state, move |paths, db| {
        if !seconds.is_finite() || seconds < 0. {
            return Err(AppError::Ai("时间无效".into()));
        }
        let src = media_file(paths, db, &project_id, &asset_id, "video")?;
        let dirs = paths.ensure_project_dirs(&project_id)?;
        let id = Uuid::new_v4().to_string();
        let file = dirs.outputs.join(format!("{id}.png"));
        let thumb = dirs.thumbnails.join(format!("{id}.jpg"));
        let name = format!("视频帧 {seconds:.3}s.png");
        let result = (|| {
            // FFmpeg selects the first frame at or after the seek timestamp.
            ffmpeg::extract(
                &src,
                &file,
                ffmpeg::Frame::At((seconds - 0.00001).max(0.)),
                &CancellationToken::new(),
            )?;
            let (w, h, _) =
                crate::media::generate_image_thumbnail(&file, &thumb).map_err(AppError::Ai)?;
            let size = file.metadata()?.len();
            let file_path = file.to_string_lossy().into_owned();
            let thumb_path = thumb.to_string_lossy().into_owned();
            db.insert_asset(NewAssetRecord {
                id: &id,
                scope: "project",
                project_id: Some(&project_id),
                kind: "image",
                file_path: &file_path,
                thumb_path: Some(&thumb_path),
                name: &name,
                meta_json: &serde_json::json!({"width":w,"height":h,"sizeBytes":size}).to_string(),
            })?;
            Ok(crate::media::ImportedMedia {
                asset_id: id,
                kind: "image".into(),
                name,
                file_path,
                thumb_path: Some(thumb_path),
                width: Some(w),
                height: Some(h),
                duration_sec: None,
                size_bytes: size,
            })
        })();
        if result.is_err() {
            let _ = fs::remove_file(file);
            let _ = fs::remove_file(thumb);
        }
        result
    })
    .await
}

#[tauri::command]
pub async fn video_duration(
    state: State<'_, AppState>,
    project_id: String,
    asset_id: String,
) -> AppResult<f64> {
    with_media(&state, move |paths, db| {
        let src = media_file(paths, db, &project_id, &asset_id, "video")?;
        let seconds = inspect(&src, &CancellationToken::new())?.seconds;
        db.conn.lock().unwrap().execute(
            "UPDATE assets SET meta_json=json_set(meta_json,'$.durationSec',?1) WHERE id=?2 AND project_id=?3",
            rusqlite::params![seconds,asset_id,project_id])?;
        Ok(seconds)
    }).await
}

#[tauri::command]
pub fn release_preview(state: State<'_, AppState>, id: Uuid) -> AppResult<()> {
    let cache = &state.data_paths.cache_dir;
    if !super::system::linked(&cache.symlink_metadata()?) {
        let _ = fs::remove_file(cache.join(format!("preview-{id}.mp4")));
    }
    Ok(())
}

#[tauri::command]
pub fn cancel_export(state: State<'_, ExportState>) {
    if let Some(token) = state.0.lock().unwrap().as_ref() {
        token.cancel();
    }
}

#[tauri::command]
pub async fn export_storyboard(
    state: State<'_, AppState>,
    export: State<'_, ExportState>,
    project_id: String,
    board: Storyboard,
    progress: Channel<String>,
) -> AppResult<Movie> {
    let cancel = CancellationToken::new();
    {
        let mut job = export.0.lock().unwrap();
        if job.is_some() {
            return Err(AppError::InvalidConfig("已有导出正在进行".into()));
        }
        *job = Some(cancel.clone());
    }
    let result = with_media(&state, move |paths, db| {
        render(paths, db, &project_id, board, &cancel, |stage| {
            let _ = progress.send(stage);
        })
    })
    .await;
    *export.0.lock().unwrap() = None;
    result
}

fn render(
    paths: &DataPaths,
    db: &Database,
    project: &str,
    board: Storyboard,
    cancel: &CancellationToken,
    progress: impl Fn(String),
) -> AppResult<Movie> {
    let count = board.shots.len();
    if count == 0 {
        return Err(AppError::InvalidConfig("请先添加视频镜头".into()));
    }
    let audio = board
        .narration
        .map(|a| media_file(paths, db, project, &a.asset_id, "audio"))
        .transpose()?;
    let mut clips = Vec::new();
    for (i, shot) in board.shots.iter().enumerate() {
        progress(format!("检查镜头 {}/{count}", i + 1));
        let check = || -> AppResult<_> {
            let path = media_file(paths, db, project, &shot.asset_id, "video")?;
            let info = inspect(&path, cancel)?;
            shot.length(&info)?;
            Ok((path, info))
        };
        clips.push(check().map_err(|e| AppError::Ai(format!("镜头 {}：{e}", i + 1)))?);
    }
    let id = Uuid::new_v4().to_string();
    let dirs = paths.ensure_project_dirs(project)?;
    let temp = paths.cache_dir.join(format!("export-{id}"));
    fs::create_dir(&temp)?;
    let work = || -> AppResult<Movie> {
        for (i, (shot, (src, info))) in board.shots.iter().zip(clips.iter()).enumerate() {
            progress(format!("编码镜头 {}/{count}", i + 1));
            shot.render(
                src,
                info,
                &temp.join(format!("{i}.mov")),
                board.portrait,
                board.preview,
                cancel,
            )
            .map_err(|e| AppError::Ai(format!("镜头 {}：{e}", i + 1)))?;
        }
        progress("拼接视频与音轨".into());
        combine(&temp, count, audio.as_deref(), cancel)?;
        let movie = temp.join("movie.mp4");
        if board.preview {
            let name = format!("preview-{id}.mp4");
            let output = paths.cache_dir.join(&name);
            fs::rename(movie, &output)?;
            return Ok(Movie {
                asset_id: id,
                name,
                file_path: output.to_string_lossy().into_owned(),
            });
        }
        let cover = temp.join("cover.jpg");
        let poster = ffmpeg::poster(&movie, &cover)
            .ok_or_else(|| AppError::Internal("成片校验失败，请检查素材后重试".into()))?;
        if cancel.is_cancelled() {
            return Err(AppError::Ai("已取消导出".into()));
        }
        let name = format!(
            "分镜-{}-{}.mp4",
            chrono::Local::now().format("%Y%m%d-%H%M%S"),
            &id[..8]
        );
        let output = dirs.outputs.join(&name);
        let thumbnail = dirs.thumbnails.join(format!("{id}.jpg"));
        let file_path = output.to_string_lossy().into_owned();
        let meta = serde_json::json!({"width":poster.width,"height":poster.height,
            "durationSec":poster.duration,"sizeBytes":movie.metadata()?.len(),"shots":count})
        .to_string();
        fs::rename(cover, &thumbnail)?;
        if let Err(e) = fs::rename(movie, &output) {
            let _ = fs::remove_file(thumbnail);
            return Err(e.into());
        }
        if let Err(e) = db.insert_asset(NewAssetRecord {
            id: &id,
            scope: "project",
            project_id: Some(project),
            kind: "video",
            file_path: &file_path,
            thumb_path: Some(&thumbnail.to_string_lossy()),
            name: &name,
            meta_json: &meta,
        }) {
            let _ = fs::remove_file(output);
            let _ = fs::remove_file(thumbnail);
            return Err(e);
        }
        Ok(Movie {
            asset_id: id,
            file_path,
            name,
        })
    };
    let result = work();
    if let Err(e) = fs::remove_dir_all(&temp) {
        log::warn!("导出缓存待清理：{e}");
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{config::initialize_data_paths, media::import_project_media};
    use std::process::Command;

    #[test]
    fn exports_trimmed_mixed_clips_and_rolls_back_cancellation() {
        let root = std::env::temp_dir().join(format!("mona-分镜 {}", Uuid::new_v4()));
        let paths = initialize_data_paths(root.clone()).unwrap();
        let db = Database::open(&paths.db_path).unwrap();
        let project = db.create_project("合成").unwrap().id;
        let make = |name: &str, args: &[&str]| {
            let file = root.join(name);
            assert!(Command::new(ffmpeg::binary().unwrap())
                .args(["-loglevel", "error"])
                .args(args)
                .arg(&file)
                .status()
                .unwrap()
                .success());
            import_project_media(&paths, &db, &project, &file, None)
                .unwrap()
                .asset_id
        };
        let landscape = make("横.mp4", &["-f","lavfi","-i",
            "color=red:s=160x90:r=30:d=1[r];color=blue:s=160x90:r=30:d=1[b];[r][b]concat=n=2:v=1:a=0",
            "-f","lavfi","-i","sine=frequency=330:duration=2","-c:v","mpeg4","-c:a","aac"]);
        let vertical = make(
            "竖.mp4",
            &[
                "-f",
                "lavfi",
                "-i",
                "color=green:s=90x160:r=25:d=1",
                "-c:v",
                "mpeg4",
            ],
        );
        let audio = make(
            "配音.wav",
            &["-f", "lavfi", "-i", "sine=frequency=440:duration=0.25"],
        );
        let board = || Storyboard {
            preview: false,
            shots: vec![
                Shot {
                    asset_id: vertical.clone(),
                    start: 0.,
                    end: Some(0.5),
                    muted: false,
                },
                Shot {
                    asset_id: landscape.clone(),
                    start: 1.25,
                    end: Some(1.75),
                    muted: false,
                },
                Shot {
                    asset_id: landscape.clone(),
                    start: 0.,
                    end: Some(0.5),
                    muted: true,
                },
            ],
            portrait: false,
            narration: Some(Audio {
                asset_id: audio.clone(),
            }),
        };
        let token = CancellationToken::new();
        let mut preview = board();
        preview.preview = true;
        preview.portrait = true;
        let proxy = render(&paths, &db, &project, preview, &token, |_| {}).unwrap();
        assert!((inspect(proxy.file_path.as_ref(), &token).unwrap().seconds - 1.5).abs() < 0.05);
        fs::remove_file(proxy.file_path).unwrap();
        let mut invalid = board();
        invalid.shots[0].end = Some(5.);
        assert!(render(&paths, &db, &project, invalid, &token, |_| {}).is_err());
        let other = db.create_project("另一个项目").unwrap();
        assert!(render(&paths, &db, &other.id, board(), &token, |_| {}).is_err());
        assert!(render(&paths, &db, &project, board(), &token, |stage| {
            if stage.starts_with("编码镜头 2") {
                token.cancel();
            }
        })
        .is_err());
        assert_eq!(fs::read_dir(&paths.cache_dir).unwrap().count(), 0);
        assert_eq!(db.list_project_assets(&project).unwrap().len(), 3);
        let movie = render(
            &paths,
            &db,
            &project,
            board(),
            &CancellationToken::new(),
            |_| {},
        )
        .unwrap();
        let asset = db
            .list_project_assets(&project)
            .unwrap()
            .into_iter()
            .find(|a| a.id == movie.asset_id)
            .unwrap();
        let meta: serde_json::Value = serde_json::from_str(&asset.meta_json).unwrap();
        assert_eq!(
            (meta["width"].as_u64(), meta["height"].as_u64()),
            (Some(1920), Some(1080))
        );
        assert!((meta["durationSec"].as_f64().unwrap() - 1.5).abs() < 0.05);
        assert!(PathBuf::from(asset.thumb_path.unwrap()).is_file());
        for (i, color) in [1, 2, 0].into_iter().enumerate() {
            let image = root.join(format!("{i}.png"));
            ffmpeg::extract(
                movie.file_path.as_ref(),
                &image,
                ffmpeg::Frame::At(0.25 + i as f64 * 0.5),
                &CancellationToken::new(),
            )
            .unwrap();
            let pixel = image::open(image).unwrap().to_rgb8().get_pixel(960, 540).0;
            assert!(
                pixel[color] > 100 && pixel[(color + 1) % 3] < 12,
                "{pixel:?}"
            );
        }
        let sound = Command::new(ffmpeg::binary().unwrap())
            .args([
                "-loglevel",
                "error",
                "-i",
                &movie.file_path,
                "-map",
                "0:a:0",
                "-ac",
                "1",
                "-ar",
                "8000",
                "-f",
                "s16le",
                "-",
            ])
            .output()
            .unwrap();
        let peak = |offset: usize| {
            sound.stdout[offset * 16..(offset + 100) * 16]
                .as_chunks::<2>()
                .0
                .iter()
                .map(|&pair| i16::from_le_bytes(pair).unsigned_abs())
                .max()
                .unwrap()
        };
        assert!(peak(50) > 200 && peak(650) > 200 && peak(1200) < 10);
        assert_eq!(fs::read_dir(&paths.cache_dir).unwrap().count(), 0);
        drop(db);
        fs::remove_dir_all(root).unwrap();
    }
}
