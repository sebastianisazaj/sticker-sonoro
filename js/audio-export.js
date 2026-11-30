// Recorte, suavizado y codificación del audio (MP3 con lamejs, WAV de respaldo).

const OUT_RATE = 44100;
const FADE = 0.15;
const LAME_URL = 'https://cdn.jsdelivr.net/npm/lamejs@1.2.1/lame.min.js';

// Curva de volumen: entrada y salida suaves (o un mínimo anti-clic).
export function applyEnvelope(param, t0, len, gain, fade) {
  const f = fade ? Math.min(FADE, len / 4) : Math.min(0.006, len / 4);
  param.setValueAtTime(0, t0);
  param.linearRampToValueAtTime(gain, t0 + f);
  param.setValueAtTime(gain, t0 + len - f);
  param.linearRampToValueAtTime(0, t0 + len);
}

// Devuelve un AudioBuffer mono (44,1 kHz por defecto) con el tramo elegido.
export function renderClip(buffer, start, len, { fade = true, gain = 1, rate = OUT_RATE } = {}) {
  const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const frames = Math.max(1, Math.ceil(len * rate));
  const off = new OAC(1, frames, rate);
  const src = off.createBufferSource();
  src.buffer = buffer;
  const g = off.createGain();
  applyEnvelope(g.gain, 0, len, gain, fade);
  src.connect(g);
  g.connect(off.destination);
  src.start(0, start, len);
  return new Promise((resolve, reject) => {
    off.oncomplete = (e) => resolve(e.renderedBuffer);
    const p = off.startRendering();
    if (p && p.then) p.then(resolve, reject);
  });
}

let lamePromise = null;
function loadLame() {
  if (window.lamejs) return Promise.resolve(window.lamejs);
  if (!lamePromise) {
    lamePromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = LAME_URL;
      s.async = true;
      s.crossOrigin = 'anonymous';
      s.onload = () => (window.lamejs ? resolve(window.lamejs) : reject(new Error('lamejs no disponible')));
      s.onerror = () => {
        lamePromise = null;
        reject(new Error('No se pudo cargar el codificador MP3'));
      };
      document.head.appendChild(s);
    });
  }
  return lamePromise;
}

// Precarga en segundo plano para que "Crear" sea instantáneo.
export function warmUpEncoder() {
  loadLame().catch(() => {});
}

export async function encodeMp3(audioBuffer, kbps = 128) {
  const lame = await loadLame();
  const enc = new lame.Mp3Encoder(1, audioBuffer.sampleRate, kbps);
  const pcm = toInt16(audioBuffer.getChannelData(0));
  const chunks = [];
  const BLOCK = 1152;
  for (let i = 0; i < pcm.length; i += BLOCK) {
    const out = enc.encodeBuffer(pcm.subarray(i, i + BLOCK));
    if (out.length) chunks.push(new Int8Array(out));
  }
  const end = enc.flush();
  if (end.length) chunks.push(new Int8Array(end));
  const blob = new Blob(chunks, { type: 'audio/mpeg' });
  if (blob.size < 200) throw new Error('MP3 vacío');
  return blob;
}

export function encodeWav(audioBuffer) {
  const data = toInt16(audioBuffer.getChannelData(0));
  const sr = audioBuffer.sampleRate;
  const ab = new ArrayBuffer(44 + data.length * 2);
  const v = new DataView(ab);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF');
  v.setUint32(4, 36 + data.length * 2, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, sr, true);
  v.setUint32(28, sr * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, 'data');
  v.setUint32(40, data.length * 2, true);
  new Int16Array(ab, 44).set(data);
  return new Blob([ab], { type: 'audio/wav' });
}

function toInt16(f32) {
  const out = new Int16Array(f32.length);
  for (let i = 0; i < f32.length; i++) {
    const s = Math.max(-1, Math.min(1, f32[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}
