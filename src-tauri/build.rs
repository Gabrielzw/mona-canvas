use std::{env, fs, path::PathBuf};

fn main() {
    let target = env::var("TARGET").unwrap();
    let suffix = if target.contains("windows") {
        ".exe"
    } else {
        ""
    };
    let dest = PathBuf::from(format!("binaries/ffmpeg-{target}{suffix}"));
    println!("cargo:rerun-if-env-changed=MONA_FFMPEG");
    let source = env::var_os("MONA_FFMPEG").map(PathBuf::from).or_else(|| {
        if dest.is_file() || env::var("HOST").unwrap() != target {
            return None;
        }
        env::split_paths(&env::var_os("PATH").unwrap_or_default())
            .map(|p| p.join(format!("ffmpeg{suffix}")))
            .find(|p| p.is_file())
    });
    if let Some(source) = source {
        println!("cargo:rerun-if-changed={}", source.display());
        fs::create_dir_all("binaries").unwrap();
        if source.canonicalize().ok() != dest.canonicalize().ok() {
            fs::copy(source, &dest).expect("无法准备 FFmpeg Sidecar");
        }
    }
    assert!(
        dest.is_file(),
        "请将静态 FFmpeg 放入 {} 或设置 MONA_FFMPEG",
        dest.display()
    );
    tauri_build::build()
}
