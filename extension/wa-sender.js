// Corre dentro de WhatsApp Web (mundo de la página) y envía el sticker con sonido
// usando los módulos internos de la propia app web, con la sesión que ya tienes abierta:
//   1) sube el audio Ogg Opus cifrado como cualquier nota de audio,
//   2) envía el WebP como sticker con ese audio enlazado (stickerAudio),
//   3) lo manda a tu chat contigo mismo y abre «Reenviar».
// Los nombres de los módulos salen de la ingeniería inversa pública de WhatsApp Web;
// si WhatsApp los cambia, aquí se ve un error claro en lugar de un fallo silencioso.

(() => {
  if (window.__stickerSonoroSender) return;
  window.__stickerSonoroSender = true;

  const SOUND_FLAGS = new Set([
    'sound_stickers_consumption_enabled',
    'sound_stickers_creation_enabled',
    'sound_stickers_audio_playing_enabled',
  ]);

  // ---------- acceso a módulos de WhatsApp Web ----------
  function refs(name) {
    const out = [];
    try {
      if (typeof window.importNamespace === 'function') {
        const m = window.importNamespace(name);
        if (m) out.push(m);
      }
    } catch { /* no existe por este camino */ }
    try {
      if (typeof window.require === 'function') {
        const m = window.require(name);
        if (m && !out.includes(m)) out.push(m);
      }
    } catch { /* no existe por este camino */ }
    return out;
  }
  const mod = (name) => refs(name)[0] || null;
  const need = (name) => {
    const m = mod(name);
    if (!m) throw new Error(`WhatsApp Web changed (${name} is missing). The extension needs an update.`);
    return m;
  };
  const fn = (name) => {
    const m = need(name);
    return m.default !== undefined ? m.default : m;
  };

  async function lazy(name, timeoutMs = 15000) {
    const m = mod(name);
    if (m) return m;
    if (typeof window.requireLazy !== 'function') throw new Error(`Couldn’t load ${name}.`);
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`Couldn’t load ${name}.`)), timeoutMs);
      window.requireLazy([name], () => { clearTimeout(t); resolve(); });
    });
    return need(name);
  }

  function me() {
    const Me = mod('WAWebUserPrefsMeUser');
    if (!Me) return null;
    for (const g of ['getMaybeMePnUser', 'getMeUserOrThrow', 'getMaybeMeLidUser']) {
      try {
        const wid = typeof Me[g] === 'function' ? Me[g]() : null;
        if (wid) return wid;
      } catch { /* probar el siguiente */ }
    }
    return null;
  }

  function isReady() {
    try {
      const CC = mod('WAWebChatCollection');
      return !!(CC && CC.ChatCollection && me());
    } catch {
      return false;
    }
  }

  function looksLoggedOut() {
    return !isReady() && !!document.querySelector('[data-ref], canvas[aria-label]');
  }

  // ---------- activar stickers con sonido en esta pestaña ----------
  // WhatsApp los activa por etapas; aquí solo se cambia la respuesta local de esas
  // banderas mientras la pestaña esté abierta. No se modifica nada en el servidor.
  function enableSoundStickers() {
    for (const AB of refs('WAWebABProps')) {
      const orig = AB.getABPropConfigValue;
      if (typeof orig !== 'function' || orig.__stickerSonoro) continue;
      const patched = function (name) {
        return SOUND_FLAGS.has(name) ? true : orig.apply(this, arguments);
      };
      patched.__stickerSonoro = true;
      setProp(AB, 'getABPropConfigValue', patched);
    }
    for (const G of refs('WAWebSoundStickerGating')) {
      for (const key of Object.keys(G)) {
        if (/soundsticker.*enabled/i.test(key) && !/channel/i.test(key) && typeof G[key] === 'function') {
          setProp(G, key, () => true);
        }
      }
    }
  }

  function setProp(obj, key, value) {
    try {
      obj[key] = value;
      if (obj[key] === value) return;
    } catch { /* probar defineProperty */ }
    try {
      Object.defineProperty(obj, key, { value, configurable: true, writable: true });
    } catch { /* no se pudo; seguimos */ }
  }

  // ---------- chat contigo mismo ----------
  async function selfChat() {
    const wid = me();
    if (!wid) throw new Error('Couldn’t find your account in WhatsApp Web.');
    const CC = need('WAWebChatCollection').ChatCollection;
    const found = CC.get(wid) || CC.get(String(wid._serialized || wid));
    if (found) return found;
    const r = await need('WAWebFindChatAction').findOrCreateLatestChat(wid, 'forwardSelectedModals');
    const chat = r && (r.chat || r);
    if (!chat) throw new Error('Couldn’t open your chat with yourself.');
    return chat;
  }

  // ---------- subir el audio ----------
  async function uploadAudio(ogg, seconds, chat) {
    const types = need('WAWebMmsMediaTypes').MEDIA_TYPES;
    let uploadOrigin = 1;
    try { uploadOrigin = fn('WAWebMediaGetUploadOriginForChat')(chat); } catch { /* valor por defecto */ }
    const params = (attempt) => ({
      blob: ogg,
      type: types.AUDIO,
      signal: new AbortController().signal,
      uploadQpl: new Proxy({}, { get: () => () => undefined }),
      uploadOrigin,
      fileOrigin: undefined,
      userUploadAttemptCount: attempt,
      forwardedFromWeb: false,
      isViewOnce: false,
      isHdPhoto: false,
    });
    const upload = async (p) => {
      try {
        const metrics = fn('WAWebCreateMediaUploadMetrics')(p);
        return await fn('WAWebUploadManagerMainThread').encryptAndUpload(p, metrics);
      } catch (first) {
        const UM = mod('WAWebUploadManager');
        if (!UM) throw first;
        return (UM.default || UM).encryptAndUpload(p);
      }
    };
    let res;
    try {
      res = await upload(params(0));
    } catch {
      await sleep(800);
      res = await upload(params(1));
    }
    const bytes = new Uint8Array(await ogg.arrayBuffer());
    const stickerAudio = {
      deprecatedMms3Url: res.url || undefined,
      directPath: res.directPath,
      mediaKey: b64(res.mediaKey),
      mediaKeyTimestamp: res.mediaKeyTimestamp,
      filehash: await sha256b64(bytes),
      encFilehash: b64(res.encFilehash),
      size: bytes.length,
      mimetype: 'audio/ogg; codecs=opus',
      duration: seconds,
    };
    const utils = mod('WAWebSoundStickerUtils');
    if (utils && typeof utils.isCompleteStickerAudio === 'function' && utils.isCompleteStickerAudio(stickerAudio) !== true) {
      throw new Error('WhatsApp didn’t accept the uploaded audio data.');
    }
    return stickerAudio;
  }

  // ---------- enviar el sticker ----------
  async function sendSticker(chat, webp, stickerAudio, side) {
    const Opaque = fn('WAWebMediaOpaqueData');
    const MediaPrep = fn('WAWebMediaPrep');
    const mediaBlob = await Opaque.createFromData(webp, 'image/webp');
    const prep = new MediaPrep('sticker', Promise.resolve({
      type: 'sticker',
      mediaBlob,
      mimetype: 'image/webp',
      size: webp.size,
      fullWidth: side,
      fullHeight: side,
      isAnimated: true,
      emojis: ['🔊'],
    }));
    const res = await prep.sendToChat({ chat, options: { stickerAudio } });
    const OK = need('WAWebSendMsgResultAction').SendMsgResult.OK;
    if (!res || res.messageSendResult !== OK) {
      throw new Error(`WhatsApp couldn’t send the sticker (${res && res.messageSendResult}).`);
    }
    return res.msg;
  }

  async function waitSent(msg, timeoutMs = 30000) {
    const ACK = need('WAWebAck').ACK;
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      if (msg.ack >= ACK.SENT) return true;
      if (msg.ack < 0) throw new Error('The WhatsApp server rejected the sticker.');
      await sleep(300);
    }
    return false;
  }

  async function openForward(msg) {
    const React = need('react');
    const MM = need('WAWebModalManager');
    const FL = await lazy('WAWebForwardMessageFlowLoadable');
    let model = msg;
    try { model = need('WAWebMsgCollection').MsgCollection.get(msg.id) || msg; } catch { /* usamos msg */ }
    const SU = mod('WAWebStateUtils');
    const close = () => (MM.closeModalManager ? MM.closeModalManager() : MM.ModalManager.close());
    MM.ModalManager.open(
      React.createElement(FL.ForwardMessageFlowLoadable, {
        msgs: [SU && SU.unproxy ? SU.unproxy(model) : model],
        onClose: close,
      }),
      { transition: 'modal-flow' }
    );
  }

  // ---------- flujo completo ----------
  async function publish(payload, progress) {
    if (!isReady()) throw new Error('WhatsApp Web isn’t ready yet. Wait for your chats to load.');
    const webp = new Blob([fromB64(payload.webp)], { type: 'image/webp' });
    const ogg = new Blob([fromB64(payload.ogg)], { type: 'audio/ogg; codecs=opus' });
    if (webp.size > 1000000 || ogg.size > 1000000) throw new Error('The sticker or the audio is larger than 1 MB.');

    enableSoundStickers();
    progress('Finding your chat with yourself…');
    const chat = await selfChat();
    progress('Uploading the encrypted audio…');
    const stickerAudio = await uploadAudio(ogg, Math.max(1, Math.round(payload.seconds || 1)), chat);
    progress('Sending the sticker with sound…');
    const side = Math.min(512, Math.max(96, Math.round(payload.side || 512)));
    const msg = await sendSticker(chat, webp, stickerAudio, side);
    await waitSent(msg);
    let forwardOpened = false;
    if (payload.openForward !== false) {
      try {
        await openForward(msg);
        forwardOpened = true;
      } catch { /* el sticker ya quedó en tu chat; se puede reenviar a mano */ }
    }
    const chatTitle = String(chat.formattedTitle || chat.name || 'You').trim();
    return { chatTitle, forwardOpened };
  }

  // ---------- mensajes desde wa-bridge.js ----------
  window.addEventListener('message', async (e) => {
    if (e.source !== window || e.origin !== location.origin) return;
    const d = e.data;
    if (!d || d.source !== 'ss-bridge') return;
    const answer = (data) => window.postMessage({ source: 'ss-main', reqId: d.reqId, ...data }, location.origin);
    if (d.kind === 'status') {
      answer({ ready: isReady(), loggedOut: looksLoggedOut() });
      return;
    }
    if (d.kind === 'send') {
      const progress = (text) => window.postMessage({ source: 'ss-main', kind: 'progress', id: d.id, pageTabId: d.pageTabId, text }, location.origin);
      try {
        const r = await publish(d.payload || {}, progress);
        answer({ ok: true, ...r });
      } catch (err) {
        console.warn('[Sticker Sonoro]', err);
        answer({ ok: false, error: String((err && err.message) || err) });
      }
    }
  });

  // ---------- utilidades ----------
  function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

  function b64(v) {
    if (v == null || typeof v === 'string') return v;
    const bytes = v instanceof ArrayBuffer ? new Uint8Array(v) : new Uint8Array(v.buffer, v.byteOffset || 0, v.byteLength);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }

  function fromB64(s) {
    const bin = atob(s || '');
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  async function sha256b64(bytes) {
    return b64(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
  }
})();
