import { saveAssetThumbnail } from "@/lib/ipc";

export interface CapturedVideoMeta {
  jpegBytes: Uint8Array;
  width: number;
  height: number;
  durationSec: number;
}

const MAX_THUMB_DIM = 480;

/**
 * Captures a lightweight JPEG poster frame from a local video served via Tauri's asset:// protocol,
 * then immediately disposes the temporary <video> element so no idle video decoder stays resident.
 */
export function captureVideoThumbnail(assetUrl: string): Promise<CapturedVideoMeta | null> {
  return new Promise((resolve) => {
    if (!assetUrl) {
      resolve(null);
      return;
    }

    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.crossOrigin = "anonymous";

    let settled = false;
    const finish = (result: CapturedVideoMeta | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.pause();
      video.removeAttribute("src");
      video.load();
      resolve(result);
    };

    const timer = window.setTimeout(() => finish(null), 6000);

    video.onerror = () => finish(null);

    video.onloadedmetadata = () => {
      const duration = Number.isFinite(video.duration) ? video.duration : 0;
      if (duration <= 0.2) return;
      const targetTime = Math.min(0.2, duration / 4);
      try {
        video.currentTime = targetTime;
      } catch {
        // Some streams fail seeking immediately; rely on loadeddata.
      }
    };

    let grabbing = false;
    const grabFrame = () => {
      if (settled || grabbing || video.seeking || video.readyState < 2) return;
      grabbing = true;
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      if (!vw || !vh) {
        finish(null);
        return;
      }
      const scale = Math.min(1, MAX_THUMB_DIM / Math.max(vw, vh));
      const cw = Math.max(1, Math.round(vw * scale));
      const ch = Math.max(1, Math.round(vh * scale));
      const canvas = document.createElement("canvas");
      canvas.width = cw;
      canvas.height = ch;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        finish(null);
        return;
      }
      try {
        ctx.drawImage(video, 0, 0, cw, ch);
        canvas.toBlob(
          async (blob) => {
            if (!blob) {
              finish(null);
              return;
            }
            const buf = await blob.arrayBuffer();
            finish({
              jpegBytes: new Uint8Array(buf),
              width: vw,
              height: vh,
              durationSec: Number.isFinite(video.duration) ? video.duration : 0,
            });
          },
          "image/jpeg",
          0.82,
        );
      } catch {
        finish(null);
      }
    };

    video.onseeked = grabFrame;
    video.onloadeddata = grabFrame;

    video.src = assetUrl;
  });
}

type Poster = Omit<CapturedVideoMeta, "jpegBytes"> & { thumbPath: string };
type Consumer = () => boolean;
const captures = new Map<string, { task: Promise<Poster | null>; consumers: Consumer[] }>();
let queue = Promise.resolve();

// Copied nodes share one capture and disk write. Skip stale jobs before decoding
// and again before IPC; each node also checks ownership before applying the result.
export function queuePoster(projectId: string, assetId: string, url: string, current: Consumer) {
  const key = `${projectId}:${assetId}`;
  const existing = captures.get(key);
  if (existing) {
    existing.consumers.push(current);
    return existing.task;
  }
  const consumers = [current];
  const needed = () => consumers.some((check) => check());
  const task = queue.then(async () => {
    if (!needed()) return null;
    const captured = await captureVideoThumbnail(url);
    if (!captured || !needed()) return null;
    const { jpegBytes, ...metadata } = captured;
    const thumbPath = await saveAssetThumbnail(projectId, assetId, jpegBytes);
    return { ...metadata, thumbPath };
  }).catch(() => null);
  captures.set(key, { task, consumers });
  queue = task.then(() => { captures.delete(key); });
  return task;
}
