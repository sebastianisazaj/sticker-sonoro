// Sticker Sonoro — une la imagen y el audio, genera los archivos y guía el último paso.

import { ImageEditor } from './image-editor.js';
import { AudioEditor } from './audio-editor.js';
import { encodeMp3, encodeWav, warmUpEncoder } from './audio-export.js';
import { burst } from './confetti.js';
import { makeWhatsAppSticker, whatsappFormatSupported, blobToBase64, OPUS_RATE } from './wa-format.js';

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

let hintTimer = 0;
async function loadImageFile(file) {
  if (!file) return;
  if (file.type && !file.type.startsWith('image/')) { toast('Ese archivo no es una imagen.'); return; }
  try {
    await img.load(file);
  } catch (err) {
    toast(err.message);
    return;
  }
  $('img-drop').hidden = true;
  $('img-editor').hidden = false;
  $('stage').classList.remove('is-touched');
  clearTimeout(hintTimer);
  hintTimer = setTimeout(() => $('stage').classList.add('is-touched'), 4500);
  syncRadio('shape-chips', 'shape', img.shape);
  changed();
}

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
  onLoaded: () => warmUpEncoder(),
});

// ---------- Estado general ----------
function changed() {
  if (state.result) state.stale = true;
  refresh();
}

function refresh() {
  const hasImg = !!img.src;
  const hasAud = audio.ready;
  const make = $('make');
  const showCta = !state.result || state.stale;
  $('cta').hidden = !showCta;
  make.disabled = !(hasImg && hasAud) || make.classList.contains('is-busy');
  $('make-label').textContent = state.result ? 'Actualizar sticker' : 'Crear mi sticker';
  $('make-hint').textContent = !hasImg && !hasAud ? 'Falta la imagen y el audio'
    : !hasImg ? 'Falta la imagen'
    : !hasAud ? 'Falta el audio'
    : state.result ? 'Hiciste cambios: actualiza tu sticker'
    : '¡Todo listo! Crea tu sticker';
  $('paso-listo').classList.toggle('is-stale', !!state.result && state.stale);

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
  $('make-label').textContent = 'Creando…';
  audio.stop();
  stopSticker();
  try {
    const [png, clip] = await Promise.all([img.toBlob(), audio.renderClip()]);
    let aud;
    let ext = 'mp3';
    try {
      aud = await encodeMp3(clip);
    } catch (err) {
      console.warn(err);
      aud = encodeWav(clip);
      ext = 'wav';
      toast('Guardé el audio en WAV porque no cargó el codificador MP3.');
    }
    if (state.result) {
      URL.revokeObjectURL(state.result.pngUrl);
      URL.revokeObjectURL(state.result.audUrl);
    }
    const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, '');
    state.result = {
      png, aud, ext,
      dur: clip.duration,
      pngName: `sticker-sonoro-${stamp}.png`,
      audName: `sticker-sonoro-${stamp}.${ext}`,
      pngUrl: URL.createObjectURL(png),
      audUrl: URL.createObjectURL(aud),
    };
    state.stale = false;
    showResult();
    burst();
  } catch (err) {
    console.error(err);
    toast('Algo falló creando el sticker. Intenta de nuevo.');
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
  $('png-meta').textContent = `PNG · 512 px · ${kb(r.png.size)}`;
  $('aud-meta').textContent = `${r.ext.toUpperCase()} · ${r.dur.toLocaleString('es', { maximumFractionDigits: 1 })} s · ${kb(r.aud.size)}`;
  player.src = r.audUrl;

  const files = [toFile(r.png, r.pngName), toFile(r.aud, r.audName)];
  $('share-both').hidden = !(isMobile && navigator.canShare?.({ files }));

  const card = $('paso-listo');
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
  player.play().then(() => stickerBtn.classList.add('is-playing')).catch(() => toast('No pude reproducir el audio.'));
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
    if (err.name !== 'AbortError') toast('No se pudo compartir. Usa los botones Guardar.');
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
  toast(`Guardado: ${name}`);
}

$('platform-hint').textContent = isIOS
  ? 'En iPhone se abre el menú de compartir: para la imagen elige «Guardar imagen» (queda en Fotos) y para el audio «Guardar en Archivos».'
  : isAndroid
    ? 'Los archivos quedan en la carpeta Descargas de tu celular.'
    : 'Estás en un computador: abre esta página en tu celular para crear el sticker allí, o pásale los dos archivos a tu teléfono.';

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
  if (!img.src || !audio.ready) { toast('Primero crea el sticker.'); return; }
  if (!whatsappFormatSupported()) {
    setSend('Este navegador no puede preparar el formato de WhatsApp. Usa Chrome o Edge actualizados.', 'error');
    return;
  }
  sendBtn.disabled = true;
  $('send-label').textContent = 'Enviando…';
  audio.stop();
  stopSticker();
  try {
    setSend('Preparando el sticker en el formato de WhatsApp…');
    img.draw();
    const clip = await audio.renderClip(OPUS_RATE);
    const pkg = await makeWhatsAppSticker(img.canvas, clip);
    const payload = {
      webp: await blobToBase64(pkg.webp),
      ogg: await blobToBase64(pkg.ogg),
      seconds: pkg.seconds,
      openForward: true,
    };
    const res = await askExtension(payload, (t) => setSend(t));
    if (res.ok) {
      setSend(res.forwardOpened
        ? '¡Listo! Quedó en tu chat contigo y se abrió «Reenviar» en WhatsApp Web.'
        : '¡Listo! Quedó en tu chat contigo en WhatsApp Web. Desde ahí lo puedes reenviar.', 'ok');
      burst();
    } else {
      setSend(res.error || 'No se pudo enviar.', 'error');
    }
  } catch (err) {
    console.error(err);
    setSend(err.message || 'No se pudo preparar el sticker.', 'error');
  } finally {
    sendBtn.disabled = false;
    $('send-label').textContent = 'Enviar con WhatsApp Web';
  }
});

// ---------- Hacer otro ----------
$('start-over').addEventListener('click', () => {
  stopSticker();
  audio.clear();
  img.clear();
  if (state.result) {
    URL.revokeObjectURL(state.result.pngUrl);
    URL.revokeObjectURL(state.result.audUrl);
  }
  state.result = null;
  state.stale = false;
  $('caption').value = '';
  img.caption = '';
  $('paso-listo').hidden = true;
  $('img-editor').hidden = true;
  $('img-drop').hidden = false;
  refresh();
  $('paso-imagen').scrollIntoView({ behavior: 'smooth', block: 'start' });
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
$('share-page').href = `https://wa.me/?text=${encodeURIComponent(`Haz stickers que suenan con tu voz 🔊 ${pageUrl}`)}`;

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
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toLocaleString('es', { maximumFractionDigits: 1 })} MB`;
}

syncRadio('shape-chips', 'shape', 'none');
syncRadio('caption-pos', 'pos', 'bottom');
syncRadio('font-chips', 'font', 'unbounded');
refresh();
