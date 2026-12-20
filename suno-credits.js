/* Misha Tools — Suno credits + downloads in the sidebar
 *
 * Suno only shows "Credits Remaining" and "Downloads Remaining" on the
 * account page. This puts both numbers in the left navigation bar, right under
 * the profile row, on every Suno page, drawn with the site's own colours and
 * row metrics so it reads as part of the site.
 *
 * WHERE THE NUMBERS COME FROM: the same call the account page itself makes,
 * /api/billing/info/. It is authorised by the login cookie (`__session`) that
 * Suno's page already keeps fresh, so nothing is asked of you and nothing
 * leaves the browser except that one request to Suno's own server.
 *
 *   credits   = total_credits_left
 *   downloads = plan limit - used + extra bought (matches the account page)
 *   plan date = renews_on while the plan auto-renews ("Renews"); once it is
 *               cancelled Suno drops renews_on, and last_subscription_period_end
 *               is the day it stops ("Ends"). Shown as DD.MM.YYYY.
 *
 * WHERE IT GOES: Suno's markup has no stable ids, so the profile row is found
 * by position (last item of the main nav group) and the block is inserted
 * right after it.
 * Suno re-renders that sidebar when you navigate, so a light observer puts the
 * block back whenever it goes missing.
 */
(() => {
  const NODE_ID = 'mt-suno-credits';
  const STYLE_ID = 'mt-suno-credits-style';
  const API = 'https://studio-api-prod.suno.com/api/billing/info/';
  const REFRESH_MS = 20000;

  const DEFAULTS = { sunoCredits: true };

  let enabled = false;
  let data = null;            // { credits, downloads, sub } once the first fetch lands
  let timer = null;
  let observer = null;
  let placing = false;

  const ICON_CREDITS = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M13.5 2 5 13.2h5.6L9.5 22 19 10.2h-5.7z"/></svg>';
  const ICON_PLAN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="15" rx="2.5"/><path d="M3.5 10h17"/><path d="M8 3v4"/><path d="M16 3v4"/></svg>';
  const ICON_DOWNLOADS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11"/><path d="m7 11 5 5 5-5"/><path d="M5 20h14"/></svg>';

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    // Same metrics as Suno's own nav rows: 14px / weight 500, 18px icon, 12px
    // gap, 16px side padding. Colours come from Suno's variables, so a theme
    // change on their side carries over.
    style.textContent = `
#${NODE_ID} { display: flex; flex-direction: column; gap: 1px; margin-top: 4px; }
#${NODE_ID} .mt-sc-row {
  display: flex; align-items: center; gap: 12px;
  padding: 4px 16px; min-height: 36px;
  font: 500 14px/32px "Neue Montreal", ui-sans-serif, system-ui, sans-serif;
  color: var(--color-foreground-tertiary, #a3a3a3);
  white-space: nowrap; overflow: hidden; cursor: default;
}
#${NODE_ID} .mt-sc-row[hidden] { display: none; }
#${NODE_ID} .mt-sc-ico { width: 18px; height: 18px; flex: none; display: block; }
#${NODE_ID} .mt-sc-ico svg { width: 100%; height: 100%; display: block; }
#${NODE_ID} .mt-sc-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
#${NODE_ID} .mt-sc-val {
  color: var(--color-foreground-primary, #f7f4ef);
  font-variant-numeric: tabular-nums;
}
/* Collapsed sidebar: icon with the number tucked underneath. */
[data-collapsed="true"] #${NODE_ID} .mt-sc-row {
  flex-direction: column; justify-content: center; gap: 0;
  padding: 4px 0; min-height: 0;
  line-height: 1;
}
[data-collapsed="true"] #${NODE_ID} .mt-sc-label { display: none; }
[data-collapsed="true"] #${NODE_ID} .mt-sc-val { font-size: 11px; margin-top: 3px; }
/* The plan date is too wide for the collapsed bar: show DD.MM there. */
#${NODE_ID} .mt-sc-short { display: none; }
[data-collapsed="true"] #${NODE_ID} .mt-sc-full { display: none; }
[data-collapsed="true"] #${NODE_ID} .mt-sc-short { display: inline; }
`;
    (document.head || document.documentElement).appendChild(style);
  }

  function row(kind, label, icon) {
    const el = document.createElement('div');
    el.className = 'mt-sc-row';
    el.dataset.kind = kind;
    el.innerHTML = `<span class="mt-sc-ico">${icon}</span>`
      + `<span class="mt-sc-label">${label}</span>`
      + '<span class="mt-sc-val">…</span>';
    return el;
  }

  function buildNode() {
    const node = document.createElement('div');
    node.id = NODE_ID;
    node.appendChild(row('credits', 'Credits', ICON_CREDITS));
    node.appendChild(row('downloads', 'Downloads', ICON_DOWNLOADS));
    node.appendChild(row('plan', 'Renews', ICON_PLAN));
    return node;
  }

  function render() {
    const node = document.getElementById(NODE_ID);
    if (!node) return;
    const set = (kind, label, value) => {
      const r = node.querySelector(`[data-kind="${kind}"]`);
      if (!r) return;
      r.hidden = value == null && data != null;
      r.querySelector('.mt-sc-val').textContent = value == null ? '…' : String(value);
      r.title = `${label} remaining`;
    };
    set('credits', 'Credits', data && data.credits);
    set('downloads', 'Downloads', data && data.downloads);
    renderPlan(node);
  }

  const pad = (n) => String(n).padStart(2, '0');

  // Day first, zero padded, in your own time zone: 21.04.2027.
  function formatDate(d) {
    return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}`;
  }

  function renderPlan(node) {
    const r = node.querySelector('[data-kind="plan"]');
    if (!r) return;
    const sub = data && data.sub;
    // No paid plan (free account), or the numbers have not landed yet.
    r.hidden = data != null && !sub;
    if (!sub) return;
    const d = sub.date;
    r.querySelector('.mt-sc-label').textContent = sub.renews ? 'Renews' : 'Ends';
    const val = r.querySelector('.mt-sc-val');
    val.innerHTML = '';
    const full = document.createElement('span');
    full.className = 'mt-sc-full';
    full.textContent = formatDate(d);
    const short = document.createElement('span');
    short.className = 'mt-sc-short';
    short.textContent = `${pad(d.getDate())}.${pad(d.getMonth() + 1)}`;
    val.append(full, short);
    const days = Math.max(0, Math.ceil((d - Date.now()) / 86400000));
    const kind = sub.period === 'year' ? 'Yearly' : sub.period === 'month' ? 'Monthly' : '';
    r.title = [
      sub.plan ? `${sub.plan}${kind ? ` · ${kind}` : ''}` : kind,
      `${sub.renews ? 'Renews' : 'Ends'} on ${formatDate(d)} · ${days} days left`,
    ].filter(Boolean).join('\n');
  }

  // Which day the paid plan renews or stops, from the same billing answer.
  function readPlan(j) {
    if (!j.is_active) return null;
    const plan = j.plan && j.plan.name;
    if (plan && /free/i.test(plan)) return null;
    const renewing = j.renews_on ? new Date(j.renews_on) : null;
    if (renewing && !isNaN(renewing)) {
      return { date: renewing, renews: true, period: j.period, plan };
    }
    const end = j.last_subscription_period_end ? new Date(j.last_subscription_period_end) : null;
    if (end && !isNaN(end)) return { date: end, renews: false, period: j.period, plan };
    return null;
  }

  // The profile row is the last item of the main nav group (Home, Explore,
  // Create, Studio, Library, <you>). Its classes change when the sidebar is
  // collapsed, so it is found by position instead: the group is whatever
  // contains the Home link, and the profile row is its last <div> (the other
  // items are links). Returns null when you are logged out and there is none.
  // The Suno logo above the menu also links to /discover (since Dec 2026), so
  // the group is the parent of a /discover link that sits next to /create.
  function findProfileRow() {
    const sidebar = document.querySelector('[class*="group/sidebar"]');
    if (!sidebar) return null;
    const group = [...sidebar.querySelectorAll('a[href="/discover"]')]
      .map((a) => a.parentElement)
      .find((p) => p && p.querySelector(':scope > a[href="/create"]'));
    if (!group) return null;
    const items = [...group.children].filter((el) => el.id !== NODE_ID);
    const last = items[items.length - 1];
    return last && last.tagName === 'DIV' ? last : null;
  }

  // Put the block right after the profile row. Returns quietly if Suno's
  // sidebar is not on screen yet — the observer will call us again.
  function place() {
    if (!enabled || placing) return;
    const profile = findProfileRow();
    const existing = document.getElementById(NODE_ID);
    if (!profile) {
      if (existing) existing.remove();
      return;
    }
    if (existing && existing.previousElementSibling === profile) return;

    placing = true;
    try {
      ensureStyle();
      const node = existing || buildNode();
      profile.after(node);
      render();
    } finally {
      placing = false;
    }
  }

  function readToken() {
    const m = document.cookie.match(/(?:^|;\s*)__session=([^;]+)/);
    return m ? m[1] : '';
  }

  function readDeviceId() {
    const m = document.cookie.match(/(?:^|;\s*)suno_device_id=([^;]+)/);
    return m ? m[1] : '';
  }

  async function refresh() {
    if (!enabled || document.hidden) return;
    const token = readToken();
    if (!token) return;
    try {
      const headers = { Authorization: `Bearer ${token}` };
      const device = readDeviceId();
      if (device) headers['device-id'] = device;
      const res = await fetch(API, { headers });
      // A 401 just means the login token is between refreshes — keep showing
      // the last numbers and try again on the next tick.
      if (!res.ok) return;
      const j = await res.json();
      if (typeof j.total_credits_left !== 'number') return;

      let downloads = null;
      const d = j.download_usage;
      if (d && typeof d.current_period_downloads_limit === 'number') {
        downloads = Math.max(0,
          d.current_period_downloads_limit
          - (d.current_period_downloads_used || 0)
          + (d.additional_download_remaining || 0));
      }
      data = { credits: j.total_credits_left, downloads, sub: readPlan(j) };
      render();
    } catch (e) {
      /* offline or Suno hiccup: keep the last numbers */
    }
  }

  function start() {
    enabled = true;
    place();
    if (!observer) {
      let queued = false;
      observer = new MutationObserver(() => {
        if (queued) return;
        queued = true;
        requestAnimationFrame(() => { queued = false; place(); });
      });
      observer.observe(document.documentElement, { childList: true, subtree: true });
    }
    if (!timer) timer = setInterval(refresh, REFRESH_MS);
    refresh();
  }

  function stop() {
    enabled = false;
    if (observer) { observer.disconnect(); observer = null; }
    if (timer) { clearInterval(timer); timer = null; }
    const node = document.getElementById(NODE_ID);
    if (node) node.remove();
    const style = document.getElementById(STYLE_ID);
    if (style) style.remove();
  }

  function apply(s) {
    if (s.sunoCredits) { if (!enabled) start(); } else if (enabled) stop();
  }

  // Coming back to the tab (or switching on) should not wait for the next tick.
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });

  chrome.storage.sync.get(DEFAULTS, apply);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync' && changes.sunoCredits) apply({ sunoCredits: changes.sunoCredits.newValue !== false });
  });
})();
