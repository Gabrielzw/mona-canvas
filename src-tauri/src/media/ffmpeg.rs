use crate::config::{strip_verbatim_prefix, AppError, AppResult};
use serde::{Deserialize, Serialize};
use std::{
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant},
};
use tokio_util::sync::CancellationToken;

#[derive(Clone, Copy, Serialize, Deserialize)]
pub enum Frame {
    First,
    Last,
    At(f64),
}

pub(crate) fn binary() -> AppResult<PathBuf> {
    let exe = std::env::current_exe()?;
    let dir = exe.parent().unwrap();
    #[cfg(test)]
    let dir = dir.parent().unwrap(); // cargo test runs under target/debug/deps
    Ok(dir.join(format!("ffmpeg{}", std::env::consts::EXE_SUFFIX)))
}

pub(super) fn command() -> AppResult<Command> {
    let exe = binary()?;
    if !exe.is_file() {
        return Err(AppError::Internal(
            "缺少 ffmpeg.exe，请重新安装 Mona Canvas".into(),
        ));
    }
    let mut cmd = Command::new(exe);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd.args(["-hide_banner", "-nostdin", "-nostats", "-y"]);
    Ok(cmd)
}

// Never interpret a renamed playlist or follow network URLs.
pub(super) fn local_video(cmd: &mut Command) {
    cmd.args([
        "-protocol_whitelist",
        "file",
        "-format_whitelist",
        "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi",
        "-threads",
        "2",
    ]);
}

pub(crate) fn check_audio(src: &Path) -> AppResult<()> {
    let mut cmd = command()?;
    cmd.args([
        "-protocol_whitelist",
        "file",
        "-format_whitelist",
        "mov,mp4,m4a,3gp,3g2,mj2,mp3,wav,aac",
        "-i",
    ])
    .arg(src)
    .args(["-map", "0:a:0", "-frames:a", "1", "-f", "null", "-"]);
    execute(cmd, &CancellationToken::new(), 30, "无法读取所选音频")?;
    Ok(())
}

fn run(
    src: &Path,
    dst: &Path,
    frame: Option<Frame>,
    seek_tail: bool,
    cancel: &CancellationToken,
) -> AppResult<String> {
    let mut cmd = command()?;
    local_video(&mut cmd);
    if seek_tail {
        cmd.args(["-sseof", "-1"]);
    } else if let Some(Frame::At(seconds)) = frame {
        cmd.arg("-ss").arg(format!("{seconds:.6}"));
    }
    cmd.arg("-i")
        .arg(strip_verbatim_prefix(src.to_owned()))
        .args(["-map", "0:V:0", "-an", "-sn", "-dn"]);
    if frame.is_none() {
        cmd.args([
            "-vf",
            "scale=480:480:force_original_aspect_ratio=decrease",
            "-q:v",
            "3",
        ]);
    }
    if matches!(frame, Some(Frame::Last)) {
        // Overwrite until EOF: keep the actual last decoded frame even for VFR.
        cmd.args(["-fps_mode", "passthrough", "-compression_level", "1"]);
    } else {
        cmd.args(["-frames:v", "1"]);
    }
    cmd.args(["-update", "1"]).arg(dst);
    let message = "未能抽取画面，请检查视频格式和指定秒数是否超出时长";
    let info = execute(cmd, cancel, 120, message)?;
    if !dst.is_file() {
        return Err(AppError::Ai(message.into()));
    }
    Ok(info)
}

pub(super) fn execute(
    mut cmd: Command,
    cancel: &CancellationToken,
    timeout: u64,
    message: &str,
) -> AppResult<String> {
    if cancel.is_cancelled() {
        return Err(AppError::Ai("已取消处理".into()));
    }
    let mut child = cmd
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| AppError::Ai(format!("无法启动 FFmpeg：{e}")))?;
    let mut stderr = child.stderr.take().unwrap();
    let log = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stderr.by_ref().take(65536).read_to_end(&mut buf);
        let _ = std::io::copy(&mut stderr, &mut std::io::sink());
        String::from_utf8_lossy(&buf).into_owned()
    });
    let start = Instant::now();
    let status = loop {
        if cancel.is_cancelled() || start.elapsed() > Duration::from_secs(timeout) {
            let _ = child.kill();
            let _ = child.wait();
            let _ = log.join();
            return Err(AppError::Ai(
                if cancel.is_cancelled() {
                    "已取消处理"
                } else {
                    "FFmpeg 处理超时，请缩短片段后重试"
                }
                .into(),
            ));
        }
        if let Some(status) = child.try_wait()? {
            break status;
        }
        std::thread::sleep(Duration::from_millis(25));
    };
    let info = log.join().unwrap_or_default();
    if !status.success() {
        let reason = if info.contains("No space left") {
            "磁盘空间不足，请清理缓存或释放工作空间所在磁盘的空间"
        } else if info.contains("Unknown encoder") || info.contains("Encoder not found") {
            "FFmpeg 缺少所需编码器，请安装支持 libx264 和 AAC 的版本"
        } else if info.contains("Permission denied") {
            "无法读写文件，请检查工作空间权限和文件占用情况"
        } else {
            message
        };
        return Err(AppError::Ai(reason.into()));
    }
    Ok(info)
}

pub fn extract(src: &Path, dst: &Path, frame: Frame, cancel: &CancellationToken) -> AppResult<()> {
    let last = matches!(frame, Frame::Last);
    let result = run(src, dst, Some(frame), last, cancel);
    if last && result.is_err() && !cancel.is_cancelled() && !dst.exists() {
        // A long audio tail or missing seek index can leave the final second empty.
        run(src, dst, Some(frame), false, cancel)?;
    } else {
        result?;
    }
    Ok(())
}

// Read presentation timestamps without decoding the entire movie. Presentation
// order may differ from packet order, and variable frame rates are common.
pub fn frame_times(src: &Path, cache: &Path) -> AppResult<Vec<f64>> {
    use std::io::{BufRead, BufReader};
    let index = cache.join(format!("{}.crc", uuid::Uuid::new_v4()));
    let mut cmd = command()?;
    local_video(&mut cmd);
    cmd.arg("-i")
        .arg(strip_verbatim_prefix(src.to_owned()))
        .args([
            "-map",
            "0:V:0",
            "-c:v",
            "copy",
            "-frames:v",
            "500001",
            "-f",
            "framecrc",
        ])
        .arg(&index);
    let message = "无法读取视频帧时间，请检查视频格式";
    let result = (|| {
        execute(cmd, &CancellationToken::new(), 60, message)?;
        let mut unit = None;
        let mut times = Vec::new();
        for line in BufReader::new(std::fs::File::open(&index)?).lines() {
            let line = line?;
            if let Some(tb) = line.strip_prefix("#tb 0: ") {
                unit = tb
                    .split_once('/')
                    .and_then(|(a, b)| Some(a.parse::<f64>().ok()? / b.parse::<f64>().ok()?));
            } else if !line.starts_with('#') {
                if let (Some(scale), Some(pts)) = (
                    unit,
                    line.split(',')
                        .nth(2)
                        .and_then(|s| s.trim().parse::<f64>().ok()),
                ) {
                    let time = pts * scale;
                    if time.is_finite() && time >= 0. {
                        times.push(time);
                    }
                }
            }
        }
        if times.is_empty() {
            return Err(AppError::Ai(message.into()));
        }
        if times.len() > 500000 {
            return Err(AppError::Ai("视频过长，请先裁剪后逐帧查看".into()));
        }
        times.sort_unstable_by(f64::total_cmp);
        times.dedup();
        Ok(times)
    })();
    let _ = std::fs::remove_file(index);
    result
}

pub struct Poster {
    pub width: u32,
    pub height: u32,
    pub duration: Option<f64>,
}

// A bad cover must never discard a downloaded original.
pub fn poster(src: &Path, dst: &Path) -> Option<Poster> {
    let info = match run(src, dst, None, false, &CancellationToken::new()) {
        Ok(info) => info,
        Err(err) => {
            log::warn!("视频封面生成失败：{err}");
            let _ = std::fs::remove_file(dst);
            return None;
        }
    };
    let (w, h) = image::image_dimensions(dst).ok()?;
    let (mut width, mut height) = regex::Regex::new(r"Video: .*?\b(\d{2,6})x(\d{2,6})\b")
        .unwrap()
        .captures(&info)
        .and_then(|c| Some((c[1].parse().ok()?, c[2].parse().ok()?)))
        .unwrap_or((w, h));
    if (w > h) != (width > height) {
        std::mem::swap(&mut width, &mut height);
    }
    let duration = duration(&info);
    Some(Poster {
        width,
        height,
        duration,
    })
}

pub(super) fn duration(info: &str) -> Option<f64> {
    regex::Regex::new(r"Duration: (\d+):(\d+):([\d.]+)")
        .unwrap()
        .captures(info)
        .and_then(|c| {
            Some(
                c[1].parse::<f64>().ok()? * 3600.
                    + c[2].parse::<f64>().ok()? * 60.
                    + c[3].parse::<f64>().ok()?,
            )
        })
}
