// Dreamina "clear composer" — page-world worker.
//
// The prompt box on Dreamina's Create page is a TipTap editor. Emptying its
// DOM by hand does not stick: TipTap keeps its own model of the text and
// restores it on the next tick. The editor object hangs off the element as
// `element.editor`, a property a normal content script (isolated world)
// cannot see. This file runs in the PAGE's world (manifest "world": "MAIN"),
// so it can call `editor.commands.clearContent()` — TipTap's own way to empty
// the box.
//
// The button itself is drawn by dm-clear.js (isolated world, because it needs
// chrome.storage to know if the toggle is on). When clicked it posts a window
// message; we catch it here and:
//   1. Remove every attached reference, one after another — pressing the ✕
//      in the tile's corner, the same thing a person does by hand.
//   2. Empty the prompt.
//   3. Report back what happened, so the button can say so honestly.
//
// An attachment is recognised by its ✕, not by what it holds: a picture, a
// clip and a sound all get the same little remove button, and the "+" add
// tile has none, so it is never touched. Class names on this site carry a
// generated suffix ("remove-button-hKb4fT"), so only the stable front part is
// matched.
//
// Every removal is checked: if the count did not go down, that tile is set
// aside and the next one is tried, instead of the whole run stopping at the
// first stubborn one.

(() => {
  if (window.__gdcDmClearMain) return;
  window.__gdcDmClearMain = true;

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  // Same test as the button's: really on screen, not just present in the page.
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

  // The live prompt editors on the page.
  function editors() {
    return [...document.querySelectorAll('.tiptap.ProseMirror')].filter(isVisible);
  }

  // The block that holds one whole composer: the prompt, the attached
  // references and the toolbar with the round send button. It is the first
  // ancestor of the editor that contains that button and is clearly taller
  // than the editor alone.
  function rootAround(ed) {
    const edH = ed.getBoundingClientRect().height;
    let el = ed;
    for (let up = 0; el && up < 9; up += 1, el = el.parentElement) {
      if (el.tagName === 'BODY') break;
      if (el.querySelector('button[class*="lv-btn"]') && el.getBoundingClientRect().height >= edH + 30) return el;
    }
    return ed.parentElement;
  }

  function roots() {
    const out = [];
    for (const ed of editors()) {
      const r = rootAround(ed);
      if (r && !out.includes(r)) out.push(r);
    }
    return out;
  }

  // Each attached reference carries one remove button. Its wrapper
  // ("remove-button-container") also matches the name, so it is left out.
  function removeButtons() {
    const found = [];
    for (const root of roots()) {
      root.querySelectorAll('div[class*="remove-button"]').forEach((b) => {
        if (/remove-button-container/.test(String(b.className))) return;
        found.push(b);
      });
    }
    return found;
  }

  // A real click, the way a mouse does it: some handlers listen for the press,
  // some for the release, some for the click.
  function press(el) {
    const opts = { bubbles: true, cancelable: true, view: window, button: 0, pointerType: 'mouse', isPrimary: true };
    el.dispatchEvent(new PointerEvent('pointerdown', opts));
    el.dispatchEvent(new MouseEvent('mousedown', opts));
    el.dispatchEvent(new PointerEvent('pointerup', opts));
    el.dispatchEvent(new MouseEvent('mouseup', opts));
    el.click();
  }

  async function waitFor(test, ms) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (test()) return true;
      await wait(50);
    }
    return test();
  }

  async function clearAll() {
    let removed = 0;
    const stuck = new Set();

    for (let guard = 0; guard < 60; guard += 1) {
      const next = removeButtons().find((b) => !stuck.has(b));
      if (!next) break;
      const before = removeButtons().length;
      press(next);
      const gone = await waitFor(() => removeButtons().length < before, 900);
      if (gone) removed += 1;
      else stuck.add(next);
    }

    // The prompt. TipTap's own command, so its model and the screen agree.
    for (const ed of editors()) {
      try {
        if (ed.editor && ed.editor.commands) ed.editor.commands.clearContent(true);
      } catch (_) { /* fall through: reported below via what is left */ }
    }

    // Give the page a moment to change its mind, then report what is left.
    await wait(1200);
    const left = removeButtons().length;
    // Anything beyond the tiles that refused to go means files reappeared.
    const cameBack = left > stuck.size;
    const promptLeft = editors().some((ed) => ed.editor && !ed.editor.isEmpty);
    return { removed, left, cameBack, promptLeft };
  }

  let running = false;
  window.addEventListener('message', async (ev) => {
    if (ev.source !== window) return;
    const d = ev.data;
    if (!d || d.__gdcDmClear !== true) return;
    if (running) return;
    running = true;
    let res;
    try {
      res = await clearAll();
    } catch (_) {
      res = { removed: 0, left: -1, cameBack: false, promptLeft: false };
    }
    running = false;
    window.postMessage({ __gdcDmClearDone: true, ...res }, '*');
  });
})();
