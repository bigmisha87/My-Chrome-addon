// Higgsfield "freeze videos" — page-world worker.
//
// higgsfield.ai carpets its pages with looping preview clips: gallery tiles,
// hero banners, template rows, hover previews. They all start on their own and
// never stop, which makes the page exhausting to look at. Generic autoplay
// blockers miss most of them, because the site doesn't rely on the plain
// <video autoplay> attribute — its React code calls video.play() by hand,
// re-tries after every re-render, and swaps videos in and out constantly.
//
// So we sit in the page's own world (manifest "world": "MAIN") and catch it at
// four different levels — whichever one the site uses, one of them holds:
//
//   1. video.play() itself is replaced, so a scripted start is refused the
//      same way Chrome refuses a blocked autoplay (a rejected promise). Sites
//      are built to survive that, because Chrome does it to them every day.
//   2. A capture-phase "play"/"playing" listener pauses anything that started
//      anyway — this is what catches videos inside shadow DOM and videos that
//      began before their element ever reached our other checks.
//   3. New <video> elements are stripped of their autoplay attribute as they
//      are added, and told to preload one frame, so a frozen clip shows its
//      opening picture instead of a black rectangle.
//   4. A once-a-second sweep pauses anything still moving. This is the safety
//      net for the odd path we didn't predict: worst case a clip twitches for
//      a fraction of a second and then stops.
//
// Nothing you actually want to watch is blocked. Press the site's ▶ button, or
// click a clip, and it plays like normal — the permission is pinned to that one
// video element, so the rest of the page can't slip through the same doorway.
// Double-click works as a manual override in both directions: it starts a video
// the site gives you no button for, and stops one you're done with.
//
// The on/off switches live in the popup and reach us from hf-freeze.js
// (isolated world), which is the only half that can read chrome.storage.
// Until that message arrives we freeze — a page opens in a fraction of a
// second and waiting for storage would let the first wave through. If the
// toggle turns out to be off, everything we paused is resumed right away.

(() => {
  if (window.__gdcHfFreeze) return;
  window.__gdcHfFreeze = true;

  let enabled = true;   // freeze first, ask storage after (see note above)
  let clickPlay = true; // a video you press Play on is yours to watch

  const proto = HTMLMediaElement.prototype;
  const origPlay = proto.play;
  const origPause = proto.pause;

  // Videos the user explicitly asked for. WeakSet so a video that leaves the
  // page is forgotten by itself.
  const allowed = new WeakSet();

  // What we paused, kept as weak references so a long browsing session doesn't
  // pile up dead elements. Only used to un-pause when the toggle goes off.
  const frozen = new Set();
  const HasWeakRef = typeof WeakRef === 'function';

  let observer = null;
  let sweepTimer = null;

  // Pressing the ▶ on a tile does not start a video that was already sitting
  // there — the site builds a brand-new player at that moment (checked on the
  // live page: the click adds a 492px video where the thumbnail was). So the
  // permission can't be handed to the video at click time; it has to wait for
  // whichever player shows up next.
  //
  // That waiting permission is single-use and short-lived, and the newcomer
  // still has to prove it came from the click: it has to appear under the
  // pointer, inside the thing that was clicked, or be big enough to be the
  // full-size player a click opens. Background loops elsewhere on the page fail
  // all three, so they can't sneak in through a door opened for something else.
  const INTENT_MS = 4000;
  let intentUntil = 0;
  let intentSpent = true;
  let clickAt = null; // { x, y, target } of the last real click

  function bornOfClick(v) {
    if (!clickAt) return false;
    // Not on screen yet: it is being built right now, which is the click's
    // doing — nothing else creates a player out of thin air.
    if (!v.isConnected) return true;
    const r = v.getBoundingClientRect();
    if (!r.width || !r.height) return true;

    const underPointer = clickAt.x >= r.left && clickAt.x <= r.right && clickAt.y >= r.top && clickAt.y <= r.bottom;
    if (underPointer) return true;

    let p = clickAt.target;
    for (let up = 0; p && up < 4; up += 1, p = p.parentElement) {
      if (p.contains && p.contains(v)) return true; // same tile
    }

    const vw = document.documentElement.clientWidth || window.innerWidth || 0;
    return r.width >= Math.min(500, vw * 0.4); // a full-size player, opened over the page
  }

  const isVideo = (el) => !!el && el.tagName === 'VIDEO';

  // Videos this feature has no business touching. Both cases are about the
  // same danger: refusing to let a video play is only harmless when the video
  // is decoration. When the site is using one as a TOOL, refusing breaks it.
  //
  //   • A video that isn't in the page at all. It is invisible by definition,
  //     so freezing it cannot help anyone — but this is exactly how a site
  //     inspects a file you just picked (how long is it, what does frame one
  //     look like): build a <video> off to the side and play it. Handing that
  //     one a rejection can make the site conclude your upload failed, drop
  //     it, and fall back to the attachments it had before — which looks like
  //     the old files coming back on their own.
  //   • Anything inside the composer. That is your own media in your own
  //     working area. The loops this feature exists to stop are the site's
  //     decorative ones — gallery tiles, hero banners, template previews —
  //     never the clip you just attached yourself.
  function offLimits(v) {
    try {
      if (!v.isConnected) return true;
      const form = v.closest && v.closest('form');
      if (form && form.querySelector('[data-lexical-editor="true"]')) return true;
    } catch (_) {}
    return false;
  }

  function permitted(v) {
    if (allowed.has(v)) return true;
    if (clickPlay && !intentSpent && Date.now() < intentUntil && bornOfClick(v)) {
      intentSpent = true;
      allowed.add(v); // and it stays allowed, so pausing and resuming it works
      return true;
    }
    return false;
  }

  // offLimits() is asked BEFORE permitted(), because permitted() spends the
  // one-shot Play permission and a video we were never going to touch must
  // not be the one that uses it up.
  function shouldFreeze(el) {
    return enabled && isVideo(el) && !offLimits(el) && !permitted(el);
  }

  // Always ask this about a video that is actually running: shouldFreeze()
  // spends the Play permission, and a paused video must never spend it.
  function maybeFreeze(v) {
    if (!v.paused && shouldFreeze(v)) freeze(v);
  }

  function remember(v) {
    if (!HasWeakRef) return;
    if (frozen.size > 300) frozen.clear(); // page churned a lot; start over
    frozen.add(new WeakRef(v));
  }

  // Make a frozen clip look deliberate rather than broken: a stopped video
  // that never played is just a black rectangle, so we ask for its opening
  // picture and nudge it onto the screen. Landing on 0.04s instead of 0 is
  // what forces the browser to actually draw a frame; it does not start
  // playback. Also drop the autoplay attribute so it can't restart itself.
  function prep(v) {
    if (offLimits(v)) return; // never nudge a video the site is using as a tool
    try {
      if (v.hasAttribute('autoplay')) v.removeAttribute('autoplay');
      if (v.preload === 'none') v.preload = 'metadata';
      if (v.readyState < 2 && !v.getAttribute('poster') && !v.__gdcFrameAsked) {
        v.__gdcFrameAsked = true;
        // Asked again when the metadata actually arrives: by then the video
        // may have been moved into the composer, and seeking a clip the site
        // is measuring is the last thing we want to do.
        v.addEventListener('loadedmetadata', () => {
          if (!enabled || allowed.has(v) || v.currentTime > 0 || offLimits(v)) return;
          try { v.currentTime = 0.04; } catch (_) {}
        }, { once: true });
      }
    } catch (_) {}
  }

  function freeze(v) {
    prep(v);
    try { origPause.call(v); } catch (_) {}
    remember(v);
  }

  /* ---- 1. the site's own play() call ---- */
  proto.play = function () {
    if (shouldFreeze(this)) {
      const el = this;
      freeze(el);
      // Some players flip .paused back on their own microtask; pause once more
      // after the current work finishes so the last word is ours.
      Promise.resolve().then(() => { if (shouldFreeze(el)) { try { origPause.call(el); } catch (_) {} } });
      const err = new DOMException('Autoplay frozen by Misha Tools', 'NotAllowedError');
      const rejected = Promise.reject(err);
      rejected.catch(() => {}); // keep the console clean; the site still sees the rejection
      return rejected;
    }
    return origPlay.apply(this, arguments);
  };

  /* ---- 2. anything that started anyway ---- */
  // "play" and "playing" don't bubble, but every event still travels down the
  // capture phase — so one listener on the document sees them all, including
  // videos living inside shadow DOM that no querySelector of ours can reach.
  function onStarted(e) {
    const v = e.target;
    if (shouldFreeze(v)) freeze(v);
  }

  /* ---- 3. videos as they appear ---- */
  function scanNode(node) {
    if (!node) return;
    if (isVideo(node)) {
      prep(node);
      maybeFreeze(node);
      return;
    }
    if (node.querySelectorAll) {
      node.querySelectorAll('video').forEach((v) => {
        prep(v);
        maybeFreeze(v);
      });
    }
  }

  function onMutations(list) {
    for (const m of list) {
      if (m.type === 'attributes') {
        if (isVideo(m.target)) prep(m.target);
        continue;
      }
      m.addedNodes && m.addedNodes.forEach(scanNode);
    }
  }

  /* ---- 4. the safety net ---- */
  function sweep() {
    if (!enabled) return;
    const vids = document.getElementsByTagName('video');
    for (let i = 0; i < vids.length; i += 1) maybeFreeze(vids[i]);
  }

  /* ---- pressing Play ---- */
  // The click almost never lands on the <video> itself — Higgsfield stacks
  // link layers, gradients and hover cards on top of every tile. So we look
  // along the event's path, then at what is physically under the pointer, and
  // finally inside the tile the click belongs to.
  function videoAt(e) {
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    for (const n of path) if (isVideo(n)) return n;

    try {
      const stack = document.elementsFromPoint(e.clientX, e.clientY);
      for (const n of stack) if (isVideo(n)) return n;
    } catch (_) {}

    let el = e.target;
    for (let up = 0; el && up < 6; up += 1, el = el.parentElement) {
      if (!el.querySelector) continue;
      const v = el.querySelector('video');
      if (!v) continue;
      const r = v.getBoundingClientRect();
      if (r.width && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) {
        return v;
      }
    }
    return null;
  }

  // A real click from a real person. A video already under the pointer is
  // released for good; otherwise the waiting permission is opened for the
  // player the site is about to build.
  //
  // Their ▶ buttons carry no label of any kind — no text, no aria-label, just a
  // drawn triangle — so there is nothing to read that would tell a Play button
  // from any other button. Every click therefore opens the permission, and
  // bornOfClick() is what keeps it honest. Clicks on links are skipped: those
  // change the page, and a fresh page full of loops must not inherit a
  // permission earned somewhere else.
  function onClick(e) {
    if (!enabled || !clickPlay || !e.isTrusted) return;
    const v = videoAt(e);
    if (v) {
      allowed.add(v);
      // The site usually starts it itself; if it doesn't, nothing was lost.
      return;
    }
    if (e.target && e.target.closest && e.target.closest('a[href]')) return;
    clickAt = { x: e.clientX, y: e.clientY, target: e.target };
    intentUntil = Date.now() + INTENT_MS;
    intentSpent = false;
  }

  // Double-click stays as the manual override: it starts a clip the site never
  // offers a button for, and stops one you're done with.
  function onDblClick(e) {
    if (!enabled || !clickPlay || !e.isTrusted) return;
    const v = videoAt(e);
    if (!v) return;

    if (allowed.has(v) && !v.paused) {
      allowed.delete(v);
      try { origPause.call(v); } catch (_) {}
      return;
    }
    allowed.add(v);
    try {
      const p = origPlay.call(v);
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch (_) {}
  }

  /* ---- start / stop ---- */
  function start() {
    document.addEventListener('play', onStarted, true);
    document.addEventListener('playing', onStarted, true);
    if (!observer) {
      observer = new MutationObserver(onMutations);
      observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['autoplay', 'src'],
      });
    }
    if (!sweepTimer) sweepTimer = setInterval(sweep, 1000);
    scanNode(document.documentElement);
  }

  function stop() {
    document.removeEventListener('play', onStarted, true);
    document.removeEventListener('playing', onStarted, true);
    if (observer) { observer.disconnect(); observer = null; }
    if (sweepTimer) { clearInterval(sweepTimer); sweepTimer = null; }
    // Let everything we stopped run again, so turning the switch off looks
    // like the extension was never here.
    for (const ref of frozen) {
      const v = ref.deref && ref.deref();
      if (!v || !v.isConnected || !v.paused) continue;
      try {
        const p = origPlay.call(v);
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } catch (_) {}
    }
    frozen.clear();
  }

  function setEnabled(on) {
    if (on === enabled) {
      if (on && !sweepTimer) start(); // first message after load: make sure we're wired up
      return;
    }
    enabled = on;
    if (on) start(); else stop();
  }

  // Settings relayed by hf-freeze.js (isolated world).
  window.addEventListener('message', (ev) => {
    if (ev.source !== window) return;
    const d = ev.data;
    if (!d || d.__gdcHfFreeze !== true) return;
    clickPlay = !!d.clickPlay;
    setEnabled(!!d.enabled);
  });

  // Both in the capture phase, so the permission is in place before the site's
  // own handler gets round to calling play().
  document.addEventListener('click', onClick, true);
  document.addEventListener('dblclick', onDblClick, true);
  start();
})();
