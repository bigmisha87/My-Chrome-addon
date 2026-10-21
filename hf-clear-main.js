// Higgsfield "clear composer" — page-world worker.
//
// The prompt box on the Image / Video / Cinema Studio pages is a Lexical
// editor. Editing its DOM by hand doesn't stick: Lexical keeps its own model
// of the text and snaps it back on the next tick. The only way to empty it is
// to go through Lexical's own API — and that API lives on a hidden property
// (`__lexicalEditor`) that a normal content script (isolated world) can't
// see. This file runs in the PAGE's world (manifest "world": "MAIN"), so it
// can reach that property, exactly like hf-hook.js does for the site's fetch.
//
// The button itself is drawn by hf-clear.js (isolated world, because it needs
// chrome.storage to know if the toggle is on). When clicked it posts a
// window message; we catch it here and do the actual clearing:
//   1. Empty every prompt editor on the page.
//   2. Remove every attachment, one after another — the same thing the user
//      does by hand, click by click.
//   3. Report back what happened, so the button can say so honestly.
//
// WHY THE ATTACHMENT PART IS WRITTEN THIS WAY
// The first version looked for the attachment strip by its literal class name
// ("repeat(3,48px)") and only accepted a tile that held an <img>. Both were
// wrong in a way that made it work sometimes and not others:
//
//   • That class only exists while the strip happens to have three columns.
//     Attach one file, or four, and the strip has a different name — so it
//     was never found and nothing at all was removed.
//   • An attached sound is drawn as a music-note icon, not a picture. It has
//     no <img> anywhere, so it was skipped even when the strip was found. The
//     same goes for a clip shown as a plain <video>.
//
// So nothing is matched by name any more. An attachment is found the way a
// person finds it: a small square in the composer that shows something (a
// picture, a clip, a sound icon) and carries a little ✕ in its corner. The ✕
// is what proves it is removable — which is also why the "+" add button is
// never touched, since it has no ✕. On some layouts the ✕ only appears while
// the mouse is over the tile, so the pointer is simulated over each tile
// before looking for it.
//
// Every removal is checked: if the tile is still there afterwards it is set
// aside and the next one is tried, instead of the whole run stopping at the
// first stubborn one.

(() => {
  if (window.__gdcHfClearMain) return;
  window.__gdcHfClearMain = true;

  // A pristine, empty Lexical document: a single blank paragraph.
  const EMPTY_STATE =
    '{"root":{"children":[{"children":[],"direction":null,"format":"","indent":0,"type":"paragraph","version":1}],"direction":null,"format":"","indent":0,"type":"root","version":1}}';

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  /* ---------- where attachments live ---------- */

  // A panel that is out of use is not always a panel of zero size. Cinema
  // Studio keeps BOTH of its composers — Image and Video — in the page the
  // whole time and only fades the one you are not using out of sight, so it
  // still measures as a real block sitting exactly on top of the live one.
  // Asking the browser itself whether an element is genuinely on screen is the
  // only test that sees through that — and it is what keeps a prompt written
  // in the other mode from being wiped along with this one.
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

  function hasGenerate(el) {
    for (const b of el.querySelectorAll('button')) {
      if (/generate/i.test(b.textContent || '')) return true;
    }
    return !!el.querySelector('button[type="submit"]');
  }

  // The block that holds one whole composer: the prompt, the attachments and
  // the Generate button. Same rule hf-clear.js uses to place the button.
  // Scoping to it keeps gallery thumbnails and everything else on the page out
  // of reach.
  //
  // On Image and Video that block is a <form>. Cinema Studio's Video mode is
  // not a form at all — it is plain <div>s — so there the block is found by
  // climbing out of the prompt until we reach a parent that holds both the
  // Generate button and the attach control. Stopping at the Generate button
  // alone is too soon: on Cinema Studio the attachment strip hangs above the
  // panel and is not inside that first parent, which would leave the
  // attachments out of reach.
  function rootAround(ed) {
    const form = ed.closest('form');
    if (form && isVisible(form)) return form;
    let el = ed.parentElement;
    let withGen = null;
    for (let up = 0; el && up < 12; up += 1, el = el.parentElement) {
      const tag = el.tagName;
      if (tag === 'BODY' || tag === 'HTML') break;
      if (!hasGenerate(el)) continue;
      if (!withGen) withGen = el;
      if (el.querySelector('input[type="file"]')) return el;
    }
    return withGen || form || null;
  }

  function composerScopes() {
    const editors = [...document.querySelectorAll('[data-lexical-editor="true"]')];
    const live = editors.filter(isVisible);
    const roots = [];
    for (const ed of live.length ? live : editors) {
      const root = rootAround(ed);
      if (!root) continue;
      if (roots.some((r) => r === root || r.contains(root) || root.contains(r))) continue;
      roots.push(root);
    }
    if (roots.length) return roots;
    const forms = [...document.querySelectorAll('form')];
    const withEditor = forms.filter((f) => f.querySelector('[data-lexical-editor="true"]'));
    return withEditor.length ? withEditor : forms;
  }

  // Only the prompt you can actually see is emptied. On Cinema Studio the
  // mode you are not using keeps its own prompt box alive off screen, and
  // wiping that one too would quietly delete text you wrote in the other mode
  // and haven't looked at since.
  function clearPrompts() {
    const found = new Set();
    for (const scope of composerScopes()) {
      scope.querySelectorAll('[data-lexical-editor="true"]').forEach((ed) => {
        if (isVisible(ed)) found.add(ed);
      });
    }
    const editors = found.size ? [...found] : [...document.querySelectorAll('[data-lexical-editor="true"]')];
    editors.forEach((ed) => {
      const editor = ed.__lexicalEditor;
      if (editor && typeof editor.setEditorState === 'function' && typeof editor.parseEditorState === 'function') {
        try {
          editor.setEditorState(editor.parseEditorState(EMPTY_STATE));
        } catch (_) {}
      }
    });
  }

  // An attachment tile is a small, roughly square block. The 48px thumbnails
  // on the Video page and the larger draggable ones on the Image page both
  // land inside this range; a full-width row or a wide chip does not.
  const TILE_MIN = 24;
  const TILE_MAX = 260;

  function looksLikeTile(el) {
    const r = el.getBoundingClientRect();
    if (r.width < TILE_MIN || r.height < TILE_MIN) return false;
    if (r.width > TILE_MAX || r.height > TILE_MAX) return false;
    const ratio = r.width / r.height;
    return ratio > 0.35 && ratio < 3;
  }

  // Anything that can stand for an attachment: a picture, a clip, a sound, or
  // the icon drawn in place of one. Real media is tried first so the cheap,
  // obvious cases are handled before we start hovering over icons.
  function mediaIn(scope) {
    return [...scope.querySelectorAll('img, video, audio, canvas'), ...scope.querySelectorAll('svg')];
  }

  // Once one tile has been removed we know which strip they live in, so every
  // later pass looks only there — that keeps the run quick no matter how
  // cluttered the rest of the panel is.
  function candidates(grid) {
    if (grid && grid.isConnected) {
      const out = [];
      for (const child of grid.children) {
        const m = child.querySelector('img, video, audio, canvas, svg');
        if (m) out.push(m);
      }
      if (out.length) return out;
    }
    const out = [];
    for (const scope of composerScopes()) out.push(...mediaIn(scope));
    return out.slice(0, 40);
  }

  /* ---------- the ✕ ---------- */

  const REMOVE_WORDS = /\b(remove|delete|clear|close|discard|detach|unselect)\b/i;
  const X_TEXT = /^[x×✕✖✗X]?$/; // an icon-only button has no text at all

  function pickersIn(el) {
    return [...el.querySelectorAll('input[type="file"]')]
      .map((i) => i.closest('button, label, [role="button"]') || i.parentElement)
      .filter(Boolean);
  }

  // Look for a small control sitting in the tile's top-right corner. A button
  // that says in words that it removes something is taken wherever it sits; an
  // unlabelled one has to be in the corner and has to be small, so an ordinary
  // icon button elsewhere in the panel can never be mistaken for a ✕.
  //
  // The file picker is excluded explicitly and by name: clicking it would pop
  // open a file dialog, which is the one outcome that would really annoy.
  function searchIn(root, tile) {
    const box = tile.getBoundingClientRect();
    const reach = Math.min(box.width, box.height) * 0.6 + 14;
    const pickers = pickersIn(root);
    const siblings = root === tile ? [] : [...root.children].filter((c) => c !== tile);

    let best = null;
    let bestScore = Infinity;

    for (const b of root.querySelectorAll('button, [role="button"]')) {
      if (pickers.some((p) => p === b || p.contains(b) || b.contains(p))) continue;
      if (siblings.some((s) => s.contains(b))) continue; // belongs to another tile
      const r = b.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      if (r.width >= box.width * 0.9 && r.height >= box.height * 0.9) continue; // that's the tile itself

      const aria = (b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '');
      const labelled = REMOVE_WORDS.test(aria);
      if (!labelled && !X_TEXT.test((b.textContent || '').trim())) continue;

      const dist = Math.hypot(r.left + r.width / 2 - box.right, r.top + r.height / 2 - box.top);

      // A button that says in words that it removes something is trusted
      // wherever it sits. An unlabelled icon has to earn it: strictly in the
      // top-right quarter, and clearly smaller than the tile. Distance alone
      // was too generous — on a 48px tile a play button sitting dead centre is
      // only 34px from the corner, so it slipped through, and pressing it does
      // something we never intended.
      if (!labelled) {
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        if (cx < box.left + box.width * 0.55) continue; // not on the right
        if (cy > box.top + box.height * 0.45) continue; // not at the top
        if (r.width > box.width * 0.55 || r.height > box.height * 0.55) continue;
        if (dist > reach) continue;
      }

      const score = labelled ? dist - 1000 : dist; // a worded button always wins
      if (score < bestScore) {
        bestScore = score;
        best = b;
      }
    }
    return best;
  }

  // The ✕ usually sits inside the tile, but a corner badge is sometimes drawn
  // as a sibling that only overlaps it, so the tile's own row is checked too.
  function findRemoveButton(tile) {
    return searchIn(tile, tile) || (tile.parentElement ? searchIn(tile.parentElement, tile) : null);
  }

  // Walk out from a picture / icon until we reach the block that is both
  // tile-shaped and carries a ✕. Starting at the media and climbing means it
  // doesn't matter how many wrapper <div>s the site puts in between.
  function tileAround(media) {
    let el = media.parentElement;
    for (let up = 0; el && up < 5; up += 1, el = el.parentElement) {
      const tag = el.tagName;
      if (tag === 'FORM' || tag === 'BODY') break;
      if (!looksLikeTile(el)) continue;
      const btn = findRemoveButton(el);
      if (btn) return { tile: el, btn };
    }
    return null;
  }

  /* ---------- simulating the mouse ---------- */

  // Some layouts only draw the ✕ while the pointer is over the tile, and the
  // site rebuilds that corner in JavaScript rather than in CSS — so it has to
  // believe a mouse is really there before the button exists to be clicked.
  function fire(el, type) {
    const r = el.getBoundingClientRect();
    const init = {
      bubbles: true,
      cancelable: true,
      composed: true,
      clientX: r.left + r.width / 2,
      clientY: r.top + r.height / 2,
      pointerId: 1,
      pointerType: 'mouse',
      isPrimary: true,
    };
    try {
      el.dispatchEvent(new PointerEvent(type, init));
    } catch (_) {
      try {
        el.dispatchEvent(new MouseEvent(type, init));
      } catch (_) {}
    }
  }

  const HOVER_ON = ['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'pointermove', 'mousemove'];
  const HOVER_OFF = ['pointerout', 'pointerleave', 'mouseout', 'mouseleave'];

  function hoverOn(el) {
    for (const t of HOVER_ON) fire(el, t);
  }
  function hoverOff(el) {
    for (const t of HOVER_OFF) fire(el, t);
  }

  /* ---------- removing one attachment ---------- */

  async function removeOne(media) {
    let found = tileAround(media); // the ✕ may already be on screen
    if (!found) {
      hoverOn(media);
      await wait(80);
      found = tileAround(media);
    }
    if (!found) {
      hoverOff(media);
      return null;
    }

    const { tile, btn } = found;
    const grid = tile.parentElement;

    // A <button> that doesn't say type="button" submits the form it sits in —
    // and the form it sits in here is the composer, so a careless click could
    // start a generation. Rather than editing the button (changing what the
    // site's own code sees on it is exactly the kind of meddling that causes
    // strange behaviour later) the FORM is guarded for the length of the
    // click: one listener that cancels the submit and lets nothing else hear
    // it, taken off again the moment the click returns.
    const form = btn.closest('form');
    const blockSubmit = (e) => {
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    try {
      if (form) form.addEventListener('submit', blockSubmit, true);
      btn.click();
    } catch (_) {}
    try {
      if (form) form.removeEventListener('submit', blockSubmit, true);
    } catch (_) {}

    await wait(240);
    hoverOff(media);

    // Gone from the page means it really was removed. Still there means the
    // button we pressed wasn't the ✕ after all — so this one is set aside and
    // the next attachment is tried instead of the run stopping here.
    return tile.isConnected ? null : { grid };
  }

  /* ---------- the run ---------- */

  // How many attachments are still sitting in the strip. The "+" add control
  // holds the file picker, so it is discounted. Used only to tell the button
  // whether it can honestly say everything is gone.
  function leftIn(grid) {
    if (!grid || !grid.isConnected) return null;
    let n = 0;
    for (const child of grid.children) {
      if (child.querySelector('input[type="file"]')) continue;
      if (!child.querySelector('img, video, audio, canvas, svg')) continue;
      n += 1;
    }
    return n;
  }

  async function clearAttachments() {
    let grid = null;
    let removed = 0;
    const stuck = new WeakSet();

    for (let guard = 0; guard < 60; guard += 1) {
      const list = candidates(grid).filter((m) => !stuck.has(m));
      if (!list.length) break;

      let progressed = false;
      for (const media of list) {
        const hit = await removeOne(media);
        if (hit) {
          grid = hit.grid;
          removed += 1;
          progressed = true;
          break; // the list is stale now — re-query
        }
        stuck.add(media);
      }
      if (!progressed) break;
    }

    // THE IMPORTANT PART.
    // The site keeps its own list of what is attached; the tiles on screen are
    // only a drawing of that list. Pressing the ✕ is meant to update both, but
    // if we ever press something that takes the tile off the screen WITHOUT
    // telling the list, the page looks cleared and then quietly redraws the
    // old attachments a second or two later — including on top of new files
    // added in between. Judging success by "the tile went away" cannot see
    // that, so the strip is looked at again once it has settled.
    let left = leftIn(grid);
    let cameBack = false;
    if (grid && removed > 0) {
      await wait(1500);
      const after = leftIn(grid);
      if (after !== null) {
        if (left !== null && after > left) cameBack = true;
        left = after;
      }
    }

    return { removed, left, cameBack };
  }

  window.addEventListener('message', (ev) => {
    if (ev.source !== window) return;
    const d = ev.data;
    if (!d || d.__gdcHfClear !== true) return;
    clearPrompts();
    clearAttachments().then((res) => {
      window.postMessage(
        { __gdcHfClearDone: true, removed: res.removed, left: res.left, cameBack: res.cameBack },
        '*'
      );
    });
  });
})();
