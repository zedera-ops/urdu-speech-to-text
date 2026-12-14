// Toolbar icon (or Alt+Shift+U): capture the current tab's audio and send it to the app window.
const APP = chrome.runtime.getURL('index.html');

async function findApp() {
  const tabs = await chrome.tabs.query({ url: APP + '*' });
  return tabs[0] || null;
}

async function openApp() {
  const app = await findApp();
  if (app) {
    await chrome.windows.update(app.windowId, { focused: true });
    return false;
  }
  await chrome.windows.create({ url: APP, type: 'popup', width: 520, height: 760 });
  return true;
}

chrome.action.onClicked.addListener(async (tab) => {
  // Clicked while looking at the app itself: just bring it forward.
  if (tab.url && tab.url.startsWith(APP)) { await openApp(); return; }

  let streamId = null, error = null;
  if (/^(chrome|edge|about|chrome-extension|devtools):/.test(tab.url || '')) {
    error = "Chrome doesn't allow capturing its own pages. Open a normal web page (YouTube, a meeting, a news site) and click the icon there.";
  } else {
    try {
      streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
    } catch (e) {
      error = /active stream/i.test(String(e?.message))
        ? 'This tab is already being transcribed.'
        : 'Could not capture this tab: ' + (e?.message || e);
    }
  }
  const msg = streamId
    ? { type: 'tab-stream', streamId, title: tab.title || 'browser tab' }
    : { type: 'tab-error', message: error };

  const app = await findApp();
  if (app) {
    await chrome.windows.update(app.windowId, { focused: true });
    chrome.runtime.sendMessage(msg).catch(() => {});
  } else {
    await chrome.storage.session.set({ pending: { ...(streamId ? { streamId, title: msg.title } : { error }), at: Date.now() } });
    await openApp();
  }
});
