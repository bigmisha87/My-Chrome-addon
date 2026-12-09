// Image grabber — background side.
//
// Saves pictures through Chrome's own downloads into
// Downloads/Misha Tools/<site>/, opens the gallery on the active tab, and
// keeps the right-click "Download the image here" item in step with its switch.

const IMG_DEFAULTS = { imgGallery: true, imgContextMenu: true };
const IMG_MENU_ID = 'mt-img-here';

const IMG_TYPES = {
  'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/gif': 'gif',
  'image/webp': 'webp', 'image/avif': 'avif', 'image/svg+xml': 'svg', 'image/bmp': 'bmp',
  'image/x-icon': 'ico', 'image/vnd.microsoft.icon': 'ico', 'image/heic': 'heic',
};

function imgSafe(s, max = 80) {
  return (s || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/^[.\s]+|[.\s]+$/g, '').slice(0, max) || 'image';
}

function imgStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

// Works out a file name with the right ending. When the address has no
// ending (common on image servers), asks the server what kind of file it is.
async function imgFileName(url, index) {
  if (url.startsWith('data:')) {
    const type = (url.match(/^data:([^;,]+)/) || [])[1] || '';
    return `image_${imgStamp()}_${index + 1}.${IMG_TYPES[type.toLowerCase()] || 'png'}`;
  }
  let base = 'image';
  let ext = '';
  try {
    const u = new URL(url);
    const last = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '');
    const m = last.match(/^(.*?)\.([a-z0-9]{2,5})$/i);
    if (m && Object.values(IMG_TYPES).concat(['jpeg', 'jfif', 'tif', 'tiff']).includes(m[2].toLowerCase())) {
      base = m[1];
      ext = m[2].toLowerCase() === 'jpeg' ? 'jpg' : m[2].toLowerCase();
    } else if (last) {
      base = last;
    }
    // Some servers pick the format in the address: ?format=webp, ?fm=jpg
    const fmt = (u.searchParams.get('format') || u.searchParams.get('fm') || '').toLowerCase();
    if (!ext && Object.values(IMG_TYPES).includes(fmt)) ext = fmt;
  } catch (e) { /* keep defaults */ }

  if (!ext) {
    try {
      const res = await fetch(url, { method: 'HEAD', credentials: 'include' });
      const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      ext = IMG_TYPES[type] || '';
    } catch (e) { /* server would not say */ }
  }
  return `${imgSafe(base)}.${ext || 'jpg'}`;
}

function imgFolder(senderUrl) {
  try {
    return imgSafe(new URL(senderUrl).hostname.replace(/^www\./, ''), 60);
  } catch (e) {
    return 'other';
  }
}

async function imgDownload(urls, senderUrl) {
  const folder = `Misha Tools/${imgFolder(senderUrl)}`;
  let count = 0;
  for (let i = 0; i < urls.length; i++) {
    try {
      const name = await imgFileName(urls[i], i);
      await chrome.downloads.download({
        url: urls[i],
        filename: `${folder}/${name}`,
        conflictAction: 'uniquify',
        saveAs: false,
      });
      count++;
    } catch (e) {
      // skip this one, carry on with the rest
    }
  }
  return count ? { ok: true, count } : { ok: false, error: 'download-failed' };
}

// The gallery script is loaded on every page; a tab opened before the
// extension was reloaded does not have it yet, so it is added on the spot.
async function imgSendToTab(tabId, msg, frameId = 0) {
  try {
    return await chrome.tabs.sendMessage(tabId, msg, { frameId });
  } catch (e) {
    await chrome.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, files: ['img-grab.js'] });
    return await chrome.tabs.sendMessage(tabId, msg, { frameId });
  }
}

async function imgOpenGallery() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return { ok: false, error: 'no-tab' };
  if (/^(chrome|edge|about|chrome-extension|view-source):/i.test(tab.url || '') || /chromewebstore\.google\.com|chrome\.google\.com\/webstore/.test(tab.url || '')) {
    return { ok: false, error: 'restricted-page' };
  }
  try {
    return (await imgSendToTab(tab.id, { type: 'MT_IMG_GALLERY' })) || { ok: false, error: 'no-result' };
  } catch (e) {
    return { ok: false, error: 'inject-failed' };
  }
}

function imgNotify(message) {
  try {
    chrome.notifications.create({ type: 'basic', iconUrl: 'icon.png', title: 'Misha Tools — images', message, priority: 0 });
  } catch (e) { /* nothing to fall back to */ }
}

/* ---------------- right-click menu ---------------- */
function imgSyncMenu(on) {
  chrome.contextMenus.remove(IMG_MENU_ID, () => {
    void chrome.runtime.lastError; // fine if it was not there
    if (!on) return;
    chrome.contextMenus.create({
      id: IMG_MENU_ID,
      title: 'Download the image here',
      contexts: ['page', 'image', 'link', 'frame', 'video', 'selection'],
    }, () => void chrome.runtime.lastError);
  });
}

function imgInitMenu() {
  chrome.storage.sync.get(IMG_DEFAULTS, (s) => imgSyncMenu(s.imgContextMenu));
}
chrome.runtime.onInstalled.addListener(imgInitMenu);
chrome.runtime.onStartup.addListener(imgInitMenu);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync' && changes.imgContextMenu) imgSyncMenu(changes.imgContextMenu.newValue !== false);
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== IMG_MENU_ID || !tab?.id) return;
  let res;
  try {
    res = await imgSendToTab(tab.id, { type: 'MT_IMG_AT_POINT' }, info.frameId || 0);
  } catch (e) {
    res = null;
  }
  // When the page could not answer but Chrome itself saw a picture, use that.
  if (!res?.ok && info.srcUrl && info.mediaType === 'image') {
    res = await imgDownload([info.srcUrl], info.frameUrl || info.pageUrl || tab.url);
  }
  if (!res?.ok) {
    imgNotify(res?.error === 'none' ? 'No picture found under the pointer.' : 'Could not save the picture. Refresh the page and try again.');
  }
});

/* ---------------- messages ---------------- */
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'IMG_DOWNLOAD') {
    const pageUrl = sender.tab?.url || sender.url || '';
    imgDownload(Array.isArray(msg.urls) ? msg.urls : [], pageUrl).then(sendResponse);
    return true;
  }
  if (msg?.type === 'IMG_GALLERY') {
    imgOpenGallery().then(sendResponse);
    return true;
  }
  return false;
});
