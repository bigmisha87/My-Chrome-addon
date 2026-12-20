const DEFAULTS = {
  hideSelectionPopup: true,
  hideSideBubble: true,
  hideTopGemini: true,
  hideBottomGemini: true,
  cleanFont: 'Assistant',
};

const DIM_DEFAULTS = {
  darkEnabled: false,
  darkSites: [],
  wlSites: {},
  wlAllSites: false,
  wlWidth: 1600,
  wlAlign: 'center',
  wlFixed: false,
  dimEnabled: false,
  dimBrightness: 50,
  keepColors: true,
  textBrightness: 100,
  bgBrightness: 8,
  invertImages: false,
  invertVideos: false,
  vtInstagram: true,
  vtShorts: true,
  vtEverywhere: false,
  hfAlertEnabled: true,
  hfVolume: 80,
  hfShowDuration: true,
  hfDurTop: 50,
  hfDurRight: 6,
  hfLenTop: 50,
  hfLenLeft: 6,
  hfLiveTimer: true,
  hfClearButton: true,
  hfClearGap: 50,
  hfFreezeVideos: true,
  hfFreezeClickPlay: true,
  hfHidePromos: true,
  hfHidePromoPopups: true,
  hfHideTemplate: true,
  hfWideGallery: true,
  hfShekel: true,
  hfProjectCost: true,
  hfCreditUsd: 0.0575,
  dmAlertEnabled: true,
  dmClearButton: true,
  dmVolume: 80,
  sunoCredits: true,
  sunoRtl: true,
  igCollections: true,
  igSavedSearch: true,
  imgGallery: true,
  imgContextMenu: true,
  vsShortcutFeedback: true,
  fpEnabled: true,
  fpHideFixed: true,
  fpPreload: true,
  menuSidePanel: false,
  menuPopupHeight: 600,
};

/* ---------- Version badge in the header ---------- */
const verTag = document.getElementById('verTag');
if (verTag) verTag.textContent = 'v' + chrome.runtime.getManifest().version;

/* ---------- Popup vs side panel ---------- */
// The same page serves both. Chrome caps a popup at 600px tall; the side panel
// is as tall as the window. ?panel=1 is set by the manifest's side_panel path.
const inPanel = new URLSearchParams(location.search).get('panel') === '1';
document.body.classList.toggle('panel', inPanel);

function applyPopupHeight(px) {
  document.body.style.setProperty('--popup-max', `${px}px`);
}

const menuOpenPanel = document.getElementById('menuOpenPanel');
if (menuOpenPanel) {
  menuOpenPanel.addEventListener('click', async () => {
    try {
      const win = await chrome.windows.getCurrent();
      await chrome.sidePanel.open({ windowId: win.id });
      window.close();
    } catch (e) {
      menuOpenPanel.textContent = 'Could not open the side panel (needs Chrome 116+)';
    }
  });
}

/* ---------- Collapsible section cards ---------- */
// Clicking a card's header folds it down to just the title, so areas you don't
// use every day stay out of the way. The set of folded cards is remembered.
const cards = document.querySelectorAll('section.card');

chrome.storage.sync.get({ collapsedCards: [] }, ({ collapsedCards }) => {
  cards.forEach((card) => {
    card.classList.toggle('collapsed', collapsedCards.includes(card.id));
  });
});

function saveCollapsed() {
  const collapsedCards = [...cards]
    .filter((card) => card.classList.contains('collapsed'))
    .map((card) => card.id);
  chrome.storage.sync.set({ collapsedCards });
}

cards.forEach((card) => {
  card.querySelector('.card-head').addEventListener('click', () => {
    card.classList.toggle('collapsed');
    saveCollapsed();
  });
});

// A header chip always lands on an open card, even if it was folded.
document.querySelectorAll('.nav a[href^="#"]').forEach((chip) => {
  chip.addEventListener('click', () => {
    const card = document.getElementById(chip.getAttribute('href').slice(1));
    if (card && card.classList.contains('collapsed')) {
      card.classList.remove('collapsed');
      saveCollapsed();
    }
  });
});

/* ---------- Google Docs toggles ---------- */
const keyCheckboxes = document.querySelectorAll('input[type="checkbox"][data-key]');
const cleanFontInput = document.getElementById('cleanFont');

chrome.storage.sync.get(DEFAULTS, (state) => {
  keyCheckboxes.forEach((cb) => {
    cb.checked = state[cb.dataset.key];
  });
  cleanFontInput.value = state.cleanFont || DEFAULTS.cleanFont;
});

keyCheckboxes.forEach((cb) => {
  cb.addEventListener('change', () => {
    chrome.storage.sync.set({ [cb.dataset.key]: cb.checked });
  });
});

cleanFontInput.addEventListener('change', () => {
  const value = cleanFontInput.value.trim() || DEFAULTS.cleanFont;
  cleanFontInput.value = value;
  chrome.storage.sync.set({ cleanFont: value });
});

/* ---------- Dark mode + image dimmer ---------- */
const darkEnable = document.querySelector('input[data-dark="darkEnabled"]');
const dimEnable = document.querySelector('input[data-dim="dimEnabled"]');
const dimControls = document.getElementById('dimControls');
const darkControls = document.getElementById('darkControls');
const ranges = document.querySelectorAll('input[data-dim-range]');
const darkRanges = document.querySelectorAll('input[data-range]');
const optCheckboxes = document.querySelectorAll('input[type="checkbox"][data-opt]');

function reflectEnabled(on) {
  dimControls.classList.toggle('disabled', !on);
}

function reflectDark(on) {
  darkControls.classList.toggle('disabled', !on);
}

/* ---------- Dark mode for the current site only ---------- */
// The site list lives in storage as bare hostnames without "www.". An entry
// also covers its subdomains, so unchecking has to drop the parent entry too
// — otherwise the site would stay dark and the switch would look broken.
const darkSiteRow = document.getElementById('darkSiteRow');
const darkSiteToggle = document.getElementById('darkSiteToggle');
const darkSiteHost = document.getElementById('darkSiteHost');
const darkSiteDesc = document.getElementById('darkSiteDesc');

let currentHost = null;

const covers = (entry, host) => entry === host || host.endsWith(`.${entry}`);
const darkActive = () => darkEnable.checked || darkSiteToggle.checked;

async function readCurrentHost() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  try {
    const url = new URL(tab?.url || '');
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.hostname.replace(/^www\./, '');
  } catch (e) {
    return null;
  }
}

(async function initDarkSite() {
  currentHost = await readCurrentHost();
  if (!currentHost) {
    // chrome:// pages, the extensions gallery, local files: no content script
    // runs there, so there is nothing to darken.
    darkSiteRow.classList.add('unavailable');
    darkSiteDesc.textContent = 'Chrome does not allow this on the page you are on right now.';
    return;
  }
  darkSiteHost.textContent = currentHost;
  const { darkSites } = await chrome.storage.sync.get({ darkSites: [] });
  darkSiteToggle.checked = (darkSites || []).some((h) => covers(h, currentHost));
  reflectDark(darkActive());
})();

darkSiteToggle.addEventListener('change', async () => {
  if (!currentHost) return;
  const { darkSites } = await chrome.storage.sync.get({ darkSites: [] });
  const list = (darkSites || []).filter((h) => !covers(h, currentHost));
  if (darkSiteToggle.checked) list.push(currentHost);
  await chrome.storage.sync.set({ darkSites: list });
  reflectDark(darkActive());
});

// Sliders read as percentages unless the label says otherwise (data-unit="px").
function setValLabel(key, val) {
  const el = document.querySelector(`.sval[data-for="${key}"]`);
  if (el) el.textContent = `${val}${el.dataset.unit || '%'}`;
}

chrome.storage.sync.get(DIM_DEFAULTS, (s) => {
  darkEnable.checked = !!s.darkEnabled;
  dimEnable.checked = !!s.dimEnabled;
  reflectEnabled(s.dimEnabled);
  reflectDark(darkActive());
  ranges.forEach((r) => {
    r.value = s[r.dataset.dimRange];
    setValLabel(r.dataset.dimRange, r.value);
  });
  darkRanges.forEach((r) => {
    r.value = s[r.dataset.range];
    setValLabel(r.dataset.range, r.value);
  });
  optCheckboxes.forEach((cb) => {
    cb.checked = !!s[cb.dataset.opt];
  });
  applyPopupHeight(s.menuPopupHeight);
});

darkEnable.addEventListener('change', () => {
  reflectDark(darkActive());
  chrome.storage.sync.set({ darkEnabled: darkEnable.checked });
});

dimEnable.addEventListener('change', () => {
  reflectEnabled(dimEnable.checked);
  chrome.storage.sync.set({ dimEnabled: dimEnable.checked });
});

optCheckboxes.forEach((cb) => {
  cb.addEventListener('change', () => {
    chrome.storage.sync.set({ [cb.dataset.opt]: cb.checked });
  });
});

// Dragging a slider fires dozens of "input" events. Writing to synced
// storage on each one blows Chrome's write-per-minute quota, so we update
// the label live but debounce the actual save until the drag settles.
const pendingRangeWrites = {};
let rangeWriteTimer = null;

function flushRangeWrites() {
  rangeWriteTimer = null;
  const payload = pendingRangeWrites.data;
  if (payload) {
    pendingRangeWrites.data = null;
    chrome.storage.sync.set(payload);
  }
}

function queueRangeWrite(key, value) {
  pendingRangeWrites.data = { ...(pendingRangeWrites.data || {}), [key]: value };
  if (rangeWriteTimer) clearTimeout(rangeWriteTimer);
  rangeWriteTimer = setTimeout(flushRangeWrites, 250);
}

function bindRange(input, key) {
  input.addEventListener('input', () => {
    setValLabel(key, input.value);
    if (key === 'menuPopupHeight') applyPopupHeight(input.value);
    queueRangeWrite(key, Number(input.value));
  });
  // Make sure the final value is saved promptly when the drag ends.
  input.addEventListener('change', () => {
    queueRangeWrite(key, Number(input.value));
    flushRangeWrites();
  });
}

ranges.forEach((r) => bindRange(r, r.dataset.dimRange));
darkRanges.forEach((r) => bindRange(r, r.dataset.range));

/* ---------- Site width limit ---------- */
// Two things share one slider here: a site that is switched on has its OWN
// width stored under its hostname, and every other site falls back to the
// single "every site" width. Which one the slider is editing depends on the
// switch above it, so the hint line under the slider always says out loud
// which one you are about to change.
const wlSiteRow = document.getElementById('wlSiteRow');
const wlSiteToggle = document.getElementById('wlSiteToggle');
const wlSiteHost = document.getElementById('wlSiteHost');
const wlSiteDesc = document.getElementById('wlSiteDesc');
const wlControls = document.getElementById('wlControls');
const wlWidthInput = document.getElementById('wlWidth');
const wlWidthHint = document.getElementById('wlWidthHint');
const wlAllInput = document.querySelector('input[data-opt="wlAllSites"]');
const wlAlignInputs = document.querySelectorAll('input[name="wlAlign"]');

let wlHost = null;
let wlSites = {};
let wlWidth = DIM_DEFAULTS.wlWidth;

// The widest the slider can usefully go: past the screen width the cap simply
// never kicks in, so there is no point offering more.
const wlScreenWidth = Math.round((window.screen?.width || 1920) / 20) * 20;
wlWidthInput.max = String(Math.max(1920, wlScreenWidth));

// Which stored entry covers this host — its own name, or a parent domain that
// also covers its subdomains. The longest (most specific) one wins.
function wlEntryFor(host) {
  let match = '';
  for (const entry of Object.keys(wlSites)) {
    if (entry === host || host.endsWith(`.${entry}`)) {
      if (entry.length > match.length) match = entry;
    }
  }
  return match;
}

function wlReflect() {
  const perSite = wlSiteToggle.checked ? wlEntryFor(wlHost || '') : '';
  const active = wlSiteToggle.checked || wlAllInput.checked;
  wlControls.classList.toggle('disabled', !active);

  const value = perSite ? Number(wlSites[perSite]) || wlWidth : wlWidth;
  wlWidthInput.value = value;
  setValLabel('wlWidth', value);

  wlWidthHint.textContent = perSite
    ? `Applies to ${perSite} only. Your screen is ${wlScreenWidth}px wide.`
    : `Applies to every site without a width of its own. Your screen is ${wlScreenWidth}px wide.`;
}

// Writing on every pixel of a drag would blow Chrome's sync-storage write
// quota, so the label moves live and the save waits for the drag to settle.
let wlWriteTimer = null;
function wlQueueWrite() {
  if (wlWriteTimer) clearTimeout(wlWriteTimer);
  wlWriteTimer = setTimeout(wlFlushWrite, 250);
}
function wlFlushWrite() {
  if (wlWriteTimer) clearTimeout(wlWriteTimer);
  wlWriteTimer = null;
  chrome.storage.sync.set({ wlSites, wlWidth });
}

(async function initWidthLimit() {
  wlHost = await readCurrentHost();
  const s = await chrome.storage.sync.get({
    wlSites: {},
    wlWidth: DIM_DEFAULTS.wlWidth,
    wlAlign: DIM_DEFAULTS.wlAlign,
    wlAllSites: DIM_DEFAULTS.wlAllSites,
  });
  wlSites = s.wlSites || {};
  wlWidth = Number(s.wlWidth) || DIM_DEFAULTS.wlWidth;
  wlAlignInputs.forEach((i) => (i.checked = i.value === s.wlAlign));
  // Set here as well as in the shared loader above: whichever of the two
  // finishes first, the fade below must be decided on the real stored value.
  wlAllInput.checked = !!s.wlAllSites;

  if (!wlHost) {
    // chrome:// pages, the extensions gallery, local files: no content script
    // runs there, so there is no page to narrow.
    wlSiteRow.classList.add('unavailable');
    wlSiteDesc.textContent = 'Chrome does not allow this on the page you are on right now.';
  } else {
    wlSiteHost.textContent = wlHost;
    wlSiteToggle.checked = !!wlEntryFor(wlHost);
  }
  wlReflect();
})();

wlSiteToggle.addEventListener('change', () => {
  if (!wlHost) return;
  if (wlSiteToggle.checked) {
    wlSites[wlHost] = Number(wlWidthInput.value) || wlWidth;
  } else {
    // Drop the parent-domain entry as well — leaving it would keep the site
    // narrow and make the switch look broken.
    for (const entry of Object.keys(wlSites)) {
      if (entry === wlHost || wlHost.endsWith(`.${entry}`)) delete wlSites[entry];
    }
  }
  wlReflect();
  wlFlushWrite();
});

wlAllInput.addEventListener('change', wlReflect);

wlWidthInput.addEventListener('input', () => {
  const value = Number(wlWidthInput.value);
  setValLabel('wlWidth', value);
  const perSite = wlSiteToggle.checked ? wlEntryFor(wlHost || '') : '';
  if (perSite) wlSites[perSite] = value;
  else wlWidth = value;
  wlQueueWrite();
});

wlWidthInput.addEventListener('change', wlFlushWrite);

wlAlignInputs.forEach((i) =>
  i.addEventListener('change', () => chrome.storage.sync.set({ wlAlign: i.value }))
);

/* ---------- Video screenshot ---------- */
const VS_DEFAULTS = {
  vsFormat: 'png',
  vsAction: 'download',
  vsQuality: 92,
};

const vsFormatInputs = document.querySelectorAll('input[name="vsFormat"]');
const vsActionInputs = document.querySelectorAll('input[name="vsAction"]');
const vsQualityBox = document.getElementById('vsQualityBox');
const vsQuality = document.getElementById('vsQuality');
const vsCaptureBtn = document.getElementById('vsCaptureBtn');
const vsStatus = document.getElementById('vsStatus');
const vsShortcutLine = document.getElementById('vsShortcutLine');
const vsShortcutBtn = document.getElementById('vsShortcutBtn');

/* ---------- Which key is really assigned ---------- */
// The manifest only *suggests* Alt+Shift+S. Chrome hands it out on install and
// silently leaves the command unbound if another extension got there first, so
// the printed hint could be describing a key that does nothing. Ask Chrome.
chrome.commands.getAll((cmds) => {
  const cmd = (cmds || []).find((c) => c.name === 'capture-frame');
  vsShortcutLine.textContent = '';
  vsShortcutLine.classList.toggle('warn', !cmd?.shortcut);

  if (!cmd?.shortcut) {
    vsShortcutLine.append('No shortcut is assigned to this command right now.');
    return;
  }

  vsShortcutLine.append('Shortcut: ');
  cmd.shortcut.split('+').forEach((key, i) => {
    if (i) vsShortcutLine.append(' + ');
    const el = document.createElement('span');
    el.className = 'kbd';
    el.textContent = key;
    vsShortcutLine.append(el);
  });
  vsShortcutLine.append(' captures without opening this menu.');
});

vsShortcutBtn.addEventListener('click', () => {
  // Chrome blocks links to chrome:// pages, but an extension may open one.
  chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
  window.close();
});

function reflectVsQuality(format) {
  vsQualityBox.classList.toggle('hidden', format !== 'jpg');
}

chrome.storage.sync.get(VS_DEFAULTS, (prefs) => {
  vsFormatInputs.forEach((i) => (i.checked = i.value === prefs.vsFormat));
  vsActionInputs.forEach((i) => (i.checked = i.value === prefs.vsAction));
  vsQuality.value = prefs.vsQuality;
  setValLabel('vsQuality', prefs.vsQuality);
  reflectVsQuality(prefs.vsFormat);
});

vsFormatInputs.forEach((i) =>
  i.addEventListener('change', () => {
    chrome.storage.sync.set({ vsFormat: i.value });
    reflectVsQuality(i.value);
  })
);

vsActionInputs.forEach((i) =>
  i.addEventListener('change', () => chrome.storage.sync.set({ vsAction: i.value }))
);

bindRange(vsQuality, 'vsQuality');

const VS_ERRORS = {
  'no-video': 'No playing video found on this page.',
  'no-tab': 'Could not read the active tab.',
  'restricted-page': "Chrome doesn't allow capture on this page.",
  'inject-failed': 'Refresh the page and try again.',
  protected: 'This site blocks frame capture (copy-protected video).',
  'clipboard-failed': 'Could not copy to clipboard. Try Download instead.',
  'download-failed': 'Could not save the image.',
  'no-result': 'Something went wrong. Refresh and try again.',
};

function setVsStatus(text, kind = '') {
  vsStatus.textContent = text;
  vsStatus.className = `status ${kind}`.trim();
}

vsCaptureBtn.addEventListener('click', async () => {
  vsCaptureBtn.disabled = true;
  setVsStatus('Capturing…');
  try {
    const res = await chrome.runtime.sendMessage({ type: 'CAPTURE' });
    if (res?.ok) {
      setVsStatus(res.method === 'clipboard' ? 'Copied to clipboard ✓' : 'Saved ✓', 'success');
    } else {
      setVsStatus(VS_ERRORS[res?.error] || 'Capture failed.', 'error');
    }
  } catch (e) {
    setVsStatus('Refresh the page and try again.', 'error');
  } finally {
    vsCaptureBtn.disabled = false;
  }
});

/* ---------- Full page screenshot ---------- */
const FP_DEFAULTS = {
  fpEnabled: true,
  fpFormat: 'png',
  fpQuality: 92,
  fpPdfPaper: 'a4',
  fpHideFixed: true,
  fpPreload: true,
};

const fpEnabled = document.querySelector('input[data-opt="fpEnabled"]');
const fpControls = document.getElementById('fpControls');
const fpFormatInputs = document.querySelectorAll('input[name="fpFormat"]');
const fpPaperInputs = document.querySelectorAll('input[name="fpPdfPaper"]');
const fpQualityBox = document.getElementById('fpQualityBox');
const fpPaperBox = document.getElementById('fpPaperBox');
const fpQuality = document.getElementById('fpQuality');
const fpCaptureBtn = document.getElementById('fpCaptureBtn');
const fpStatus = document.getElementById('fpStatus');
const fpShortcutLine = document.getElementById('fpShortcutLine');

const FP_ERRORS = {
  'no-tab': 'Could not read the active tab.',
  'restricted-page': "Chrome doesn't allow capture on this page.",
  'inject-failed': 'Refresh the page and try again.',
  'capture-failed': 'Chrome refused to hand over the picture. Try again.',
  'too-long': 'This page is too long to capture in one go.',
  busy: 'A capture is already running.',
  disabled: 'Switch full page capture on first.',
  'no-result': 'Something went wrong. Refresh and try again.',
};

function reflectFpFormat(format) {
  fpQualityBox.classList.toggle('hidden', format === 'png');
  fpPaperBox.classList.toggle('hidden', format !== 'pdf');
}

function reflectFpEnabled(on) {
  fpControls.classList.toggle('disabled', !on);
}

chrome.storage.sync.get(FP_DEFAULTS, (prefs) => {
  fpFormatInputs.forEach((i) => (i.checked = i.value === prefs.fpFormat));
  fpPaperInputs.forEach((i) => (i.checked = i.value === prefs.fpPdfPaper));
  fpQuality.value = prefs.fpQuality;
  setValLabel('fpQuality', prefs.fpQuality);
  reflectFpFormat(prefs.fpFormat);
  reflectFpEnabled(prefs.fpEnabled);
});

fpEnabled.addEventListener('change', () => reflectFpEnabled(fpEnabled.checked));

fpFormatInputs.forEach((i) =>
  i.addEventListener('change', () => {
    chrome.storage.sync.set({ fpFormat: i.value });
    reflectFpFormat(i.value);
  })
);

fpPaperInputs.forEach((i) =>
  i.addEventListener('change', () => chrome.storage.sync.set({ fpPdfPaper: i.value }))
);

bindRange(fpQuality, 'fpQuality');

chrome.commands.getAll((cmds) => {
  const cmd = (cmds || []).find((c) => c.name === 'full-page-capture');
  fpShortcutLine.textContent = '';
  fpShortcutLine.classList.toggle('warn', !cmd?.shortcut);

  if (!cmd?.shortcut) {
    fpShortcutLine.append('No shortcut is assigned — set one with the button above.');
    return;
  }
  fpShortcutLine.append('Shortcut: ');
  cmd.shortcut.split('+').forEach((key, i) => {
    if (i) fpShortcutLine.append(' + ');
    const el = document.createElement('span');
    el.className = 'kbd';
    el.textContent = key;
    fpShortcutLine.append(el);
  });
  fpShortcutLine.append(' captures without opening this menu.');
});

fpCaptureBtn.addEventListener('click', async () => {
  fpCaptureBtn.disabled = true;
  fpStatus.textContent = 'Capturing — leave the page alone while it scrolls…';
  fpStatus.className = 'status';
  try {
    const res = await chrome.runtime.sendMessage({ type: 'FP_CAPTURE' });
    if (res?.ok) {
      fpStatus.textContent = `Done — ${res.count} screens ✓`;
      fpStatus.className = 'status success';
    } else {
      fpStatus.textContent = FP_ERRORS[res?.error] || 'Capture failed.';
      fpStatus.className = 'status error';
    }
  } catch (e) {
    fpStatus.textContent = 'Refresh the page and try again.';
    fpStatus.className = 'status error';
  } finally {
    fpCaptureBtn.disabled = false;
  }
});

/* ---------- Download images ---------- */
const imgGalleryBtn = document.getElementById('imgGalleryBtn');
const imgStatus = document.getElementById('imgStatus');
const imgControls = document.getElementById('imgControls');
const imgGalleryToggle = document.querySelector('input[data-opt="imgGallery"]');

const IMG_ERRORS = {
  'no-tab': 'Could not read the active tab.',
  'restricted-page': "Chrome doesn't allow this on this page.",
  'inject-failed': 'Refresh the page and try again.',
  disabled: 'Switch "All images on this page" on first.',
  'no-result': 'Something went wrong. Refresh and try again.',
};

function reflectImgGallery(on) {
  imgControls.classList.toggle('disabled', !on);
}
chrome.storage.sync.get({ imgGallery: true }, (s) => reflectImgGallery(s.imgGallery));
imgGalleryToggle.addEventListener('change', () => reflectImgGallery(imgGalleryToggle.checked));

imgGalleryBtn.addEventListener('click', async () => {
  imgGalleryBtn.disabled = true;
  imgStatus.textContent = '';
  imgStatus.className = 'status';
  try {
    const res = await chrome.runtime.sendMessage({ type: 'IMG_GALLERY' });
    if (res?.ok) {
      if (!inPanel) window.close();
      imgStatus.textContent = 'Opened on the page ✓';
      imgStatus.className = 'status success';
    } else {
      imgStatus.textContent = IMG_ERRORS[res?.error] || 'Could not open. Refresh the page and try again.';
      imgStatus.className = 'status error';
    }
  } catch (e) {
    imgStatus.textContent = 'Refresh the page and try again.';
    imgStatus.className = 'status error';
  } finally {
    imgGalleryBtn.disabled = false;
  }
});

/* ---------- Higgsfield render alert ---------- */
const hfSoundFile = document.getElementById('hfSoundFile');
const hfChooseSound = document.getElementById('hfChooseSound');
const hfSoundName = document.getElementById('hfSoundName');
const hfTestSound = document.getElementById('hfTestSound');
const hfStatus = document.getElementById('hfStatus');

const HF_MAX_SOUND_BYTES = 1.5 * 1024 * 1024;

function setHfStatus(text, kind = '') {
  hfStatus.textContent = text;
  hfStatus.className = `status ${kind}`.trim();
}

chrome.storage.local.get('hfCustomSoundName', ({ hfCustomSoundName }) => {
  hfSoundName.textContent = hfCustomSoundName || 'Built-in chime';
});

hfChooseSound.addEventListener('click', () => hfSoundFile.click());

hfSoundFile.addEventListener('change', () => {
  const file = hfSoundFile.files && hfSoundFile.files[0];
  if (!file) return;
  if (file.size > HF_MAX_SOUND_BYTES) {
    setHfStatus('File too big — pick a sound under 1.5 MB.', 'error');
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    chrome.storage.local.set(
      { hfCustomSound: reader.result, hfCustomSoundName: file.name },
      () => {
        hfSoundName.textContent = file.name;
        setHfStatus('Custom sound saved ✓ (Test it!)', 'success');
      }
    );
  };
  reader.onerror = () => setHfStatus('Could not read that file.', 'error');
  reader.readAsDataURL(file);
});

// Double-click the sound name to go back to the built-in chime.
hfSoundName.addEventListener('dblclick', () => {
  chrome.storage.local.remove(['hfCustomSound', 'hfCustomSoundName'], () => {
    hfSoundName.textContent = 'Built-in chime';
    setHfStatus('Back to the built-in chime.', 'success');
  });
});

hfTestSound.addEventListener('click', async () => {
  hfTestSound.disabled = true;
  setHfStatus('Playing…');
  try {
    await chrome.runtime.sendMessage({ type: 'HF_TEST_SOUND' });
    setHfStatus('If you heard nothing, raise the volume slider.', 'success');
  } catch (e) {
    setHfStatus('Could not play. Reload the extension and try again.', 'error');
  } finally {
    hfTestSound.disabled = false;
  }
});

/* ---------- Dreamina render alert ---------- */
const dmTestSound = document.getElementById('dmTestSound');
const dmStatus = document.getElementById('dmStatus');

dmTestSound.addEventListener('click', async () => {
  dmTestSound.disabled = true;
  dmStatus.textContent = 'Playing…';
  dmStatus.className = 'status';
  try {
    await chrome.runtime.sendMessage({ type: 'DM_TEST_SOUND' });
    dmStatus.textContent = 'If you heard nothing, raise the volume slider.';
    dmStatus.className = 'status success';
  } catch (e) {
    dmStatus.textContent = 'Could not play. Reload the extension and try again.';
    dmStatus.className = 'status error';
  } finally {
    dmTestSound.disabled = false;
  }
});

/* ---------- Google Docs action buttons ---------- */
async function getActiveDocsTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !tab.url?.startsWith('https://docs.google.com/')) return null;
  return tab;
}

function bindActionButton({ buttonId, statusId, busyMessage, refreshMessage, buildMessage, formatSuccess }) {
  const button = document.getElementById(buttonId);
  const status = document.getElementById(statusId);

  function setStatus(message, type = '') {
    status.textContent = message;
    status.className = `status ${type}`.trim();
  }

  button.addEventListener('click', async () => {
    button.disabled = true;
    setStatus(busyMessage);

    try {
      const tab = await getActiveDocsTab();
      if (!tab) {
        setStatus('Open a Google Docs tab first.', 'error');
        return;
      }

      const payload = await buildMessage();
      const response = await chrome.tabs.sendMessage(tab.id, payload);

      if (response?.ok) {
        setStatus(formatSuccess(response), 'success');
      } else if (response && typeof response === 'object' && 'error' in response) {
        setStatus(response.error || 'Action failed.', 'error');
      } else {
        setStatus(refreshMessage, 'error');
      }
    } catch (error) {
      setStatus(refreshMessage, 'error');
    } finally {
      button.disabled = false;
    }
  });
}

bindActionButton({
  buttonId: 'acceptAllSuggestions',
  statusId: 'acceptAllStatus',
  busyMessage: 'Approving suggested changes...',
  refreshMessage: 'Refresh the Google Docs tab and try again.',
  buildMessage: async () => ({ type: 'ACCEPT_ALL_SUGGESTIONS' }),
  formatSuccess: (response) => {
    const label = response.accepted === 1 ? 'suggestion' : 'suggestions';
    return `Approved ${response.accepted} ${label}.`;
  },
});

bindActionButton({
  buttonId: 'cleanFormatting',
  statusId: 'cleanStatus',
  busyMessage: 'Cleaning formatting...',
  refreshMessage: 'Refresh the Google Docs tab and try again.',
  buildMessage: async () => {
    const stored = await chrome.storage.sync.get({ cleanFont: DEFAULTS.cleanFont });
    const font = (cleanFontInput.value.trim() || stored.cleanFont || DEFAULTS.cleanFont);
    return { type: 'CLEAN_FORMATTING', font };
  },
  formatSuccess: (response) => {
    const parts = [];
    if (response.highlightCleared) parts.push('background');
    if (response.textColorReset) parts.push('text color');
    if (response.fontApplied) parts.push(`font: ${response.font}`);
    if (!parts.length) return 'Sent clear-formatting shortcut. Check the doc.';
    return `Done — ${parts.join(', ')}.`;
  },
});
