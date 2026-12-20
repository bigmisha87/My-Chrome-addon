// Higgsfield project cost — shows what a whole project has cost so far, in
// dollars and shekels, in a lime-bordered box at the top right of a Cinema
// Studio project, just left of the Filter button.
//
//   [ $88.07 · ₪321 ]   [ Filter ]  [ View ]  …  [ Upload ]  [ Share ]  [ Publish ]
//
// Where the number comes from: hf-cost-main.js (page world) reads the project's
// list of creations and the site's own credit price list, and returns the total
// in CREDITS. This file turns credits into money:
//   • dollars = credits × "price per credit" (a slider in the popup — the right
//     number depends on the plan or top-up pack the credits were bought on; the
//     default is the 4,000-credit top-up pack, $230 / 4,000 = $0.0575, Dec 2026);
//   • shekels = dollars × today's rate, from the same background worker the
//     Top-up Credits shekel prices use (hf-shekel-bg.js).
// Nothing is generated or bought — it only reads.
//
// It stays current by itself: it re-reads when you open a project, when a render
// starts or finishes (hf-hook.js already announces those), and every half
// minute while the tab is in front. Clicking the box re-reads at once.
//
// The site rebuilds its header now and then, so the box is re-attached if it
// goes missing — and we only ever ADD a sibling next to the Filter button,
// never edit the site's own elements. One on/off switch in the popup removes it
// at once.

(() => {
  const ATTR = 'data-gdc-cost';
  const LIME = '#d1fe17';
  const DEFAULTS = { hfProjectCost: true, hfCreditUsd: 0.0575 };
  const ROUTE_RE = /^\/generate\/@([^/]+)\/([^/]+)/;

  const REFRESH_MS = 30 * 1000;
  const EVENT_DEBOUNCE_MS = 1500;
  const TICK_MS = 1000;
  const RATE_REFRESH_MS = 20 * 60 * 1000;
  const REQUEST_TIMEOUT_MS = 45 * 1000;

  let enabled = true;
  let usdPerCredit = DEFAULTS.hfCreditUsd;
  let rate = 0;
  let rateAskedAt = 0;
  let rateInFlight = false;

  let box = null;
  let observer = null;
  let tick = null;
  let attachTimer = null;
  let eventTimer = null;
  let lastRefreshAt = 0;

  // The project we are showing, and what we know about it.
  let routeKey = '';
  let state = { status: 'idle', result: null, error: '' };
  let reqSeq = 0;
  let inFlight = 0; // id of the request we are waiting for (0 = none)
  let inFlightTimer = null;

  /* ---------------- the shekel rate ---------------- */

  function askForRate() {
    if (rateInFlight) return;
    rateInFlight = true;
    rateAskedAt = Date.now();
    try {
      chrome.runtime.sendMessage({ type: 'HF_ILS_RATE' }, (res) => {
        rateInFlight = false;
        void chrome.runtime.lastError;
        if (res && res.ok && res.rate > 0) { rate = res.rate; render(); }
      });
    } catch (_) { rateInFlight = false; }
  }

  /* ---------------- which project are we on ---------------- */

  function currentRoute() {
    const m = ROUTE_RE.exec(location.pathname);
    if (!m) return null;
    return { owner: decodeURIComponent(m[1]), slug: decodeURIComponent(m[2]) };
  }

  /* ---------------- asking the page-world worker ---------------- */

  function settle() {
    inFlight = 0;
    if (inFlightTimer) { clearTimeout(inFlightTimer); inFlightTimer = null; }
  }

  function refresh() {
    if (!enabled) return;
    const route = currentRoute();
    if (!route || inFlight) return;
    lastRefreshAt = Date.now();
    const id = ++reqSeq;
    inFlight = id;
    inFlightTimer = setTimeout(() => {
      if (inFlight === id) { settle(); if (!state.result) { state = { status: 'error', result: null, error: 'timed out' }; render(); } }
    }, REQUEST_TIMEOUT_MS);
    if (!state.result) { state = { status: 'loading', result: null, error: '' }; render(); }
    window.postMessage({ __gdcCost: 'req', id, owner: route.owner, slug: route.slug }, '*');
  }

  window.addEventListener('message', (ev) => {
    if (ev.source !== window) return;
    const d = ev.data;
    if (!d) return;

    // The answer to our question.
    if (d.__gdcCost === 'res' && d.id === inFlight) {
      settle();
      if (d.ok) state = { status: 'ready', result: d.result, error: '' };
      else if (state.result) state = { ...state, status: 'ready' }; // keep the last good number
      else state = { status: 'error', result: null, error: d.error || 'failed' };
      render();
      return;
    }

    // hf-hook.js announces renders starting and finishing; a new or finished
    // creation changes the total, so look again shortly.
    if (d.__gdcHf && (d.status === 'pending-list' || d.status === 'done' || d.status === 'failed')) {
      if (!enabled || !currentRoute()) return;
      if (eventTimer) clearTimeout(eventTimer);
      eventTimer = setTimeout(() => { eventTimer = null; refresh(); }, EVENT_DEBOUNCE_MS);
    }
  });

  /* ---------------- drawing ---------------- */

  const fmtInt = (n) => Math.round(n).toLocaleString('en-US');

  function money(credits) {
    const usd = credits * usdPerCredit;
    const dollars = '$' + usd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const shekels = rate ? '₪' + fmtInt(usd * rate) : '';
    return { usd, text: shekels ? dollars + ' · ' + shekels : dollars };
  }

  function tooltip() {
    const r = state.result;
    if (!r) return state.status === 'error' ? 'Project cost unavailable: ' + state.error : 'Reading the project…';
    const lines = [
      fmtInt(r.credits) + ' credits across ' + r.counted + ' creation' + (r.counted === 1 ? '' : 's'),
      'At $' + usdPerCredit.toFixed(4) + ' per credit' + (rate ? ' · $1 = ₪' + rate.toFixed(2) : ''),
      'Estimated from the site\'s price list. Failed renders are refunded, so they are left out.',
    ];
    if (r.unpriced) {
      const kinds = Object.keys(r.unpricedTypes || {}).join(', ');
      lines.push('⚠ ' + r.unpriced + ' creation' + (r.unpriced === 1 ? '' : 's') + ' not priced (' + kinds + ') — the total is a little low.');
    }
    lines.push('Click to refresh.');
    return lines.join('\n');
  }

  function label() {
    if (state.result) {
      const m = money(state.result.credits).text;
      return state.result.unpriced ? m + ' +' : m;
    }
    return state.status === 'error' ? '—' : '…';
  }

  function makeBox() {
    const el = document.createElement('div');
    el.setAttribute(ATTR, '');
    const s = el.style;
    s.setProperty('display', 'inline-flex', 'important');
    s.setProperty('align-items', 'center', 'important');
    s.setProperty('flex', '0 0 auto', 'important');
    s.setProperty('box-sizing', 'border-box', 'important');
    s.setProperty('padding', '2px 12px', 'important');
    s.setProperty('margin-right', '8px', 'important');
    s.setProperty('border', '2px solid ' + LIME, 'important');
    s.setProperty('border-radius', '9px', 'important');
    s.setProperty('color', LIME, 'important');
    s.setProperty('font-size', '19px', 'important');
    s.setProperty('font-weight', '800', 'important');
    s.setProperty('line-height', '1.25', 'important');
    s.setProperty('letter-spacing', '0.01em', 'important');
    s.setProperty('white-space', 'nowrap', 'important');
    s.setProperty('direction', 'ltr', 'important');
    s.setProperty('unicode-bidi', 'isolate', 'important');
    s.setProperty('cursor', 'pointer', 'important');
    s.setProperty('user-select', 'none', 'important');
    el.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); refresh(); });
    return el;
  }

  function render() {
    if (!box) return;
    const text = label();
    if (box.textContent !== text) box.textContent = text;
    const tip = tooltip();
    if (box.title !== tip) box.title = tip;
  }

  // The Filter button of the project header (the toolbar is at the very top).
  function findFilterButton() {
    for (const b of document.querySelectorAll('button')) {
      if (b.textContent.trim() !== 'Filter') continue;
      if (b.getBoundingClientRect().top < 140) return b;
    }
    return null;
  }

  function removeBox() {
    document.querySelectorAll('[' + ATTR + ']').forEach((el) => el.remove());
    box = null;
  }

  function attach() {
    if (!enabled) return;
    const route = currentRoute();
    const key = route ? route.owner + '/' + route.slug : '';

    if (!route) { // left the project — drop the box and what we knew
      if (box || routeKey) { removeBox(); routeKey = ''; state = { status: 'idle', result: null, error: '' }; }
      return;
    }

    if (key !== routeKey) { // a different project: forget the old number
      routeKey = key;
      state = { status: 'idle', result: null, error: '' };
      removeBox();
      settle();
      refresh();
    }

    // Cheap exit for the common case: the box is still right where we put it.
    if (box && box.isConnected && box.nextElementSibling && /^Filter$/.test(box.nextElementSibling.textContent.trim())) return;

    const filter = findFilterButton();
    if (!filter) return; // header not drawn yet — the next tick tries again
    // The button sits in a wrapper that is the actual flex child of the toolbar.
    const anchor = filter.parentElement && filter.parentElement.parentElement && getComputedStyle(filter.parentElement.parentElement).display === 'flex'
      ? filter.parentElement
      : filter;

    if (box && box.isConnected && box.nextElementSibling === anchor) return;
    removeBox();
    box = makeBox();
    anchor.parentElement.insertBefore(box, anchor);
    render();
  }

  function scheduleAttach() {
    if (attachTimer) return;
    attachTimer = setTimeout(() => { attachTimer = null; attach(); }, 150);
  }

  /* ---------------- on / off ---------------- */

  function onTick() {
    if (!enabled) return;
    attach();
    if (Date.now() - rateAskedAt > RATE_REFRESH_MS) askForRate();
    if (currentRoute() && document.visibilityState === 'visible' && Date.now() - lastRefreshAt > REFRESH_MS) refresh();
  }

  function start() {
    if (!observer) {
      observer = new MutationObserver(scheduleAttach);
      observer.observe(document.documentElement, { childList: true, subtree: true });
    }
    if (!tick) tick = setInterval(onTick, TICK_MS);
    if (!rate) askForRate();
    attach();
  }

  function stop() {
    if (observer) { observer.disconnect(); observer = null; }
    if (tick) { clearInterval(tick); tick = null; }
    if (attachTimer) { clearTimeout(attachTimer); attachTimer = null; }
    if (eventTimer) { clearTimeout(eventTimer); eventTimer = null; }
    settle();
    removeBox();
    routeKey = '';
    state = { status: 'idle', result: null, error: '' };
  }

  function apply() { if (enabled) start(); else stop(); }

  chrome.storage.sync.get(DEFAULTS, (s) => {
    enabled = !!s.hfProjectCost;
    usdPerCredit = Number(s.hfCreditUsd) > 0 ? Number(s.hfCreditUsd) : DEFAULTS.hfCreditUsd;
    apply();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    if ('hfCreditUsd' in changes) {
      const v = Number(changes.hfCreditUsd.newValue);
      usdPerCredit = v > 0 ? v : DEFAULTS.hfCreditUsd;
      render();
    }
    if ('hfProjectCost' in changes) {
      enabled = !!changes.hfProjectCost.newValue;
      apply();
    }
  });
})();
