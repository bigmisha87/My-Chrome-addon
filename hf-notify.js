// Higgsfield render alert + render-time badges (extension side).
//
// ALERT — two detectors:
//
//   1. Network (hf-hook.js): the page's own server replies say a render job
//      we watched go from "in progress" to "finished". Precise and instant.
//      Its findings arrive here via window.postMessage. This is the layer
//      that rings the bell.
//
//   2. Visual fallback (this file): watches the page for progress markers —
//      a bare percent counter ("47%"), a progress bar, or a short
//      "Generating…" badge that lives a while and then goes away.
//      It runs in LOG-ONLY mode while the network layer is alive (it used
//      to beep on file uploads finishing — a progress bar is a progress
//      bar). It only rings the bell if the network hook failed to install,
//      so the feature still works if the site changes its internals.
//
// Every detection (rung or logged) is recorded by the background worker in
// a small diary (chrome.storage.local "hfEventLog") so false alarms can be
// diagnosed later.
//
// BADGES — "how long did this render take":
//
//   Every generated file is named hf_YYYYMMDD_HHMMSS_<id>… where the
//   timestamp is the moment the render STARTED (UTC). The file server
//   reports when the file was CREATED (= render finished) in a standard
//   header. Finish minus start = render duration — and this works for old
//   items too, not just new ones. Each gallery image/video gets a small
//   black 80%-opacity badge, top-right, white text. Toggled by
//   hfShowDuration; answers are cached in chrome.storage.local.

(() => {
  const COOLDOWN_MS = 5000;        // min gap between two alerts from this tab
  const MIN_RENDER_MS = 8000;      // progress must exist this long to count
  const CONFIRM_MS = 1500;         // re-check before declaring "it's gone"
  const PROCESS_GAP_MS = 400;      // min gap between DOM scans

  let lastReport = 0;
  let networkAlive = false;        // hf-hook.js said hello

  function send(msg) {
    try {
      chrome.runtime.sendMessage(msg);
    } catch (_) {
      // extension was reloaded/updated under us — nothing to do
    }
  }

  function report(status, via, extra) {
    const shadow = via === 'dom' && networkAlive; // log it, don't ring it
    const now = Date.now();
    if (!shadow) {
      if (now - lastReport < COOLDOWN_MS) return;
      lastReport = now;
    }
    send({ type: shadow ? 'HF_LOG_EVENT' : 'HF_RENDER_EVENT', status, via, ...extra });
  }

  /* ---- Layer 1: messages from the network hook (page world) ---------- */
  window.addEventListener('message', (ev) => {
    if (ev.source !== window) return;
    const d = ev.data;
    if (!d || d.__gdcHf !== true) return;
    if (d.status === 'alive') { networkAlive = true; return; }
    if (d.status === 'pending-list') {
      netPending = Array.isArray(d.jobs) ? d.jobs : [];
      if (liveTimer) applyLiveBadges();
      return;
    }
    if (d.status === 'done' || d.status === 'failed') {
      // Stopwatch-grade duration: Generate click -> "finished" arriving.
      // Recorded before anything else so the badge is right even if the
      // alert itself is muted.
      if (d.status === 'done' && d.jobId && d.durationSec > 2 && d.durationSec < 86400) {
        recordLiveDuration(String(d.jobId).toLowerCase(), d.durationSec);
      }
      report(d.status, 'network', { jobType: d.jobType || '', elapsedSec: d.elapsedSec || 0 });
    }
  });

  /* ---- Layer 2: visual fallback --------------------------------------- */
  // Bare percent ("47%") — the "60% OFF" banner has extra words so it never
  // matches. Keyword badges must be SHORT leaf text, so marketing sentences
  // that merely contain the word "generating" don't count.
  const PROGRESS_TEXT = /^\s*\d{1,3}\s*%\s*$/;
  const KEYWORD = /\b(generating|queued|processing|rendering)\b/i;
  const MAX_BADGE_LEN = 25;

  let confirmedCount = 0;   // progress markers currently on the page
  let firstSeenAt = 0;      // when the count first went above zero
  let lastMarkers = [];     // texts of the markers, for the diagnostics log
  let confirmTimer = null;
  let lastProcess = 0;

  function isVisible(el) {
    if (!el.isConnected) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  // The elements that say "something is rendering here". The alert layer only
  // cares how many there are; the live stopwatch needs the elements themselves
  // so it can find the tile each one belongs to.
  function collectProgressElements() {
    const found = [];

    document.querySelectorAll('[role="progressbar"]').forEach((el) => {
      if (isVisible(el)) found.push({ el, text: 'progressbar' });
    });

    // Leaf elements only (no element children) with short text.
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT, {
      acceptNode(el) {
        if (el.childElementCount !== 0) return NodeFilter.FILTER_SKIP;
        const tag = el.tagName;
        if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    while (walker.nextNode()) {
      const el = walker.currentNode;
      const text = el.textContent || '';
      if (text.length > MAX_BADGE_LEN + 5) continue;
      if (PROGRESS_TEXT.test(text) || (text.length <= MAX_BADGE_LEN && KEYWORD.test(text))) {
        if (isVisible(el)) found.push({ el, text: text.trim() });
      }
    }
    return found;
  }

  function collectProgressMarkers() {
    return collectProgressElements().map((m) => m.text);
  }

  function process() {
    const now = Date.now();
    if (now - lastProcess < PROCESS_GAP_MS) return;
    lastProcess = now;

    const markers = collectProgressMarkers();
    const count = markers.length;

    if (count > confirmedCount) {
      if (confirmedCount === 0) firstSeenAt = now;
      confirmedCount = count;
      lastMarkers = markers;
      if (confirmTimer) { clearTimeout(confirmTimer); confirmTimer = null; }
      return;
    }

    if (count < confirmedCount && !confirmTimer) {
      // Something disappeared — re-check shortly so a mid-repaint blip
      // (React swapping "47%" for "48%") doesn't ring the bell.
      confirmTimer = setTimeout(() => {
        confirmTimer = null;
        const recount = collectProgressMarkers().length;
        if (recount < confirmedCount) {
          const ranMs = Date.now() - firstSeenAt;
          const markersSeen = lastMarkers.slice(0, 5);
          confirmedCount = recount;
          if (recount === 0) firstSeenAt = 0;
          if (ranMs >= MIN_RENDER_MS) {
            report('done', 'dom', {
              elapsedSec: Math.round(ranMs / 1000),
              markers: markersSeen,
            });
          }
        } else {
          confirmedCount = recount;
        }
      }, CONFIRM_MS);
    }
  }

  /* ---- Render-time badges ---------------------------------------------
   *
   * Two accuracy levels per item, cached in chrome.storage.local:
   *   { e: seconds }  — EXACT: measured live, Generate click -> finished.
   *   plain number    — approximate: file-creation time minus file-name
   *                     start time. The site spends up to ~1 more minute on
   *                     checks before actually SHOWING the result, so this
   *                     runs short — shown with a "~" prefix.
   *   -1              — asked, no reliable answer; don't ask again.
   * A live measurement always overwrites an approximate one.
   * -------------------------------------------------------------------- */
  const FILE_RE = /hf_(\d{8})_(\d{6})_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;
  const BADGE_STYLE_ID = 'gdc-hf-dur-style';
  const MAX_HEAD_CONCURRENT = 3;
  const CACHE_KEY = 'hfDurCache';
  const CACHE_MAX = 3000;

  // Video-length badge (top-left, Higgsfield lime, bold): the length in
  // seconds is read from the video file's own header — a small ranged
  // download, answered once per item and then cached.
  const LEN_CACHE_KEY = 'hfLenCache';
  const VIDEO_HOST = 'https://d8j0ntlcm91z4.cloudfront.net'; // where renders live
  const MAX_LEN_CONCURRENT = 2;

  let showDuration = false;
  let durCache = null;            // { uuid: {e:sec} exact | sec approx | -1 }
  let lenCache = null;            // { uuid: seconds | -1 (not a video) }
  let cacheDirty = false;
  let cacheSaveTimer = null;
  let headActive = 0;
  const headQueue = [];
  const queuedIds = new Set();
  let lenActive = 0;
  const lenQueue = [];
  const queuedLenIds = new Set();
  const durBadged = new WeakMap();  // media element -> { uuid, badge }
  const lenBadged = new WeakMap();
  let badgeObserver = null;
  let badgeScanTimer = null;

  function ensureBadgeStyle() {
    if (document.getElementById(BADGE_STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = BADGE_STYLE_ID;
    style.textContent = `
      .gdc-hf-badge {
        position: absolute;
        top: 6px;
        z-index: 2147483645;
        background: rgba(0, 0, 0, 0.8);
        font: 11px/1 -apple-system, "Segoe UI", Roboto, Arial, sans-serif;
        font-variant-numeric: tabular-nums;
        padding: 5px 8px;
        border-radius: 5px;
        pointer-events: none;
        user-select: none;
        letter-spacing: 0.02em;
      }
      .gdc-hf-dur {
        right: var(--gdc-hf-dur-right, 6px);
        top: var(--gdc-hf-dur-top, 50px);
        color: #fff;
      }
      .gdc-hf-len {
        left: var(--gdc-hf-len-left, 6px);
        top: var(--gdc-hf-len-top, 50px);
        color: #d1fe17;
        font-weight: 700;
      }
      .gdc-hf-live {
        right: 6px;
        color: #d1fe17;
        font-weight: 700;
        border: 1px solid rgba(209, 254, 23, 0.45);
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  // The render-time badge (⏱) sits this many px from the top of its tile.
  // Controlled by the "Render-time badge height" slider in the popup so the
  // user can nudge it clear of whatever the gallery overlays on top.
  // Each badge's position is driven by a CSS variable the popup sliders write
  // to: --gdc-hf-dur-top/right for the white render-time badge (anchored to the
  // top-right corner) and --gdc-hf-len-top/left for the green length badge
  // (anchored to the top-left). Horizontal values are distance from the
  // anchored edge, so a bigger number pushes the badge inward.
  function applyBadgePos(prop, px, fallback) {
    const n = Number(px);
    document.documentElement.style.setProperty(
      prop,
      `${Number.isFinite(n) ? n : fallback}px`
    );
  }
  const applyDurTop = (px) => applyBadgePos('--gdc-hf-dur-top', px, 50);
  const applyDurRight = (px) => applyBadgePos('--gdc-hf-dur-right', px, 6);
  const applyLenTop = (px) => applyBadgePos('--gdc-hf-len-top', px, 50);
  const applyLenLeft = (px) => applyBadgePos('--gdc-hf-len-left', px, 6);

  function fmtDuration(sec) {
    sec = Math.round(sec);
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = String(sec % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
  }

  // hf_20260715_120124 → ms since epoch (the timestamp is UTC).
  function parseStart(dateStr, timeStr) {
    return Date.UTC(
      Number(dateStr.slice(0, 4)),
      Number(dateStr.slice(4, 6)) - 1,
      Number(dateStr.slice(6, 8)),
      Number(timeStr.slice(0, 2)),
      Number(timeStr.slice(2, 4)),
      Number(timeStr.slice(4, 6))
    );
  }

  // Gallery images go through a resizing proxy
  // (…/cdn-cgi/image/<params>/https://cdn.higgsfield.ai/…) — always query
  // the original file, its creation time is the render finish time.
  function originalUrl(src) {
    const inner = src.indexOf('/http');
    if (src.includes('/cdn-cgi/image/') && inner >= 0) return src.slice(inner + 1);
    return src;
  }

  function mediaSources(el) {
    // Poster (thumbnail) first: thumbnails live on the CDN that always
    // answers our timing question; raw video hosts sometimes refuse.
    const list = [];
    if (el.poster) list.push(el.poster);
    if (el.currentSrc) list.push(el.currentSrc);
    if (el.src) list.push(el.src);
    return list;
  }

  // Every render also has a thumbnail on cdn.higgsfield.ai with the same
  // file name — derive it as a fallback when the primary file blocks us.
  function thumbnailUrl(url) {
    const m = /^https:\/\/[^/]+(\/.+?)(?:_thumbnail)?\.[a-z0-9]+$/i.exec(url);
    if (!m) return null;
    const candidate = `https://cdn.higgsfield.ai${m[1]}_thumbnail.webp`;
    return candidate === url ? null : candidate;
  }

  function trimCache(cache) {
    const keys = Object.keys(cache);
    if (keys.length > CACHE_MAX) {
      // drop an arbitrary third — this is only a politeness cache
      for (let i = 0; i < keys.length / 3; i += 1) delete cache[keys[i]];
    }
  }

  function saveCacheSoon() {
    cacheDirty = true;
    if (cacheSaveTimer) return;
    cacheSaveTimer = setTimeout(() => {
      cacheSaveTimer = null;
      if (!cacheDirty || !durCache) return;
      cacheDirty = false;
      trimCache(durCache);
      trimCache(lenCache || {});
      try {
        chrome.storage.local.set({ [CACHE_KEY]: durCache, [LEN_CACHE_KEY]: lenCache || {} });
      } catch (_) {}
    }, 1200);
  }

  function pumpHeadQueue() {
    while (headActive < MAX_HEAD_CONCURRENT && headQueue.length) {
      const task = headQueue.shift();
      headActive += 1;
      lookupDuration(task).finally(() => {
        headActive -= 1;
        pumpHeadQueue();
      });
    }
  }

  function pumpLenQueue() {
    while (lenActive < MAX_LEN_CONCURRENT && lenQueue.length) {
      const task = lenQueue.shift();
      lenActive += 1;
      lookupLength(task).finally(() => {
        lenActive -= 1;
        pumpLenQueue();
      });
    }
  }

  /* Video length straight from the file's header ("mvhd" box: how many
   * ticks the movie lasts and how many ticks are one second). The header
   * usually sits at the END of these files, so we read the first 64 KB and
   * if needed the last 128 KB — never the whole video. */
  function findMvhd(buf) {
    const b = new Uint8Array(buf);
    const dv = new DataView(buf);
    for (let i = 0; i < b.length - 36; i += 1) {
      if (b[i] === 0x6d && b[i + 1] === 0x76 && b[i + 2] === 0x68 && b[i + 3] === 0x64) {
        const ver = dv.getUint8(i + 4);
        if (ver === 0) {
          const timescale = dv.getUint32(i + 16);
          const duration = dv.getUint32(i + 20);
          if (timescale > 0) return duration / timescale;
        } else if (ver === 1) {
          const timescale = dv.getUint32(i + 24);
          const hi = dv.getUint32(i + 28);
          const lo = dv.getUint32(i + 32);
          if (timescale > 0) return (hi * 4294967296 + lo) / timescale;
        }
      }
    }
    return null;
  }

  async function rangeParse(url, range) {
    const res = await fetch(url, { headers: { Range: range }, cache: 'no-store' });
    if (!res.ok) return null;
    return findMvhd(await res.arrayBuffer());
  }

  // The gallery shows a thumbnail; the actual video sits next to it under
  // the same file name. Try the render CDN first, then the thumbnail's own
  // host. Image items simply have no such .mp4 — one failed check, cached.
  function mp4Candidates(src) {
    try {
      const u = new URL(src);
      if (/\.mp4$/i.test(u.pathname)) return [src];
      if (!/_thumbnail\.[a-z0-9]+$/i.test(u.pathname)) return [];
      const path = u.pathname.replace(/_thumbnail\.[a-z0-9]+$/i, '.mp4');
      const list = [`${VIDEO_HOST}${path}`];
      const sameHost = `${u.origin}${path}`;
      if (!list.includes(sameHost)) list.push(sameHost);
      return list;
    } catch (_) {
      return [];
    }
  }

  async function lookupLength({ uuid, candidates }) {
    let seconds = -1;
    for (const url of candidates) {
      try {
        const head = await fetch(url, { method: 'HEAD', cache: 'no-store' });
        if (!head.ok || !(head.headers.get('content-type') || '').includes('video')) continue;
        let dur = await rangeParse(url, 'bytes=0-65535');
        if (dur == null) dur = await rangeParse(url, 'bytes=-131072');
        if (dur != null && dur > 0.2 && dur < 7200) {
          seconds = Math.round(dur);
          break;
        }
      } catch (_) {}
    }
    lenCache[uuid] = seconds;
    queuedLenIds.delete(uuid);
    saveCacheSoon();
    if (seconds > 0) applyBadges();
  }

  async function headLastModified(url) {
    try {
      // no-store: gallery images already sit in the browser cache WITHOUT
      // permission headers (they were loaded as plain <img>), and answering
      // from that cache makes the request fail. Always ask the server.
      const res = await fetch(url, { method: 'HEAD', cache: 'no-store' });
      if (res.ok) return res.headers.get('last-modified');
    } catch (_) {}
    return null;
  }

  async function lookupDuration({ uuid, url, startMs }) {
    let seconds = -1;
    let lm = await headLastModified(url);
    if (!lm) {
      const fallback = thumbnailUrl(url);
      if (fallback) lm = await headLastModified(fallback);
    }
    if (lm) {
      const dur = (Date.parse(lm) - startMs) / 1000;
      // Sanity: renders take between a few seconds and a day. Anything
      // else means the file was re-uploaded or the clock story is off.
      if (isFinite(dur) && dur > 2 && dur < 86400) seconds = Math.round(dur);
    }
    // A live (exact) measurement may have landed while we were asking the
    // file server — never downgrade it to an estimate.
    const existing = durCache[uuid];
    if (!(existing && typeof existing === 'object' && existing.e)) {
      durCache[uuid] = seconds;
    }
    queuedIds.delete(uuid);
    saveCacheSoon();
    if (seconds > 0) applyBadges();
  }

  function recordLiveDuration(uuid, seconds) {
    if (!durCache) return;
    durCache[uuid] = { e: seconds };
    saveCacheSoon();
    applyBadges();
  }

  // -> { seconds, exact } or null when the item is known to have no answer.
  function cacheEntry(uuid) {
    const v = durCache[uuid];
    if (v === undefined) return undefined;
    if (v && typeof v === 'object' && v.e > 0) return { seconds: v.e, exact: true };
    if (typeof v === 'number' && v > 0) return { seconds: v, exact: false };
    return null;
  }

  function placeBadge(el, uuid, className, text, registry) {
    let rec = registry.get(el);
    // isConnected: after the toggle was switched off the badge was removed
    // from the page but the record survived — without this check, switching
    // the toggle back on would silently re-text a badge nobody can see.
    if (rec && rec.uuid === uuid && rec.badge.isConnected) {
      if (rec.badge.textContent !== text) rec.badge.textContent = text;
      return;
    }
    if (rec) rec.badge.remove();

    const parent = el.parentElement;
    if (!parent) return;
    if (getComputedStyle(parent).position === 'static') {
      parent.style.position = 'relative';
    }
    const badge = document.createElement('div');
    badge.className = `gdc-hf-badge ${className}`;
    badge.textContent = text;
    parent.appendChild(badge);
    registry.set(el, { uuid, badge });
  }

  function applyBadges() {
    if (!showDuration || !durCache || !document.body) return;
    ensureBadgeStyle();

    document.querySelectorAll('img, video').forEach((el) => {
      // Tiny thumbnails (avatars, icons) don't need a badge.
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && (rect.width < 90 || rect.height < 60)) return;

      for (const src of mediaSources(el)) {
        // Match on the URL's real path only. Some tiles (audio & co.) point
        // at signed proxy URLs that carry the file name inside their query
        // string — the timing answer for those reflects the proxy, not the
        // render, and produced wildly wrong badges. Verified live.
        const clean = originalUrl(src);
        let m = null;
        try {
          m = FILE_RE.exec(new URL(clean).pathname);
        } catch (_) {}
        if (!m) continue;
        const uuid = m[3].toLowerCase();

        // Render time (top-right, white).
        const entry = cacheEntry(uuid);
        if (entry === undefined) {
          if (!queuedIds.has(uuid)) {
            queuedIds.add(uuid);
            headQueue.push({ uuid, url: clean, startMs: parseStart(m[1], m[2]) });
            pumpHeadQueue();
          }
        } else if (entry) {
          placeBadge(el, uuid, 'gdc-hf-dur', `⏱ ${entry.exact ? '' : '~'}${fmtDuration(entry.seconds)}`, durBadged);
        }

        // Video length in seconds (top-left, lime, bold).
        const len = lenCache[uuid];
        if (len === undefined) {
          // A playing <video> tile answers for free, no download needed.
          if (el.tagName === 'VIDEO' && isFinite(el.duration) && el.duration > 0.2) {
            lenCache[uuid] = Math.round(el.duration);
            saveCacheSoon();
            placeBadge(el, uuid, 'gdc-hf-len', `${lenCache[uuid]}s`, lenBadged);
          } else if (!queuedLenIds.has(uuid)) {
            const candidates = mp4Candidates(clean);
            if (candidates.length) {
              queuedLenIds.add(uuid);
              lenQueue.push({ uuid, candidates });
              pumpLenQueue();
            }
          }
        } else if (len > 0) {
          placeBadge(el, uuid, 'gdc-hf-len', `${len}s`, lenBadged);
        }
        return;
      }
    });
  }

  // Only the finished-render badges — the live stopwatch has its own toggle
  // and its own switch-off path, and it shares this stylesheet.
  function removeAllBadges() {
    document.querySelectorAll('.gdc-hf-dur, .gdc-hf-len').forEach((b) => b.remove());
  }

  function scheduleBadgeScan() {
    if (badgeScanTimer) return;
    badgeScanTimer = setTimeout(() => {
      badgeScanTimer = null;
      applyBadges();
    }, 400);
  }

  function setShowDuration(on) {
    if (on === showDuration) return;
    showDuration = on;
    if (on) {
      if (durCache) applyBadges();
    } else {
      removeAllBadges();
    }
  }

  /* ---- Live stopwatch on items still rendering -------------------------
   *
   * A tile counts as "rendering" while it holds a progress marker (the same
   * markers the alert's visual layer looks for). The clock it counts from:
   *
   *   exact — the tile appeared while we were watching, so we saw the render
   *           start. This is the normal case: click Generate, watch it go.
   *   ~     — the tile was ALREADY rendering when the page opened, so all we
   *           honestly know is "at least this long". Shown with a "~", same
   *           as the finished-render badges.
   *
   * The network layer overrules both whenever there is no doubt about which
   * job is which tile — one of each, or a whole batch started in the same
   * moment — because the server knows the real start time and we are only
   * guessing. Such a correction may only ever move a clock BACK, never
   * forward, so the number on screen can't fall.
   *
   * A stopwatch must never restart mid-render, and the tile ELEMENT is not
   * something we can hold on to: the site rebuilds it as the render moves on
   * ("Generating" -> a percent counter -> a progress bar), and each rebuild
   * is a brand-new element. So a render is identified by WHERE it sits in the
   * page's layout, and a record outlives both the element and a marker that
   * blinks out for a moment mid-swap. Tiles that moved are matched back to
   * their clocks closest-first, so a gallery that re-flows under a running
   * render doesn't cost it its clock either.
   * -------------------------------------------------------------------- */
  const TICK_MS = 1000;
  const MIN_TILE_W = 90;
  const MIN_TILE_H = 60;
  const LOST_GRACE_MS = 2500; // no marker for this long = actually finished
  // Tiles that turn up in the first moments after we start watching may well
  // have been rendering already — the page just hadn't drawn them yet. Only
  // tiles that appear after this window did we truly see start.
  const BOOT_GRACE_MS = 5000;

  let liveTimer = false;
  let liveTick = null;
  let liveScanTimer = null;
  let liveScans = 0;
  let watchingSince = 0;
  let netPending = [];         // [{id, createdAt}] straight from hf-hook.js
  // tile element -> { startMs, exact, badge, pos, lostAt }
  const liveTiles = new Map();

  // Walk up from the progress marker to the tile it decorates: the first
  // ancestor big enough to be a real gallery item.
  function tileFor(el) {
    let node = el;
    for (let i = 0; i < 8 && node && node !== document.body; i += 1) {
      const r = node.getBoundingClientRect();
      if (r.width >= MIN_TILE_W && r.height >= MIN_TILE_H) return node;
      node = node.parentElement;
    }
    return null;
  }

  function liveText(rec) {
    const sec = Math.max(0, Math.round((Date.now() - rec.startMs) / 1000));
    return `⏳ ${rec.exact ? '' : '~'}${fmtDuration(sec)}`;
  }

  // Where the tile sits in the page's LAYOUT — a spot no scrolling can move.
  //
  // This was measured from the viewport plus window.scrollY, which sounds like
  // the same thing and isn't. Higgsfield's window never scrolls at all: the
  // gallery scrolls inside its own box, so window.scrollY sits at 0 for ever
  // while the tiles slide hundreds of pixels past it. A tile that had only
  // been scrolled therefore read as a tile somewhere else entirely — measured
  // on the live site, scrolling the gallery by 900px moved a tile's "page
  // position" by the full 900, thirty times the distance at which two
  // readings still count as the same tile. Its clock was disowned and a fresh
  // one started at zero. That is the restarting-for-no-reason.
  //
  // Adding the offsets up reads the position out of the layout instead, and
  // the layout doesn't move when you scroll. Same measurement after the same
  // 900px scroll: moved 0px.
  function spot(el) {
    let x = 0;
    let y = 0;
    let node = el;
    for (let i = 0; node && i < 40; i += 1) {
      x += node.offsetLeft;
      y += node.offsetTop;
      node = node.offsetParent;
    }
    return { x: x + el.offsetWidth / 2, y: y + el.offsetHeight / 2 };
  }

  function showBadge(tile, rec) {
    if (!rec.badge) {
      rec.badge = document.createElement('div');
      rec.badge.className = 'gdc-hf-badge gdc-hf-live';
    }
    if (rec.badge.parentElement !== tile) {
      if (getComputedStyle(tile).position === 'static') tile.style.position = 'relative';
      tile.appendChild(rec.badge);
    }
    rec.badge.textContent = liveText(rec);
  }

  function applyLiveBadges() {
    if (!liveTimer || !document.body) return;
    ensureBadgeStyle();
    const now = Date.now();

    // Which tiles are rendering right now. One tile can hold several markers
    // at once (a bar AND a percent), and they don't always resolve to the
    // same ancestor — so drop any candidate that overlaps one already found.
    const tiles = [];
    for (const { el } of collectProgressElements()) {
      const tile = tileFor(el);
      if (!tile) continue;
      if (tiles.some((t) => t === tile || t.contains(tile) || tile.contains(t))) continue;
      tiles.push(tile);
    }

    // Hand every running clock back to the tile it belongs to. Between one
    // look and the next, three things can have happened to a tile that is
    // still rendering: nothing at all (same element — the easy case), the
    // site rebuilt it as the render moved on (new element, same place), or
    // the gallery re-flowed and it moved (new element, new place).
    //
    // Same element first, and those clocks are spoken for before anything
    // else can take them: a clock on a tile that is rendering right now must
    // never be handed to a different tile.
    const claimed = new Set();
    const needy = [];
    for (const tile of tiles) {
      const rec = liveTiles.get(tile);
      if (rec) claimed.add(rec);
      else needy.push(tile);
    }

    // Then the ones that changed. Only a rebuild that hadn't moved more than
    // a hair used to be recognised, so anything that shifted the gallery — a
    // render finishing and pulling the rest up a row, a new one appearing
    // above them — looked like a stranger and lost its clock. Now every tile
    // without a clock and every clock without a tile are laid side by side
    // and paired off closest-first: a tile that moved finds its own clock
    // again however far it travelled, and only a tile still left over once
    // the clocks run out — a render we really are seeing start — begins at
    // zero.
    if (needy.length) {
      const spare = [];
      for (const [oldTile, rec] of liveTiles) {
        if (!claimed.has(rec)) spare.push({ oldTile, rec });
      }
      const pairs = [];
      for (const tile of needy) {
        const p = spot(tile);
        for (const s of spare) {
          pairs.push({ tile, s, gap: Math.hypot(s.rec.pos.x - p.x, s.rec.pos.y - p.y) });
        }
      }
      pairs.sort((a, b) => a.gap - b.gap);
      const settled = new Set();
      for (const { tile, s } of pairs) {
        if (settled.has(tile) || claimed.has(s.rec)) continue;
        liveTiles.delete(s.oldTile);
        liveTiles.set(tile, s.rec);
        claimed.add(s.rec);
        settled.add(tile);
      }
    }

    for (const tile of tiles) {
      let rec = liveTiles.get(tile);
      if (!rec) {
        rec = { startMs: now, exact: now - watchingSince > BOOT_GRACE_MS };
        liveTiles.set(tile, rec);
        claimed.add(rec);
      }
      rec.lostAt = 0;
      rec.pos = spot(tile);
      showBadge(tile, rec);
    }

    // The server knows when each render really began; watching the page can
    // only guess. Take the server's word whenever there is no doubt about
    // which is which: one tile and one job, or — pressing Generate on a batch,
    // which is the everyday case — as many tiles as jobs, all started in the
    // same moment.
    //
    // A correction may only ever move a clock BACK. Whatever we work out by
    // watching can only be late (we can't see a render start before it
    // appears), never early, so an earlier time from the server is always the
    // truer one — and a clock can never be nudged forward into showing less
    // than it showed a second ago.
    const started = netPending.map((j) => j.createdAt).filter((c) => c > 0);
    const allKnown = started.length === netPending.length && started.length === tiles.length;
    const together = allKnown && Math.max(...started) - Math.min(...started) <= 2;
    if (tiles.length && together) {
      const trueStart = Math.min(...started) * 1000;
      for (const tile of tiles) {
        const rec = liveTiles.get(tile);
        if (!rec) continue;
        if (trueStart < rec.startMs) rec.startMs = trueStart;
        rec.exact = true;
        if (rec.badge) rec.badge.textContent = liveText(rec);
      }
    }

    for (const [tile, rec] of liveTiles) {
      if (claimed.has(rec)) continue;
      // Markers blink out for a moment while the site swaps one for another —
      // don't call it finished until it has really stayed away.
      if (!rec.lostAt) {
        rec.lostAt = now;
        continue;
      }
      if (now - rec.lostAt < LOST_GRACE_MS) continue;
      rec.badge.remove();
      liveTiles.delete(tile);
    }
  }

  // A rendering page mutates constantly (the percent counter alone ticks
  // several times a second) — coalesce those into one scan.
  function scheduleLiveScan() {
    if (liveScanTimer) return;
    liveScanTimer = setTimeout(() => {
      liveScanTimer = null;
      applyLiveBadges();
    }, 400);
  }

  function tickLive() {
    liveScans += 1;
    // Re-scan every other tick as a safety net; the observer catches the rest.
    if (liveScans % 2 === 0) applyLiveBadges();
    // A record in its grace period is on its way out — freeze it rather than
    // count seconds onto a render that has very likely already finished.
    for (const rec of liveTiles.values()) {
      if (!rec.lostAt && rec.badge) rec.badge.textContent = liveText(rec);
    }
  }

  function setLiveTimer(on) {
    if (on === liveTimer) return;
    liveTimer = on;
    if (on) {
      // Whatever is already rendering when the switch flips started before we
      // were looking — those must read as "~", not exact.
      watchingSince = Date.now();
      if (!liveTick) liveTick = setInterval(tickLive, TICK_MS);
      applyLiveBadges();
      return;
    }
    if (liveTick) {
      clearInterval(liveTick);
      liveTick = null;
    }
    for (const rec of liveTiles.values()) rec.badge?.remove();
    liveTiles.clear();
  }

  /* ---- Boot ------------------------------------------------------------ */
  function startWatching() {
    if (!document.body) return;
    process();
    applyBadges();
    applyLiveBadges();
    // One observer drives both features. MutationObserver keeps firing in
    // background tabs (timers get throttled there, but DOM-change callbacks
    // don't), so alert detection works while the user is on another tab —
    // exactly the scenario the alert exists for.
    const observer = new MutationObserver(() => {
      process();
      if (showDuration) scheduleBadgeScan();
      if (liveTimer) scheduleLiveScan();
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      // Gallery tiles load lazily while scrolling: the tile element already
      // exists and only its src/poster gets filled in later.
      attributes: true,
      attributeFilter: ['src', 'poster'],
    });
  }

  chrome.storage.sync.get(
    {
      hfShowDuration: true,
      hfLiveTimer: true,
      hfDurTop: 50,
      hfDurRight: 6,
      hfLenTop: 50,
      hfLenLeft: 6,
    },
    (s) => {
    showDuration = !!s.hfShowDuration;
    setLiveTimer(!!s.hfLiveTimer);
    applyDurTop(s.hfDurTop);
    applyDurRight(s.hfDurRight);
    applyLenTop(s.hfLenTop);
    applyLenLeft(s.hfLenLeft);
    chrome.storage.local.get([CACHE_KEY, LEN_CACHE_KEY], (loc) => {
      durCache = loc[CACHE_KEY] || {};
      lenCache = loc[LEN_CACHE_KEY] || {};
      if (document.body) applyBadges();
    });
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    if ('hfShowDuration' in changes) setShowDuration(!!changes.hfShowDuration.newValue);
    if ('hfLiveTimer' in changes) setLiveTimer(!!changes.hfLiveTimer.newValue);
    if ('hfDurTop' in changes) applyDurTop(changes.hfDurTop.newValue);
    if ('hfDurRight' in changes) applyDurRight(changes.hfDurRight.newValue);
    if ('hfLenTop' in changes) applyLenTop(changes.hfLenTop.newValue);
    if ('hfLenLeft' in changes) applyLenLeft(changes.hfLenLeft.newValue);
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startWatching, { once: true });
  } else {
    startWatching();
  }
})();
