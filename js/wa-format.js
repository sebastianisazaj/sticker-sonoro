// Formato nativo de WhatsApp para un sticker con sonido:
//   1) WebP animado de 512×512 con metadatos EXIF (etiqueta 0x5741, "WA") en JSON,
//      que incluyen "sound-sha256": el SHA-256 (base64) del audio sin cifrar.
//   2) Audio Ogg Opus mono a 48 kHz.
// WhatsApp los sube por separado y los enlaza en un mismo mensaje de sticker;
// eso lo hace la extensión desde WhatsApp Web (ver /extension).

export const OPUS_RATE = 48000;
const SIDE = 512;
const OPUS_BITRATE = 48000;      // best quality, used for short clips
const MIN_BITRATE = 16000;       // still clear for voice
const MAX_BYTES = 1000 * 1000;   // practical WhatsApp cap per file (WebP)
// Audio size budget. In public tests (Baileys issue #2932) a sticker's audio played on
// phones at ~952 KB and failed at ~983 KB, whatever its duration (25 s and 240 s both
// played). We aim lower so long clips still play.
const AUDIO_TARGET = 880 * 1000;
const AUDIO_MAX = 940 * 1000;
const FRAME_SAMPLES = 960;       // 20 ms a 48 kHz

// Highest bitrate (up to 48 kbps) that keeps the clip within the audio budget.
export function bitrateFor(seconds) {
  const fit = Math.floor((AUDIO_TARGET * 8) / Math.max(1, seconds) / 1000) * 1000;
  return Math.max(MIN_BITRATE, Math.min(OPUS_BITRATE, fit));
}

export function whatsappFormatSupported() {
  if (typeof AudioEncoder === 'undefined' || typeof AudioData === 'undefined') return false;
  try {
    const c = document.createElement('canvas');
    c.width = c.height = 1;
    return c.toDataURL('image/webp').startsWith('data:image/webp');
  } catch {
    return false;
  }
}

// editor: ImageEditor (still or animated). clip: mono AudioBuffer at 48 kHz.
export async function makeWhatsAppSticker(editor, clip, { emojis = ['🔊'] } = {}) {
  let bitrate = bitrateFor(clip.duration);
  let ogg = await encodeOggOpus(clip, bitrate);
  // VBR can overshoot a little: re-encode lower until it fits.
  while (ogg.length > AUDIO_MAX && bitrate > MIN_BITRATE) {
    bitrate = Math.max(MIN_BITRATE, Math.floor((bitrate * 0.85) / 1000) * 1000);
    ogg = await encodeOggOpus(clip, bitrate);
  }
  if (ogg.length > AUDIO_MAX) throw new Error('The audio is too long for WhatsApp (over ~1 MB even at low quality). Make it shorter.');
  const meta = {
    'sticker-pack-id': 'sticker-sonoro',
    'sticker-pack-name': 'Sticker Sonoro',
    'sticker-pack-publisher': 'Sebotas',
    emojis,
    'sound-sha256': await sha256b64(ogg),
  };
  const durationMs = Math.max(200, Math.round(clip.duration * 1000));
  const { blob: webp, side } = await buildStickerWebp(editor, durationMs, meta);
  return {
    webp,
    side,
    animated: editor.animated,
    ogg: new Blob([ogg], { type: 'audio/ogg; codecs=opus' }),
    seconds: Math.max(1, Math.round(clip.duration)),
    durationMs,
    bitrate,
    meta,
  };
}

// ---------------------------------------------------------------- Opus / Ogg

export async function encodeOggOpus(clip, bitrate = OPUS_BITRATE) {
  if (clip.sampleRate !== OPUS_RATE) throw new Error('The audio must be 48 kHz.');
  const pcm = clip.getChannelData(0);
  const packets = [];
  let description = null;
  let failure = null;
  const enc = new AudioEncoder({
    output: (chunk, meta) => {
      const b = new Uint8Array(chunk.byteLength);
      chunk.copyTo(b);
      packets.push(b);
      const d = meta && meta.decoderConfig && meta.decoderConfig.description;
      if (d && !description) description = toU8(d);
    },
    error: (e) => { failure = e; },
  });
  const base = { codec: 'opus', sampleRate: OPUS_RATE, numberOfChannels: 1, bitrate };
  const preferred = { ...base, opus: { frameDuration: 20000, complexity: 10 } };
  const ok = await AudioEncoder.isConfigSupported(preferred).then((r) => r.supported).catch(() => false);
  enc.configure(ok ? preferred : base);

  const BLOCK = 4800; // 100 ms por bloque
  for (let i = 0; i < pcm.length; i += BLOCK) {
    const n = Math.min(BLOCK, pcm.length - i);
    const data = new AudioData({
      format: 'f32-planar',
      sampleRate: OPUS_RATE,
      numberOfFrames: n,
      numberOfChannels: 1,
      timestamp: Math.round((i / OPUS_RATE) * 1e6),
      data: pcm.slice(i, i + n),
    });
    enc.encode(data);
    data.close();
  }
  await enc.flush();
  enc.close();
  if (failure) throw failure;
  if (!packets.length) throw new Error('Couldn’t encode the audio as Opus.');

  let preSkip = 312;
  if (description && description.length >= 12 && ascii(description, 0, 8) === 'OpusHead') {
    preSkip = description[10] | (description[11] << 8);
  }
  return buildOggOpus(packets, preSkip, pcm.length);
}

export function buildOggOpus(packets, preSkip, totalSamples) {
  const serial = (Math.random() * 0xffffffff) >>> 0;
  const head = new Uint8Array(19);
  head.set(bytesOf('OpusHead'), 0);
  head[8] = 1;                         // versión
  head[9] = 1;                         // canales
  const hv = new DataView(head.buffer);
  hv.setUint16(10, preSkip, true);
  hv.setUint32(12, OPUS_RATE, true);   // frecuencia original
  hv.setInt16(16, 0, true);            // ganancia
  head[18] = 0;                        // mapeo de canales

  const vendor = bytesOf('Sticker Sonoro');
  const tags = new Uint8Array(8 + 4 + vendor.length + 4);
  tags.set(bytesOf('OpusTags'), 0);
  new DataView(tags.buffer).setUint32(8, vendor.length, true);
  tags.set(vendor, 12);

  const pages = [oggPage(0x02, 0, serial, 0, [head]), oggPage(0x00, 0, serial, 1, [tags])];
  const finalGranule = preSkip + totalSamples;
  const PER_PAGE = 50; // ~1 s por página
  let seq = 2;
  for (let i = 0; i < packets.length; i += PER_PAGE) {
    const group = packets.slice(i, i + PER_PAGE);
    const last = i + PER_PAGE >= packets.length;
    const granule = last ? finalGranule : Math.min(finalGranule, preSkip + (i + group.length) * FRAME_SAMPLES);
    pages.push(oggPage(last ? 0x04 : 0x00, granule, serial, seq++, group));
  }
  return concat(pages);
}

function oggPage(headerType, granule, serial, seq, packets) {
  const lacing = [];
  for (const p of packets) {
    let n = p.length;
    while (n >= 255) { lacing.push(255); n -= 255; }
    lacing.push(n);
  }
  if (lacing.length > 255) throw new Error('Ogg page too large.');
  const bodyLen = packets.reduce((s, p) => s + p.length, 0);
  const page = new Uint8Array(27 + lacing.length + bodyLen);
  const dv = new DataView(page.buffer);
  page.set(bytesOf('OggS'), 0);
  page[4] = 0;
  page[5] = headerType;
  dv.setBigUint64(6, BigInt(granule), true);
  dv.setUint32(14, serial, true);
  dv.setUint32(18, seq, true);
  dv.setUint32(22, 0, true);
  page[26] = lacing.length;
  page.set(lacing, 27);
  let off = 27 + lacing.length;
  for (const p of packets) { page.set(p, off); off += p.length; }
  dv.setUint32(22, oggCrc(page), true);
  return page;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = i << 24;
    for (let j = 0; j < 8; j++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
    t[i] = r >>> 0;
  }
  return t;
})();

export function oggCrc(bytes) {
  let c = 0;
  for (let i = 0; i < bytes.length; i++) c = ((c << 8) ^ CRC_TABLE[((c >>> 24) ^ bytes[i]) & 0xff]) >>> 0;
  return c;
}

// ---------------------------------------------------------------- WebP

// Animated stickers: WhatsApp's own animated stickers stay under ~500 KB; sound-sticker
// tools go up to ~1 MB. We aim for 500 KB and accept up to 900 KB as a last resort.
const ANIM_TARGET = 500 * 1000;
const ANIM_MAX = 900 * 1000;
// [side px, fps, WebP quality], best first
const ANIM_LADDER = [
  [512, 12, 0.7], [512, 10, 0.55], [448, 10, 0.5], [384, 10, 0.5], [320, 10, 0.5],
  [320, 8, 0.45], [256, 8, 0.42], [256, 6, 0.38], [224, 6, 0.35],
];

// Returns { blob, side }. staticMs: how long a still sticker "lasts" (the sound's length).
export async function buildStickerWebp(editor, staticMs, meta) {
  if (!editor.animated) {
    for (const quality of [0.92, 0.8, 0.68, 0.55, 0.42]) {
      const { frames } = await editor.encodeFrames({ side: SIDE, quality, staticMs });
      const out = await assemble(frames, SIDE, meta);
      if (out.length <= MAX_BYTES * 0.95) return { blob: new Blob([out], { type: 'image/webp' }), side: SIDE };
    }
    throw new Error('The image is too big for WhatsApp.');
  }
  let best = null;
  for (const [side, fps, quality] of ANIM_LADDER) {
    // Quick estimate from a few frames before encoding them all
    const probe = await editor.encodeFrames({ side, fps, quality, sample: 5 });
    const avg = probe.frames.reduce((s, f) => s + f.webp.size, 0) / probe.frames.length;
    if (avg * probe.count > ANIM_TARGET * 0.92 && side > 224) continue;
    const { frames } = await editor.encodeFrames({ side, fps, quality });
    const out = await assemble(frames, side, meta);
    if (!best || out.length < best.out.length) best = { out, side };
    if (out.length <= ANIM_TARGET) break;
  }
  if (!best || best.out.length > ANIM_MAX) throw new Error('The animation is too heavy for WhatsApp. Use a shorter or simpler clip.');
  return { blob: new Blob([best.out], { type: 'image/webp' }), side: best.side };
}

// Animated WebP for downloading (no sound metadata).
export async function makeAnimatedWebp(editor) {
  return buildStickerWebp(editor, 2000, {
    'sticker-pack-id': 'sticker-sonoro',
    'sticker-pack-name': 'Sticker Sonoro',
    'sticker-pack-publisher': 'Sebotas',
    emojis: ['🔊'],
  });
}

async function assemble(frames, side, meta) {
  const parsed = [];
  for (const f of frames) parsed.push({ data: frameChunks(new Uint8Array(await f.webp.arrayBuffer())), ms: f.ms });
  return animatedWebp(parsed, side, meta);
}

export function readWebpChunks(bytes) {
  if (ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WEBP') throw new Error('Invalid WebP');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunks = [];
  let off = 12;
  while (off + 8 <= bytes.length) {
    const fourcc = ascii(bytes, off, 4);
    const size = dv.getUint32(off + 4, true);
    chunks.push({ fourcc, data: bytes.subarray(off + 8, off + 8 + size) });
    off += 8 + size + (size & 1);
  }
  return chunks;
}

// Se queda con los datos de imagen (ALPH + VP8, o VP8L) para meterlos en un cuadro.
function frameChunks(bytes) {
  const keep = readWebpChunks(bytes).filter((c) => c.fourcc === 'ALPH' || c.fourcc === 'VP8 ' || c.fourcc === 'VP8L');
  if (!keep.some((c) => c.fourcc === 'VP8 ' || c.fourcc === 'VP8L')) throw new Error('WebP without image data');
  return concat(keep.map((c) => riffChunk(c.fourcc, c.data)));
}

// Animated WebP (loops forever) from frames [{ data: frame chunks, ms }].
function animatedWebp(frames, side, meta) {
  const vp8x = new Uint8Array(10);
  vp8x[0] = 0x02 | 0x08 | 0x10;          // animation + EXIF + alpha
  u24(vp8x, 4, side - 1);
  u24(vp8x, 7, side - 1);
  const anim = new Uint8Array(6);        // transparent background, loop forever (0)
  const anmf = (f) => {
    const h = new Uint8Array(16);
    u24(h, 0, 0);
    u24(h, 3, 0);
    u24(h, 6, side - 1);
    u24(h, 9, side - 1);
    u24(h, 12, Math.max(20, Math.round(f.ms)));
    h[15] = 0x02;                        // don't blend with the previous frame
    return riffChunk('ANMF', concat([h, f.data]));
  };
  const body = concat([
    bytesOf('WEBP'),
    riffChunk('VP8X', vp8x),
    riffChunk('ANIM', anim),
    ...frames.map(anmf),
    riffChunk('EXIF', exifWhatsApp(meta)),
  ]);
  const out = new Uint8Array(8 + body.length);
  out.set(bytesOf('RIFF'), 0);
  new DataView(out.buffer).setUint32(4, body.length, true);
  out.set(body, 8);
  return out;
}

// TIFF little-endian con una sola etiqueta 0x5741 (tipo UNDEFINED) que guarda el JSON.
export function exifWhatsApp(meta) {
  const json = new TextEncoder().encode(JSON.stringify(meta));
  const out = new Uint8Array(26 + json.length);
  const dv = new DataView(out.buffer);
  out.set([0x49, 0x49, 0x2a, 0x00], 0);
  dv.setUint32(4, 8, true);              // primer IFD
  dv.setUint16(8, 1, true);              // una entrada
  dv.setUint16(10, 0x5741, true);        // etiqueta "WA"
  dv.setUint16(12, 7, true);             // UNDEFINED
  dv.setUint32(14, json.length, true);
  dv.setUint32(18, 26, true);            // dónde empieza el JSON
  dv.setUint32(22, 0, true);             // no hay más IFD
  out.set(json, 26);
  return out;
}

// ---------------------------------------------------------------- utilidades

export async function sha256b64(bytes) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return btoa(String.fromCharCode(...h));
}

export async function blobToBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function riffChunk(fourcc, data) {
  const pad = data.length & 1;
  const out = new Uint8Array(8 + data.length + pad);
  out.set(bytesOf(fourcc), 0);
  new DataView(out.buffer).setUint32(4, data.length, true);
  out.set(data, 8);
  return out;
}

function u24(arr, off, v) {
  arr[off] = v & 0xff;
  arr[off + 1] = (v >> 8) & 0xff;
  arr[off + 2] = (v >> 16) & 0xff;
}

function concat(parts) {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}

const bytesOf = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const ascii = (b, off, n) => String.fromCharCode(...b.subarray(off, off + n));
const toU8 = (x) => (x instanceof ArrayBuffer ? new Uint8Array(x) : new Uint8Array(x.buffer, x.byteOffset, x.byteLength));
