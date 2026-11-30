// Corre en WhatsApp Web (mundo aislado). Pasa mensajes entre el service worker
// y wa-sender.js, que vive en el mundo de la página y usa los módulos de WhatsApp.

(() => {
  const pending = new Map();

  window.addEventListener('message', (e) => {
    if (e.source !== window || e.origin !== location.origin) return;
    const d = e.data;
    if (!d || d.source !== 'ss-main') return;
    if (d.kind === 'progress') {
      chrome.runtime.sendMessage({ kind: 'progress', pageTabId: d.pageTabId, id: d.id, text: d.text }).catch(() => {});
      return;
    }
    const done = pending.get(d.reqId);
    if (done) {
      pending.delete(d.reqId);
      done(d);
    }
  });

  function ask(kind, extra, timeoutMs) {
    return new Promise((resolve) => {
      const reqId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const timer = setTimeout(() => {
        pending.delete(reqId);
        resolve({ timeout: true });
      }, timeoutMs);
      pending.set(reqId, (d) => {
        clearTimeout(timer);
        resolve(d);
      });
      window.postMessage({ source: 'ss-bridge', kind, reqId, ...extra }, location.origin);
    });
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg) return false;
    if (msg.kind === 'status') {
      ask('status', {}, 1500).then((r) => sendResponse({ ready: !!r.ready, loggedOut: !!r.loggedOut }));
      return true;
    }
    if (msg.kind === 'send') {
      ask('send', { id: msg.id, pageTabId: msg.pageTabId, payload: msg.payload }, 150000).then((r) =>
        sendResponse(r.timeout
          ? { ok: false, error: 'WhatsApp Web tardó demasiado en responder.' }
          : { ok: !!r.ok, error: r.error, chatTitle: r.chatTitle, forwardOpened: !!r.forwardOpened }));
      return true;
    }
    return false;
  });
})();
