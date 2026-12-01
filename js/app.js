// Sticker Sonoro — une la imagen y el audio, genera los archivos y guía el último paso.

import { ImageEditor } from './image-editor.js';
import { AudioEditor } from './audio-editor.js';
import { encodeMp3, encodeWav, warmUpEncoder } from './audio-export.js';
import { burst } from './confetti.js';
import { makeWhatsAppSticker, makeAnimatedWebp, whatsappFormatSupported, blobToBase64, OPUS_RATE } from './wa-format.js';
import {
  isVideoFile, mayBeAnimated, decodeAnimatedImage, openVideo, closeVideo, extractVideoFrames, closeFrames, ANIM_MAX_SECONDS,
} from './media-frames.js';

const $ = (id) => document.getElementById(id);
const ua = navigator.userAgent;
const isIOS = /iP(hone|ad|od)/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isAndroid = /Android/i.test(ua);
const isMobile = isIOS || isAndroid;

const state = { result: null, stale: false };

// ---------- Toast ----------
let toastTimer = 0;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('is-on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('is-on'), 3200);
}

// ---------- Paso 1: imagen ----------
const zoom = $('zoom');
const img = new ImageEditor($('img-canvas'), {
  onChange: changed,
  onZoom: (z) => { zoom.value = z; },
});

// What's in step 1: a still image, an animated image (GIF/WebP) or a video.
const media = {
  kind: 'image', video: null, linked: false, clipStart: 0, clipLen: 6, job: null, segKey: '',
  sound: 'none', soundBuf: null, keep: null,
};

let hintTimer = 0;
async function loadImageFile(file) {
  if (!file) return;
  const isVideo = isVideoFile(file);
  if (!isVideo && file.type && !file.type.startsWith('image/')) { toast('That file isn’t an image, GIF or video.'); return; }
  const hadImage = !!img.src;
  cancelJob();
  closeCurrentVideo();
  $('img-drop').hidden = true;
  $('img-editor').hidden = false;
  try {
    if (isVideo) {
      await loadVideo(file);
    } else {
      busy(mayBeAnimated(file) ? 'Reading frames…' : '');
      const frames = mayBeAnimated(file) ? await decodeAnimatedImage(file).catch(() => null) : null;
      if (frames) {
        img.setFrames(frames);
        media.kind = 'gif';
      } else {
        await img.load(file);
        media.kind = 'image';
      }
    }
  } catch (err) {
    toast(err.message || 'Couldn’t open that file.');
    if (!hadImage) {
      $('img-editor').hidden = true;
      $('img-drop').hidden = false;
    }
    return;
  } finally {
    busy('');
  }
  $('stage').classList.remove('is-touched');
  clearTimeout(hintTimer);
  hintTimer = setTimeout(() => $('stage').classList.add('is-touched'), 4500);
  syncRadio('shape-chips', 'shape', img.shape);
  updateMediaUI();
  changed();
}

function busy(text) {
  $('stage-busy').hidden = !text;
  if (text) $('stage-busy-text').textContent = text;
}

function updateMediaUI() {
  const isVid = media.kind === 'video' && !!media.video;
  $('clip-ctl').hidden = !isVid || media.linked;
  $('clip-linked').hidden = !isVid || !media.linked;
  $('anim-badge').hidden = !img.animated;
  renderVsound();
}

// ----- video -----
const clipStart = $('clip-start');
const clipLen = $('clip-len');

async function loadVideo(file) {
  busy('Opening the video…');
  const v = await openVideo(file);
  media.video = v;
  media.kind = 'video';
  media.linked = false;
  media.segKey = '';
  const maxLen = Math.min(ANIM_MAX_SECONDS, v.duration);
  media.clipStart = 0;
  media.clipLen = Math.min(6, maxLen);
  clipLen.min = String(Math.min(1, maxLen));
  clipLen.max = String(maxLen);
  clipLen.value = String(media.clipLen);
  clipStart.max = String(Math.max(0, v.duration - media.clipLen));
  clipStart.value = '0';
  updateClipOutputs();
  // Check the sound while the frames load, so the choice shows up quickly
  probeVideoSound(file, v);
  await extractClip({ fresh: true });
  if (!img.src) throw new Error('Couldn’t read frames from that video.');
}

function updateClipOutputs() {
  $('clip-start-out').textContent = `${(+clipStart.value).toFixed(1)} s`;
  $('clip-len-out').textContent = `${(+clipLen.value).toFixed(1)} s`;
}

let clipTimer = 0;
function scheduleExtract(ms = 450) {
  clearTimeout(clipTimer);
  clipTimer = setTimeout(() => extractClip(), ms);
}

clipStart.addEventListener('input', () => {
  media.clipStart = +clipStart.value;
  updateClipOutputs();
  scheduleExtract();
});
clipLen.addEventListener('input', () => {
  media.clipLen = +clipLen.value;
  const maxStart = Math.max(0, (media.video ? media.video.duration : 0) - media.clipLen);
  clipStart.max = String(maxStart);
  if (+clipStart.value > maxStart) { clipStart.value = String(maxStart); media.clipStart = maxStart; }
  updateClipOutputs();
  scheduleExtract();
});

// With the video's own sound, the animation follows the trimmed part of that sound.
function segment() {
  if (media.linked && audio.ready) {
    return [audio.selStart, Math.max(0.5, Math.min(ANIM_MAX_SECONDS, audio.selEnd - audio.selStart))];
  }
  return [media.clipStart, media.clipLen];
}

async function extractClip({ fresh = false } = {}) {
  const v = media.video;
  if (!v) return;
  const [start, len] = segment();
  const key = `${start.toFixed(2)}|${len.toFixed(2)}`;
  if (!fresh && key === media.segKey) return;
  cancelJob();
  const job = { aborted: false };
  media.job = job;
  busy('Reading frames… 0%');
  try {
    const frames = await extractVideoFrames(v, start, len, {
      signal: job,
      onProgress: (p) => { if (media.job === job) busy(`Reading frames… ${Math.round(p * 100)}%`); },
    });
    if (job.aborted || media.video !== v) { closeFrames(frames); return; }
    img.setFrames(frames, { fresh });
    media.segKey = key;
    if (fresh) syncRadio('shape-chips', 'shape', img.shape);
    updateMediaUI();
    changed();
  } catch (err) {
    if (err.name !== 'AbortError') toast(err.message || 'Couldn’t read that video.');
  } finally {
    if (media.job === job) {
      media.job = null;
      busy('');
    }
  }
}

function cancelJob() {
  if (media.job) media.job.aborted = true;
  media.job = null;
  clearTimeout(clipTimer);
}

function closeCurrentVideo() {
  if (media.video) closeVideo(media.video);
  media.video = null;
  media.linked = false;
  media.segKey = '';
  media.sound = 'none';
  media.soundBuf = null;
  media.keep = null;
}

// ----- "Use this video's sound?" — stays visible while a video is loaded -----
// media.sound: 'checking' | 'ready' | 'none' | 'error'; media.keep: null | 'yes' | 'no'
async function probeVideoSound(file, v) {
  media.sound = 'checking';
  renderVsound();
  const buf = await audio.probeVideoSound(file);
  if (media.video !== v) return;
  media.soundBuf = buf;
  media.sound = buf ? 'ready' : 'none';
  renderVsound();
}

function renderVsound() {
  const panel = $('vsound');
  const isVid = media.kind === 'video' && !!media.video;
  panel.hidden = !isVid;
  if (!isVid) return;
  const title = $('vsound-title');
  const sub = $('vsound-sub');
  const chips = $('vsound-chips');
  const usingVideo = media.keep === 'yes' && audio.ready && audio.origin === 'video';
  chips.hidden = media.sound !== 'ready';
  $('vsound-ready').hidden = !usingVideo;
  if (media.sound === 'checking') {
    title.textContent = 'Use this video’s sound?';
    sub.innerHTML = '<span class="spinner spinner--sm"></span>Checking the video’s sound…';
  } else if (media.sound === 'none') {
    title.textContent = 'This video has no sound';
    sub.textContent = 'Add a sound in step 2: upload one, record your voice or take it from another video.';
  } else {
    title.textContent = 'Use this video’s sound?';
    sub.textContent = media.keep === 'no'
      ? 'OK. Add a sound in step 2. You can switch back to the video’s sound any time.'
      : 'It plays in sync with the animation. You can change your mind any time.';
  }
  syncRadio('vsound-chips', 'keep', media.keep || '');
  if (!media.keep) chips.querySelector('button').tabIndex = 0;
}

function setKeepSound(choice) {
  if (!media.video || media.sound !== 'ready') return;
  media.keep = choice;
  if (choice === 'yes') {
    media.linked = true;
    audio.useBuffer(media.soundBuf, `Sound from ${media.video.name}`, { source: 'video' });
    extractClip();
    toast('Ready! The video’s sound is set.');
  } else {
    media.linked = false;
    // Drop the video's sound only if that's what's loaded; keep any other sound
    if (audio.ready && audio.origin === 'video') {
      audio.clear();
      changed();
    }
  }
  updateMediaUI();
}

radioGroup('vsound-chips', 'keep', (v) => setKeepSound(v));
$('vsound-create').addEventListener('click', () => $('make').click());

$('img-input').addEventListener('change', (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  loadImageFile(f);
});

const drop = $('img-drop');
['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('is-over'); }));
['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, () => drop.classList.remove('is-over')));
drop.addEventListener('drop', (e) => { e.preventDefault(); loadImageFile(e.dataTransfer?.files?.[0]); });
// Soltar una imagen nueva sobre el editor también funciona
$('stage').addEventListener('dragover', (e) => e.preventDefault());
$('stage').addEventListener('drop', (e) => { e.preventDefault(); loadImageFile(e.dataTransfer?.files?.[0]); });

zoom.addEventListener('input', () => img.setZoom(+zoom.value, true));
radioGroup('shape-chips', 'shape', (v) => img.setShape(v));
radioGroup('caption-pos', 'pos', (v) => img.setCaptionPos(v));
radioGroup('font-chips', 'font', (v) => img.setCaptionFont(v));
const captionSize = $('caption-size');
captionSize.addEventListener('input', () => {
  $('caption-size-out').textContent = captionSize.value;
  img.setCaptionSize(+captionSize.value);
});
$('border-toggle').addEventListener('change', (e) => img.setBorder(e.target.checked));
$('caption').addEventListener('input', (e) => img.setCaption(e.target.value));
$('img-reset').addEventListener('click', () => img.reset());
$('img-change').addEventListener('click', () => $('img-input').click());

// La fuente del texto puede llegar después; redibujamos cuando cargue.
document.fonts?.load("800 48px 'Unbounded'").then(() => img.render()).catch(() => {});

// ---------- Paso 2: audio ----------
const audio = new AudioEditor({
  onChange: changed,
  onError: toast,
  onLoaded: (source) => {
    warmUpEncoder();
    // A different sound breaks the link with the video's animation
    if (source !== 'video' && (media.linked || media.keep === 'yes')) {
      media.linked = false;
      if (media.keep === 'yes') media.keep = 'no';
    }
    updateMediaUI();
  },
});

// Long audio (up to 3 min) only makes sense with option A, which needs a computer.
const longToggle = $('long-toggle');
$('long-wrap').hidden = isMobile;
longToggle.addEventListener('change', () => {
  audio.setLongMode(longToggle.checked);
  $('rec-hint').textContent = longToggle.checked ? 'Up to 3 minutes' : 'Up to 10 seconds';
});

// ---------- Estado general ----------
function changed() {
  if (state.result) state.stale = true;
  if (media.linked) scheduleExtract(700); // re-sync the animation with the trimmed sound
  refresh();
}

function refresh() {
  const hasImg = !!img.src;
  const hasAud = audio.ready;
  const make = $('make');
  const showCta = !state.result || state.stale;
  $('cta').hidden = !showCta;
  make.disabled = !(hasImg && hasAud) || make.classList.contains('is-busy');
  $('make-label').textContent = state.result ? 'Update sticker' : 'Create my sticker';
  $('make-hint').textContent = !hasImg && !hasAud ? 'Add an image and a sound'
    : !hasImg ? 'Add an image'
    : !hasAud ? 'Add a sound'
    : state.result ? 'You made changes: update your sticker'
    : 'All set! Create your sticker';
  $('step-done').classList.toggle('is-stale', !!state.result && state.stale);

  const done = [hasImg, hasAud, !!state.result && !state.stale];
  const active = done.findIndex((d) => !d);
  document.querySelectorAll('#stepper li').forEach((li, i) => {
    li.classList.toggle('is-done', done[i]);
    li.classList.toggle('is-active', i === active);
  });
}

// ---------- Crear el sticker ----------
$('make').addEventListener('click', makeSticker);

async function makeSticker() {
  const btn = $('make');
  if (btn.disabled) return;
  btn.classList.add('is-busy');
  btn.disabled = true;
  $('make-label').textContent = 'Creating…';
  audio.stop();
  stopSticker();
  try {
    const clip = await audio.renderClip();
    // Still image → PNG. GIF/video → animated WebP.
    let still;
    let stillExt = 'png';
    let stillMeta;
    if (img.animated) {
      const { blob, side } = await makeAnimatedWebp(img);
      still = blob;
      stillExt = 'webp';
      stillMeta = `Animated WebP · ${side} px · ${kb(blob.size)}`;
    } else {
      still = await img.toBlob();
      stillMeta = `PNG · 512 px · ${kb(still.size)}`;
    }
    let aud;
    let ext = 'mp3';
    try {
      aud = await encodeMp3(clip);
    } catch (err) {
      console.warn(err);
      aud = encodeWav(clip);
      ext = 'wav';
      toast('Saved the audio as WAV because the MP3 encoder didn’t load.');
    }
    if (state.result) {
      URL.revokeObjectURL(state.result.pngUrl);
      URL.revokeObjectURL(state.result.audUrl);
    }
    const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, '');
    state.result = {
      png: still, aud, ext,
      animated: img.animated,
      pngMeta: stillMeta,
      dur: clip.duration,
      pngName: `sticker-sonoro-${stamp}.${stillExt}`,
      audName: `sticker-sonoro-${stamp}.${ext}`,
      pngUrl: URL.createObjectURL(still),
      audUrl: URL.createObjectURL(aud),
    };
    state.stale = false;
    showResult();
    burst();
  } catch (err) {
    console.error(err);
    toast('Something went wrong creating the sticker. Please try again.');
  } finally {
    btn.classList.remove('is-busy');
    refresh();
  }
}

function showResult() {
  const r = state.result;
  $('sticker-img').src = r.pngUrl;
  $('file-thumb').src = r.pngUrl;
  $('guide-thumb').src = r.pngUrl;
  $('png-meta').textContent = r.pngMeta;
  $('anim-note').hidden = !r.animated;
  $('aud-meta').textContent = `${r.ext.toUpperCase()} · ${r.dur.toLocaleString('en', { maximumFractionDigits: 1 })} s · ${kb(r.aud.size)}`;
  player.src = r.audUrl;

  const files = [toFile(r.png, r.pngName), toFile(r.aud, r.audName)];
  $('share-both').hidden = !(isMobile && navigator.canShare?.({ files }));
  $('long-note').hidden = r.dur <= 10.05;
  $('long-secs').textContent = r.dur < 60
    ? `${r.dur.toLocaleString('en', { maximumFractionDigits: 1 })} s`
    : `${Math.floor(r.dur / 60)} min ${Math.round(r.dur % 60)} s`;

  const card = $('step-done');
  const wasHidden = card.hidden;
  card.hidden = false;
  if (wasHidden) requestAnimationFrame(() => card.scrollIntoView({ behavior: 'smooth', block: 'start' }));
}

// ---------- Reproducir el sticker terminado ----------
const player = new Audio();
const stickerBtn = $('sticker-play');
stickerBtn.addEventListener('click', () => {
  if (!state.result) return;
  if (!player.paused) { stopSticker(); return; }
  audio.stop();
  player.currentTime = 0;
  player.play().then(() => stickerBtn.classList.add('is-playing')).catch(() => toast('Couldn’t play the audio.'));
});
player.addEventListener('ended', () => stickerBtn.classList.remove('is-playing'));
player.addEventListener('pause', () => stickerBtn.classList.remove('is-playing'));
function stopSticker() {
  player.pause();
  stickerBtn.classList.remove('is-playing');
}

// ---------- Guardar y compartir ----------
$('save-png').addEventListener('click', () => saveFile(state.result.png, state.result.pngName));
$('save-aud').addEventListener('click', () => saveFile(state.result.aud, state.result.audName));
$('share-both').addEventListener('click', async () => {
  const r = state.result;
  try {
    await navigator.share({ files: [toFile(r.png, r.pngName), toFile(r.aud, r.audName)] });
  } catch (err) {
    if (err.name !== 'AbortError') toast('Couldn’t share. Use the Save buttons.');
  }
});

async function saveFile(blob, name) {
  const file = toFile(blob, name);
  // En iPhone el menú de compartir es la forma de llevarlo a Fotos o Archivos.
  if (isIOS && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch (err) {
      if (err.name === 'AbortError') return;
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast(`Saved: ${name}`);
}

$('platform-hint').textContent = isIOS
  ? 'On iPhone the share sheet opens: for the image choose “Save Image” (it goes to Photos) and for the audio “Save to Files”.'
  : isAndroid
    ? 'The files are saved to your phone’s Downloads folder.'
    : 'You’re on a computer: use option A below, or open this page on your phone, or move both files to your phone.';

// ---------- Opción A: enviar con sonido por WhatsApp Web (extensión) ----------
const sendBtn = $('send-ext');
const sendStatus = $('send-status');

const extensionVersion = () => document.documentElement.dataset.stickerSonoroExt || null;

function updateSendPanel() {
  const hasExt = !!extensionVersion();
  $('send-mobile').hidden = !isMobile;
  $('send-ready').hidden = isMobile || !hasExt;
  $('send-install').hidden = isMobile || hasExt;
}
window.addEventListener('sticker-sonoro-ext', updateSendPanel);
updateSendPanel();

function setSend(text, kind = '') {
  sendStatus.textContent = text;
  sendStatus.className = `send-status${kind ? ` is-${kind}` : ''}`;
}

let sendSeq = 0;
function askExtension(payload, onProgress) {
  return new Promise((resolve) => {
    const id = `send-${Date.now()}-${++sendSeq}`;
    const onMsg = (e) => {
      if (e.source !== window || e.origin !== location.origin) return;
      const d = e.data;
      if (!d || d.source !== 'sticker-sonoro-ext' || d.id !== id) return;
      if (d.kind === 'progress') onProgress(d.text);
      if (d.kind === 'result') {
        window.removeEventListener('message', onMsg);
        resolve(d);
      }
    };
    window.addEventListener('message', onMsg);
    window.postMessage({ source: 'sticker-sonoro-page', kind: 'send', id, payload }, location.origin);
  });
}

sendBtn.addEventListener('click', async () => {
  if (!img.src || !audio.ready) { toast('Create the sticker first.'); return; }
  if (!whatsappFormatSupported()) {
    setSend('This browser can’t build the WhatsApp format. Use an up-to-date Chrome or Edge.', 'error');
    return;
  }
  sendBtn.disabled = true;
  $('send-label').textContent = 'Sending…';
  audio.stop();
  stopSticker();
  try {
    setSend('Building the sticker in WhatsApp’s format…');
    const clip = await audio.renderClip(OPUS_RATE);
    const pkg = await makeWhatsAppSticker(img, clip);
    const payload = {
      webp: await blobToBase64(pkg.webp),
      ogg: await blobToBase64(pkg.ogg),
      seconds: pkg.seconds,
      side: pkg.side,
      openForward: true,
    };
    const res = await askExtension(payload, (t) => setSend(t));
    if (res.ok) {
      setSend(res.forwardOpened
        ? 'Done! It’s in your chat with yourself and Forward is open in WhatsApp Web.'
        : 'Done! It’s in your chat with yourself in WhatsApp Web. You can forward it from there.', 'ok');
      burst();
    } else {
      setSend(res.error || 'Couldn’t send it.', 'error');
    }
  } catch (err) {
    console.error(err);
    setSend(err.message || 'Couldn’t build the sticker.', 'error');
  } finally {
    sendBtn.disabled = false;
    $('send-label').textContent = 'Send with WhatsApp Web';
  }
});

// ---------- Hacer otro ----------
$('start-over').addEventListener('click', () => {
  stopSticker();
  cancelJob();
  closeCurrentVideo();
  media.kind = 'image';
  audio.clear();
  img.clear();
  updateMediaUI();
  if (state.result) {
    URL.revokeObjectURL(state.result.pngUrl);
    URL.revokeObjectURL(state.result.audUrl);
  }
  state.result = null;
  state.stale = false;
  $('caption').value = '';
  img.caption = '';
  $('step-done').hidden = true;
  $('img-editor').hidden = true;
  $('img-drop').hidden = false;
  refresh();
  $('step-image').scrollIntoView({ behavior: 'smooth', block: 'start' });
});

// ---------- Sticker de ejemplo (suena con Web Audio) ----------
const demo = $('demo');
demo.addEventListener('click', () => {
  demo.classList.remove('is-boing');
  void demo.offsetWidth;
  demo.classList.add('is-boing');
  boing();
});

let demoCtx = null;
function boing() {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  demoCtx = demoCtx || new AC();
  demoCtx.resume?.();
  const t = demoCtx.currentTime;
  const notes = [523.25, 659.25, 783.99, 1046.5];
  notes.forEach((f, i) => {
    const o = demoCtx.createOscillator();
    const g = demoCtx.createGain();
    o.type = 'triangle';
    const at = t + i * 0.09;
    o.frequency.setValueAtTime(f * 0.7, at);
    o.frequency.exponentialRampToValueAtTime(f, at + 0.05);
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(0.22, at + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, at + 0.28);
    o.connect(g);
    g.connect(demoCtx.destination);
    o.start(at);
    o.stop(at + 0.3);
  });
}

// ---------- Compartir la página ----------
const pageUrl = location.href.split('#')[0].split('?')[0];
$('share-page').href = `https://wa.me/?text=${encodeURIComponent(`Sticker Talk, By Sebotas: make WhatsApp stickers that talk 🔊 ${pageUrl}`)}`;

// ---------- Utilidades ----------
function radioGroup(id, key, onPick) {
  const group = $(id);
  group.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    syncRadio(id, key, b.dataset[key]);
    onPick(b.dataset[key]);
  });
  group.addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    const btns = [...group.querySelectorAll('button')];
    const i = btns.indexOf(document.activeElement);
    const next = btns[(i + (e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1) + btns.length) % btns.length];
    next.focus();
    next.click();
  });
}

function syncRadio(id, key, value) {
  $(id).querySelectorAll('button').forEach((b) => {
    const on = b.dataset[key] === value;
    b.setAttribute('aria-checked', String(on));
    b.tabIndex = on ? 0 : -1;
  });
}

function toFile(blob, name) {
  return new File([blob], name, { type: blob.type });
}

function kb(bytes) {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toLocaleString('en', { maximumFractionDigits: 1 })} MB`;
}

syncRadio('shape-chips', 'shape', 'none');
syncRadio('caption-pos', 'pos', 'bottom');
syncRadio('font-chips', 'font', 'unbounded');
refresh();
