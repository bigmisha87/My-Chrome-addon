// Full-page screenshot lives in its own file — it registers its own message
// and shortcut listeners, which sit alongside the ones further down.
importScripts('fullpage.js');
// Dollar→shekel rate for the Higgsfield credits window.
importScripts('hf-shekel-bg.js');
// Dreamina render alert (sound + notification).
importScripts('dm-alert-bg.js');
// Image grabber: save any picture, gallery + right-click item.
importScripts('img-bg.js');

// Video Screenshot
//
// All the work is triggered from the popup button or the keyboard shortcut.
// Nothing is ever injected onto the page as a visible overlay — we only run a
// tiny grab-the-frame function on demand, right when the user asks for a shot.

const VS_DEFAULTS = {
  vsFormat: 'png',      // 'png' | 'jpg'
  vsAction: 'download', // 'download' | 'clipboard'
  vsQuality: 92,        // JPG quality, 1-100
};

// The keyboard shortcut has no popup to print a status into, so a capture
// fired that way used to end in total silence — success and failure looked
// exactly alike. This turns the silent cases into a notification.
const VS_SHORTCUT_DEFAULTS = { vsShortcutFeedback: true };

const VS_ERROR_TEXT = {
  'no-video': 'No playing video found on this page.',
  'no-tab': 'Could not read the active tab.',
  'restricted-page': "Chrome doesn't allow capture on this page.",
  'inject-failed': 'Refresh the page and try again.',
  protected: 'This site blocks frame capture (copy-protected video).',
  'clipboard-failed': 'Could not copy to clipboard. Try Download instead.',
  'download-failed': 'Could not save the image.',
  'no-result': 'Something went wrong. Refresh and try again.',
};

/* ------------------------------------------------------------------ */
/* Functions below run INSIDE the page (injected on demand). They are  */
/* self-contained — they cannot see anything from this file's scope.   */
/* ------------------------------------------------------------------ */

// Runs in every frame. Reports the best <video> it can find, without
// touching it, so the caller can decide which frame holds the real video.
function collectVideoCandidate() {
  const vids = Array.from(document.querySelectorAll('video')).filter(
    (v) => v.videoWidth > 0 && v.videoHeight > 0 && v.readyState >= 2
  );
  if (!vids.length) return { hasVideo: false };

  const visibleArea = (v) => {
    const r = v.getBoundingClientRect();
    return Math.max(0, r.width) * Math.max(0, r.height);
  };

  vids.sort((a, b) => {
    const playing = (b.paused ? 0 : 1) - (a.paused ? 0 : 1);
    if (playing !== 0) return playing;
    return visibleArea(b) - visibleArea(a);
  });

  const best = vids[0];
  return {
    hasVideo: true,
    area: visibleArea(best),
    playing: !best.paused,
    w: best.videoWidth,
    h: best.videoHeight,
  };
}

// Runs only in the winning frame. Draws the current frame to a canvas and
// either downloads it or copies it to the clipboard.
async function captureVideoFrame(opts) {
  const vids = Array.from(document.querySelectorAll('video')).filter(
    (v) => v.videoWidth > 0 && v.videoHeight > 0 && v.readyState >= 2
  );
  if (!vids.length) return { ok: false, error: 'no-video' };

  const visibleArea = (v) => {
    const r = v.getBoundingClientRect();
    return Math.max(0, r.width) * Math.max(0, r.height);
  };
  vids.sort((a, b) => {
    const playing = (b.paused ? 0 : 1) - (a.paused ? 0 : 1);
    if (playing !== 0) return playing;
    return visibleArea(b) - visibleArea(a);
  });
  const video = vids[0];

  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const ctx = canvas.getContext('2d');

  const toBlob = (mime, quality) =>
    new Promise((resolve, reject) => {
      try {
        canvas.toBlob(
          (blob) => (blob ? resolve(blob) : reject(new Error('empty'))),
          mime,
          quality
        );
      } catch (e) {
        reject(e); // tainted (cross-origin protected) canvas lands here
      }
    });

  try {
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  } catch (e) {
    return { ok: false, error: 'protected' };
  }

  const wantsJpg = opts.format === 'jpg';
  const mime = wantsJpg ? 'image/jpeg' : 'image/png';
  const quality = wantsJpg ? Math.min(1, Math.max(0.1, opts.quality / 100)) : undefined;

  if (opts.action === 'clipboard') {
    try {
      // The clipboard only reliably accepts PNG, so copy always uses PNG.
      const pngBlob = await toBlob('image/png');
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
      return { ok: true, method: 'clipboard' };
    } catch (e) {
      const name = (e && (e.name || e.message)) || 'error';
      return { ok: false, error: name === 'SecurityError' ? 'protected' : 'clipboard-failed' };
    }
  }

  try {
    const blob = await toBlob(mime, quality);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = opts.filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    return { ok: true, method: 'download' };
  } catch (e) {
    const name = (e && e.name) || '';
    return { ok: false, error: name === 'SecurityError' ? 'protected' : 'download-failed' };
  }
}

/* ------------------------------------------------------------------ */
/* Orchestration (runs here in the service worker).                    */
/* ------------------------------------------------------------------ */

function sanitize(name) {
  return (name || 'video')
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80) || 'video';
}

function buildFilename(title, format) {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(
    d.getHours()
  )}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
  const ext = format === 'jpg' ? 'jpg' : 'png';
  return `${sanitize(title)}_${stamp}.${ext}`;
}

async function runCapture() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return { ok: false, error: 'no-tab' };
  if (/^(chrome|edge|about|chrome-extension):/i.test(tab.url || '')) {
    return { ok: false, error: 'restricted-page' };
  }

  const prefs = await chrome.storage.sync.get(VS_DEFAULTS);

  // Step 1 — ask every frame which video it has.
  let candidates;
  try {
    candidates = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: collectVideoCandidate,
    });
  } catch (e) {
    return { ok: false, error: 'inject-failed' };
  }

  const withVideo = candidates.filter((c) => c.result && c.result.hasVideo);
  if (!withVideo.length) return { ok: false, error: 'no-video' };

  withVideo.sort((a, b) => {
    const playing = (b.result.playing ? 1 : 0) - (a.result.playing ? 1 : 0);
    if (playing !== 0) return playing;
    return b.result.area - a.result.area;
  });
  const frameId = withVideo[0].frameId;

  // Step 2 — grab the frame in the winning frame only.
  const opts = {
    format: prefs.vsFormat,
    action: prefs.vsAction,
    quality: prefs.vsQuality,
    filename: buildFilename(tab.title, prefs.vsFormat),
  };

  let result;
  try {
    result = await chrome.scripting.executeScript({
      target: { tabId: tab.id, frameIds: [frameId] },
      func: captureVideoFrame,
      args: [opts],
    });
  } catch (e) {
    return { ok: false, error: 'inject-failed' };
  }

  return result[0]?.result || { ok: false, error: 'no-result' };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'CAPTURE') {
    runCapture().then(sendResponse);
    return true; // keep the channel open for the async reply
  }
  if (msg?.type === 'HF_RENDER_EVENT') {
    handleHfRenderEvent(msg, sender);
    return false;
  }
  if (msg?.type === 'HF_LOG_EVENT') {
    hfLogEvent(msg, false);
    return false;
  }
  if (msg?.type === 'HF_TEST_SOUND') {
    hfPlaySound().then(() => sendResponse({ ok: true }));
    return true;
  }
});

/* ------------------------------------------------------------------ */
/* Higgsfield render alert.                                            */
/*                                                                     */
/* Content scripts on higgsfield.ai report when a video render ends.   */
/* We play a chime (via the offscreen sound player) and show a         */
/* notification; clicking the notification jumps to that tab.          */
/* ------------------------------------------------------------------ */

const HF_DEFAULTS = {
  hfAlertEnabled: true,
  hfVolume: 80,
};

let hfLastAlert = 0;                 // collapse duplicate reports (both
const HF_ALERT_GAP_MS = 5000;        // detector layers may fire together)
const hfNotificationTabs = new Map(); // notification id -> { tabId, windowId }

async function hfEnsureOffscreen() {
  try {
    await chrome.offscreen.createDocument({
      url: 'offscreen.html',
      reasons: ['AUDIO_PLAYBACK'],
      justification: 'Play a chime when a Higgsfield video render finishes',
    });
  } catch (e) {
    // "Only a single offscreen document may be created" — already open.
  }
}

async function hfPlaySound() {
  const prefs = await chrome.storage.sync.get(HF_DEFAULTS);
  await hfEnsureOffscreen();
  try {
    await chrome.runtime.sendMessage({ type: 'HF_PLAY_SOUND', volume: prefs.hfVolume });
  } catch (e) {
    // no listener yet — shouldn't happen after ensureOffscreen resolved
  }
}

// Diagnostics diary: every detection — whether it rang the bell or was a
// log-only shadow event — is kept (last 60) in chrome.storage.local under
// "hfEventLog", so a surprising beep can be traced to its exact cause.
async function hfLogEvent(msg, beeped) {
  try {
    const { hfEventLog = [] } = await chrome.storage.local.get('hfEventLog');
    hfEventLog.push({
      at: new Date().toISOString(),
      via: msg.via || '?',
      status: msg.status || '?',
      jobType: msg.jobType || '',
      elapsedSec: msg.elapsedSec || 0,
      markers: msg.markers || [],
      beeped,
    });
    while (hfEventLog.length > 60) hfEventLog.shift();
    await chrome.storage.local.set({ hfEventLog });
  } catch (e) {
    // diary is best-effort only
  }
}

async function handleHfRenderEvent(msg, sender) {
  const prefs = await chrome.storage.sync.get(HF_DEFAULTS);
  if (!prefs.hfAlertEnabled) {
    hfLogEvent(msg, false);
    return;
  }

  const now = Date.now();
  if (now - hfLastAlert < HF_ALERT_GAP_MS) {
    hfLogEvent(msg, false);
    return;
  }
  hfLastAlert = now;
  hfLogEvent(msg, true);

  await hfPlaySound();

  const failed = msg.status === 'failed';
  try {
    const notifId = await chrome.notifications.create({
      type: 'basic',
      iconUrl: 'icon.png',
      title: 'Higgsfield',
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
    // notifications unavailable — the chime already played
  }
}

chrome.notifications.onClicked.addListener((notifId) => {
  const target = hfNotificationTabs.get(notifId);
  hfNotificationTabs.delete(notifId);
  chrome.notifications.clear(notifId);
  if (!target) return;
  chrome.tabs.update(target.tabId, { active: true }).catch(() => {});
  if (target.windowId != null) {
    chrome.windows.update(target.windowId, { focused: true }).catch(() => {});
  }
});

chrome.notifications.onClosed.addListener((notifId) => {
  hfNotificationTabs.delete(notifId);
});

// Keyboard shortcut (Alt+Shift+S by default) uses the same saved preferences.
//
// Note that this listener only ever runs if Chrome actually assigned a key to
// the command. Chrome drops the suggested key whenever another extension has
// already claimed it, and it also ignores extension shortcuts while a
// non-Latin keyboard layout is active — in both cases nothing arrives here at
// all. The popup shows the live assignment so that state is visible.
function vsNotify(message) {
  try {
    chrome.notifications.create({
      type: 'basic',
      iconUrl: 'icon.png',
      title: 'Misha Tools — capture frame',
      message,
      priority: 0,
    });
  } catch (e) {
    // notifications unavailable — nothing else to fall back to
  }
}

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'capture-frame') return;

  let res;
  try {
    res = await runCapture();
  } catch (e) {
    res = { ok: false, error: 'no-result' };
  }

  const { vsShortcutFeedback } = await chrome.storage.sync.get(VS_SHORTCUT_DEFAULTS);
  if (!vsShortcutFeedback) return;

  // A download announces itself in Chrome's own download bubble, so only the
  // invisible outcomes are worth a notification.
  if (res?.ok && res.method !== 'clipboard') return;
  vsNotify(res?.ok ? 'Frame copied to the clipboard ✓' : VS_ERROR_TEXT[res?.error] || 'Capture failed.');
});

// Where the menu opens
//
// Chrome caps a toolbar popup at 600px tall. The same page can also live in
// the browser's side panel, which is as tall as the window. "Always open in
// the side panel" swaps what a click on the toolbar icon does; the popup is
// cleared so Chrome lets the panel take over, and restored when switched off.
const MENU_DEFAULTS = { menuSidePanel: false };

function applyMenuBehavior(useSidePanel) {
  chrome.action.setPopup({ popup: useSidePanel ? '' : 'popup.html' });
  chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: !!useSidePanel })
    .catch(() => {});
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.sync.get(MENU_DEFAULTS, (s) => applyMenuBehavior(s.menuSidePanel));
});
chrome.runtime.onStartup.addListener(() => {
  chrome.storage.sync.get(MENU_DEFAULTS, (s) => applyMenuBehavior(s.menuSidePanel));
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync' && changes.menuSidePanel) {
    applyMenuBehavior(changes.menuSidePanel.newValue);
  }
});
