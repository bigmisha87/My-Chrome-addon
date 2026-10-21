/* ------------------------------------------------------------------ *
 * Full-page screenshot.
 *
 * Chrome will only ever hand an extension a picture of what is on the
 * screen right now (captureVisibleTab). So a whole-page shot is made the
 * same way GoFullPage made it: scroll the page one screen at a time, take
 * a picture at every stop, and glue the pictures back together.
 *
 * The gluing does NOT happen here. This file only collects the strips and
 * then opens capture.html, which stitches, previews and exports them —
 * a real page can hold a 200-megapixel canvas alive, a service worker
 * that Chrome may shut down at any moment cannot.
 *
 * Chrome also rate-limits captureVisibleTab to about two calls a second,
 * which is why a long page visibly takes a few seconds.
 * ------------------------------------------------------------------ */

const FP_DEFAULTS = {
  fpEnabled: true,
  fpFormat: 'png',     // png | jpg | pdf  — preselected in the result tab
  fpQuality: 92,       // JPEG quality, also used for the images inside a PDF
  fpPdfPaper: 'a4',    // a4 | letter | long
  fpHideFixed: true,   // hide floating headers/bars after the first screen
  fpPreload: true,     // pre-scroll once so lazy images load before capture
};

const FP_ERROR_TEXT = {
  'no-tab': 'Could not read the active tab.',
  'restricted-page': "Chrome doesn't allow capture on this page.",
  'inject-failed': 'Refresh the page and try again.',
  'capture-failed': 'Chrome refused to hand over the picture. Try again.',
  'too-long': 'This page is too long to capture in one go.',
  busy: 'A capture is already running.',
  disabled: 'Full page screenshot is switched off in the menu.',
  'no-result': 'Something went wrong. Refresh and try again.',
};

const FP_MAX_STEPS = 300;      // ~300 screens; beyond that it is a runaway page
const FP_CAPTURE_GAP_MS = 520; // Chrome allows ~2 captureVisibleTab calls / sec

/* ------------------------------------------------------------------ */
/* Functions below run INSIDE the page. They are self-contained — they  */
/* cannot see anything from this file's scope. State that has to        */
/* survive from one call to the next is parked on window.__mtFullPage,  */
/* which lives in this extension's private copy of the page.            */
/* ------------------------------------------------------------------ */

// Each function below is shipped into the page on its own and cannot call
// the others, so the page measurement is spelled out inside each one.
//
//   docW/docH   the whole scrollable document
//   viewW/viewH one screen, scrollbar excluded — the part worth keeping
//   innerW      one screen, scrollbar included — what the picture covers
function fpPagePrepare() {
  const measure = () => {
    const de = document.documentElement;
    const body = document.body;
    const bw = (p) => (body ? body[p] : 0);
    return {
      docW: Math.max(de.scrollWidth, bw('scrollWidth'), de.clientWidth),
      docH: Math.max(de.scrollHeight, bw('scrollHeight'), de.clientHeight),
      viewW: de.clientWidth,
      viewH: de.clientHeight,
      innerW: window.innerWidth,
      innerH: window.innerHeight,
      dpr: window.devicePixelRatio || 1,
    };
  };

  const de = document.documentElement;
  const body = document.body;

  const state = {
    scrollX: window.scrollX,
    scrollY: window.scrollY,
    htmlBehavior: de.style.scrollBehavior,
    bodyBehavior: body ? body.style.scrollBehavior : '',
    hidden: [],        // [element, previous inline visibility]
    unstuck: [],       // [element, previous inline position]
    overlaysHidden: false,
  };
  window.__mtFullPage = state;

  // Smooth scrolling would leave every stop somewhere between two screens.
  de.style.setProperty('scroll-behavior', 'auto', 'important');
  if (body) body.style.setProperty('scroll-behavior', 'auto', 'important');

  return measure();
}

// One stop: optionally take the floating furniture out of the way, scroll,
// and report where the page actually landed (it may refuse to go that far).
function fpPageStep(x, y, hideOverlays) {
  const measure = () => {
    const de = document.documentElement;
    const body = document.body;
    const bw = (p) => (body ? body[p] : 0);
    return {
      docW: Math.max(de.scrollWidth, bw('scrollWidth'), de.clientWidth),
      docH: Math.max(de.scrollHeight, bw('scrollHeight'), de.clientHeight),
      viewW: de.clientWidth,
      viewH: de.clientHeight,
      innerW: window.innerWidth,
      innerH: window.innerHeight,
      dpr: window.devicePixelRatio || 1,
    };
  };

  const state = window.__mtFullPage;
  if (!state) return null;

  if (hideOverlays && !state.overlaysHidden) {
    state.overlaysHidden = true;
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    for (const el of document.querySelectorAll('body *')) {
      let cs;
      try { cs = getComputedStyle(el); } catch (_) { continue; }

      if (cs.position === 'fixed') {
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        // Some sites lay their whole app out inside a fixed container.
        // Hiding that would blank the page, so anything screen-sized is
        // treated as layout, not as a floating bar.
        const r = el.getBoundingClientRect();
        if (r.width >= vw * 0.9 && r.height >= vh * 0.9) continue;
        state.hidden.push([el, el.style.visibility]);
        el.style.setProperty('visibility', 'hidden', 'important');
      } else if (cs.position === 'sticky') {
        // A sticky header rides along and would be repeated on every
        // screen. Parked as a normal element it appears exactly once, in
        // its own place, and the layout does not move.
        state.unstuck.push([el, el.style.position]);
        el.style.setProperty('position', 'static', 'important');
      }
    }
  }

  window.scrollTo(x, y);
  return { x: window.scrollX, y: window.scrollY, ...measure() };
}

function fpPageRestore() {
  const state = window.__mtFullPage;
  if (!state) return false;

  for (const [el, prev] of state.hidden) {
    if (prev) el.style.setProperty('visibility', prev);
    else el.style.removeProperty('visibility');
  }
  for (const [el, prev] of state.unstuck) {
    if (prev) el.style.setProperty('position', prev);
    else el.style.removeProperty('position');
  }

  const de = document.documentElement;
  const body = document.body;
  if (state.htmlBehavior) de.style.setProperty('scroll-behavior', state.htmlBehavior);
  else de.style.removeProperty('scroll-behavior');
  if (body) {
    if (state.bodyBehavior) body.style.setProperty('scroll-behavior', state.bodyBehavior);
    else body.style.removeProperty('scroll-behavior');
  }

  window.scrollTo(state.scrollX, state.scrollY);
  delete window.__mtFullPage;
  return true;
}

/* ------------------------------------------------------------------ */
/* Orchestration (runs here in the service worker).                    */
/* ------------------------------------------------------------------ */

let fpResult = null;   // { meta, strips: [{ dataUrl, x, y }] } — handed to the result tab
let fpBusy = false;
let fpLastCapture = 0;

const fpSleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fpBadge(text) {
  try {
    chrome.action.setBadgeText({ text });
    if (text) chrome.action.setBadgeBackgroundColor({ color: '#2d7ff9' });
  } catch (_) {
    // badge is cosmetic only
  }
}

async function fpExec(tabId, func, args) {
  const res = await chrome.scripting.executeScript({ target: { tabId }, func, args });
  return res[0]?.result;
}

// Chrome throttles captureVisibleTab. Going over the limit throws, so we
// keep our own spacing and still retry if the browser says no.
async function fpCaptureVisible(windowId) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const wait = FP_CAPTURE_GAP_MS - (Date.now() - fpLastCapture);
    if (wait > 0) await fpSleep(wait);
    try {
      const url = await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
      fpLastCapture = Date.now();
      if (url) return url;
    } catch (_) {
      fpLastCapture = Date.now();
      await fpSleep(600);
    }
  }
  return null;
}

async function fpCaptureTab(tab, prefs) {
  let meta;
  try {
    meta = await fpExec(tab.id, fpPagePrepare);
  } catch (_) {
    return { ok: false, error: 'inject-failed' };
  }
  if (!meta) return { ok: false, error: 'inject-failed' };

  try {
    // Lazy pages only load their pictures once you scroll past them. One
    // quick run to the bottom and back wakes them up before we start.
    if (prefs.fpPreload && meta.docH > meta.viewH * 1.5) {
      fpBadge('…');
      await fpExec(tab.id, fpPageStep, [0, meta.docH, false]);
      await fpSleep(450);
      const after = await fpExec(tab.id, fpPageStep, [0, 0, false]);
      await fpSleep(250);
      if (after) meta = { ...meta, docW: after.docW, docH: after.docH };
    }

    const cols = Math.max(1, Math.ceil(meta.docW / meta.viewW));
    const rows = Math.max(1, Math.ceil(meta.docH / meta.viewH));
    const total = rows * cols;
    if (total > FP_MAX_STEPS) {
      await fpExec(tab.id, fpPageRestore);
      return { ok: false, error: 'too-long' };
    }

    const strips = [];
    const maxX = Math.max(0, meta.docW - meta.viewW);
    const maxY = Math.max(0, meta.docH - meta.viewH);

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const hide = strips.length > 0 && prefs.fpHideFixed;
        const at = await fpExec(tab.id, fpPageStep, [
          Math.min(c * meta.viewW, maxX),
          Math.min(r * meta.viewH, maxY),
          hide,
        ]);
        if (!at) {
          await fpExec(tab.id, fpPageRestore);
          return { ok: false, error: 'inject-failed' };
        }

        const dataUrl = await fpCaptureVisible(tab.windowId);
        if (!dataUrl) {
          await fpExec(tab.id, fpPageRestore);
          return { ok: false, error: 'capture-failed' };
        }

        strips.push({ dataUrl, x: at.x, y: at.y });
        fpBadge(`${strips.length}/${total}`);
      }
    }

    await fpExec(tab.id, fpPageRestore);

    fpResult = {
      meta: {
        docW: meta.docW,
        docH: meta.docH,
        viewW: meta.viewW,
        viewH: meta.viewH,
        innerW: meta.innerW,
        count: strips.length,
        title: tab.title || '',
        url: tab.url || '',
        at: Date.now(),
      },
      strips,
    };

    await chrome.tabs.create({
      url: chrome.runtime.getURL('capture.html'),
      index: tab.index + 1,
    });
    return { ok: true, count: strips.length };
  } catch (_) {
    try { await fpExec(tab.id, fpPageRestore); } catch (__) {}
    return { ok: false, error: 'no-result' };
  }
}

async function fpRunCapture() {
  if (fpBusy) return { ok: false, error: 'busy' };

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return { ok: false, error: 'no-tab' };
  if (/^(chrome|edge|about|chrome-extension|devtools|view-source):/i.test(tab.url || '')) {
    return { ok: false, error: 'restricted-page' };
  }

  const prefs = await chrome.storage.sync.get(FP_DEFAULTS);
  if (!prefs.fpEnabled) return { ok: false, error: 'disabled' };

  fpBusy = true;
  try {
    return await fpCaptureTab(tab, prefs);
  } finally {
    fpBusy = false;
    fpBadge('');
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'FP_CAPTURE') {
    fpRunCapture().then(sendResponse);
    return true;
  }
  if (msg?.type === 'FP_META') {
    // The strips are handed over one at a time (below) so a huge capture
    // never has to travel through a single message.
    chrome.storage.sync.get(FP_DEFAULTS).then((prefs) => {
      sendResponse(fpResult ? { ok: true, meta: fpResult.meta, prefs } : { ok: false });
    });
    return true;
  }
  if (msg?.type === 'FP_STRIP') {
    const strip = fpResult?.strips?.[msg.index];
    sendResponse(strip ? { ok: true, ...strip } : { ok: false });
    return false;
  }
  if (msg?.type === 'FP_RELEASE') {
    fpResult = null;
    sendResponse({ ok: true });
    return false;
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'full-page-capture') return;

  let res;
  try {
    res = await fpRunCapture();
  } catch (_) {
    res = { ok: false, error: 'no-result' };
  }
  if (res?.ok) return; // the result tab is the feedback

  try {
    chrome.notifications.create({
      type: 'basic',
      iconUrl: 'icon.png',
      title: 'Misha Tools — full page',
      message: FP_ERROR_TEXT[res?.error] || 'Capture failed.',
      priority: 0,
    });
  } catch (_) {
    // notifications unavailable — nothing else to fall back to
  }
});
