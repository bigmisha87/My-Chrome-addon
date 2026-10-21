// Higgsfield "clear composer" — button + toggle (isolated world).
//
// Adds a small floating 🧹 button on every page that has a composer: Image,
// Video, and Cinema Studio. One click wipes every attached reference image
// and empties the prompt box — so the user doesn't have to remove images one
// by one and hand-delete the prompt before starting a fresh idea.
//
// The button rides 50px away from the site's own Generate button — above it
// on the Image page, below it on the Video page — and follows it as the
// composer grows and shrinks. It is not movable.
//
// This half lives in the isolated world because it needs chrome.storage to
// know whether the toggle (hfClearButton) is on. The actual clearing needs
// the page's own Lexical API, which only page-world code can reach, so the
// click just posts a window message that hf-clear-main.js acts on.

(() => {
  const BTN_ID = 'gdc-hf-clear-btn';
  // Every page that can hold a composer: the Image and Video pages, and
  // Cinema Studio — both its front page (/generate) and a project's workspace
  // inside it (/generate/@you/my-project).
  const CREATE_PAGE = /^\/(?:ai\/(?:image|video)|generate)\b/;
  const HEADER_SAFE = 56; // don't let the button hide under the site's top bar
  const MARGIN = 4; // keep this far from the viewport edges

  let gap = 50; // distance from the site's Generate button; set by the popup slider
  let enabled = true;
  let ready = false; // stays hidden until the on/off toggle is back from storage
  let btn = null;
  let resetTextTimer = null;
  let replyTimer = null;

  const IDLE = '🧹 Clear';

  // A panel that is out of use is not always a panel of zero size. Cinema
  // Studio keeps BOTH of its composers — Image and Video — in the page the
  // whole time and only fades the one you are not using out of sight, so it
  // still measures as a real block sitting exactly on top of the live one.
  // Asking the browser itself whether an element is genuinely on screen is the
  // only test that sees through that.
  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    if (typeof el.checkVisibility === 'function') {
      const shown = el.checkVisibility({
        visibilityProperty: true,
        opacityProperty: true,
        contentVisibilityAuto: true,
      });
      if (!shown) return false;
    }
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  // The big "Generate" button inside the composer — matched by its label, with
  // the submit button as a fallback. That's what the resting spot is pinned
  // to. The hidden twin composer has a Generate button of its own, so an
  // off-screen one is passed over whenever a real one is there to be had.
  function generateButton(root) {
    const byText = [...root.querySelectorAll('button')].filter((b) => /generate/i.test(b.textContent || ''));
    const shownText = byText.filter(isVisible);
    const text = shownText.length ? shownText : byText;
    if (text.length) return text[text.length - 1];
    const subs = [...root.querySelectorAll('button[type="submit"]')];
    const shownSubs = subs.filter(isVisible);
    const list = shownSubs.length ? shownSubs : subs;
    return list.length ? list[list.length - 1] : null;
  }

  // The block that holds one whole composer: the prompt, the attachments and
  // the Generate button.
  //
  // On Image and Video that block is a <form>, so it is simply the form the
  // editor sits in. Cinema Studio's Video mode is not a form at all — it is
  // plain <div>s — so there the block is found by climbing out of the prompt
  // until we reach a parent that holds both the Generate button and the
  // attach control. Stopping at the Generate button alone is too soon: on
  // Cinema Studio the attachment strip hangs above the panel and is not
  // inside that first parent, which would leave the attachments out of reach.
  function rootAround(ed) {
    const form = ed.closest('form');
    if (form && isVisible(form)) return form;
    let el = ed.parentElement;
    let withGen = null;
    for (let up = 0; el && up < 12; up += 1, el = el.parentElement) {
      const tag = el.tagName;
      if (tag === 'BODY' || tag === 'HTML') break;
      if (!generateButton(el)) continue;
      if (!withGen) withGen = el;
      if (el.querySelector('input[type="file"]')) return el;
    }
    return withGen || form || null;
  }

  function composerRoot() {
    const editors = [...document.querySelectorAll('[data-lexical-editor="true"]')];
    const live = editors.filter(isVisible);
    for (const ed of live.length ? live : editors) {
      const root = rootAround(ed);
      if (root) return root;
    }
    return null;
  }

  function ensureButton() {
    if (!btn) btn = buildButton();
    // Self-heal: at load the page may still be hydrating and can orphan a
    // node appended too early; re-attach whenever the button isn't currently
    // in the live document.
    const host = document.body || document.documentElement;
    if (host && btn.parentNode !== host) host.appendChild(btn);
    return btn;
  }

  function buildButton() {
    btn = document.createElement('button');
    btn.id = BTN_ID;
    btn.type = 'button';
    btn.textContent = IDLE;
    btn.title = 'Clear attachments + prompt';
    btn.style.cssText = [
      'position:fixed',
      'z-index:2147483646',
      'display:none',
      'align-items:center',
      'gap:6px',
      'padding:7px 13px',
      'border-radius:999px',
      'border:1px solid rgba(255,255,255,0.18)',
      'background:rgba(20,20,20,0.92)',
      'color:#fff',
      'font:600 12px/1 -apple-system,"Segoe UI",Roboto,Arial,sans-serif',
      'cursor:pointer',
      'box-shadow:0 4px 14px rgba(0,0,0,0.45)',
      'backdrop-filter:blur(6px)',
      '-webkit-backdrop-filter:blur(6px)',
      'transition:border-color .15s,color .15s,transform .1s',
      'user-select:none',
    ].join(';');

    btn.addEventListener('mouseenter', () => {
      btn.style.borderColor = '#d1fe17';
      btn.style.color = '#d1fe17';
    });
    btn.addEventListener('mouseleave', () => {
      btn.style.borderColor = 'rgba(255,255,255,0.18)';
      btn.style.color = '#fff';
    });

    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      setLabel('🧹 Clearing…', 0);
      // If the page-world half never answers (it was blocked, or the page is
      // mid-navigation) the button must not sit on "Clearing…" for ever.
      if (replyTimer) clearTimeout(replyTimer);
      replyTimer = setTimeout(() => setLabel(IDLE, 1), 8000);
      window.postMessage({ __gdcHfClear: true }, '*');
    });
    return btn;
  }

  function clamp(v, max) {
    return Math.max(MARGIN, Math.min(v, max - MARGIN));
  }

  // The button used to say "✓ Cleared" the instant it was pressed, whether or
  // not anything had actually gone — so a failed run looked exactly like a
  // successful one. It now waits for the page-world half to report back and
  // says what really happened, including when an attachment refused to leave.
  function setLabel(text, holdFor) {
    if (!btn) return;
    btn.textContent = text;
    if (resetTextTimer) clearTimeout(resetTextTimer);
    if (!holdFor) return;
    resetTextTimer = setTimeout(() => {
      if (btn) btn.textContent = IDLE;
    }, holdFor);
  }

  function flashResult(res) {
    if (replyTimer) {
      clearTimeout(replyTimer);
      replyTimer = null;
    }
    // The worst outcome is not "it didn't clear" — it's "it looked cleared and
    // the old files came back a moment later, on top of whatever you added in
    // between". If that happens the button says so loudly, because it is the
    // one failure you cannot see coming.
    if (res && res.cameBack) {
      setLabel('⚠ came back', 4000);
      return;
    }
    const left = Number(res && res.left);
    if (Number.isFinite(left) && left > 0) {
      setLabel(`⚠ ${left} left`, 2200);
      return;
    }
    const removed = Number(res && res.removed) || 0;
    setLabel(removed > 0 ? `✓ Cleared ${removed}` : '✓ Cleared', 1400);
  }

  window.addEventListener('message', (ev) => {
    if (ev.source !== window) return;
    const d = ev.data;
    if (!d || d.__gdcHfClearDone !== true) return;
    flashResult(d);
  });

  function position() {
    if (!ready || !enabled || !CREATE_PAGE.test(location.pathname)) {
      if (btn) btn.style.display = 'none';
      return;
    }
    const root = composerRoot();
    if (!root) {
      if (btn) btn.style.display = 'none';
      return;
    }
    const rect = root.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) {
      if (btn) btn.style.display = 'none';
      return;
    }
    ensureButton();
    btn.style.display = 'inline-flex';

    // Pin to the Generate button — centered on it, and `gap` px ABOVE it on
    // the Image page / BELOW it on the Video page. The gap is measured edge to
    // edge, so the visible space between the two buttons is always the same.
    const gen = generateButton(root);
    if (gen) {
      const gr = gen.getBoundingClientRect();
      const left = clamp(gr.left + gr.width / 2 - btn.offsetWidth / 2, window.innerWidth - btn.offsetWidth);
      let wanted;
      if (/^\/generate\b/.test(location.pathname)) {
        // Cinema Studio doesn't sit still: on its front page the composer
        // floats in the middle of the screen with room underneath, but inside
        // a project the same composer is parked along the bottom edge, where
        // "below the Generate button" is off the screen entirely. So it goes
        // under the button when there is room for it and over the button when
        // there isn't, instead of being pushed to the edge and landing on top
        // of the composer.
        const under = gr.bottom + gap;
        wanted =
          under + btn.offsetHeight + MARGIN <= window.innerHeight ? under : gr.top - btn.offsetHeight - gap;
      } else {
        const below = /^\/ai\/video\b/.test(location.pathname);
        wanted = below ? gr.bottom + gap : gr.top - btn.offsetHeight - gap;
      }
      const top = clamp(wanted, window.innerHeight - btn.offsetHeight);
      btn.style.left = `${Math.round(left)}px`;
      btn.style.top = `${Math.round(top)}px`;
      return;
    }

    // Fallback if the Generate button can't be found: composer's top-right.
    const above = rect.top - btn.offsetHeight - 8;
    const top = above >= HEADER_SAFE ? above : rect.top + 8;
    const left = rect.right - btn.offsetWidth - (above >= HEADER_SAFE ? 0 : 8);
    btn.style.top = `${Math.round(top)}px`;
    btn.style.left = `${Math.round(Math.max(8, left))}px`;
  }

  function apply() {
    if (enabled) ensureButton();
    position();
  }

  chrome.storage.sync.get({ hfClearButton: true, hfClearGap: 50 }, (s) => {
    enabled = !!s.hfClearButton;
    gap = readGap(s.hfClearGap);
    ready = true;
    apply();
  });

  // Guard against a junk value in storage moving the button off-screen.
  function readGap(v) {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(0, Math.min(n, 400)) : 50;
  }

  // The button used to be draggable; drop any spot left over from that.
  try {
    chrome.storage.local.remove('hfClearPos');
  } catch (_) {}

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    let touched = false;
    if ('hfClearButton' in changes) {
      enabled = !!changes.hfClearButton.newValue;
      touched = true;
    }
    if ('hfClearGap' in changes) {
      gap = readGap(changes.hfClearGap.newValue);
      touched = true;
    }
    if (touched) apply();
  });

  // Keep the button glued in place as the page scrolls, resizes, or re-renders
  // (SPA route changes, the composer opening/closing). A light interval covers
  // layout shifts our listeners don't catch.
  window.addEventListener('scroll', position, { capture: true, passive: true });
  window.addEventListener('resize', position, { passive: true });
  setInterval(position, 600);

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', apply, { once: true });
  } else {
    apply();
  }
})();
