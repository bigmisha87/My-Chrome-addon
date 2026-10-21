// Higgsfield "hide promos" — kills the marketing strips and pop-ups.
//
// The site keeps a yellow offer bar pinned above its own header ("UNLIMITED
// OFFER EXPIRES IN 5D 10H 32M 57S — Get 3-day unlimited access…"), plus the
// occasional floating upgrade card. Closing one only buys quiet until the next
// page load, which is maddening while working.
//
// We deliberately do NOT match their class names: those are generated and
// change with every deploy, so a rule written today dies next week. Instead a
// candidate is judged the way a person would judge it —
//
//   • WHERE it sits:  a full-width strip at the very top or bottom of the
//                     page, or a small floating card pinned over the content.
//   • WHAT it says:   countdown clocks ("5D 10H 32M"), "expires in", "% off",
//                     "limited time", "special offer", "free trial"… A single
//                     unmistakable phrase is enough; weaker words (offer,
//                     upgrade, marketplace) only count when two show up
//                     together, so an ordinary button is never mistaken for an
//                     advert.
//
// Two guards keep the real interface safe:
//   • Anything holding the site's navigation (many links, a <nav>, a <header>)
//     is never hidden — that rules out swallowing the top menu by accident.
//   • When a wrapper and something inside it both look like an advert, only
//     the innermost one is hidden, so we take the banner and not the page.
//
// Everything hidden is remembered, so switching the toggle off puts every
// single element back exactly as it was, live, with no refresh.

(() => {
  const MARK = 'data-gdc-promo';

  const DEFAULTS = { hfHidePromos: true, hfHidePromoPopups: true };

  let hideBars = true;
  let hidePopups = true;
  let ready = false; // nothing is touched until storage answers

  const hidden = new Set(); // elements we put away, so we can bring them back
  let scanTimer = null;
  let observer = null;

  /* ---------- what counts as an advert ---------- */

  // Phrases that can only be marketing. Any one of them is enough.
  const STRONG = [
    /\b\d+\s*d\s*\d+\s*h\s*\d+\s*m\b/i,       // 5D 10H 32M countdown
    /\b\d+\s*h\s*\d+\s*m\s*\d+\s*s\b/i,       // 10H 32M 57S countdown
    /expires?\s+in\b/i,
    /\b(offer|sale|deal)\s+ends\b/i,
    /\blimited[- ]time\b/i,
    /\bspecial offer\b/i,
    /\bunlimited offer\b/i,
    /\bfree trial\b/i,
    /\b\d{1,3}%\s*(off|discount)\b/i,
    /\bsave\s+\d{1,3}%/i,
    /\bblack friday\b/i,
    /\bcyber monday\b/i,
    /\bbuy \d+ get \d+\b/i,
    /\bearly bird\b/i,
  ];

  // Softer words — two of them together mean an advert, one on its own doesn't.
  const WEAK = [
    /\boffer\b/i,
    /\bunlimited\b/i,
    /\bdiscount\b/i,
    /\bpromo\b/i,
    /\bupgrade\b/i,
    /\bsubscribe\b/i,
    /\bmarketplace\b/i,
    /\bexclusive\b/i,
    /\bclaim\b/i,
    /\bget \d+[- ]day\b/i,
    /\ball top models\b/i,
  ];

  function looksLikeAdvert(text) {
    if (!text) return false;
    for (const re of STRONG) if (re.test(text)) return true;
    let hits = 0;
    for (const re of WEAK) if (re.test(text) && ++hits >= 2) return true;
    return false;
  }

  /* ---------- what must never be hidden ---------- */

  // The site's own furniture: navigation, the composer, anything the user
  // works with. A promo strip has a couple of links; a header has a dozen.
  function isInterface(el) {
    const tag = el.tagName;
    if (tag === 'NAV' || tag === 'HEADER' || tag === 'MAIN' || tag === 'BODY' || tag === 'HTML') return true;
    if (el.querySelector('nav, header, main, form, video, [data-lexical-editor], input, textarea')) return true;
    if (el.querySelectorAll('a').length > 6) return true;
    return false;
  }

  /* ---------- where it sits on screen ---------- */

  // How big the window actually is. Some contexts (a hidden tab being
  // pre-rendered, an offscreen frame) report zero for everything — and with a
  // zero width every "is this full width?" test would answer yes and we'd
  // start hiding real content. So the size is read defensively here and the
  // scan refuses to run at all when it comes back unusable.
  function vw() { return document.documentElement.clientWidth || window.innerWidth || 0; }
  function vh() { return document.documentElement.clientHeight || window.innerHeight || 0; }

  const MEASURABLE = 200; // below this the page isn't really laid out yet

  // A wide screen was the thing that broke this at first: higgsfield draws the
  // offer strip inside a centred 1920px box, so on a 3277px monitor the actual
  // coloured band covers only 59% of the window and a plain "must be full
  // width" rule threw it away. A band is therefore either most of the window
  // OR simply wide in absolute terms — no ordinary card is 900px across.
  const WIDE_ENOUGH = 900;

  function barShape(el, r, cs) {
    if (r.height < 16 || r.height > 130) return false;
    if (r.width < Math.min(vw() * 0.6, WIDE_ENOUGH)) return false;
    const atTop = r.top <= 150;
    const atBottom = r.bottom >= vh() - 150;
    const pinned = cs.position === 'fixed' || cs.position === 'sticky';
    return atTop || atBottom || pinned;
  }

  function popupShape(el, r, cs) {
    if (cs.position !== 'fixed' && cs.position !== 'sticky') return false;
    if (r.width < 120 || r.height < 60) return false;
    // A floating card, not a full-screen takeover of the actual app.
    return r.width * r.height < vw() * vh() * 0.55;
  }

  /* ---------- the scan ---------- */

  function candidates() {
    const found = [];
    const all = document.body ? document.body.querySelectorAll('*') : [];
    for (const el of all) {
      if (el.hasAttribute(MARK)) continue;
      const text = (el.textContent || '').trim();
      if (text.length < 8 || text.length > 300) continue;
      if (!looksLikeAdvert(text)) continue;
      if (isInterface(el)) continue;

      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;

      const isBar = hideBars && barShape(el, r, cs);
      const isPopup = hidePopups && popupShape(el, r, cs);
      if (!isBar && !isPopup) continue;

      found.push(el);
    }

    // A banner and every <div> and <span> inside it all report the same text,
    // so several of them match at once. Keep the OUTERMOST one: hiding an
    // inner piece would take the words away and leave the empty coloured strip
    // sitting there. Going outwards is safe because the two guards above stop
    // us long before the real page — a container big enough to matter is
    // either too tall to be a strip, or holds the navigation.
    const outer = found.filter((el) => !found.some((other) => other !== el && other.contains(el)));

    // …and then one step further out. The real banner is wrapped in a couple of
    // collapsing shells (higgsfield uses a <header> plus a zero-height slider
    // box for its show/hide animation) which are too flat to look like a strip
    // on their own, so they never match. Taking the outermost wrapper that
    // still says exactly the same words — and nothing else — removes the whole
    // band, including its colour, instead of just its contents.
    return [...new Set(outer.map(liftToWrapper))];
  }

  function liftToWrapper(el) {
    const text = (el.textContent || '').trim();
    let best = el;
    let p = el.parentElement;
    for (let up = 0; p && up < 4; up += 1, p = p.parentElement) {
      const tag = p.tagName;
      if (tag === 'BODY' || tag === 'HTML' || tag === 'MAIN' || tag === 'NAV') break;
      if ((p.textContent || '').trim() !== text) break; // it holds something else too — stop
      if (p.querySelector('nav, main, form, video, [data-lexical-editor], input, textarea')) break;
      if (p.querySelectorAll('a').length > 6) break;
      best = p;
    }
    return best;
  }

  function hide(el) {
    if (hidden.has(el)) return;
    el.setAttribute(MARK, '1');
    el.dataset.gdcPromoDisplay = el.style.display || '';
    el.style.setProperty('display', 'none', 'important');
    hidden.add(el);
  }

  function restoreAll() {
    for (const el of hidden) {
      try {
        el.removeAttribute(MARK);
        const prev = el.dataset.gdcPromoDisplay || '';
        el.style.removeProperty('display');
        if (prev) el.style.display = prev;
        delete el.dataset.gdcPromoDisplay;
      } catch (_) {}
    }
    hidden.clear();
  }

  function scan() {
    if (!ready || (!hideBars && !hidePopups) || !document.body) return;
    if (vw() < MEASURABLE || vh() < MEASURABLE) return; // can't judge shape, don't guess
    candidates().forEach(hide);
  }

  function scheduleScan() {
    if (scanTimer) return;
    scanTimer = setTimeout(() => {
      scanTimer = null;
      scan();
    }, 250);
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
    if (hideBars || hidePopups) {
      // A rule that just stopped applying (only pop-ups switched off, say)
      // must give its elements back before the next scan runs.
      restoreAll();
      start();
    } else {
      stop();
    }
  }

  chrome.storage.sync.get(DEFAULTS, (s) => {
    hideBars = !!s.hfHidePromos;
    hidePopups = !!s.hfHidePromoPopups;
    ready = true;
    apply();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    if (!('hfHidePromos' in changes) && !('hfHidePromoPopups' in changes)) return;
    chrome.storage.sync.get(DEFAULTS, (s) => {
      hideBars = !!s.hfHidePromos;
      hidePopups = !!s.hfHidePromoPopups;
      apply();
    });
  });

  // Adverts also arrive after a scroll or a route change inside the app, which
  // don't always show up as a DOM change we notice; a slow tick covers those.
  setInterval(scan, 1200);
  window.addEventListener('resize', scheduleScan, { passive: true });
})();
