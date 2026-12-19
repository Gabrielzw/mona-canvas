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

// Called only on the blocking pool. Restrict input to local video containers;
// never interpret a renamed playlist or follow network URLs.
fn run(
    src: &Path,
    dst: &Path,
    frame: Option<Frame>,
    seek_tail: bool,
    cancel: &CancellationToken,
) -> AppResult<String> {
    let mut cmd = Command::new(binary()?);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd.args([
        "-hide_banner",
        "-nostdin",
        "-nostats",
        "-y",
        "-protocol_whitelist",
        "file",
        "-format_whitelist",
        "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi",
        "-threads",
        "2",
    ]);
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
    let mut child = cmd
        .args(["-update", "1"])
        .arg(dst)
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
        if cancel.is_cancelled() || start.elapsed() > Duration::from_secs(120) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(AppError::Ai("FFmpeg 处理已取消或超时".into()));
        }
        if let Some(status) = child.try_wait()? {
            break status;
        }
        std::thread::sleep(Duration::from_millis(25));
    };
    let info = log.join().unwrap_or_default();
    if !status.success() || !dst.is_file() {
        return Err(AppError::Ai(
            "未能抽取画面，请检查视频格式和指定秒数是否超出时长".into(),
        ));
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
    let duration = regex::Regex::new(r"Duration: (\d+):(\d+):([\d.]+)")
        .unwrap()
        .captures(&info)
        .and_then(|c| {
            Some(
                c[1].parse::<f64>().ok()? * 3600.
                    + c[2].parse::<f64>().ok()? * 60.
                    + c[3].parse::<f64>().ok()?,
            )
        });
    Some(Poster {
        width,
        height,
        duration,
    })
}
