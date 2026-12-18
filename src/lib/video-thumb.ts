export interface CapturedVideoMeta {
  jpegBytes: number[];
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
    video.preload = "metadata";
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
      const targetTime =
        Number.isFinite(video.duration) && video.duration > 0.2
          ? Math.min(0.2, video.duration / 4)
          : 0;
      try {
        video.currentTime = targetTime;
      } catch {
        // Some streams fail seeking immediately; rely on loadeddata.
      }
    };

    const grabFrame = () => {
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
              jpegBytes: Array.from(new Uint8Array(buf)),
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
    video.onloadeddata = () => {
      if (video.currentTime === 0) {
        grabFrame();
      }
    };

    video.src = assetUrl;
  });
}
