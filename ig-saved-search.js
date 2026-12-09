/* Misha Tools — Instagram: search box on your Saved pages
 *
 * Instagram has no way to search what you saved. This adds a search box at
 * the top of the main Saved page, of "All posts", and of every collection.
 * Typing shows matching posts right under the box, newest saved first.
 *
 * WHAT IS SEARCHED: the caption, the author's username and display name,
 * Instagram's own description of the picture (it often includes the text
 * written on the image: "May be an image of text that says ..."), the
 * location and the music title. All words you type must appear, in any order,
 * ignoring upper/lower case and Hebrew vowel marks.
 *
 * WHERE THE DATA COMES FROM: the same list Instagram's Saved page reads as you
 * scroll it (21 posts per request). The first visit reads the whole list once,
 * one request every 1.5 seconds (about 2 minutes for 600 posts), and keeps it
 * in this browser. Search already works on whatever was read so far. Later
 * visits only read the top of the list until they reach posts already known,
 * so new saves show up at once. Every 3 days the whole list is read again so
 * posts you unsaved drop out. If Instagram refuses a request, reading stops
 * and resumes on the next visit. Nothing is ever changed on Instagram.
 *
 * IN A COLLECTION: each saved post tells which collections it is in, so the
 * search is limited to the open collection, with a switch to search
 * everything instead.
 *
 * PICTURES: result thumbnails use instagram.com/p/<code>/media/, which always
 * redirects to a current image — stored picture links would expire in days.
 */
(() => {
  const DEFAULTS = { igSavedSearch: true };
  const APP_ID = '936619743392459';
  const DB_NAME = 'mt-ig-saved';
  const PAGE_DELAY = 1500;
  const FULL_EVERY = 3 * 24 * 3600 * 1000;
  const QUICK_MAX_PAGES = 10;
  const SHOW_STEP = 36;
  const BAR_ID = 'mt-igs';
  const STYLE_ID = 'mt-igs-style';
  const SAVED_PATH = /^\/([^/]+)\/saved\/(?:all-posts\/|[^/]+\/(\d+)\/)?$/;
  const TILE = /\/(?:p|reel)\/[^/]+\/?$|\/saved\/[^/]+\/(?:\d+\/)?$/;

  let enabled = false;
  let tick = null;
  let bar = null;
  let ui = {};
  let posts = [];            // every saved post read so far, in memory
  let loaded = false;
  let syncing = false;
  let syncedThisLoad = false;
  let page = null;           // { collection } of the Saved page on screen
  let scopeAll = false;
  let shown = SHOW_STEP;
  let statusMsg = '';

  /* ---------- Text matching ---------- */

  const norm = (s) => (s || '').normalize('NFKD').replace(/[̀-֑ͯ-ׇ]/g, '').toLowerCase();
  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  function withHay(p) {
    p.hay = norm([p.user, p.name, p.caption, p.alt, p.place, p.music].join('\n'));
    return p;
  }

  function toRecord(m, seq, seen) {
    const alts = [m.accessibility_caption, ...(m.carousel_media || []).map((c) => c.accessibility_caption)].filter(Boolean);
    const clip = m.clips_metadata || {};
    const song = clip.music_info && clip.music_info.music_asset_info;
    const sound = clip.original_sound_info;
    const music = song ? `${song.title || ''} ${song.display_artist || ''}` : (sound && sound.original_audio_title) || '';
    return {
      code: m.code,
      user: (m.user && m.user.username) || '',
      name: (m.user && m.user.full_name) || '',
      caption: (m.caption && m.caption.text) || '',
      alt: [...new Set(alts)].join('\n'),
      place: (m.location && m.location.name) || '',
      music: music.trim(),
      cols: (m.saved_collection_ids || []).map(String),
      kind: m.media_type === 2 ? 'video' : m.media_type === 8 ? 'carousel' : 'photo',
      seq,
      seen,
    };
  }

  /* ---------- Storage (IndexedDB on instagram.com, only this extension uses it) ---------- */

  let dbp = null;
  function db() {
    if (!dbp) {
      dbp = new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          req.result.createObjectStore('posts', { keyPath: 'code' });
          req.result.createObjectStore('meta');
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return dbp;
  }

  async function run(store, mode, fn) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const tx = d.transaction(store, mode);
      const out = fn(tx.objectStore(store));
      tx.oncomplete = () => resolve(out && 'result' in out ? out.result : undefined);
      tx.onerror = () => reject(tx.error);
    });
  }

  const allPosts = () => run('posts', 'readonly', (s) => s.getAll());
  const putPosts = (recs) => run('posts', 'readwrite', (s) => { recs.forEach((r) => s.put(r)); });
  const getState = () => run('meta', 'readonly', (s) => s.get('state'));
  const setState = (v) => run('meta', 'readwrite', (s) => { s.put(v, 'state'); });

  async function dropUnseen(since) {
    const stale = posts.filter((p) => p.seen < since).map((p) => p.code);
    if (stale.length) await run('posts', 'readwrite', (s) => { stale.forEach((c) => s.delete(c)); });
  }

  async function loadPosts() {
    const recs = await allPosts();
    posts = recs.map(withHay);
    loaded = true;
  }

  function mergePosts(recs) {
    const byCode = new Map(posts.map((p) => [p.code, p]));
    recs.forEach((r) => byCode.set(r.code, withHay(r)));
    posts = [...byCode.values()];
  }

  /* ---------- Reading the saved list from Instagram ---------- */

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function fetchPage(maxId) {
    const url = '/api/v1/feed/saved/posts/' + (maxId ? '?max_id=' + encodeURIComponent(maxId) : '');
    const r = await fetch(url, { headers: { 'X-IG-App-ID': APP_ID }, credentials: 'include' });
    if (!r.ok) throw new Error('Instagram answered ' + r.status);
    const j = await r.json();
    if (j.status !== 'ok') throw new Error('Instagram said ' + (j.message || j.status));
    return {
      items: (j.items || []).map((i) => i.media).filter((m) => m && m.code),
      more: !!j.more_available && !!j.next_max_id,
      next: j.next_max_id,
    };
  }

  // Reads the whole list, from the top. Saves its place after every page, so a
  // read that was cut short (tab closed, Instagram said "slow down") resumes.
  async function fullSync(state) {
    if (!state.crawl || Date.now() - state.crawl.started > 24 * 3600 * 1000) {
      state.crawl = { started: Date.now(), cursor: null, seq: 0 };
    }
    const c = state.crawl;
    for (;;) {
      const res = await fetchPage(c.cursor);
      const recs = res.items.map((m) => toRecord(m, c.seq++, c.started));
      await putPosts(recs);
      mergePosts(recs);
      c.cursor = res.more ? res.next : null;
      await setState(state);
      setStatus(`Reading your saved posts… ${c.seq} so far`);
      render();
      if (!c.cursor || !enabled) break;
      await sleep(PAGE_DELAY);
    }
    if (c.cursor) return;
    await dropUnseen(c.started);
    state.fullAt = Date.now();
    state.minSeq = 0;
    delete state.crawl;
    await setState(state);
    await loadPosts();
  }

  // Reads only the top of the list until a whole page is already known.
  async function quickSync(state) {
    const known = new Map(posts.map((p) => [p.code, p]));
    const fresh = [];
    const updated = [];
    let cursor = null;
    for (let i = 0; i < QUICK_MAX_PAGES; i++) {
      const res = await fetchPage(cursor);
      let allKnown = true;
      res.items.forEach((m) => {
        const old = known.get(m.code);
        if (old) updated.push(toRecord(m, old.seq, old.seen));
        else { allKnown = false; fresh.push(m); }
      });
      if (allKnown || !res.more) break;
      cursor = res.next;
      await sleep(PAGE_DELAY);
    }
    const now = Date.now();
    let seq = (state.minSeq || 0) - fresh.length;
    state.minSeq = seq;
    const recs = updated.concat(fresh.map((m) => toRecord(m, seq++, now)));
    await putPosts(recs);
    await setState(state);
    mergePosts(recs);
  }

  async function sync(force) {
    if (syncing) return;
    syncing = true;
    render();
    const job = async () => {
      const state = (await getState()) || {};
      if (force || !state.fullAt || state.crawl || Date.now() - state.fullAt > FULL_EVERY) await fullSync(state);
      else await quickSync(state);
    };
    try {
      if (navigator.locks) {
        await navigator.locks.request('mt-ig-saved-sync', { ifAvailable: true }, async (lock) => {
          if (lock) await job();
          else { await sleep(3000); await loadPosts(); }
        });
      } else {
        await job();
      }
      setStatus('');
    } catch (e) {
      setStatus(`Stopped reading for now (${e.message}). Search works on the ${posts.length} posts already read; the rest continues next visit.`);
    } finally {
      syncing = false;
      render();
    }
  }

  /* ---------- The search bar ---------- */

  const CSS = `
    #${BAR_ID} { width: 100%; box-sizing: border-box; align-self: stretch; margin: 4px 0 18px; font-family: inherit; color: rgb(var(--ig-primary-text, 245, 245, 245)); }
    #${BAR_ID} .mt-box { display: flex; align-items: center; gap: 10px; padding: 0 14px; height: 46px; border-radius: 12px;
      background: rgb(var(--ig-secondary-background, 37, 41, 46)); border: 2px solid transparent; transition: border-color .15s; }
    #${BAR_ID} .mt-box:focus-within { border-color: transparent;
      background: linear-gradient(rgb(var(--ig-secondary-background, 37, 41, 46)), rgb(var(--ig-secondary-background, 37, 41, 46))) padding-box,
                  linear-gradient(90deg, #feda75, #fa7e1e, #d62976, #962fbf, #4f5bd5) border-box; }
    #${BAR_ID} .mt-box svg { width: 18px; height: 18px; flex: none; opacity: .7; }
    #${BAR_ID} input { flex: 1; min-width: 0; background: none; border: 0; outline: 0; color: inherit; font: inherit; font-size: 15px; }
    #${BAR_ID} input::placeholder { color: rgb(var(--ig-secondary-text, 168, 168, 168)); }
    #${BAR_ID} .mt-scope { display: flex; gap: 4px; flex: none; }
    #${BAR_ID} .mt-scope button { border: 0; border-radius: 8px; padding: 6px 10px; font: inherit; font-size: 13px; cursor: pointer;
      background: transparent; color: rgb(var(--ig-secondary-text, 168, 168, 168)); }
    #${BAR_ID} .mt-scope button.on { background: rgb(var(--ig-primary-text, 245, 245, 245)); color: rgb(var(--ig-primary-background, 12, 16, 20)); font-weight: 600; }
    #${BAR_ID} .mt-status { margin: 8px 2px 0; font-size: 12px; color: rgb(var(--ig-secondary-text, 168, 168, 168)); display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
    #${BAR_ID} .mt-status button { border: 0; background: none; padding: 0; font: inherit; color: rgb(var(--ig-link, 224, 241, 255)); cursor: pointer; }
    #${BAR_ID} .mt-status button:disabled { opacity: .5; cursor: default; }
    #${BAR_ID} .mt-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px 6px; margin-top: 14px; }
    #${BAR_ID} .mt-card { display: block; text-decoration: none; color: inherit; min-width: 0; }
    #${BAR_ID} .mt-thumb { position: relative; aspect-ratio: 3 / 4; border-radius: 6px; overflow: hidden; background: rgb(var(--ig-secondary-background, 37, 41, 46)); }
    #${BAR_ID} .mt-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
    #${BAR_ID} .mt-kind { position: absolute; top: 6px; right: 6px; font-size: 11px; font-weight: 700; padding: 2px 6px; border-radius: 6px;
      background: rgba(0, 0, 0, .55); color: #fff; }
    #${BAR_ID} .mt-user { margin-top: 6px; font-size: 13px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    #${BAR_ID} .mt-snip { margin-top: 2px; font-size: 12.5px; line-height: 1.4; color: rgb(var(--ig-secondary-text, 168, 168, 168));
      display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
    #${BAR_ID} mark { background: none; color: rgb(var(--ig-primary-text, 245, 245, 245)); font-weight: 600;
      box-shadow: inset 0 -3px 0 #d62976; }
    #${BAR_ID} .mt-more { display: block; margin: 16px auto 0; border: 0; border-radius: 8px; padding: 8px 18px; font: inherit; font-size: 14px; font-weight: 600;
      cursor: pointer; background: rgb(var(--ig-secondary-background, 37, 41, 46)); color: inherit; }
    #${BAR_ID} .mt-empty { margin-top: 14px; font-size: 14px; color: rgb(var(--ig-secondary-text, 168, 168, 168)); }
  `;

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function build() {
    bar = el('div');
    bar.id = BAR_ID;
    const box = el('div', 'mt-box');
    box.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>';
    const input = el('input');
    input.type = 'search';
    input.dir = 'auto';
    input.placeholder = 'Search your saved posts — words from the caption, the account, or text on the image';
    input.addEventListener('input', () => { shown = SHOW_STEP; render(); });
    input.addEventListener('keydown', (e) => { if (e.key === 'Escape') { input.value = ''; render(); } });
    const scope = el('div', 'mt-scope');
    const here = el('button', '', 'This collection');
    const all = el('button', '', 'All saved');
    here.type = all.type = 'button';
    here.addEventListener('click', () => { scopeAll = false; shown = SHOW_STEP; render(); });
    all.addEventListener('click', () => { scopeAll = true; shown = SHOW_STEP; render(); });
    scope.append(here, all);
    box.append(input, scope);

    const status = el('div', 'mt-status');
    const info = el('span');
    const refresh = el('button', '', 'Read the list again');
    refresh.type = 'button';
    refresh.title = 'Reads your whole saved list from Instagram again (about 2 minutes), picking up changes to collections and posts you unsaved';
    refresh.addEventListener('click', () => sync(true));
    status.append(info, refresh);

    const grid = el('div', 'mt-grid');
    const empty = el('div', 'mt-empty');
    const more = el('button', 'mt-more', 'Show more');
    more.type = 'button';
    more.addEventListener('click', () => { shown += SHOW_STEP; render(); });
    bar.append(box, status, empty, grid, more);
    ui = { input, scope, here, all, info, refresh, grid, empty, more };
  }

  function setStatus(msg) { statusMsg = msg; render(); }

  function snippet(p, terms) {
    const re = new RegExp(terms.map(escapeRe).join('|'), 'iu');
    const fields = [p.caption, p.alt, p.place, p.music, p.name];
    let text = fields.find((f) => f && re.test(f)) || p.caption || p.alt || '';
    text = text.replace(/\s+/g, ' ').trim();
    const m = text.match(re);
    if (m && m.index > 60) {
      const from = text.lastIndexOf(' ', m.index - 30);
      text = '…' + text.slice(from > 0 ? from + 1 : m.index - 40);
    }
    return text.slice(0, 220);
  }

  function highlight(target, text, terms) {
    const re = new RegExp('(' + terms.map(escapeRe).join('|') + ')', 'giu');
    text.split(re).forEach((part, i) => {
      if (!part) return;
      target.append(i % 2 ? el('mark', '', part) : document.createTextNode(part));
    });
  }

  function card(p, terms) {
    const a = el('a', 'mt-card');
    a.href = `/p/${p.code}/`;
    const thumb = el('div', 'mt-thumb');
    const img = el('img');
    img.loading = 'lazy';
    img.alt = '';
    img.src = `/p/${p.code}/media/?size=m`;
    img.addEventListener('error', () => img.remove(), { once: true });
    thumb.append(img);
    if (p.kind !== 'photo') thumb.append(el('span', 'mt-kind', p.kind === 'video' ? '▶' : '❐'));
    const user = el('div', 'mt-user');
    highlight(user, '@' + p.user, terms);
    const snip = el('div', 'mt-snip');
    snip.dir = 'auto';
    highlight(snip, snippet(p, terms), terms);
    a.append(thumb, user, snip);
    return a;
  }

  function render() {
    if (!bar) return;
    const inCollection = !!(page && page.collection);
    ui.scope.style.display = inCollection ? '' : 'none';
    ui.here.classList.toggle('on', !scopeAll);
    ui.all.classList.toggle('on', scopeAll);
    const col = inCollection && !scopeAll ? page.collection : null;
    const pool = col ? posts.filter((p) => p.cols.includes(col)) : posts;

    let info = statusMsg;
    if (!info) {
      if (!loaded) info = 'Loading…';
      else if (!posts.length && syncing) info = 'Reading your saved posts…';
      else info = `${posts.length} saved posts ready to search` + (col ? ` · ${pool.length} in this collection` : '');
    }
    ui.info.textContent = info;
    ui.refresh.disabled = syncing;

    const terms = norm(ui.input.value).trim().split(/\s+/).filter(Boolean);
    ui.grid.textContent = '';
    if (!terms.length) {
      ui.empty.textContent = '';
      ui.more.style.display = 'none';
      return;
    }
    const hits = pool.filter((p) => terms.every((t) => p.hay.includes(t))).sort((a, b) => a.seq - b.seq);
    ui.empty.textContent = hits.length
      ? `${hits.length} ${hits.length === 1 ? 'post' : 'posts'} found`
      : `Nothing found${syncing ? ' yet — still reading your saved posts' : ''}${col ? '. Try "All saved"' : ''}`;
    hits.slice(0, shown).forEach((p) => ui.grid.append(card(p, terms)));
    ui.more.style.display = hits.length > shown ? '' : 'none';
  }

  /* ---------- Placing the bar ---------- */

  const isTile = (a) => TILE.test(a.getAttribute('href'));

  // The bar goes right above the grid (of posts in a collection, or of
  // collection tiles on the main Saved page): climb from the first tile to the
  // block that has the page's header just before it. A header has text and no
  // tiles — that rules out an earlier row of the grid, and the empty spacer
  // Instagram puts above the rows once you have scrolled far down.
  function spot() {
    const main = document.querySelector('main');
    if (!main) return null;
    const tile = [...main.querySelectorAll('a[href]')].find((a) => isTile(a) && !(bar && bar.contains(a)));
    if (!tile) return null;
    let e = tile;
    while (e.parentElement && e.parentElement !== main) {
      const prev = e.previousElementSibling;
      if (prev && prev === bar) return e;
      if (prev && prev.textContent.trim() && ![...prev.querySelectorAll('a[href]')].some(isTile)) return e;
      e = e.parentElement;
    }
    return null;
  }

  function check() {
    const m = location.pathname.match(SAVED_PATH);
    if (!m) {
      if (bar && bar.isConnected) bar.remove();
      page = null;
      return;
    }
    const collection = m[2] || null;
    if (!page || page.collection !== collection) {
      page = { collection };
      scopeAll = false;
      shown = SHOW_STEP;
      if (bar) render();
    }
    const target = spot();
    if (!target) return;
    if (!bar) { build(); render(); }
    if (bar.nextElementSibling !== target) target.before(bar);
    if (!syncedThisLoad) {
      syncedThisLoad = true;
      (loaded ? Promise.resolve() : loadPosts()).then(() => { render(); sync(false); });
    }
  }

  function start() {
    enabled = true;
    if (!document.getElementById(STYLE_ID)) {
      const style = el('style');
      style.id = STYLE_ID;
      style.textContent = CSS;
      (document.head || document.documentElement).appendChild(style);
    }
    check();
    if (!tick) tick = setInterval(check, 700);
  }

  function stop() {
    enabled = false;
    if (tick) { clearInterval(tick); tick = null; }
    if (bar) bar.remove();
    bar = null;
    page = null;
    const style = document.getElementById(STYLE_ID);
    if (style) style.remove();
  }

  function apply(s) {
    if (s.igSavedSearch) { if (!enabled) start(); } else if (enabled) stop();
  }

  chrome.storage.sync.get(DEFAULTS, apply);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync' && changes.igSavedSearch) apply({ igSavedSearch: changes.igSavedSearch.newValue !== false });
  });
})();
