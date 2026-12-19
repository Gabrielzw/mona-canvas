use super::ffmpeg::{command, duration, execute, local_video};
use crate::config::{AppError, AppResult};
use serde::Deserialize;
use std::{fs, path::Path};
use tokio_util::sync::CancellationToken;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Shot {
    pub asset_id: String,
    pub start: f64,
    pub end: Option<f64>,
    pub muted: bool,
}

pub struct VideoInfo {
    pub seconds: f64,
    audio: bool,
}

// Read the container header with the bundled binary, without needing ffprobe.
pub fn inspect(src: &Path, cancel: &CancellationToken) -> AppResult<VideoInfo> {
    let mut cmd = command()?;
    local_video(&mut cmd);
    cmd.arg("-i").arg(src).args([
        "-map", "0:V:0", "-map", "0:a:0?", "-t", "0", "-c", "copy", "-f", "null", "-",
    ]);
    let info = execute(cmd, cancel, 30, "视频无法读取，请检查文件或重新导入 MP4")?;
    let seconds = duration(&info)
        .filter(|s| s.is_finite() && *s > 0.)
        .ok_or_else(|| AppError::InvalidConfig("无法识别视频时长，请先转为标准 MP4".into()))?;
    Ok(VideoInfo {
        seconds,
        audio: info
            .lines()
            .any(|line| line.trim_start().starts_with("Stream #0:") && line.contains("Audio:")),
    })
}

impl Shot {
    pub fn length(&self, info: &VideoInfo) -> AppResult<f64> {
        let end = self.end.unwrap_or(info.seconds);
        if !self.start.is_finite()
            || !end.is_finite()
            || self.start < 0.
            || end > info.seconds
            || end - self.start < 1. / 24.
        {
            return Err(AppError::InvalidConfig(format!(
                "请在 0–{:.2} 秒内裁剪，至少保留一帧（1/24 秒）",
                info.seconds
            )));
        }
        // A whole number of video frames is also an exact number of 48 kHz samples.
        Ok(((end - self.start) * 24.).round() / 24.)
    }

    // Normalize one clip at a time: memory and open decoders don't grow with the
    // number of shots. Encode AAC only once at the end to avoid gaps at cuts.
    pub fn render(
        &self,
        src: &Path,
        info: &VideoInfo,
        dest: &Path,
        portrait: bool,
        preview: bool,
        cancel: &CancellationToken,
    ) -> AppResult<()> {
        let length = self.length(info)?;
        let (long, short) = if preview { (768, 432) } else { (1920, 1080) };
        let (w, h) = if portrait {
            (short, long)
        } else {
            (long, short)
        };
        let mut cmd = command()?;
        cmd.args(["-xerror", "-abort_on", "empty_output_stream"]);
        local_video(&mut cmd);
        cmd.arg("-ss")
            .arg(format!("{:.6}", self.start))
            .arg("-i")
            .arg(src);
        let audio = if self.muted || !info.audio {
            cmd.args(["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo"]);
            "1:a:0"
        } else {
            "0:a:0"
        };
        let filters = format!(
            "scale={w}:{h}:force_original_aspect_ratio=decrease:force_divisible_by=2,\
             pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=24,\
             tpad=stop_mode=clone:stop_duration={length:.6}"
        );
        cmd.args([
            "-map",
            "0:V:0",
            "-map",
            audio,
            "-map_metadata",
            "-1",
            "-map_chapters",
            "-1",
        ])
        .args([
            "-vf",
            &filters,
            "-af",
            "aresample=48000:async=1:first_pts=0,apad",
        ])
        .args([
            "-ac",
            "2",
            "-c:a",
            "pcm_s16le",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
        ])
        .args(["-preset", "veryfast", "-crf", "19", "-threads", "4", "-t"])
        .arg(format!("{length:.6}"))
        .arg(dest);
        execute(cmd, cancel, 3600, "无法编码此片段，请检查源视频和裁剪范围")?;
        Ok(())
    }
}

pub fn combine(
    dir: &Path,
    count: usize,
    narration: Option<&Path>,
    cancel: &CancellationToken,
) -> AppResult<()> {
    // The concat manifest contains only names generated here, never user paths.
    let list: String = (0..count).map(|i| format!("file '{i}.mov'\n")).collect();
    fs::write(dir.join("clips.txt"), list)?;
    let mut cmd = command()?;
    cmd.current_dir(dir).args([
        "-protocol_whitelist",
        "file",
        "-f",
        "concat",
        "-safe",
        "1",
        "-i",
        "clips.txt",
    ]);
    if let Some(path) = narration {
        let mix = "[0:a:0][1:a:0]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,\
                   alimiter=limit=0.95:latency=1[mix]";
        cmd.args([
            "-protocol_whitelist",
            "file",
            "-format_whitelist",
            "mp3,wav,aac,mov,mp4,m4a,3gp,3g2,mj2",
            "-i",
        ])
        .arg(path)
        .args(["-filter_complex", mix, "-map", "0:v:0", "-map", "[mix]"]);
    } else {
        cmd.args(["-map", "0:v:0", "-map", "0:a:0"]);
    }
    cmd.args([
        "-c:v",
        "copy",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-movflags",
        "+faststart",
        "movie.mp4",
    ]);
    execute(cmd, cancel, 3600, "拼接失败，请检查配音文件和磁盘空间")?;
    Ok(())
}
