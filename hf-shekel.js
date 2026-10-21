// Higgsfield shekel prices — shows the shekel price next to every dollar price
// in the "Top-up Credits" window, e.g.  $179 (₪650).
//
// The new figure copies the dollar price's own CSS classes, so it comes out in
// the same font, size and weight, and is painted in the site's lime-yellow.
//
// What counts as "the price":
//   • Each credit pack shows two figures: the old price, struck through in
//     pink, and the real price in white. Only the real price gets a shekel
//     figure. The old one is recognised by the little absolutely-positioned
//     line the site draws across it.
//   • Only prices that sit in a card with a "Purchase" button are touched, so
//     the subscription plans on the other tab are left alone.
//
// Two traps:
//   • The big price on the slider card is an animated number. Its digits live
//     inside a shadow root, as a column of 0–9 per digit that slides up and
//     down, so plain text reading finds only the "$". We read the digit that is
//     currently sitting in the middle of each column instead.
//   • The site rebuilds parts of the window as you move the slider. We never
//     edit the site's own elements — we only add a sibling next to the price,
//     and re-check it every moment, removing any that lost their price.
//
// The rate comes from the background worker (hf-shekel-bg.js). One on/off
// switch lives in the popup; turning it off removes every figure at once.

(() => {
  const ATTR = 'data-gdc-ils';
  const LIME = '#d1fe17';           // the site's Purchase-button yellow-green
  const PRICE_RE = /^\$\s*(\d[\d,]*(?:\.\d+)?)$/;
  const DEFAULTS = { hfShekel: true };

  const SCAN_DEBOUNCE_MS = 120;
  const SLOW_TICK_MS = 600;           // catches the slider's animated digits
  const RATE_REFRESH_MS = 20 * 60 * 1000;

  let enabled = true;
  let rate = 0;
  let rateAskedAt = 0;
  let rateInFlight = false;
  let observer = null;
  let tick = null;
  let scanTimer = null;

  /* ---------------- the rate ---------------- */

  function askForRate() {
    if (rateInFlight) return;
    rateInFlight = true;
    rateAskedAt = Date.now();
    try {
      chrome.runtime.sendMessage({ type: 'HF_ILS_RATE' }, (res) => {
        rateInFlight = false;
        void chrome.runtime.lastError; // worker asleep or reloading — try again later
        if (res && res.ok && res.rate > 0) { rate = res.rate; scan(); }
      });
    } catch (_) { rateInFlight = false; } // extension was reloaded under this page
  }

  /* ---------------- reading a price ---------------- */

  // The current number of an animated NumberFlow element: for each digit
  // column, the 0–9 cell whose middle is closest to the column's own middle.
  function readFlow(host) {
    const sh = host.shadowRoot;
    if (!sh) return '';
    const cols = sh.querySelectorAll('[part~="integer-digit"],[part~="fraction-digit"]');
    let out = '';
    for (const col of cols) {
      const cr = col.getBoundingClientRect();
      if (cr.width < 1 || cr.height < 1) continue; // a column that is collapsing away
      const mid = cr.top + cr.height / 2;
      let best = null;
      let bestDist = Infinity;
      for (const cell of col.querySelectorAll('span')) {
        if (cell.children.length) continue;
        const r = cell.getBoundingClientRect();
        const dist = Math.abs(r.top + r.height / 2 - mid);
        if (dist < bestDist) { bestDist = dist; best = cell; }
      }
      if (best) out += best.textContent.trim();
    }
    return out;
  }

  // The price text of a span: its own text, plus the digits of any animated
  // number inside it. Returns the dollar amount, or null if it isn't a price.
  function priceOf(span) {
    let text = '';
    for (const n of span.childNodes) {
      if (n.nodeType === 3) text += n.data;
      else if (n.nodeType === 1) {
        if (n.tagName.startsWith('NUMBER-FLOW')) text += readFlow(n);
        else text += n.textContent; // the strike line is empty; harmless
      }
    }
    const m = PRICE_RE.exec(text.trim());
    if (!m) return null;
    const usd = parseFloat(m[1].replace(/,/g, ''));
    return usd > 0 ? usd : null;
  }

  // The old price carries an empty, absolutely-positioned child: the strike.
  function isStruck(span) {
    for (const c of span.children) {
      if (c.tagName === 'SPAN' && !c.textContent.trim() && getComputedStyle(c).position === 'absolute') return true;
    }
    return false;
  }

  // Inside a card that has a Purchase button (a few levels up at most).
  function inPurchaseCard(span, dialog) {
    let el = span.parentElement;
    for (let i = 0; i < 5 && el && el !== dialog.parentElement; i += 1) {
      for (const b of el.querySelectorAll('button')) {
        if (/^purchase$/i.test(b.textContent.trim())) return true;
      }
      el = el.parentElement;
    }
    return false;
  }

  /* ---------------- drawing ---------------- */

  function format(usd) {
    return '(₪' + Math.round(usd * rate).toLocaleString('en-US') + ')';
  }

  function badgeFor(price) {
    const next = price.nextElementSibling;
    return next && next.hasAttribute(ATTR) ? next : null;
  }

  function put(price, usd) {
    const text = format(usd);
    let el = badgeFor(price);
    if (!el) {
      el = document.createElement('span');
      el.setAttribute(ATTR, '');
      el.className = price.className; // same font, size and weight as the dollar price
      el.style.setProperty('color', LIME, 'important');
      el.style.setProperty('white-space', 'nowrap', 'important');
      el.style.setProperty('text-decoration', 'none', 'important');
      el._for = price;
      price.insertAdjacentElement('afterend', el);
    }
    if (el.textContent !== text) el.textContent = text;
  }

  function removeAll() {
    document.querySelectorAll('[' + ATTR + ']').forEach((el) => el.remove());
  }

  // A figure whose price span was replaced by the site is left behind on its own.
  function sweepOrphans() {
    document.querySelectorAll('[' + ATTR + ']').forEach((el) => {
      const price = el._for;
      if (!price || !price.isConnected || price.nextElementSibling !== el) el.remove();
    });
  }

  function scan() {
    if (!enabled) return;
    sweepOrphans();
    const dialogs = document.querySelectorAll('[role="dialog"]');
    if (!dialogs.length) return;
    if (!rate) {
      if (Date.now() - rateAskedAt > 5000) askForRate();
      return;
    }
    if (Date.now() - rateAskedAt > RATE_REFRESH_MS) askForRate();

    for (const dialog of dialogs) {
      for (const span of dialog.querySelectorAll('span')) {
        // Cheap pre-filter before any layout reads: a price is short.
        if (span.textContent.length > 12 || (span.children.length > 2)) continue;
        const usd = priceOf(span);
        if (usd == null || isStruck(span)) continue;
        if (!inPurchaseCard(span, dialog)) continue;
        put(span, usd);
      }
    }
  }

  function scheduleScan() {
    if (scanTimer) return;
    scanTimer = setTimeout(() => { scanTimer = null; scan(); }, SCAN_DEBOUNCE_MS);
  }

  /* ---------------- on / off ---------------- */

  function start() {
    if (!observer) {
      observer = new MutationObserver(scheduleScan);
      observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    }
    if (!tick) tick = setInterval(scheduleScan, SLOW_TICK_MS);
    scheduleScan();
  }

  function stop() {
    if (observer) { observer.disconnect(); observer = null; }
    if (tick) { clearInterval(tick); tick = null; }
    if (scanTimer) { clearTimeout(scanTimer); scanTimer = null; }
    removeAll();
  }

  function apply() { if (enabled) start(); else stop(); }

  chrome.storage.sync.get(DEFAULTS, (s) => { enabled = !!s.hfShekel; apply(); });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync' || !('hfShekel' in changes)) return;
    enabled = !!changes.hfShekel.newValue;
    apply();
  });
})();
