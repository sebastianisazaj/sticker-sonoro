// Audio editor: upload or record, see the waveform, trim and listen.

import { applyEnvelope, renderClip } from './audio-export.js';

// WhatsApp's own sticker creator takes up to 10 s; 9.9 s leaves room for MP3 padding.
export const SHORT_MAX = 9.9;
// Long mode (option A, extension only). WhatsApp Web doesn't check the duration of a
// sticker's audio; in public tests the limit on phones was the file size (~1 MB),
// which Opus fits for ~3 min at ~39 kbps.
export const LONG_MAX = 180;
const MIN_LEN = 0.3;
const FULL_VIEW_MAX = 20;       // audio up to 20 s is shown whole
const VIEW_LEN = 16;            // longer audio: 16 s window + overview strip
const MAX_AUDIO_FILE = 80 * 1024 * 1024;
const MAX_VIDEO_FILE = 300 * 1024 * 1024;
const VIDEO_EXT = /\.(mp4|m4v|mov|webm|mkv|3gp|avi)$/i;

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const fmt = (t) => t.toLocaleString('en', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const fmtClock = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
// 8.4 s · 1:05.2
const fmtSec = (t) => (t < 60 ? `${fmt(t)} s` : `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`);

export class AudioEditor {
  constructor({ onChange = () => {}, onError = () => {}, onLoaded = () => {} } = {}) {
    const $ = (id) => document.getElementById(id);
    this.el = {
      pick: $('audio-pick'), input: $('audio-input'), videoInput: $('video-input'), recBtn: $('rec-start'),
      loading: $('audio-loading'), loadingText: $('audio-loading-text'),
      recorder: $('recorder'), recTime: $('rec-time'), recMax: $('rec-max'), recProg: $('rec-progress'), recRing: $('rec-ring'), recStop: $('rec-stop'),
      editor: $('wave-editor'), name: $('audio-name'),
      wave: $('wave'), canvas: $('wave-canvas'), sel: $('sel'), hl: $('handle-l'), hr: $('handle-r'), playhead: $('playhead'),
      ovWrap: $('overview-wrap'), overview: $('overview'), ovCanvas: $('overview-canvas'), ovSel: $('ov-sel'),
      tStart: $('t-start'), tEnd: $('t-end'), tDur: $('t-dur'),
      play: $('audio-play'), fade: $('fade-toggle'), norm: $('norm-toggle'), change: $('audio-change'),
      card: $('step-audio'),
    };
    this.onChange = onChange;
    this.onError = onError;
    this.onLoaded = onLoaded;
    this.buffer = null;
    this.selStart = 0;
    this.selEnd = 0;
    this.view = [0, 1];
    this.fade = this.el.fade.checked;
    this.normalize = this.el.norm.checked;
    this.source = null;
    this.drawRaf = 0;
    this.longMode = false;
    this.bind();
  }

  get ready() { return !!this.buffer; }
  get maxLen() { return this.longMode ? LONG_MAX : SHORT_MAX; }
  get recMax() { return this.longMode ? LONG_MAX : 10; }

  // Turns long audio (up to 3 min) on or off and adapts the current selection.
  setLongMode(on) {
    this.longMode = !!on;
    if (!this.buffer) return;
    this.stop();
    const dur = this.buffer.duration;
    if (this.longMode) this.selEnd = Math.min(dur, this.selStart + LONG_MAX);
    else if (this.selEnd - this.selStart > SHORT_MAX) this.selEnd = this.selStart + SHORT_MAX;
    this.normCache = null;
    this.hasOverview = !this.longMode && dur > FULL_VIEW_MAX;
    this.el.ovWrap.hidden = !this.hasOverview;
    this.centerView();
    this.layout();
    this.onChange();
  }

  audioCtx() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC();
    }
    return this.ctx;
  }

  // ---------- carga ----------
  bind() {
    const { el } = this;
    for (const input of [el.input, el.videoInput]) {
      input.addEventListener('change', () => {
        const f = input.files[0];
        input.value = '';
        if (f) this.loadFile(f);
      });
    }
    el.recBtn.addEventListener('click', () => this.startRecording());
    el.recStop.addEventListener('click', () => this.stopRecording());
    el.change.addEventListener('click', () => { this.stop(); this.showPanel('pick'); });
    el.play.addEventListener('click', () => (this.source ? this.stop() : this.play()));
    el.fade.addEventListener('change', () => { this.fade = el.fade.checked; this.stop(); this.onChange(); });
    el.norm.addEventListener('change', () => { this.normalize = el.norm.checked; this.stop(); this.onChange(); });

    // Soltar un archivo sobre la tarjeta de audio
    el.card.addEventListener('dragover', (e) => { e.preventDefault(); });
    el.card.addEventListener('drop', (e) => {
      e.preventDefault();
      const f = e.dataTransfer?.files?.[0];
      if (f) this.loadFile(f);
    });

    this.bindWave();
    this.bindOverview();
    this.bindKeys();
    new ResizeObserver(() => this.layout()).observe(el.wave);
    matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => this.layout());
  }

  // Acepta audio o video: de un video se toma solo la pista de sonido.
  async loadFile(file) {
    const isVideo = (file.type || '').startsWith('video/') || VIDEO_EXT.test(file.name || '');
    const max = isVideo ? MAX_VIDEO_FILE : MAX_AUDIO_FILE;
    if (file.size > max) {
      this.onError(`That file is too big. Use one under ${Math.round(max / 1024 / 1024)} MB.`);
      return;
    }
    this.stop();
    this.el.loadingText.textContent = isVideo ? 'Pulling the sound out of the video…' : 'Reading the audio…';
    this.el.loading.hidden = false;
    try {
      const name = file.name || (isVideo ? 'video' : 'audio');
      await this.decode(await file.arrayBuffer(), isVideo ? `Sound from ${name}` : name, false, isVideo);
    } catch (err) {
      this.onError(err.message || 'Couldn’t read that audio.');
    } finally {
      this.el.loading.hidden = true;
    }
  }

  async decodeArrayBuffer(arrayBuffer, isVideo = false) {
    const ctx = this.audioCtx();
    let buf;
    try {
      buf = await new Promise((resolve, reject) => {
        const p = ctx.decodeAudioData(arrayBuffer, resolve, reject);
        if (p && p.then) p.then(resolve, reject);
      });
    } catch {
      throw new Error(isVideo
        ? 'Couldn’t get the sound from that video: it may have no audio or an unsupported format. Try an MP4.'
        : 'Couldn’t read that audio. Try MP3, M4A or WAV.');
    }
    if (!buf || buf.duration < 0.2) throw new Error(isVideo ? 'That video has no sound.' : 'That audio is empty or too short.');
    return buf;
  }

  // Decodes a video's sound without using it. Returns null if it has none (or only silence).
  async probeVideoSound(file) {
    if (file.size > MAX_VIDEO_FILE) return null;
    try {
      const buf = await this.decodeArrayBuffer(await file.arrayBuffer(), true);
      const env = buildEnvelope(buf);
      return env.max > 0.004 ? buf : null;
    } catch {
      return null;
    }
  }

  async decode(arrayBuffer, name, fromRecording, isVideo = false) {
    const buf = await this.decodeArrayBuffer(arrayBuffer, isVideo);
    this.useBuffer(buf, name, { fromRecording, source: fromRecording ? 'record' : 'file' });
  }

  // source: 'file' | 'record' | 'video' (sound taken from the sticker's own video)
  useBuffer(buf, name, { fromRecording = false, source = 'file' } = {}) {
    this.stop();
    this.origin = source;
    this.buffer = buf;
    this.envelope = buildEnvelope(buf);
    const dur = buf.duration;
    this.hasOverview = !this.longMode && dur > FULL_VIEW_MAX;
    this.normCache = null;

    let s = 0;
    let e = Math.min(dur, this.maxLen);
    if (fromRecording) [s, e] = this.autoTrim();
    this.selStart = s;
    this.selEnd = e;
    this.centerView();

    this.el.name.textContent = `${name} · ${fmtClock(dur)}`;
    this.el.ovWrap.hidden = !this.hasOverview;
    this.showPanel('editor');
    requestAnimationFrame(() => this.layout());
    this.onLoaded(source);
    this.onChange();
  }

  autoTrim() {
    const { env, bucket, max } = this.envelope;
    const sr = this.buffer.sampleRate;
    const th = max * 0.08;
    let a = 0;
    let b = env.length - 1;
    while (a < env.length && env[a] < th) a++;
    while (b > a && env[b] < th) b--;
    let s = Math.max(0, (a * bucket) / sr - 0.08);
    let e = Math.min(this.buffer.duration, ((b + 1) * bucket) / sr + 0.15);
    if (e - s < MIN_LEN || a >= env.length) { s = 0; e = this.buffer.duration; }
    if (e - s > this.maxLen) e = s + this.maxLen;
    return [s, e];
  }

  clear() {
    this.stop();
    this.buffer = null;
    this.showPanel('pick');
  }

  showPanel(which) {
    this.el.pick.hidden = which !== 'pick';
    this.el.recorder.hidden = which !== 'rec';
    this.el.editor.hidden = which !== 'editor';
  }

  // ---------- grabación ----------
  async startRecording() {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      this.onError('This browser can’t record. Upload an audio file instead.');
      return;
    }
    this.stop();
    let stream;
    try {
      if (navigator.audioSession) navigator.audioSession.type = 'play-and-record';
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (err) {
      this.onError(err && err.name === 'NotAllowedError'
        ? 'I need permission to use the microphone.'
        : 'No microphone found.');
      return;
    }
    // Safari/iOS decodifican mejor su propio MP4; Chrome y Firefox, WebM/Ogg.
    const ua = navigator.userAgent;
    const appleWebKit = /iP(hone|ad|od)/.test(ua)
      || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
      || (/Safari/.test(ua) && !/Chrome|Chromium|Edg|Android|Firefox/.test(ua));
    const types = appleWebKit
      ? ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm']
      : ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
    const type = types.find((t) => MediaRecorder.isTypeSupported?.(t));
    const rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
    const chunks = [];
    rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };

    const ctx = this.audioCtx();
    ctx.resume?.();
    const node = ctx.createMediaStreamSource(stream);
    const an = ctx.createAnalyser();
    an.fftSize = 1024;
    node.connect(an);
    const data = new Float32Array(an.fftSize);

    this.showPanel('rec');
    this.rec = rec;
    const recMax = this.recMax;
    this.el.recMax.textContent = fmtSec(recMax);
    const t0 = performance.now();

    rec.onstop = async () => {
      cancelAnimationFrame(this.recRaf);
      stream.getTracks().forEach((t) => t.stop());
      node.disconnect();
      this.rec = null;
      if (navigator.audioSession) navigator.audioSession.type = 'playback';
      const blob = new Blob(chunks, { type: rec.mimeType || type || 'audio/webm' });
      this.el.loading.hidden = false;
      this.showPanel('none');
      try {
        await this.decode(await blob.arrayBuffer(), 'My recording', true);
      } catch (err) {
        this.onError(err.message);
        this.showPanel('pick');
      } finally {
        this.el.loading.hidden = true;
      }
    };
    rec.start(250);

    const tick = () => {
      const t = (performance.now() - t0) / 1000;
      an.getFloatTimeDomainData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
      const lvl = Math.min(1, Math.sqrt(sum / data.length) * 5);
      this.el.recRing.style.setProperty('--lvl', (1 + lvl * 0.9).toFixed(3));
      this.el.recTime.textContent = fmtSec(Math.min(t, recMax)).replace(/ s$/, '');
      this.el.recProg.style.width = `${Math.min(100, (t / recMax) * 100)}%`;
      if (t >= recMax) { this.stopRecording(); return; }
      this.recRaf = requestAnimationFrame(tick);
    };
    tick();
  }

  stopRecording() {
    if (this.rec && this.rec.state !== 'inactive') this.rec.stop();
  }

  // ---------- vista y dibujo ----------
  centerView() {
    const dur = this.buffer.duration;
    if (!this.hasOverview) { this.view = [0, dur]; return; }
    const mid = (this.selStart + this.selEnd) / 2;
    const v0 = clamp(mid - VIEW_LEN / 2, 0, dur - VIEW_LEN);
    this.view = [v0, v0 + VIEW_LEN];
  }

  layout() {
    if (!this.buffer || this.el.editor.hidden) return;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    for (const c of [this.el.canvas, this.hasOverview && this.el.ovCanvas].filter(Boolean)) {
      const r = c.getBoundingClientRect();
      c.width = Math.max(1, Math.round(r.width * this.dpr));
      c.height = Math.max(1, Math.round(r.height * this.dpr));
    }
    const cs = getComputedStyle(document.documentElement);
    this.colors = {
      a: cs.getPropertyValue('--wave-a').trim(),
      b: cs.getPropertyValue('--wave-b').trim(),
      off: cs.getPropertyValue('--ink-3').trim(),
    };
    if (this.hasOverview) this.drawOverview();
    this.update();
  }

  update() {
    const [v0, v1] = this.view;
    const span = v1 - v0;
    const l = ((this.selStart - v0) / span) * 100;
    const r = ((this.selEnd - v0) / span) * 100;
    this.el.sel.style.left = `${l}%`;
    this.el.sel.style.width = `${r - l}%`;
    if (this.hasOverview) {
      const d = this.buffer.duration;
      this.el.ovSel.style.left = `${(this.selStart / d) * 100}%`;
      this.el.ovSel.style.width = `${((this.selEnd - this.selStart) / d) * 100}%`;
    }
    const len = this.selEnd - this.selStart;
    this.el.tStart.textContent = fmtSec(this.selStart);
    this.el.tEnd.textContent = fmtSec(this.selEnd);
    this.el.tDur.textContent = fmtSec(len);
    this.el.tDur.classList.toggle('is-max', len >= this.maxLen - 0.05);
    this.el.hl.setAttribute('aria-valuenow', this.selStart.toFixed(1));
    this.el.hl.setAttribute('aria-valuetext', `${fmt(this.selStart)} seconds`);
    this.el.hr.setAttribute('aria-valuenow', this.selEnd.toFixed(1));
    this.el.hr.setAttribute('aria-valuetext', `${fmt(this.selEnd)} seconds`);
    cancelAnimationFrame(this.drawRaf);
    this.drawRaf = requestAnimationFrame(() => this.drawMain());
  }

  drawMain() {
    const c = this.el.canvas;
    const g = c.getContext('2d');
    const W = c.width;
    const H = c.height;
    const dpr = this.dpr;
    g.clearRect(0, 0, W, H);
    const bar = 3 * dpr;
    const gap = 2 * dpr;
    const step = bar + gap;
    const n = Math.floor(W / step);
    const [v0, v1] = this.view;
    const grad = g.createLinearGradient(0, 0, W, 0);
    grad.addColorStop(0, this.colors.a);
    grad.addColorStop(1, this.colors.b);
    const pad = 14 * dpr;
    for (let i = 0; i < n; i++) {
      const ta = v0 + ((i * step) / W) * (v1 - v0);
      const tb = v0 + (((i + 1) * step) / W) * (v1 - v0);
      const amp = this.peak(ta, tb);
      const h = Math.max(3 * dpr, amp * (H - pad * 2));
      const x = i * step + gap / 2;
      const tm = (ta + tb) / 2;
      const inside = tm >= this.selStart && tm <= this.selEnd;
      g.fillStyle = inside ? grad : this.colors.off;
      g.globalAlpha = inside ? 1 : 0.45;
      roundBar(g, x, (H - h) / 2, bar, h);
    }
    g.globalAlpha = 1;
  }

  drawOverview() {
    const c = this.el.ovCanvas;
    const g = c.getContext('2d');
    const W = c.width;
    const H = c.height;
    const dpr = this.dpr;
    g.clearRect(0, 0, W, H);
    const step = 3 * dpr;
    const n = Math.floor(W / step);
    const dur = this.buffer.duration;
    g.fillStyle = this.colors.off;
    g.globalAlpha = 0.6;
    for (let i = 0; i < n; i++) {
      const amp = this.peak((i / n) * dur, ((i + 1) / n) * dur);
      const h = Math.max(2 * dpr, amp * (H - 10 * dpr));
      g.fillRect(i * step, (H - h) / 2, 2 * dpr, h);
    }
    g.globalAlpha = 1;
  }

  peak(ta, tb) {
    const { env, bucket, max } = this.envelope;
    const sr = this.buffer.sampleRate;
    const a = Math.max(0, Math.floor((ta * sr) / bucket));
    const b = Math.min(env.length, Math.max(a + 1, Math.ceil((tb * sr) / bucket)));
    let m = 0;
    for (let k = a; k < b; k++) if (env[k] > m) m = env[k];
    return Math.pow(m / max, 0.75);
  }

  // ---------- interacción ----------
  timeAt(clientX, el = this.el.wave, range = this.view) {
    const r = el.getBoundingClientRect();
    const f = clamp((clientX - r.left) / r.width, 0, 1);
    return range[0] + f * (range[1] - range[0]);
  }

  setSel(s, e) {
    this.selStart = s;
    this.selEnd = e;
    this.normCache = null;
    this.update();
  }

  bindWave() {
    const w = this.el.wave;
    w.addEventListener('pointerdown', (e) => {
      if (!this.buffer) return;
      e.preventDefault();
      this.stop();
      const t = this.timeAt(e.clientX);
      let mode = 'move';
      if (this.el.hl.contains(e.target)) mode = 'l';
      else if (this.el.hr.contains(e.target)) mode = 'r';
      else if (t < this.selStart || t > this.selEnd) {
        // Tocar fuera del recuadro lo mueve allí
        const len = this.selEnd - this.selStart;
        const s = clamp(t - len / 2, this.view[0], this.view[1] - len);
        this.setSel(s, s + len);
      }
      this.drag = { mode, t0: t, s0: this.selStart, e0: this.selEnd };
      w.setPointerCapture(e.pointerId);
    });
    w.addEventListener('pointermove', (e) => {
      if (!this.drag) return;
      const t = this.timeAt(e.clientX);
      const { mode, t0, s0, e0 } = this.drag;
      const [v0, v1] = this.view;
      if (mode === 'l') {
        const s = clamp(t, v0, e0 - MIN_LEN);
        this.setSel(s, Math.min(e0, s + this.maxLen));
      } else if (mode === 'r') {
        const en = clamp(t, s0 + MIN_LEN, v1);
        this.setSel(Math.max(s0, en - this.maxLen), en);
      } else {
        const len = e0 - s0;
        const s = clamp(s0 + (t - t0), v0, v1 - len);
        this.setSel(s, s + len);
      }
    });
    const end = () => {
      if (!this.drag) return;
      this.drag = null;
      this.onChange();
    };
    w.addEventListener('pointerup', end);
    w.addEventListener('pointercancel', end);
  }

  bindOverview() {
    const ov = this.el.overview;
    const move = (e) => {
      const d = this.buffer.duration;
      const t = this.timeAt(e.clientX, ov, [0, d]);
      const len = this.selEnd - this.selStart;
      const s = clamp(t - len / 2, 0, d - len);
      this.selStart = s;
      this.selEnd = s + len;
      this.normCache = null;
      this.centerView();
      this.update();
    };
    ov.addEventListener('pointerdown', (e) => {
      if (!this.buffer) return;
      e.preventDefault();
      this.stop();
      ov.setPointerCapture(e.pointerId);
      this.ovDrag = true;
      move(e);
    });
    ov.addEventListener('pointermove', (e) => { if (this.ovDrag) move(e); });
    const end = () => {
      if (!this.ovDrag) return;
      this.ovDrag = false;
      this.onChange();
    };
    ov.addEventListener('pointerup', end);
    ov.addEventListener('pointercancel', end);
  }

  bindKeys() {
    const handle = (which) => (e) => {
      const d = (e.shiftKey ? 1 : 0.1) * (e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : 0);
      if (!d || !this.buffer) return;
      e.preventDefault();
      const dur = this.buffer.duration;
      if (which === 'l') {
        const s = clamp(this.selStart + d, Math.max(0, this.selEnd - this.maxLen), this.selEnd - MIN_LEN);
        this.setSel(s, this.selEnd);
      } else {
        const en = clamp(this.selEnd + d, this.selStart + MIN_LEN, Math.min(dur, this.selStart + this.maxLen));
        this.setSel(this.selStart, en);
      }
      if (this.selStart < this.view[0] || this.selEnd > this.view[1]) { this.centerView(); this.update(); }
      this.onChange();
    };
    this.el.hl.addEventListener('keydown', handle('l'));
    this.el.hr.addEventListener('keydown', handle('r'));
  }

  // ---------- reproducción ----------
  gain() {
    if (!this.normalize) return 1;
    if (this.normCache) return this.normCache;
    const b = this.buffer;
    const a = Math.floor(this.selStart * b.sampleRate);
    const z = Math.min(b.length, Math.ceil(this.selEnd * b.sampleRate));
    let peak = 0;
    for (let c = 0; c < b.numberOfChannels; c++) {
      const d = b.getChannelData(c);
      for (let i = a; i < z; i++) { const v = d[i] < 0 ? -d[i] : d[i]; if (v > peak) peak = v; }
    }
    this.normCache = peak > 0.001 ? clamp(0.95 / peak, 0.5, 8) : 1;
    return this.normCache;
  }

  play() {
    if (!this.buffer) return;
    const ctx = this.audioCtx();
    if (navigator.audioSession) navigator.audioSession.type = 'playback';
    ctx.resume?.();
    const len = this.selEnd - this.selStart;
    const src = ctx.createBufferSource();
    src.buffer = this.buffer;
    const g = ctx.createGain();
    const t0 = ctx.currentTime + 0.04;
    applyEnvelope(g.gain, t0, len, this.gain(), this.fade);
    src.connect(g);
    g.connect(ctx.destination);
    src.start(t0, this.selStart, len);
    src.onended = () => { if (this.source === src) this.ended(); };
    this.source = src;
    this.playT0 = t0;
    this.el.play.classList.add('is-playing');
    this.el.play.querySelector('use').setAttribute('href', '#i-stop');
    this.el.play.querySelector('span').textContent = 'Stop';
    this.el.playhead.hidden = false;
    const tick = () => {
      if (!this.source) return;
      const t = this.selStart + Math.max(0, ctx.currentTime - this.playT0);
      const [v0, v1] = this.view;
      this.el.playhead.style.left = `${((t - v0) / (v1 - v0)) * 100}%`;
      this.playRaf = requestAnimationFrame(tick);
    };
    tick();
  }

  stop() {
    if (this.source) {
      const s = this.source;
      this.source = null;
      s.onended = null;
      try { s.stop(); } catch { /* ya terminó */ }
    }
    this.ended();
  }

  ended() {
    this.source = null;
    cancelAnimationFrame(this.playRaf);
    this.el.playhead.hidden = true;
    this.el.play.classList.remove('is-playing');
    this.el.play.querySelector('use').setAttribute('href', '#i-play');
    this.el.play.querySelector('span').textContent = 'Listen';
  }

  renderClip(rate) {
    return renderClip(this.buffer, this.selStart, this.selEnd - this.selStart, { fade: this.fade, gain: this.gain(), rate });
  }
}

// Envolvente de picos (máximo por bloque de 256 muestras) para dibujar rápido.
function buildEnvelope(buf, bucket = 256) {
  const n = Math.ceil(buf.length / bucket);
  const env = new Float32Array(n);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < n; i++) {
      let m = env[i];
      const end = Math.min(d.length, (i + 1) * bucket);
      for (let j = i * bucket; j < end; j++) {
        const v = d[j] < 0 ? -d[j] : d[j];
        if (v > m) m = v;
      }
      env[i] = m;
    }
  }
  let max = 0;
  for (let i = 0; i < n; i++) if (env[i] > max) max = env[i];
  return { env, bucket, max: max || 1 };
}

function roundBar(g, x, y, w, h) {
  const r = Math.min(w / 2, h / 2);
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
  g.fill();
}
