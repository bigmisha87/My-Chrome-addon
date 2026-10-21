// Higgsfield "wide gallery" — let the video/image gallery use the full screen.
//
// The whole composer (left panel + gallery) is boxed into a centred 1920px
// column: the layout wrapper carries a `max-w-[1920px] mx-auto`. On a big
// monitor (this user runs 5K) that leaves the gallery crammed in the middle
// with huge empty margins, showing only a few columns of clips.
//
// How many columns the gallery shows is ALREADY a built-in, saved setting:
// the little size slider at the top-right of the History panel goes from 3 up
// to 8 columns and the site remembers the choice. What it does NOT let you do
// is use the screen width. So this feature only lifts the 1920px cap; the
// column count stays the user's own choice on the site's slider.
//
// The catch: the gallery is a VIRTUALISED list. It draws only the rows on
// screen and works out each row's height and vertical position in JavaScript,
// from the width it last measured. Simply widening the box with CSS makes the
// tiles wider (and so taller) than the height the list reserved for them, and
// the rows overlap. The fix is to make the site re-measure: a momentary width
// change on the layout wrapper trips its own ResizeObserver, it recalculates
// at the new wide width, and the rows fall into place. We do that only when an
// overlap is actually detected, so a gallery that already looks right — the
// normal case once our CSS is present from the first paint — is left untouched.
//
// One on/off switch lives in the popup. Turning it off restores the site's
// original centred layout, live, with no refresh.

(() => {
  const STYLE_ID = 'gdc-widegallery';
  // The composer layout wrapper: a two-column grid of the 20rem side panel and
  // the content area, capped at max-w-[1920px]. Matched by the stable part of
  // its class (the 20rem panel), not the cap value, which could change.
  const WRAP_SEL = '[class*="grid-cols-[20rem_1fr]"]';
  const CSS = `${WRAP_SEL}{max-width:none!important;}`;
  const DEFAULTS = { hfWideGallery: true };

  const NUDGE_COOLDOWN_MS = 800; // let a re-measure settle before judging again
  const MAX_FAILED_NUDGES = 3;   // stop poking if it isn't helping (no flicker)

  // Apply first, reconcile with storage after: the whole point is for our CSS
  // to be in place before the gallery takes its first measurement, so it lays
  // out wide from the start. Waiting for storage would let it measure narrow.
  let enabled = true;
  let styleEl = null;
  let observer = null;
  let checkTimer = null;
  let lastNudge = 0;
  let failedNudges = 0;

  function addStyle() {
    if (styleEl && styleEl.isConnected) return;
    styleEl = document.createElement('style');
    styleEl.id = STYLE_ID;
    styleEl.textContent = CSS;
    (document.head || document.documentElement).appendChild(styleEl);
  }

  function removeStyle() {
    if (styleEl) { styleEl.remove(); styleEl = null; }
  }

  // The gallery renders each row of clips as a `div.grid.gap-4` whose inline
  // style pins the column count (`grid-template-columns: repeat(N, …)`).
  function galleryRows() {
    return [...document.querySelectorAll('div.grid.gap-4')].filter(
      (el) => (el.getAttribute('style') || '').includes('grid-template-columns: repeat(')
    );
  }

  // Rows overlap when a row starts above where the previous one ends — the
  // signature of the list having reserved too little height per row.
  function needsFix() {
    const rows = galleryRows()
      .map((g) => { const r = g.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; })
      .filter((r) => r.bottom > r.top)
      .sort((a, b) => a.top - b.top);
    for (let i = 1; i < rows.length; i += 1) {
      if (rows[i].top < rows[i - 1].bottom - 2) return true;
    }
    return false;
  }

  // Shrink the wrapper by 2px for a couple of frames and let it snap back. The
  // box genuinely changes size twice, so the site's ResizeObserver fires and
  // recomputes the row heights at the current (wide) width.
  function nudge() {
    const wrap = document.querySelector(WRAP_SEL);
    if (!wrap) return;
    const w = wrap.getBoundingClientRect().width;
    if (!w) return;
    lastNudge = Date.now();
    wrap.style.setProperty('width', (w - 2) + 'px', 'important');
    requestAnimationFrame(() => requestAnimationFrame(() => {
      try { wrap.style.removeProperty('width'); } catch (_) {}
    }));
  }

  function check() {
    if (!enabled) return;
    if (Date.now() - lastNudge < NUDGE_COOLDOWN_MS) return;
    if (needsFix()) {
      if (failedNudges >= MAX_FAILED_NUDGES) return; // it isn't helping — stop poking
      failedNudges += 1;
      nudge();
    } else {
      failedNudges = 0; // healthy again; a future overlap gets a fresh budget
    }
  }

  function scheduleCheck() {
    if (checkTimer) return;
    checkTimer = setTimeout(() => { checkTimer = null; check(); }, 350);
  }

  function start() {
    failedNudges = 0;
    addStyle();
    if (!observer) {
      observer = new MutationObserver(scheduleCheck);
      observer.observe(document.documentElement, { childList: true, subtree: true });
    }
    scheduleCheck();
  }

  function stop() {
    removeStyle();
    if (observer) { observer.disconnect(); observer = null; }
    if (checkTimer) { clearTimeout(checkTimer); checkTimer = null; }
    // Back to the narrow box is itself a real size change the list handles on
    // its own; a nudge just makes it re-settle without waiting for a scroll.
    nudge();
  }

  function apply() { if (enabled) start(); else stop(); }

  addStyle(); // immediately, before the gallery mounts
  chrome.storage.sync.get(DEFAULTS, (s) => {
    enabled = !!s.hfWideGallery;
    apply();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync' || !('hfWideGallery' in changes)) return;
    enabled = !!changes.hfWideGallery.newValue;
    apply();
  });

  // Route changes inside the app (Image → Video) and lazy re-mounts don't
  // always land as a DOM change at the moment the gallery settles; a slow tick
  // keeps the layout honest without busy-work.
  setInterval(scheduleCheck, 1500);
})();
