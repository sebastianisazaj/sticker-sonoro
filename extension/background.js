// Service worker: lleva el sticker de la página a una pestaña de WhatsApp Web.

const WA_URL = 'https://web.whatsapp.com/';
const WAIT_MS = 3 * 60 * 1000; // tiempo para cargar WhatsApp Web (y escanear el QR si hace falta)

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.kind === 'send' && sender.tab) {
    handleSend(msg, sender.tab.id)
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: String((err && err.message) || err) }));
    return true;
  }
  if (msg && msg.kind === 'progress' && msg.pageTabId) {
    chrome.tabs.sendMessage(msg.pageTabId, msg).catch(() => {});
  }
  return false;
});

// El ícono de la extensión abre la página de Sticker Sonoro
chrome.action.onClicked.addListener(() => {
  chrome.tabs.create({ url: 'https://sebastianisazaj.github.io/sticker-sonoro/' });
});

async function handleSend(msg, pageTabId) {
  const progress = (text) => chrome.tabs.sendMessage(pageTabId, { kind: 'progress', id: msg.id, text }).catch(() => {});

  let [tab] = await chrome.tabs.query({ url: 'https://web.whatsapp.com/*' });
  if (tab) {
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  } else {
    progress('Opening WhatsApp Web…');
    tab = await chrome.tabs.create({ url: WA_URL, active: true });
  }

  progress('Waiting for WhatsApp Web to load…');
  const t0 = Date.now();
  let status = {};
  let warnedLogin = false;
  while (Date.now() - t0 < WAIT_MS) {
    try {
      status = (await chrome.tabs.sendMessage(tab.id, { kind: 'status' })) || {};
    } catch {
      status = {};
    }
    if (status.ready) break;
    if (status.loggedOut && !warnedLogin) {
      warnedLogin = true;
      progress('Log in to WhatsApp Web by scanning the QR code with your phone…');
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  if (!status.ready) {
    return {
      ok: false,
      error: status.loggedOut
        ? 'You’re not logged in to WhatsApp Web. Scan the QR code and try again.'
        : 'WhatsApp Web didn’t finish loading. Reload the WhatsApp tab and try again.',
    };
  }

  progress('Sending the sticker…');
  const res = await chrome.tabs.sendMessage(tab.id, { kind: 'send', id: msg.id, pageTabId, payload: msg.payload });
  return res || { ok: false, error: 'WhatsApp Web didn’t respond.' };
}
