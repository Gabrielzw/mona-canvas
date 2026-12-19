use super::{decode_oriented_image, generate_image_thumbnail, ImportedMedia};
use crate::{
    config::{AppError, AppResult, DataPaths},
    db::Database,
};
use image::{imageops, Rgba, RgbaImage};
use serde::Deserialize;
use std::path::PathBuf;
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Edit {
    CenterCrop {
        ratio: f64,
    },
    Crop {
        rect: [f64; 4],
    },
    Split {
        x: Vec<f64>,
        y: Vec<f64>,
    },
    Join {
        vertical: bool,
        gap: u32,
        color: [u8; 4],
    },
    Remove {
        seed: [f64; 2],
        tolerance: u8,
    },
    Outline {
        points: Vec<[f64; 2]>,
    },
}

fn invalid() -> AppError {
    AppError::InvalidConfig("请检查图片数量、选区和切线位置".into())
}
fn check_size(pixels: u64) -> AppResult<()> {
    if pixels > 40_000_000 {
        return Err(AppError::InvalidConfig(
            "图片总像素过大，请缩小图片后再试（上限 4000 万像素）".into(),
        ));
    }
    Ok(())
}
fn cuts(values: &[f64], size: u32) -> AppResult<Vec<u32>> {
    let mut result = vec![0];
    for &v in values {
        let n = (v * f64::from(size)).round() as u32;
        if n <= *result.last().unwrap() || n >= size {
            return Err(invalid());
        }
        result.push(n);
    }
    result.push(size);
    Ok(result)
}

// Erase only the connected region around the sample. Matching colours
// enclosed by the subject (eyes, clothing, etc.) stay intact.
fn remove(img: &mut RgbaImage, [x, y]: [f64; 2], tolerance: u8) {
    let (w, h) = img.dimensions();
    let x = ((x * w as f64) as u32).min(w - 1);
    let y = ((y * h as f64) as u32).min(h - 1);
    let sample = *img.get_pixel(x, y);
    let mut pending = std::collections::VecDeque::from([y * w + x]);
    while let Some(i) = pending.pop_front() {
        let (x, y) = (i % w, i / w);
        let p = img.get_pixel_mut(x, y);
        if p[3] == 0 || (0..3).any(|c| p[c].abs_diff(sample[c]) > tolerance) {
            continue;
        }
        p[3] = 0;
        if x > 0 {
            pending.push_back(i - 1)
        }
        if x + 1 < w {
            pending.push_back(i + 1)
        }
        if y > 0 {
            pending.push_back(i - w)
        }
        if y + 1 < h {
            pending.push_back(i + w)
        }
    }
}

fn outline(img: &mut RgbaImage, points: &[[f64; 2]]) -> AppResult<()> {
    if !(3..=2048).contains(&points.len()) {
        return Err(invalid());
    }
    let (w, h) = img.dimensions();
    for y in 0..h {
        let row = (y as f64 + 0.5) / h as f64;
        let mut crossings = Vec::new();
        for (a, b) in points.iter().zip(points.iter().cycle().skip(1)) {
            if (a[1] > row) != (b[1] > row) {
                crossings.push(a[0] + (row - a[1]) * (b[0] - a[0]) / (b[1] - a[1]));
            }
        }
        crossings.sort_by(f64::total_cmp);
        let mut index = 0;
        for x in 0..w {
            while index < crossings.len() && crossings[index] * w as f64 <= x as f64 + 0.5 {
                index += 1
            }
            if index % 2 == 0 {
                img.get_pixel_mut(x, y)[3] = 0
            }
        }
    }
    Ok(())
}

fn render(mut images: Vec<RgbaImage>, edit: Edit) -> AppResult<(&'static str, Vec<RgbaImage>)> {
    if let Edit::CenterCrop { ratio } = edit {
        if images.is_empty() || !(0.1..=10.).contains(&ratio) {
            return Err(invalid());
        }
        let crops = images
            .into_iter()
            .map(|img| {
                let (w, h) = img.dimensions();
                let width = ((h as f64 * ratio).round() as u32).clamp(1, w);
                let height = ((w as f64 / ratio).round() as u32).clamp(1, h);
                imageops::crop_imm(&img, (w - width) / 2, (h - height) / 2, width, height)
                    .to_image()
            })
            .collect();
        return Ok(("批量裁剪", crops));
    }
    if let Edit::Join {
        vertical,
        gap,
        color,
    } = edit
    {
        if images.len() < 2 || gap > 512 {
            return Err(invalid());
        }
        let mut span = gap;
        let mut across = 0;
        for img in &images {
            span += gap + if vertical { img.height() } else { img.width() };
            across = across.max(if vertical { img.width() } else { img.height() });
        }
        let (w, h) = if vertical {
            (across + 2 * gap, span)
        } else {
            (span, across + 2 * gap)
        };
        check_size(w as u64 * h as u64)?;
        let mut output = RgbaImage::from_pixel(w, h, Rgba(color));
        let mut offset = gap;
        for img in images {
            let (x, y) = if vertical {
                ((w - img.width()) / 2, offset)
            } else {
                (offset, (h - img.height()) / 2)
            };
            imageops::overlay(&mut output, &img, x.into(), y.into());
            offset += gap + if vertical { img.height() } else { img.width() };
        }
        return Ok(("拼接", vec![output]));
    }
    if images.len() != 1 {
        return Err(invalid());
    }
    let mut img = images.pop().unwrap();
    let (w, h) = img.dimensions();
    match edit {
        Edit::Crop { rect: [l, t, r, b] } => {
            let [x, y, right, bottom] =
                [l * w as f64, t * h as f64, r * w as f64, b * h as f64].map(|v| v.round() as u32);
            if x >= right || y >= bottom || right > w || bottom > h {
                return Err(invalid());
            }
            Ok((
                "裁剪",
                vec![imageops::crop_imm(&img, x, y, right - x, bottom - y).to_image()],
            ))
        }
        Edit::Split { x, y } => {
            if x.len() != y.len() || !matches!(x.len(), 1 | 2) {
                return Err(invalid());
            }
            let mut tiles = vec![];
            let xs = cuts(&x, w)?;
            for row in cuts(&y, h)?.windows(2) {
                for col in xs.windows(2) {
                    tiles.push(
                        imageops::crop_imm(&img, col[0], row[0], col[1] - col[0], row[1] - row[0])
                            .to_image(),
                    );
                }
            }
            Ok(("切割", tiles))
        }
        Edit::Remove { seed, tolerance } => {
            remove(&mut img, seed, tolerance);
            Ok(("去背景", vec![img]))
        }
        Edit::Outline { points } => {
            outline(&mut img, &points)?;
            Ok(("去背景", vec![img]))
        }
        Edit::Join { .. } | Edit::CenterCrop { .. } => unreachable!(),
    }
}

pub fn save(
    paths: &DataPaths,
    db: &Database,
    project: &str,
    sources: &[PathBuf],
    edit: Edit,
) -> AppResult<Vec<ImportedMedia>> {
    let mut total = 0;
    let mut inputs = vec![];
    for path in sources {
        let (w, h) = image::image_dimensions(path).map_err(|_| invalid())?;
        total += u64::from(w) * u64::from(h);
        check_size(total)?;
        inputs.push(
            decode_oriented_image(path)
                .map_err(AppError::InvalidConfig)?
                .into_rgba8(),
        );
    }
    let (label, images) = render(inputs, edit)?;
    let dirs = paths.ensure_project_dirs(project)?;
    let mut files = vec![];
    let result = (|| -> AppResult<_> {
        let mut saved = vec![];
        for (i, img) in images.into_iter().enumerate() {
            let id = Uuid::new_v4().to_string();
            let path = dirs.outputs.join(format!("{id}.png"));
            let thumb = dirs.thumbnails.join(format!("{id}.jpg"));
            files.extend([path.clone(), thumb.clone()]);
            img.save(&path)
                .map_err(|e| AppError::Internal(e.to_string()))?;
            drop(img);
            let (w, h, thumb) =
                generate_image_thumbnail(&path, &thumb).map_err(AppError::Internal)?;
            saved.push(ImportedMedia {
                asset_id: id,
                kind: "image".into(),
                name: format!("{label} {:02}.png", i + 1),
                file_path: path.to_string_lossy().into_owned(),
                thumb_path: Some(thumb.to_string_lossy().into_owned()),
                width: Some(w),
                height: Some(h),
                duration_sec: None,
                size_bytes: path.metadata()?.len(),
            });
        }
        let mut conn = db.conn.lock().unwrap();
        let tx = conn.transaction()?;
        for m in &saved {
            let meta = serde_json::json!({"width":m.width,"height":m.height,"sizeBytes":m.size_bytes,"ext":"png"});
            tx.execute("INSERT INTO assets (id,scope,project_id,type,file_path,thumb_path,name,tags_json,meta_json,created_at)
                VALUES (?1,'project',?2,'image',?3,?4,?5,'[]',?6,?7)",rusqlite::params![
                m.asset_id,project,m.file_path,m.thumb_path,m.name,meta.to_string(),chrono::Utc::now().to_rfc3339()])?;
        }
        tx.commit()?;
        Ok(saved)
    })();
    if result.is_err() {
        for path in files {
            let _ = std::fs::remove_file(path);
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn batch_crop_centers_each_orientation_independently() {
        let input = [(7, 3), (4, 8)]
            .map(|(w, h)| RgbaImage::from_fn(w, h, |x, y| Rgba([x as u8, y as u8, 0, 255])));
        let (_, images) = render(input.into(), Edit::CenterCrop { ratio: 1. }).unwrap();
        assert_eq!(images[0].dimensions(), (3, 3));
        assert_eq!(images[1].dimensions(), (4, 4));
        assert_eq!(images[0].get_pixel(0, 0).0, [2, 0, 0, 255]);
        assert_eq!(images[1].get_pixel(0, 0).0, [0, 2, 0, 255]);
    }

    #[test]
    fn uneven_grid_keeps_every_pixel_in_reading_order() {
        let img = RgbaImage::from_fn(7, 5, |x, y| Rgba([x as u8, y as u8, 0, 255]));
        let (_, tiles) = render(
            vec![img.clone()],
            Edit::Split {
                x: vec![0.4],
                y: vec![0.5],
            },
        )
        .unwrap();
        assert_eq!(tiles.len(), 4);
        assert_eq!(
            tiles.iter().map(|i| i.width() * i.height()).sum::<u32>(),
            35
        );
        for (tile, (x, y)) in tiles.iter().zip([(0, 0), (3, 0), (0, 3), (3, 3)]) {
            assert_eq!(tile.get_pixel(0, 0), img.get_pixel(x, y));
        }
        let (_, crop) = render(
            vec![img],
            Edit::Crop {
                rect: [0.4, 0.5, 1., 1.],
            },
        )
        .unwrap();
        assert_eq!(crop[0], tiles[3]);
        let (_, joined) = render(
            tiles,
            Edit::Join {
                vertical: false,
                gap: 2,
                color: [0; 4],
            },
        )
        .unwrap();
        assert_eq!(joined[0].dimensions(), (24, 7));
        assert_eq!(joined[0].get_pixel(7, 2)[0], 3);
        assert!(cuts(&[0.4, 0.41], 7).is_err());
    }

    #[test]
    fn cutout_preserves_isolated_colours_and_alpha() {
        let mut img = RgbaImage::from_pixel(7, 7, Rgba([255; 4]));
        for y in 1..6 {
            for x in 1..6 {
                img.put_pixel(x, y, Rgba([0, 0, 0, 200]))
            }
        }
        img.put_pixel(3, 3, Rgba([255; 4]));
        remove(&mut img, [0., 0.], 20);
        assert_eq!(img.get_pixel(6, 6)[3], 0);
        assert_eq!(img.get_pixel(3, 3)[3], 255);
        outline(&mut img, &[[0., 0.], [1., 0.], [0., 1.]]).unwrap();
        assert_eq!(img.get_pixel(5, 5)[3], 0);
        assert_eq!(img.get_pixel(1, 1)[3], 200);
    }
}
