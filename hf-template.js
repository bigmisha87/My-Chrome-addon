// Higgsfield "hide template preview" — removes the auto-playing preview card.
//
// Every creator page (higgsfield.ai/ai/video and friends, in all of their
// modes — Create Video, Edit Video, Motion Control) opens with a preview card
// pinned at the very top of the left panel: a looping clip of the current
// template ("GENERAL"), the model name ("Seedance 2.0", "MiniMax H3", …), and
// a "Change" button. The clip runs by itself and never stops, which is
// distracting for someone who writes their own prompts and never touches the
// built-in templates.
//
// The video-freeze feature stops most clips moving, but a frozen frame still
// sits there taking up space and pulling the eye — and some models show an
// animated image instead of a <video>, which nothing can "pause". This removes
// the whole card. The composer then opens straight on the media row / prompt
// box. The model picker lower down ("Model — MiniMax H3") is a separate
// control and stays, so nothing you actually use is lost.
//
// WHY IT IS WRITTEN THIS WAY
// The first version recognised the card by two fixed details: the clip had to
// come from static.higgsfield.ai, and a button's text had to be exactly
// "Change". Both are the kind of thing that changes with a deploy, and both
// did — which is why the MiniMax H3 card slipped through. So the card is now
// recognised purely by its SHAPE, the way a person recognises it:
//
//   • a big piece of preview media (a clip, or an animated still), and
//   • a small "change this" control sitting on it.
//
// Nothing else on the page is that. Button labels are read with icons and
// emoji stripped out, so a pencil glyph appearing next to the word doesn't
// break the match, and "replace" / "switch" count as well as "change".
//
// Four guards keep your own work safe. A block is never hidden if it holds the
// prompt box, any typing field, a file picker (that is what your own uploads
// live in), the site's navigation, or the Generate button — and never if it is
// tall enough to be the panel rather than a card inside it. Your uploaded
// reference images and start frames sit in a file-picker group and are small,
// so they fail on two counts at once.
//
// Everything hidden is remembered, so turning the toggle off puts the card
// back exactly as it was, live, with no refresh. Clips inside a hidden card
// are also paused and muted — display:none alone does not stop a video, and a
// preview you cannot see has no business still running.

(() => {
  const MARK = 'data-gdc-tpl';
  const DEFAULTS = { hfHideTemplate: true };

  let enabled = true;
  let ready = false; // nothing is touched until storage answers

  const hidden = new Set(); // elements we put away, so we can bring them back
  let scanTimer = null;
  let observer = null;

  /* ---------- reading a label the way a person reads it ---------- */

  // Buttons on this site carry icons, pencil glyphs and emoji next to (or
  // instead of) their words. Strip everything that isn't a letter or a space
  // and what's left is the label itself — "✏️ Change" and "Change" both come
  // back as "change". Inline SVG icons contribute no text at all, so they
  // never interfere.
  function label(el) {
    return (el.textContent || '').replace(/[^A-Za-z ]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
  }

  const CHANGE_WORDS = /^(change|replace|switch)$/;

  // "Change template" / "Change model" as a title or aria-label counts too,
  // which is what an icon-only button would carry.
  function isChangeControl(c) {
    if (CHANGE_WORDS.test(label(c))) return true;
    const aria = ((c.getAttribute('aria-label') || '') + ' ' + (c.getAttribute('title') || '')).toLowerCase();
    return /\b(change|replace|switch)\b/.test(aria) && !/\bpassword\b/.test(aria);
  }

  function hasChangeControl(el) {
    for (const c of el.querySelectorAll('button, [role="button"], a')) {
      if (isChangeControl(c)) return true;
    }
    return false;
  }

  /* ---------- what counts as a preview clip ---------- */

  function srcOf(el) {
    const direct = el.currentSrc || el.src || '';
    if (direct) return direct;
    const s = el.querySelector && el.querySelector('source');
    return s ? s.src || '' : '';
  }

  // Served by the site itself rather than by you: any higgsfield host that
  // isn't the page you're on (static./cdn./… — the exact name is left open on
  // purpose, since that is precisely what keeps changing). A blob: or data:
  // address is media you just picked off your own disk, so it is never this.
  function isSiteAsset(src) {
    if (!src || /^(blob:|data:)/i.test(src)) return false;
    try {
      const h = new URL(src, location.href).hostname.toLowerCase();
      return /(^|\.)higgsfield\.ai$/.test(h) && h !== location.hostname.toLowerCase();
    } catch (_) {
      return false;
    }
  }

  const MIN_W = 120; // your reference thumbnails are 48px — this clears them
  const MIN_H = 70;

  function bigEnough(el) {
    const r = el.getBoundingClientRect();
    return r.width >= MIN_W && r.height >= MIN_H;
  }

  // A clip always counts. A still only counts when it is the kind that
  // animates (gif / webp / apng / avif) or comes from the site's own asset
  // host — so a plain photograph you dropped in is never mistaken for a
  // preview.
  function isPreviewMedia(el) {
    if (!bigEnough(el)) return false;
    if (el.tagName === 'VIDEO') return true;
    const src = srcOf(el);
    if (/^(blob:|data:)/i.test(src)) return false;
    return /\.(gif|webp|apng|avif)(\?|#|$)/i.test(src) || isSiteAsset(src);
  }

  function previewMedia() {
    const out = [];
    for (const el of document.querySelectorAll('video, img')) {
      if (isPreviewMedia(el)) out.push(el);
    }
    return out;
  }

  /* ---------- what must never be hidden ---------- */

  // The page's own furniture. Climbing past one of these means we've left the
  // card behind, so we stop rather than guess.
  function isBoundary(el) {
    const tag = el.tagName;
    return tag === 'BODY' || tag === 'HTML' || tag === 'MAIN' || tag === 'NAV' || tag === 'HEADER' || tag === 'FORM';
  }

  // Anything you actually work with. A card that holds one of these is not a
  // card, it's part of the composer — and everything further out is worse, so
  // the search stops here too.
  // Typing fields only. A radio or checkbox is how a form control remembers
  // which template is picked — it may well live inside the card itself, and
  // treating it as "something you type in" is what would quietly break this
  // again on the next redesign.
  const TYPING = 'input[type="text"], input[type="search"], input[type="number"], input[type="email"], input:not([type])';

  function isUnsafe(el) {
    if (el.querySelector('[data-lexical-editor], textarea, [contenteditable="true"], input[type="file"]')) return true;
    if (el.querySelector(TYPING)) return true;
    if (el.querySelector('nav, header, main, form')) return true;
    if (el.querySelectorAll('a').length > 6) return true;
    for (const b of el.querySelectorAll('button')) {
      if (/generate/i.test(b.textContent || '')) return true;
    }
    const r = el.getBoundingClientRect();
    const vh = document.documentElement.clientHeight || window.innerHeight || 0;
    if (!r.width || !r.height) return true;
    if (vh && r.height > vh * 0.55) return true; // that's the panel, not a card
    return false;
  }

  /* ---------- finding the card around a clip ---------- */

  // Is this clip inside the composer itself? Used only to let a site-hosted
  // clip qualify without a Change button — which keeps gallery and Explore
  // tiles (same host, no composer around them) completely out of it.
  function inComposer(el) {
    const form = el.closest && el.closest('form');
    return !!(form && form.querySelector('[data-lexical-editor="true"]'));
  }

  function qualifies(el, media) {
    if (hasChangeControl(el)) return true;
    return isSiteAsset(srcOf(media)) && inComposer(media);
  }

  // Take the whole control, not just its contents: the card is usually a
  // <figure> inside a <fieldset>, and hiding only the inner part would leave
  // an empty slot in the panel's spacing. Climbing is limited to wrappers that
  // hold nothing but this one block, so we can never swallow a neighbour.
  function lift(el) {
    let best = el;
    let p = el.parentElement;
    for (let up = 0; p && up < 3; up += 1, p = p.parentElement) {
      if (isBoundary(p) || p.children.length !== 1 || isUnsafe(p)) break;
      best = p;
    }
    return best;
  }

  function cardFor(media) {
    let el = media.parentElement;
    for (let up = 0; el && up < 8; up += 1, el = el.parentElement) {
      if (isBoundary(el) || isUnsafe(el)) return null;
      if (qualifies(el, media)) return lift(el);
    }
    return null;
  }

  function candidates() {
    const found = [];
    for (const media of previewMedia()) {
      const card = cardFor(media);
      if (card && !card.hasAttribute(MARK) && !found.includes(card)) found.push(card);
    }
    // If two clips resolve to nested blocks, keep the outer one — hiding the
    // inner would leave its shell behind.
    return found.filter((el) => !found.some((o) => o !== el && o.contains(el)));
  }

  /* ---------- hiding and putting back ---------- */

  // display:none does not stop a <video>: it keeps running (and keeps any
  // sound going) out of sight. Stop it properly, and remember the mute setting
  // so switching the toggle off restores the card untouched.
  function quiet(el) {
    for (const v of el.querySelectorAll('video')) {
      try {
        v.dataset.gdcTplMuted = v.muted ? '1' : '0';
        v.muted = true;
        v.pause();
      } catch (_) {}
    }
  }

  function unquiet(el) {
    for (const v of el.querySelectorAll('video')) {
      try {
        if (v.dataset.gdcTplMuted === '0') v.muted = false;
        delete v.dataset.gdcTplMuted;
        const p = v.play();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } catch (_) {}
    }
  }

  function hide(el) {
    if (hidden.has(el)) return;
    el.setAttribute(MARK, '1');
    el.dataset.gdcTplDisplay = el.style.display || '';
    el.style.setProperty('display', 'none', 'important');
    quiet(el);
    hidden.add(el);
  }

  function restoreAll() {
    for (const el of hidden) {
      try {
        el.removeAttribute(MARK);
        const prev = el.dataset.gdcTplDisplay || '';
        el.style.removeProperty('display');
        if (prev) el.style.display = prev;
        delete el.dataset.gdcTplDisplay;
        unquiet(el);
      } catch (_) {}
    }
    hidden.clear();
  }

  /* ---------- the scan ---------- */

  // A page re-render throws the old card away and builds a new one, so the
  // remembered list slowly fills with elements that no longer exist. Drop them
  // once there are enough to be worth the sweep.
  function prune() {
    if (hidden.size < 40) return;
    for (const el of [...hidden]) if (!el.isConnected) hidden.delete(el);
  }

  function scan() {
    if (!ready || !enabled || !document.body) return;
    prune();
    candidates().forEach(hide);
  }

  function scheduleScan() {
    if (scanTimer) return;
    scanTimer = setTimeout(() => {
      scanTimer = null;
      scan();
    }, 200);
  }

  /* ---------- start / stop ---------- */

  function start() {
    if (!observer) {
      observer = new MutationObserver(scheduleScan);
      observer.observe(document.documentElement, { childList: true, subtree: true });
    }
    scan();
  }

  function stop() {
    if (observer) { observer.disconnect(); observer = null; }
    if (scanTimer) { clearTimeout(scanTimer); scanTimer = null; }
    restoreAll();
  }

  function apply() {
    if (enabled) start();
    else stop();
  }

  chrome.storage.sync.get(DEFAULTS, (s) => {
    enabled = !!s.hfHideTemplate;
    ready = true;
    apply();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync' || !('hfHideTemplate' in changes)) return;
    enabled = !!changes.hfHideTemplate.newValue;
    apply();
  });

  // The card also arrives after a route change inside the app (switching from
  // Create Video to Motion Control, say) or after picking a different model,
  // neither of which always surfaces as a DOM change we notice; a slow tick
  // covers those. It also re-measures, which matters because a card is only
  // recognisable once the page has laid it out.
  setInterval(scan, 1200);
  window.addEventListener('resize', scheduleScan, { passive: true });
})();
