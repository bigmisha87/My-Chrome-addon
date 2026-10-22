/* Misha Tools — Instagram: color underline on the collections a post is in
 *
 * Hovering the save (bookmark) button on a post opens a "Collections" list.
 * Instagram marks the collections the post is already saved in only by making
 * that name slightly bolder, which is easy to miss. This draws a thick
 * underline in Instagram's own yellow-orange-pink-purple gradient under each
 * of those names.
 *
 * HOW THE LIST IS FOUND: its header has a "+" button labelled "Add collection"
 * (or a "Collections" heading). We climb from there to the box that holds the
 * collection rows.
 *
 * HOW A SAVED COLLECTION IS RECOGNISED: Instagram wraps its name in an <h4>
 * (that is what makes it bold); the other names are plain text. When you click
 * a row to add or remove the post, Instagram swaps that wrapper and the
 * underline follows on the next check.
 */
(() => {
  const MARK = 'data-mt-igcol';
  const STYLE_ID = 'mt-igcol-style';
  const DEFAULTS = { igCollections: true };
  const ANCHORS = 'svg[aria-label="Add collection"], svg[aria-label="הוספת אוסף"]';
  const HEADINGS = /^(Collections|אוספים)$/;

  const CSS = `
    [${MARK}] {
      position: relative !important;
      width: fit-content !important;
      max-width: 100% !important;
      padding-bottom: 5px !important;
    }
    [${MARK}]::after {
      content: '';
      position: absolute;
      left: 0;
      right: 0;
      bottom: 0;
      height: 3px;
      border-radius: 3px;
      background: linear-gradient(90deg, #feda75, #fa7e1e, #d62976, #962fbf, #4f5bd5);
      pointer-events: none;
    }`;

  let enabled = false;
  let observer = null;

  function anchors() {
    const list = [...document.querySelectorAll(ANCHORS)];
    document.querySelectorAll('h4').forEach((h) => {
      if (HEADINGS.test(h.textContent.trim())) list.push(h);
    });
    return list;
  }

  // A collection row: a clickable row with no icon in it, holding the name.
  function rowsIn(box) {
    return [...box.querySelectorAll('[role="button"]')].filter((r) => !r.querySelector('svg') && r.querySelector('span'));
  }

  function popupFrom(anchor) {
    let box = anchor.parentElement;
    for (let i = 0; i < 12 && box && box !== document.body; i++) {
      if (rowsIn(box).length) return box;
      box = box.parentElement;
    }
    return null;
  }

  // The innermost element holding the collection's name.
  function nameOf(row) {
    const leaves = [...row.querySelectorAll('span')].filter((s) => !s.firstElementChild && s.textContent.trim());
    return leaves[0] || null;
  }

  function scan() {
    if (!enabled) return;
    const keep = new Set();
    anchors().forEach((a) => {
      const box = popupFrom(a);
      if (!box) return;
      rowsIn(box).forEach((row) => {
        const name = nameOf(row);
        if (name && name.closest('h4') && row.contains(name.closest('h4'))) keep.add(name);
      });
    });
    document.querySelectorAll(`[${MARK}]`).forEach((el) => { if (!keep.has(el)) el.removeAttribute(MARK); });
    keep.forEach((el) => { if (!el.hasAttribute(MARK)) el.setAttribute(MARK, ''); });
  }

  function start() {
    enabled = true;
    if (!document.getElementById(STYLE_ID)) {
      const style = document.createElement('style');
      style.id = STYLE_ID;
      style.textContent = CSS;
      (document.head || document.documentElement).appendChild(style);
    }
    scan();
    if (!observer) {
      let queued = false;
      observer = new MutationObserver(() => {
        if (queued) return;
        queued = true;
        requestAnimationFrame(() => { queued = false; scan(); });
      });
      observer.observe(document.documentElement, { childList: true, subtree: true });
    }
  }

  function stop() {
    enabled = false;
    if (observer) { observer.disconnect(); observer = null; }
    document.querySelectorAll(`[${MARK}]`).forEach((el) => el.removeAttribute(MARK));
    const style = document.getElementById(STYLE_ID);
    if (style) style.remove();
  }

  function apply(s) {
    if (s.igCollections) { if (!enabled) start(); } else if (enabled) stop();
  }

  chrome.storage.sync.get(DEFAULTS, apply);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync' && changes.igCollections) apply({ igCollections: changes.igCollections.newValue !== false });
  });
})();
