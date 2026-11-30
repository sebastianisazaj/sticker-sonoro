// Puente entre la página de Sticker Sonoro y la extensión.
// Corre en la página (mundo aislado): avisa que la extensión está instalada
// y pasa los pedidos de envío al service worker.

(() => {
  const VERSION = chrome.runtime.getManifest().version;
  document.documentElement.dataset.stickerSonoroExt = VERSION;

  const reply = (data) => window.postMessage({ source: 'sticker-sonoro-ext', ...data }, location.origin);

  window.addEventListener('message', (e) => {
    if (e.source !== window || e.origin !== location.origin) return;
    const d = e.data;
    if (!d || d.source !== 'sticker-sonoro-page') return;
    if (d.kind === 'hello') {
      reply({ kind: 'hello', id: d.id, version: VERSION });
      return;
    }
    if (d.kind === 'send') {
      chrome.runtime
        .sendMessage({ kind: 'send', id: d.id, payload: d.payload })
        .then((res) => reply({ kind: 'result', id: d.id, ...(res || { ok: false, error: 'No response from the extension.' }) }))
        .catch((err) => reply({ kind: 'result', id: d.id, ok: false, error: String((err && err.message) || err) }));
    }
  });

  // Avances que llegan desde WhatsApp Web
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.kind === 'progress') reply({ kind: 'progress', id: msg.id, text: msg.text });
  });

  window.dispatchEvent(new CustomEvent('sticker-sonoro-ext', { detail: { version: VERSION } }));
})();
