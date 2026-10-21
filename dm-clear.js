// Dreamina "clear composer" — button + toggle (isolated world).
//
// Adds a small floating 🧹 button above the Create page's prompt box. One
// click removes every attached reference (pictures, clips, sounds) and empties
// the prompt, so a fresh idea does not start with hand-deleting the last one.
// It is the Dreamina twin of the Higgsfield Clear button.
//
// The button sits just above the composer's top edge, flush with its right
// side, and follows it as the box grows and shrinks. The actual clearing needs
// the page's own TipTap editor object, which only page-world code can reach,
// so the click just posts a window message that dm-clear-main.js acts on.
//
// One on/off switch (dmClearButton) lives in the popup; turning it off removes
// the button at once, with no refresh.

(() => {
  const BTN_ID = 'gdc-dm-clear-btn';
  const ABOVE = 10;       // space between the button and the composer's top edge
  const HEADER_SAFE = 56; // never hide under the site's top bar
  const MARGIN = 4;       // keep this far from the viewport edges
  const ACCENT = '#38bdf8';

  const IDLE = '🧹 Clear';

  let enabled = true;
  let ready = false; // stays hidden until the toggle is back from storage
  let btn = null;
  let resetTextTimer = null;
  let replyTimer = null;

  // Really on screen, not merely present in the page.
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

  // The whole composer: prompt, references and the toolbar with the send
  // button. The first ancestor of the editor holding that button and clearly
  // taller than the editor alone.
  function composerRoot() {
    for (const ed of document.querySelectorAll('.tiptap.ProseMirror')) {
      if (!isVisible(ed)) continue;
      const edH = ed.getBoundingClientRect().height;
      let el = ed;
      for (let up = 0; el && up < 9; up += 1, el = el.parentElement) {
        if (el.tagName === 'BODY') break;
        if (el.querySelector('button[class*="lv-btn"]') && el.getBoundingClientRect().height >= edH + 30) return el;
      }
    }
    return null;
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
      'transition:border-color .15s,color .15s',
      'user-select:none',
    ].join(';');

    btn.addEventListener('mouseenter', () => {
      btn.style.borderColor = ACCENT;
      btn.style.color = ACCENT;
    });
    btn.addEventListener('mouseleave', () => {
      btn.style.borderColor = 'rgba(255,255,255,0.18)';
      btn.style.color = '#fff';
    });

    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      setLabel('🧹 Clearing…', 0);
      // If the page-world half never answers (blocked, or mid-navigation) the
      // button must not sit on "Clearing…" for ever.
      if (replyTimer) clearTimeout(replyTimer);
      replyTimer = setTimeout(() => setLabel(IDLE, 1), 10000);
      window.postMessage({ __gdcDmClear: true }, '*');
    });
    return btn;
  }

  function ensureButton() {
    if (!btn) btn = buildButton();
    // Self-heal: a node appended while the page is still hydrating can be
    // orphaned; re-attach whenever it is not in the live document.
    const host = document.body || document.documentElement;
    if (host && btn.parentNode !== host) host.appendChild(btn);
    return btn;
  }

  function setLabel(text, holdFor) {
    if (!btn) return;
    btn.textContent = text;
    if (resetTextTimer) clearTimeout(resetTextTimer);
    if (!holdFor) return;
    resetTextTimer = setTimeout(() => {
      if (btn) btn.textContent = IDLE;
    }, holdFor);
  }

  // The button says what really happened, not just that it was pressed.
  function flashResult(res) {
    if (replyTimer) {
      clearTimeout(replyTimer);
      replyTimer = null;
    }
    // The worst outcome is "it looked cleared and the old files came back a
    // moment later" — the one failure you cannot see coming — so it is loud.
    if (res && res.cameBack) {
      setLabel('⚠ came back', 4000);
      return;
    }
    const left = Number(res && res.left);
    if (Number.isFinite(left) && left > 0) {
      setLabel(`⚠ ${left} left`, 2200);
      return;
    }
    if (res && res.promptLeft) {
      setLabel('⚠ prompt left', 2200);
      return;
    }
    const removed = Number(res && res.removed) || 0;
    setLabel(removed > 0 ? `✓ Cleared ${removed}` : '✓ Cleared', 1400);
  }

  window.addEventListener('message', (ev) => {
    if (ev.source !== window) return;
    const d = ev.data;
    if (!d || d.__gdcDmClearDone !== true) return;
    flashResult(d);
  });

  function clamp(v, max) {
    return Math.max(MARGIN, Math.min(v, max - MARGIN));
  }

  function position() {
    if (!ready || !enabled) {
      if (btn) btn.style.display = 'none';
      return;
    }
    const root = composerRoot();
    if (!root) {
      if (btn) btn.style.display = 'none';
      return;
    }
    const rect = root.getBoundingClientRect();
    ensureButton();
    btn.style.display = 'inline-flex';

    const above = rect.top - btn.offsetHeight - ABOVE;
    const top = above >= HEADER_SAFE ? above : rect.top + 8; // no room above: tuck inside
    const left = rect.right - btn.offsetWidth - (above >= HEADER_SAFE ? 0 : 8);
    btn.style.top = `${Math.round(clamp(top, window.innerHeight - btn.offsetHeight))}px`;
    btn.style.left = `${Math.round(clamp(left, window.innerWidth - btn.offsetWidth))}px`;
  }

  function apply() {
    if (enabled) ensureButton();
    position();
  }

  chrome.storage.sync.get({ dmClearButton: true }, (s) => {
    enabled = !!s.dmClearButton;
    ready = true;
    apply();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync' || !('dmClearButton' in changes)) return;
    enabled = !!changes.dmClearButton.newValue;
    apply();
  });

  // Keep the button glued to the composer as the page scrolls, resizes or
  // re-renders (switching Image / Video, a long prompt growing the box).
  window.addEventListener('scroll', position, { capture: true, passive: true });
  window.addEventListener('resize', position, { passive: true });
  setInterval(position, 500);

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', apply, { once: true });
  } else {
    apply();
  }
})();
