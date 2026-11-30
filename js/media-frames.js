// Frames for animated stickers: animated GIF/WebP/PNG (WebCodecs ImageDecoder)
// and videos (seeking a <video> element and copying each frame).

export const ANIM_MAX_SECONDS = 10; // animation length cap (it loops while the sound plays)
const SRC_FPS = 12;                 // frames taken from videos per second
const MAX_SIDE = 640;               // frames are kept small to save memory
const MAX_FRAMES = 240;

const VIDEO_EXT = /\.(mp4|m4v|mov|webm|mkv|3gp|avi)$/i;

export const isVideoFile = (f) => (f.type || '').startsWith('video/') || VIDEO_EXT.test(f.name || '');
export const mayBeAnimated = (f) => /^image\/(gif|webp|png|apng|avif)$/i.test(f.type || '') || /\.(gif|webp|png|apng)$/i.test(f.name || '');

function fit(w, h) {
  const s = Math.min(1, MAX_SIDE / Math.max(w, h));
  return [Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s))];
}

export function closeFrames(frames) {
  for (const f of frames || []) {
    try { f.img.close?.(); } catch { /* already closed */ }
  }
}

// Returns [{ img, ms }] for an animated image, or null if it's a still image.
export async function decodeAnimatedImage(file) {
  if (typeof ImageDecoder === 'undefined') return null;
  const type = file.type || (/\.gif$/i.test(file.name) ? 'image/gif' : 'image/webp');
  try {
    if (!(await ImageDecoder.isTypeSupported(type))) return null;
  } catch {
    return null;
  }
  const dec = new ImageDecoder({ data: await file.arrayBuffer(), type });
  try {
    await dec.tracks.ready;
    await dec.completed.catch(() => {});
    const track = dec.tracks.selectedTrack;
    if (!track || track.frameCount <= 1) return null;
    const frames = [];
    let total = 0;
    for (let i = 0; i < track.frameCount && i < MAX_FRAMES && total < ANIM_MAX_SECONDS * 1000; i++) {
      const { image } = await dec.decode({ frameIndex: i });
      let ms = image.duration ? image.duration / 1000 : 100;
      if (!(ms >= 20)) ms = 100; // GIFs with 0 delay play at ~10 fps in browsers
      const [w, h] = fit(image.displayWidth, image.displayHeight);
      const img = await createImageBitmap(image, { resizeWidth: w, resizeHeight: h, resizeQuality: 'high' });
      image.close();
      frames.push({ img, ms });
      total += ms;
    }
    return frames.length > 1 ? frames : (closeFrames(frames), null);
  } finally {
    dec.close();
  }
}

export async function openVideo(file) {
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = url;
  try {
    await new Promise((resolve, reject) => {
      video.onloadeddata = resolve;
      video.onerror = () => reject(new Error('Couldn’t open that video. Try an MP4.'));
    });
    if (!video.videoWidth) throw new Error('That file has no video picture.');
    // Recordings made in the browser sometimes report Infinity until you seek to the end
    if (!Number.isFinite(video.duration)) {
      await seekTo(video, 1e7);
      await seekTo(video, 0);
    }
    if (!Number.isFinite(video.duration) || video.duration <= 0) throw new Error('Couldn’t read that video’s length.');
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
  return { video, url, duration: video.duration, name: file.name || 'video' };
}

export function closeVideo(v) {
  if (!v) return;
  v.video.removeAttribute('src');
  v.video.load();
  URL.revokeObjectURL(v.url);
}

// Frames from start..start+length (seconds). signal: { aborted } to cancel.
export async function extractVideoFrames(v, start, length, { onProgress, signal } = {}) {
  const { video } = v;
  const len = Math.max(0.5, Math.min(length, ANIM_MAX_SECONDS, v.duration - start));
  const n = Math.min(MAX_FRAMES, Math.max(2, Math.round(len * SRC_FPS)));
  const [w, h] = fit(video.videoWidth, video.videoHeight);
  const ms = (len * 1000) / n;
  const frames = [];
  try {
    for (let i = 0; i < n; i++) {
      if (signal && signal.aborted) throw new DOMException('aborted', 'AbortError');
      await seekTo(video, Math.min(v.duration - 0.02, start + (i * len) / n));
      frames.push({ img: await createImageBitmap(video, { resizeWidth: w, resizeHeight: h, resizeQuality: 'medium' }), ms });
      onProgress?.((i + 1) / n);
    }
  } catch (err) {
    closeFrames(frames);
    throw err;
  }
  return frames;
}

function seekTo(video, t) {
  return new Promise((resolve) => {
    if (Math.abs(video.currentTime - t) < 0.001 && video.readyState >= 2) {
      resolve();
      return;
    }
    const done = () => {
      video.removeEventListener('seeked', done);
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(done, 3000);
    video.addEventListener('seeked', done);
    video.currentTime = t;
  });
}
