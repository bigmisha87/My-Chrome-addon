/* Misha Tools — Image grabber (runs on every page, in every frame)
 *
 * Two ways to get a picture off a page:
 *
 * 1. THE GALLERY. The "Show all images on this page" button in the menu opens
 *    a dark panel over the page with every picture the page has: normal
 *    pictures (at the biggest size the site offers, not the small one it
 *    happens to show), background pictures, video covers, drawn icons (SVG),
 *    and pictures the browser already fetched but the page no longer shows.
 *    Click a picture to pick it, then download the picks or all of them.
 *
 * 2. RIGHT-CLICK. "Download the image here" in the right-click menu saves the
 *    picture under the pointer, even when the site covers it with an
 *    invisible layer so Chrome's own "Save image as" does not appear
 *    (Instagram does this).
 *
 * Files are handed to the background, which saves them through Chrome's own
 * downloads (no "allow multiple downloads" question, no save dialog), into
 * Downloads/Misha Tools/<site>/.
 *
 * Nothing runs until one of the two is used, apart from remembering where the
 * last right-click happened.
 */
(() => {
  if (window.__mtImgGrab) return;
  window.__mtImgGrab = true;

  const DEFAULTS = { imgGallery: true, imgContextMenu: true };
  const HOST_ID = 'mt-img-grab-host';
  const MAX_ELEMENTS = 25000; // background-picture scan stops here on huge pages

  /* ---------------- where the last right-click happened ---------------- */
  let lastPoint = null;
  window.addEventListener(
    'contextmenu',
    (e) => { lastPoint = { x: e.clientX, y: e.clientY }; },
    true
  );

  /* ---------------- helpers ---------------- */
  function abs(url) {
    try { return new URL(url, location.href).href; } catch (e) { return null; }
  }

  // The biggest picture listed in a srcset ("a.jpg 320w, b.jpg 1080w").
  function bestFromSrcset(srcset) {
    if (!srcset) return null;
    let best = null;
    let bestScore = -1;
    srcset.split(/,\s+(?=\S)/).forEach((part) => {
      const [url, desc] = part.trim().split(/\s+/);
      if (!url) return;
      let score = 1;
      if (desc && /w$/.test(desc)) score = parseFloat(desc);
      else if (desc && /x$/.test(desc)) score = parseFloat(desc) * 1000;
      if (score > bestScore) { bestScore = score; best = url; }
    });
    return best ? abs(best) : null;
  }

  // Every url(...) inside a computed background-image value.
  function urlsFromCss(value) {
    if (!value || value === 'none') return [];
    const out = [];
    const re = /url\(\s*(['"]?)(.*?)\1\s*\)/g;
    let m;
    while ((m = re.exec(value))) {
      const u = abs(m[2]);
      if (u) out.push(u);
    }
    return out;
  }

  function svgToUrl(svg) {
    try {
      const clone = svg.cloneNode(true);
      if (!clone.getAttribute('xmlns')) clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      const r = svg.getBoundingClientRect();
      if (!clone.getAttribute('width') && r.width) clone.setAttribute('width', Math.round(r.width));
      if (!clone.getAttribute('height') && r.height) clone.setAttribute('height', Math.round(r.height));
      const text = new XMLSerializer().serializeToString(clone);
      return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(text);
    } catch (e) {
      return null;
    }
  }

  // Walks the page including the inside of open web components.
  function* allElements(root) {
    const stack = [root];
    let count = 0;
    while (stack.length) {
      const node = stack.pop();
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_ELEMENT);
      let el = walker.currentNode.nodeType === 1 ? walker.currentNode : walker.nextNode();
      while (el) {
        if (++count > MAX_ELEMENTS) return;
        yield el;
        if (el.shadowRoot) stack.push(el.shadowRoot);
        el = walker.nextNode();
      }
    }
  }

  // The best picture an element holds, or null. Used by right-click.
  function imageOf(el) {
    const tag = el.tagName;
    if (tag === 'IMG') {
      const best = bestFromSrcset(el.srcset) || bestFromSrcset(el.parentElement?.tagName === 'PICTURE' ? [...el.parentElement.querySelectorAll('source')].map((s) => s.srcset).join(', ') : '');
      return best || abs(el.currentSrc || el.src);
    }
    if (tag === 'VIDEO') return el.poster ? abs(el.poster) : null;
    if (tag === 'image' || tag === 'IMAGE') return abs(el.getAttribute('href') || el.getAttribute('xlink:href'));
    if (tag === 'svg' || tag === 'SVG') return svgToUrl(el);
    if (tag === 'CANVAS') {
      try { return el.toDataURL('image/png'); } catch (e) { return null; }
    }
    const urls = urlsFromCss(getComputedStyle(el).backgroundImage);
    return urls[0] || null;
  }

  /* ---------------- collect every picture on the page ---------------- */
  function collectAll() {
    const found = new Map(); // url -> { url, kind }
    const add = (url, kind) => {
      if (!url || /^about:|^javascript:/i.test(url)) return;
      if (!found.has(url)) found.set(url, { url, kind });
    };

    for (const el of allElements(document.documentElement)) {
      if (el.id === HOST_ID) continue;
      const tag = el.tagName;
      if (tag === 'IMG') {
        add(bestFromSrcset(el.srcset) || abs(el.currentSrc || el.src), 'picture');
        if (el.dataset) {
          // Lazy pictures that have not loaded yet keep their address here.
          ['src', 'lazySrc', 'original', 'srcset'].forEach((k) => {
            const v = el.dataset[k];
            if (v) add(k === 'srcset' ? bestFromSrcset(v) : abs(v), 'picture');
          });
        }
      } else if (tag === 'SOURCE' && el.parentElement?.tagName === 'PICTURE') {
        add(bestFromSrcset(el.srcset), 'picture');
      } else if (tag === 'VIDEO') {
        if (el.poster) add(abs(el.poster), 'video cover');
      } else if (tag === 'svg') {
        // Only stand-alone drawings, not the parts of one.
        if (!el.parentElement?.closest('svg')) {
          const r = el.getBoundingClientRect();
          if (r.width >= 16 && r.height >= 16) add(svgToUrl(el), 'drawing');
        }
      } else if (tag === 'image') {
        add(abs(el.getAttribute('href') || el.getAttribute('xlink:href')), 'picture');
      } else if (tag === 'LINK' && /icon/i.test(el.rel)) {
        add(abs(el.href), 'site icon');
      } else if (tag === 'META' && /^(og:image|twitter:image)$/i.test(el.getAttribute('property') || el.getAttribute('name') || '')) {
        add(abs(el.content), 'share picture');
      }

      const cs = getComputedStyle(el);
      urlsFromCss(cs.backgroundImage).forEach((u) => add(u, 'background'));
      ['::before', '::after'].forEach((p) => {
        const ps = getComputedStyle(el, p);
        if (ps.content !== 'none') urlsFromCss(ps.backgroundImage).forEach((u) => add(u, 'background'));
      });
    }

    // Pictures the browser already fetched, even if the page no longer shows
    // them (scrolled-away feeds, swapped carousels).
    try {
      performance.getEntriesByType('resource').forEach((e) => {
        if (e.initiatorType === 'img' || (e.initiatorType === 'css' && /\.(png|jpe?g|gif|webp|avif|svg|bmp|ico)(\?|#|$)/i.test(e.name))) {
          add(e.name, 'already loaded');
        }
      });
    } catch (e) { /* no timing data */ }

    return [...found.values()];
  }

  /* ---------------- the picture under the right-click ---------------- */
  function imageAtPoint(pt) {
    if (!pt) return null;
    const visible = (el) => {
      const s = getComputedStyle(el);
      return s.visibility !== 'hidden' && s.display !== 'none' && parseFloat(s.opacity) > 0.05;
    };
    const covers = (el) => {
      const r = el.getBoundingClientRect();
      return r.width >= 8 && r.height >= 8 && pt.x >= r.left && pt.x <= r.right && pt.y >= r.top && pt.y <= r.bottom;
    };

    // Everything stacked under the pointer, top first, including what an
    // invisible cover hides.
    const stack = document.elementsFromPoint(pt.x, pt.y);
    for (const el of stack) {
      if (el === document.documentElement || el === document.body) continue;
      if (!visible(el)) continue;
      const url = imageOf(el);
      if (url) return url;
    }

    // Pictures that ignore the mouse entirely are skipped by the stack above.
    const loose = [...document.querySelectorAll('img, video[poster], svg, canvas')]
      .filter((el) => covers(el) && visible(el))
      .sort((a, b) => {
        const ra = a.getBoundingClientRect();
        const rb = b.getBoundingClientRect();
        return rb.width * rb.height - ra.width * ra.height;
      });
    for (const el of loose) {
      const url = imageOf(el);
      if (url) return url;
    }
    return null;
  }

  /* ---------------- turning an address into something saveable ---------------- */
  // blob: addresses only work inside this page, so they go out as data.
  async function portable(url) {
    if (!/^blob:/i.test(url)) return url;
    try {
      const blob = await (await fetch(url)).blob();
      return await new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(r.result);
        r.onerror = reject;
        r.readAsDataURL(blob);
      });
    } catch (e) {
      return null;
    }
  }

  async function sendToDownloads(urls) {
    const items = [];
    for (const u of urls) {
      const p = await portable(u);
      if (p) items.push(p);
    }
    if (!items.length) return { ok: false, error: 'unreadable' };
    return chrome.runtime.sendMessage({ type: 'IMG_DOWNLOAD', urls: items, pageTitle: document.title });
  }

  /* ---------------- gallery panel ---------------- */
  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    [hidden] { display: none !important; }
    .wrap {
      --bg: #0f1013; --panel: #17191d; --card: #1e2024; --card2: #262930;
      --line: #2e3138; --text: #e8e9eb; --muted: #9aa0a8; --accent: #34d399; --accent-fg: #052016;
      --fs-1: 11px; --fs-2: 12px; --fs-3: 13px; --fs-4: 16px;
      position: fixed; inset: 0; z-index: 2147483647;
      background: rgba(8, 9, 11, 0.86); backdrop-filter: blur(6px);
      display: flex; flex-direction: column;
      font-family: system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif;
      font-size: var(--fs-3); color: var(--text); direction: ltr;
      font-variant-numeric: tabular-nums;
    }
    .bar {
      display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
      padding: 12px 18px; background: var(--panel); border-bottom: 1px solid var(--line);
    }
    .bar h1 { font-size: var(--fs-4); margin: 0 8px 0 0; font-weight: 600; }
    .bar h1 .n { color: var(--accent); }
    button, .chip {
      font: inherit; font-size: var(--fs-2); color: var(--text);
      background: var(--card2); border: 1px solid var(--line); border-radius: 8px;
      padding: 7px 12px; cursor: pointer; white-space: nowrap;
    }
    button:hover, .chip:hover { filter: brightness(1.2); }
    button.primary { background: var(--accent); color: var(--accent-fg); border-color: var(--accent); font-weight: 600; }
    button:disabled { opacity: 0.4; cursor: default; filter: none; }
    .chip { display: inline-flex; align-items: center; gap: 6px; user-select: none; }
    .chip input { accent-color: var(--accent); margin: 0; }
    .status { font-size: var(--fs-2); color: var(--muted); min-width: 120px; }
    .status.ok { color: var(--accent); }
    .status.err { color: #f87171; }
    .grid {
      flex: 1; overflow: auto; padding: 18px;
      display: grid; gap: 14px; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
      align-content: start;
    }
    .item {
      background: var(--card); border: 2px solid transparent; border-radius: 10px;
      overflow: hidden; cursor: pointer; display: flex; flex-direction: column;
    }
    .item.sel { border-color: var(--accent); }
    .thumb {
      height: 170px; display: grid; place-items: center; position: relative;
      background: repeating-conic-gradient(#202227 0 25%, #191b1f 0 50%) 0 0 / 16px 16px;
    }
    .thumb img { max-width: 100%; max-height: 100%; object-fit: contain; display: block; }
    .tick {
      position: absolute; top: 8px; left: 8px; width: 22px; height: 22px; border-radius: 50%;
      background: rgba(0,0,0,0.55); border: 2px solid #fff8; display: grid; place-items: center;
      font-size: var(--fs-2); color: transparent;
    }
    .item.sel .tick { background: var(--accent); border-color: var(--accent); color: var(--accent-fg); }
    .meta { padding: 8px 10px; display: flex; align-items: center; gap: 8px; }
    .meta .size { font-weight: 600; }
    .meta .kind { color: var(--muted); font-size: var(--fs-1); flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .meta button { padding: 4px 9px; }
    .empty { color: var(--muted); padding: 40px; text-align: center; grid-column: 1 / -1; }
  `;

  let host = null;

  function closeGallery() {
    if (host) { host.remove(); host = null; }
    document.removeEventListener('keydown', onKey, true);
  }
  function onKey(e) {
    if (e.key === 'Escape') { e.stopPropagation(); closeGallery(); }
  }

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  async function openGallery() {
    closeGallery();
    const { imgHideSmall = true } = await chrome.storage.local.get('imgHideSmall');
    const list = collectAll();

    host = document.createElement('div');
    host.id = HOST_ID;
    const root = host.attachShadow({ mode: 'open' });
    const style = el('style');
    style.textContent = CSS;
    const wrap = el('div', 'wrap');

    const bar = el('div', 'bar');
    const title = el('h1');
    const count = el('span', 'n', '0');
    title.append('Images on this page · ', count);
    const smallChip = el('label', 'chip');
    const smallBox = el('input');
    smallBox.type = 'checkbox';
    smallBox.checked = imgHideSmall;
    smallChip.append(smallBox, 'Hide small (under 100 px)');
    const selAll = el('button', null, 'Select all');
    const dlSel = el('button', 'primary', 'Download selected (0)');
    const dlAll = el('button', null, 'Download all shown');
    const status = el('span', 'status');
    const close = el('button', null, '✕ Close');
    close.title = 'Esc';
    // Everything sits together on the left: on a very wide screen, buttons at
    // the far right end up a long way from the pictures.
    bar.append(title, smallChip, selAll, dlSel, dlAll, close, status);

    const grid = el('div', 'grid');
    wrap.append(bar, grid);
    root.append(style, wrap);
    document.documentElement.appendChild(host);
    document.addEventListener('keydown', onKey, true);

    const entries = []; // { url, item, w, h, ok }
    const selected = new Set();

    function shown() {
      return entries.filter((e) => e.ok && !e.item.hidden);
    }
    function refresh() {
      entries.forEach((e) => {
        const small = e.w < 100 || e.h < 100;
        e.item.hidden = !e.ok || (smallBox.checked && small);
        if (e.item.hidden) { selected.delete(e); e.item.classList.remove('sel'); }
      });
      // Biggest first.
      entries
        .filter((e) => e.ok)
        .sort((a, b) => b.w * b.h - a.w * a.h)
        .forEach((e) => grid.appendChild(e.item));
      const n = shown().length;
      count.textContent = n;
      dlSel.textContent = `Download selected (${selected.size})`;
      dlSel.disabled = !selected.size;
      dlAll.disabled = !n;
      let empty = grid.querySelector('.empty');
      if (!n && !pending) {
        if (!empty) { empty = el('div', 'empty', 'No pictures found on this page.'); grid.appendChild(empty); }
      } else if (empty) empty.remove();
    }

    function setStatus(text, kind) {
      status.textContent = text;
      status.className = 'status' + (kind ? ' ' + kind : '');
    }

    async function download(urls) {
      setStatus(`Saving ${urls.length}…`);
      try {
        const res = await sendToDownloads(urls);
        if (res?.ok) setStatus(`Saved ${res.count} to Downloads/Misha Tools ✓`, 'ok');
        else setStatus('Could not save. Refresh the page and try again.', 'err');
      } catch (e) {
        setStatus('Could not save. Refresh the page and try again.', 'err');
      }
    }

    let pending = list.length;
    let refreshQueued = false;
    const queueRefresh = () => {
      if (refreshQueued) return;
      refreshQueued = true;
      setTimeout(() => { refreshQueued = false; refresh(); }, 120);
    };

    list.forEach(({ url, kind }) => {
      const item = el('div', 'item');
      item.hidden = true;
      const thumb = el('div', 'thumb');
      const img = el('img');
      img.loading = 'lazy';
      img.decoding = 'async';
      img.referrerPolicy = 'no-referrer-when-downgrade';
      const tick = el('span', 'tick', '✓');
      thumb.append(img, tick);
      const meta = el('div', 'meta');
      const size = el('span', 'size', '…');
      const kindEl = el('span', 'kind', kind);
      kindEl.title = url.startsWith('data:') ? kind : url;
      const one = el('button', null, '⬇');
      one.title = 'Download this one';
      meta.append(size, kindEl, one);
      item.append(thumb, meta);

      const entry = { url, item, w: 0, h: 0, ok: false };
      entries.push(entry);

      img.addEventListener('load', () => {
        entry.w = img.naturalWidth;
        entry.h = img.naturalHeight;
        entry.ok = entry.w > 0;
        size.textContent = `${entry.w}×${entry.h}`;
        pending--;
        queueRefresh();
      });
      img.addEventListener('error', () => { pending--; queueRefresh(); });

      item.addEventListener('click', (e) => {
        if (e.target === one) return;
        if (selected.has(entry)) selected.delete(entry); else selected.add(entry);
        item.classList.toggle('sel', selected.has(entry));
        dlSel.textContent = `Download selected (${selected.size})`;
        dlSel.disabled = !selected.size;
      });
      one.addEventListener('click', (e) => { e.stopPropagation(); download([url]); });

      // Thumbnails load eagerly so the sizes are known for sorting; the
      // browser mostly serves them from what it already has.
      img.loading = 'eager';
      img.src = url;
      grid.appendChild(item);
    });

    smallBox.addEventListener('change', () => {
      chrome.storage.local.set({ imgHideSmall: smallBox.checked });
      refresh();
    });
    selAll.addEventListener('click', () => {
      const vis = shown();
      const all = vis.every((e) => selected.has(e));
      vis.forEach((e) => {
        if (all) selected.delete(e); else selected.add(e);
        e.item.classList.toggle('sel', !all);
      });
      selAll.textContent = all ? 'Select all' : 'Select none';
      refresh();
    });
    dlSel.addEventListener('click', () => download([...selected].map((e) => e.url)));
    dlAll.addEventListener('click', () => download(shown().map((e) => e.url)));
    close.addEventListener('click', closeGallery);
    wrap.addEventListener('click', (e) => { if (e.target === wrap) closeGallery(); });

    setStatus(list.length ? 'Loading sizes…' : '');
    refresh();
    // Clear the "loading" note once everything answered (or after a while).
    const done = () => { if (status.textContent === 'Loading sizes…') setStatus(''); };
    const t0 = Date.now();
    const poll = setInterval(() => {
      if (pending <= 0 || Date.now() - t0 > 15000 || !host) { clearInterval(poll); done(); refresh(); }
    }, 300);
  }

  /* ---------------- messages from the background ---------------- */
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg?.type === 'MT_IMG_GALLERY') {
      if (window !== window.top) return false;
      chrome.storage.sync.get(DEFAULTS, (s) => {
        if (!s.imgGallery) { sendResponse({ ok: false, error: 'disabled' }); return; }
        openGallery().then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false, error: 'failed' }));
      });
      return true;
    }
    if (msg?.type === 'MT_IMG_AT_POINT') {
      const url = imageAtPoint(lastPoint);
      if (!url) { sendResponse({ ok: false, error: 'none' }); return false; }
      sendToDownloads([url]).then(sendResponse, () => sendResponse({ ok: false, error: 'failed' }));
      return true;
    }
    return false;
  });
})();
