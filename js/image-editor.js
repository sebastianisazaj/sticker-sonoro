// Image editor: 512×512 square crop, shape, white outline and text.
// Works with a still image or with animation frames (GIF / video).

import { closeFrames } from './media-frames.js';

const OUT = 512;          // tamaño de un sticker de WhatsApp
const PAD = 26;           // margen para que el borde quepa dentro del lienzo
const BORDER = 14;        // grosor del borde blanco
const MAX_SRC = 1600;     // reducimos fotos grandes para que todo vaya fluido
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 4;
// Fuentes para el texto. k iguala el tamaño visual; stroke es el grosor del contorno.
export const FONTS = {
  unbounded: { family: "'Unbounded'", weight: 800, k: 1, stroke: 0.26 },
  anton: { family: "'Anton'", weight: 400, k: 1.12, stroke: 0.2 },
  bebas: { family: "'Bebas Neue'", weight: 400, k: 1.3, stroke: 0.18 },
  archivo: { family: "'Archivo Black'", weight: 400, k: 1, stroke: 0.24 },
  oswald: { family: "'Oswald'", weight: 700, k: 1.12, stroke: 0.2 },
  bangers: { family: "'Bangers'", weight: 400, k: 1.15, stroke: 0.2 },
  marker: { family: "'Permanent Marker'", weight: 400, k: 1, stroke: 0.2 },
};
const fontCss = (f, size) => `${f.weight} ${size}px ${f.family}, 'Arial Black', sans-serif`;

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export class ImageEditor {
  constructor(canvas, { onChange = () => {}, onZoom = () => {} } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onChange = onChange;
    this.onZoom = onZoom;
    this.src = null;
    this.hasAlpha = false;
    this.zoom = 1;
    this.ox = 0;
    this.oy = 0;
    this.shape = 'none';
    this.border = true;
    this.caption = '';
    this.captionPos = 'bottom';
    this.captionFont = 'unbounded';
    this.captionSize = 64;
    this.layer = makeCanvas(OUT);
    this.sil = makeCanvas(OUT);                 // silueta (se lee en CPU)
    this.silCtx = this.sil.getContext('2d', { willReadFrequently: true });
    this.silGpu = makeCanvas(OUT);              // copia para estampar rápido
    this.masked = makeCanvas(OUT);              // imagen recortada a la silueta
    this.pointers = new Map();
    this.gesture = null;
    this.raf = 0;
    this.frames = null;       // [{ img, ms }] when animated
    this.frameIdx = 0;
    this.animRaf = 0;
    this.bindGestures();
  }

  get animated() { return !!this.frames; }
  get animationMs() { return this.frames ? this.frames.reduce((s, f) => s + f.ms, 0) : 0; }

  // fresh = new file (reset framing); otherwise just swap frames (same clip, new segment).
  setFrames(frames, { fresh = true } = {}) {
    const old = this.frames;
    this.frames = frames;
    this.src = frames[0].img;
    this.frameIdx = 0;
    if (old && old !== frames) closeFrames(old);
    if (fresh) {
      this.hasAlpha = detectAlpha(this.src);
      this.shape = this.hasAlpha ? 'none' : 'rounded';
      this.zoom = 1;
      this.ox = 0;
      this.oy = 0;
      this.onZoom(this.zoom);
    }
    this.startAnimation();
    this.render();
  }

  startAnimation() {
    cancelAnimationFrame(this.animRaf);
    const total = this.animationMs;
    const t0 = performance.now();
    const tick = (now) => {
      if (!this.frames) return;
      const idx = this.indexAt((now - t0) % total);
      if (idx !== this.frameIdx) {
        this.frameIdx = idx;
        this.draw();
      }
      this.animRaf = requestAnimationFrame(tick);
    };
    this.animRaf = requestAnimationFrame(tick);
  }

  stopAnimation() {
    cancelAnimationFrame(this.animRaf);
    if (this.frames) closeFrames(this.frames);
    this.frames = null;
    this.frameIdx = 0;
  }

  indexAt(ms) {
    let acc = 0;
    for (let i = 0; i < this.frames.length; i++) {
      acc += this.frames[i].ms;
      if (ms < acc) return i;
    }
    return this.frames.length - 1;
  }

  currentImage() {
    return this.frames ? this.frames[this.frameIdx].img : this.src;
  }

  async load(file) {
    this.stopAnimation();
    const { img, url } = await loadImage(file);
    try {
      const s = Math.min(1, MAX_SRC / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.naturalWidth * s));
      c.height = Math.max(1, Math.round(img.naturalHeight * s));
      const g = c.getContext('2d');
      g.imageSmoothingQuality = 'high';
      g.drawImage(img, 0, 0, c.width, c.height);
      this.src = c;
      this.hasAlpha = detectAlpha(c);
    } finally {
      URL.revokeObjectURL(url);
    }
    // Un PNG sin fondo luce mejor "libre"; una foto, con esquinas redondeadas.
    this.shape = this.hasAlpha ? 'none' : 'rounded';
    this.zoom = 1;
    this.ox = 0;
    this.oy = 0;
    this.onZoom(this.zoom);
    this.render();
  }

  clear() {
    this.stopAnimation();
    this.src = null;
    this.caption = '';
    this.ctx.clearRect(0, 0, OUT, OUT);
  }

  // ----- setters -----
  setZoom(z, silent = false) {
    z = clamp(z, ZOOM_MIN, ZOOM_MAX);
    const r = z / this.zoom;
    this.ox *= r;
    this.oy *= r;
    this.zoom = z;
    if (!silent) this.onZoom(z);
    this.changed();
  }
  setShape(s) { this.shape = s; this.changed(); }
  setBorder(b) { this.border = b; this.changed(); }
  setCaption(t) { this.caption = t; this.changed(); }
  setCaptionPos(p) { this.captionPos = p; this.changed(); }
  setCaptionSize(s) { this.captionSize = s; this.changed(); }
  setCaptionFont(name) {
    this.captionFont = FONTS[name] ? name : 'unbounded';
    const f = FONTS[this.captionFont];
    // Redibuja cuando la fuente termine de cargar
    document.fonts?.load(fontCss(f, 48)).then(() => this.render()).catch(() => {});
    this.changed();
  }
  reset() {
    this.zoom = 1;
    this.ox = 0;
    this.oy = 0;
    this.onZoom(1);
    this.changed();
  }
  nudge(dx, dy) { this.ox += dx; this.oy += dy; this.changed(); }

  changed() {
    this.render();
    this.onChange();
  }

  render() {
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame(() => this.draw());
  }

  baseScale() {
    const box = OUT - PAD * 2;
    const { width: w, height: h } = this.src;
    // Con transparencia mostramos todo (contain); una foto llena el cuadro (cover).
    return this.hasAlpha && this.shape === 'none' ? Math.min(box / w, box / h) : Math.max(box / w, box / h);
  }

  draw() {
    this.compose(this.ctx, this.currentImage());
  }

  // Draws the finished sticker (shape, outline, text) for one source image into C (512×512).
  compose(C, img) {
    C.clearRect(0, 0, OUT, OUT);
    if (!img) return;

    // 1) Capa con la imagen recortada en la forma elegida + texto
    const L = this.layer.getContext('2d');
    L.clearRect(0, 0, OUT, OUT);
    L.save();
    L.beginPath();
    shapePath(L, this.shape, PAD, PAD, OUT - PAD * 2);
    L.clip();
    const s = this.baseScale() * this.zoom;
    const w = this.src.width * s;
    const h = this.src.height * s;
    L.imageSmoothingQuality = 'high';
    L.drawImage(img, OUT / 2 + this.ox - w / 2, OUT / 2 + this.oy - h / 2, w, h);
    L.restore();
    if (this.caption.trim()) this.drawCaption(L);

    // 2) Borde blanco: silueta sólida de la capa, estampada alrededor.
    //    La transparencia parcial se vuelve sólida (rampa corta) para que
    //    los bordes suaves de un PNG no dejen "rayas fantasma".
    if (this.border) {
      const S = this.silCtx;
      S.clearRect(0, 0, OUT, OUT);
      S.drawImage(this.layer, 0, 0);
      const px = S.getImageData(0, 0, OUT, OUT);
      const d = px.data;
      for (let i = 0; i < d.length; i += 4) {
        const a = d[i + 3];
        d[i] = 255;
        d[i + 1] = 255;
        d[i + 2] = 255;
        d[i + 3] = a <= 24 ? 0 : a >= 72 ? 255 : (a - 24) * 5.3125;
      }
      S.putImageData(px, 0, 0);
      const G = this.silGpu.getContext('2d');
      G.clearRect(0, 0, OUT, OUT);
      G.drawImage(this.sil, 0, 0);
      const steps = 32;
      for (const r of [BORDER * 0.35, BORDER * 0.7, BORDER]) {
        for (let i = 0; i < steps; i++) {
          const a = (i / steps) * Math.PI * 2;
          C.drawImage(this.silGpu, Math.cos(a) * r, Math.sin(a) * r);
        }
      }
      // Quita los halos casi invisibles que quedarían por fuera del borde
      const M = this.masked.getContext('2d');
      M.globalCompositeOperation = 'source-over';
      M.clearRect(0, 0, OUT, OUT);
      M.drawImage(this.layer, 0, 0);
      M.globalCompositeOperation = 'destination-in';
      M.drawImage(this.silGpu, 0, 0);
      M.globalCompositeOperation = 'source-over';
      C.drawImage(this.masked, 0, 0);
      return;
    }
    C.drawImage(this.layer, 0, 0);
  }

  drawCaption(L) {
    const text = this.caption.trim();
    const f = FONTS[this.captionFont] || FONTS.unbounded;
    const maxW = OUT - PAD * 2 - 24;
    const fits = (ls, sz) => {
      L.font = fontCss(f, sz);
      return ls.every((l) => L.measureText(l).width <= maxW);
    };
    // Tamaño pedido; si no cabe, se parte en dos líneas o se reduce lo justo.
    let size = Math.round(this.captionSize * f.k);
    let lines = [text];
    if (!fits(lines, size)) {
      let s1 = size;
      while (s1 > 14 && !fits([text], s1)) s1 -= 2;
      if (/\s/.test(text)) {
        const two = splitBalanced(text);
        let s2 = size;
        while (s2 > 14 && !fits(two, s2)) s2 -= 2;
        if (s2 > s1 * 1.15) { lines = two; size = s2; } else size = s1;
      } else size = s1;
    }
    L.font = fontCss(f, size);
    L.textAlign = 'center';
    L.textBaseline = 'middle';
    L.lineJoin = 'round';
    L.miterLimit = 2;
    const lh = size * 1.06;
    const total = lh * lines.length;
    const margin = PAD + 18;
    const y0 = this.captionPos === 'top' ? margin + lh / 2 : OUT - margin - total + lh / 2;
    lines.forEach((line, i) => {
      const y = y0 + i * lh;
      L.lineWidth = Math.max(5, size * f.stroke);
      L.strokeStyle = '#0B1510';
      L.strokeText(line, OUT / 2, y);
      L.fillStyle = '#ffffff';
      L.fillText(line, OUT / 2, y);
    });
  }

  toBlob() {
    this.draw();
    return new Promise((resolve, reject) => {
      this.canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Couldn’t export the image'))), 'image/png');
    });
  }

  // Encodes the sticker as WebP frames: [{ webp: Blob, ms }].
  //  - still image: 2 identical frames lasting staticMs in total (WhatsApp wants it animated);
  //  - animation: resampled at `fps`, merging repeated frames.
  // sample = n encodes only n evenly spaced frames and also returns the full frame count,
  // to estimate the size before the real encode.
  async encodeFrames({ side = OUT, fps = 12, quality = 0.8, staticMs = 2000, sample = 0 } = {}) {
    const full = this.exportCanvas || (this.exportCanvas = makeCanvas(OUT));
    const fctx = full.getContext('2d');
    let target = full;
    if (side !== OUT) {
      target = this.sideCanvas && this.sideCanvas.width === side ? this.sideCanvas : (this.sideCanvas = makeCanvas(side));
    }
    const encode = async () => {
      if (target !== full) {
        const t = target.getContext('2d');
        t.clearRect(0, 0, side, side);
        t.imageSmoothingQuality = 'high';
        t.drawImage(full, 0, 0, side, side);
      }
      const blob = await new Promise((r) => target.toBlob(r, 'image/webp', quality));
      if (!blob || blob.type !== 'image/webp') throw new Error('This browser can’t create WebP images. Use Chrome or Edge.');
      return blob;
    };

    if (!this.frames) {
      this.compose(fctx, this.src);
      const webp = await encode();
      const half = Math.round(staticMs / 2);
      return { frames: [{ webp, ms: half }, { webp, ms: Math.max(20, staticMs - half) }], count: 2 };
    }

    // Output timeline at the target fps
    const total = this.animationMs;
    const step = 1000 / fps;
    let timeline = [];
    if (this.frames.length / (total / 1000) <= fps + 0.01) {
      // The source is already at or below the target fps: keep its exact timing
      timeline = this.frames.map((f, idx) => ({ idx, ms: f.ms }));
    } else {
      for (let t = 0; t < total - 1; t += step) {
        const idx = this.indexAt(t);
        const ms = Math.min(step, total - t);
        const last = timeline[timeline.length - 1];
        if (last && last.idx === idx) last.ms += ms;
        else timeline.push({ idx, ms });
      }
    }
    const pick = sample ? timeline.filter((_, i) => i % Math.ceil(timeline.length / sample) === 0) : timeline;
    const frames = [];
    for (const f of pick) {
      this.compose(fctx, this.frames[f.idx].img);
      frames.push({ webp: await encode(), ms: Math.max(20, Math.round(f.ms)) });
    }
    return { frames, count: timeline.length };
  }

  // ----- gestos: arrastrar, pellizcar, rueda y teclado -----
  bindGestures() {
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => {
      if (!this.src) return;
      c.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this.startGesture();
      c.closest('.stage')?.classList.add('is-touched');
    });
    c.addEventListener('pointermove', (e) => {
      if (!this.pointers.has(e.pointerId)) return;
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this.moveGesture();
    });
    const end = (e) => {
      if (!this.pointers.delete(e.pointerId)) return;
      this.startGesture();
      if (this.pointers.size === 0) this.onChange();
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    c.addEventListener('wheel', (e) => {
      if (!this.src) return;
      e.preventDefault();
      this.setZoom(this.zoom * Math.exp(-e.deltaY * 0.0015));
    }, { passive: false });
    c.addEventListener('keydown', (e) => {
      if (!this.src) return;
      const step = e.shiftKey ? 32 : 8;
      const map = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
      if (map[e.key]) { e.preventDefault(); this.nudge(...map[e.key]); }
      else if (e.key === '+' || e.key === '=') { e.preventDefault(); this.setZoom(this.zoom * 1.1); }
      else if (e.key === '-' || e.key === '_') { e.preventDefault(); this.setZoom(this.zoom / 1.1); }
    });
  }

  startGesture() {
    const pts = [...this.pointers.values()];
    this.gesture = pts.length
      ? { n: pts.length, c: centroid(pts), d: pts.length > 1 ? dist(pts[0], pts[1]) : 0, ox: this.ox, oy: this.oy, zoom: this.zoom }
      : null;
  }

  moveGesture() {
    const pts = [...this.pointers.values()];
    const g = this.gesture;
    if (!g || g.n !== pts.length) return this.startGesture();
    const k = OUT / this.canvas.getBoundingClientRect().width;
    const c = centroid(pts);
    let ratio = 1;
    if (pts.length > 1 && g.d > 0) {
      const z = clamp(g.zoom * (dist(pts[0], pts[1]) / g.d), ZOOM_MIN, ZOOM_MAX);
      ratio = z / g.zoom;
      this.zoom = z;
      this.onZoom(z);
    }
    this.ox = g.ox * ratio + (c.x - g.c.x) * k;
    this.oy = g.oy * ratio + (c.y - g.c.y) * k;
    this.render();
  }
}

// ----- utilidades -----
function makeCanvas(size) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  return c;
}

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve({ img, url });
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Couldn’t open that image. Try JPG or PNG.'));
    };
    img.src = url;
  });
}

function detectAlpha(c) {
  const t = makeCanvas(64);
  const g = t.getContext('2d', { willReadFrequently: true });
  g.drawImage(c, 0, 0, 64, 64);
  const d = g.getImageData(0, 0, 64, 64).data;
  let clear = 0;
  for (let i = 3; i < d.length; i += 4) if (d[i] < 200) clear++;
  return clear > 64 * 64 * 0.02;
}

function shapePath(g, shape, x, y, s) {
  if (shape === 'circle') {
    g.arc(x + s / 2, y + s / 2, s / 2, 0, Math.PI * 2);
  } else if (shape === 'rounded') {
    const r = s * 0.2;
    g.moveTo(x + r, y);
    g.arcTo(x + s, y, x + s, y + s, r);
    g.arcTo(x + s, y + s, x, y + s, r);
    g.arcTo(x, y + s, x, y, r);
    g.arcTo(x, y, x + s, y, r);
    g.closePath();
  } else if (shape === 'heart') {
    const P = (px, py) => [x + px * s, y + py * s];
    g.moveTo(...P(0.5, 0.96));
    g.bezierCurveTo(...P(0.3, 0.8), ...P(0, 0.6), ...P(0, 0.33));
    g.bezierCurveTo(...P(0, 0.14), ...P(0.13, 0.03), ...P(0.27, 0.03));
    g.bezierCurveTo(...P(0.39, 0.03), ...P(0.47, 0.1), ...P(0.5, 0.2));
    g.bezierCurveTo(...P(0.53, 0.1), ...P(0.61, 0.03), ...P(0.73, 0.03));
    g.bezierCurveTo(...P(0.87, 0.03), ...P(1, 0.14), ...P(1, 0.33));
    g.bezierCurveTo(...P(1, 0.6), ...P(0.7, 0.8), ...P(0.5, 0.96));
    g.closePath();
  } else {
    g.rect(x, y, s, s);
  }
}

function splitBalanced(text) {
  const words = text.split(/\s+/);
  if (words.length < 2) {
    const mid = Math.ceil(text.length / 2);
    return [text.slice(0, mid), text.slice(mid)];
  }
  let best = null;
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(' ');
    const b = words.slice(i).join(' ');
    const score = Math.abs(a.length - b.length);
    if (!best || score < best.score) best = { lines: [a, b], score };
  }
  return best.lines;
}

const centroid = (pts) => ({
  x: pts.reduce((s, p) => s + p.x, 0) / pts.length,
  y: pts.reduce((s, p) => s + p.y, 0) / pts.length,
});
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
