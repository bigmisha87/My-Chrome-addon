// Dreamina render alert — the background half.
//
// A content script on dreamina.capcut.com reports "render finished" (message
// DM_RENDER_EVENT). We answer the way the Higgsfield alert does — a sound and
// a notification you can click to jump back to the tab — but with its own
// sound (a digital double-beep, played by offscreen.js) and its own switch and
// volume, so the two sites can be told apart by ear and silenced separately.
//
// It reuses the helpers from background.js (hfEnsureOffscreen,
// hfNotificationTabs); those are plain top-level declarations that are only
// called later, long after both files have loaded.

const DM_DEFAULTS = { dmAlertEnabled: true, dmVolume: 80 };
const DM_ALERT_GAP_MS = 5000;   // collapse duplicate reports of one render
let dmLastAlert = 0;

async function dmPlaySound() {
  const prefs = await chrome.storage.sync.get(DM_DEFAULTS);
  await hfEnsureOffscreen();
  try {
    await chrome.runtime.sendMessage({ type: 'DM_PLAY_SOUND', volume: prefs.dmVolume });
  } catch (e) {
    // no listener yet — shouldn't happen after hfEnsureOffscreen resolved
  }
}

async function dmHandleRenderEvent(msg, sender) {
  const prefs = await chrome.storage.sync.get(DM_DEFAULTS);
  if (!prefs.dmAlertEnabled) return;

  const now = Date.now();
  if (now - dmLastAlert < DM_ALERT_GAP_MS) return;
  dmLastAlert = now;

  await dmPlaySound();

  const failed = msg.status === 'failed';
  try {
    const notifId = await chrome.notifications.create({
      type: 'basic',
      iconUrl: 'icon.png',
      title: 'Dreamina',
      message: failed ? 'Render failed ✗' : 'Render finished ✓',
      priority: 1,
    });
    if (sender?.tab?.id != null) {
      hfNotificationTabs.set(notifId, {
        tabId: sender.tab.id,
        windowId: sender.tab.windowId,
      });
    }
  } catch (e) {
    // notifications unavailable — the beep already played
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'DM_RENDER_EVENT') {
    dmHandleRenderEvent(msg, sender);
    return false;
  }
  if (msg?.type === 'DM_TEST_SOUND') {
    dmPlaySound().then(() => sendResponse({ ok: true }));
    return true;
  }
});
