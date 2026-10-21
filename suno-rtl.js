/* Misha Tools — Hebrew lyrics read right-to-left on Suno
 *
 * Suno lays every text block out left-to-right, so Hebrew lyrics sit against
 * the left edge and punctuation lands on the wrong side of each line. This
 * flips a lyrics block to right-to-left (which also right-aligns it) when its
 * text is mostly Hebrew, and leaves everything else alone.
 *
 * WHAT COUNTS AS "LYRICS": the multi-line text boxes (the lyrics editor on the
 * Create page and on your own songs) and the read-only lyric text on a song
 * page, which Suno draws as a block with `whitespace-pre-wrap`.
 *
 * HOW A BLOCK IS JUDGED: [Verse]-style section tags are ignored first, because
 * many people write those in English above Hebrew lines. Then Hebrew letters
 * are compared with Latin letters, and the Hebrew has to win. The text box is
 * re-judged as you type, so it flips the moment the first Hebrew word appears.
 */
(() => {
  const MARK = 'data-mt-rtl';
  const ORIG = 'data-mt-rtl-orig';
  const SELECTOR = 'textarea, .whitespace-pre-wrap, .whitespace-pre-line';
  const DEFAULTS = { sunoRtl: true };

  const HEBREW = /[֐-׿]/g;
  const LATIN = /[A-Za-z]/g;
  const TAGS = /\[[^\]]*\]/g;

  let enabled = false;
  let observer = null;
  let timer = null;

  function isHebrew(text) {
    const body = text.replace(TAGS, '');
    const heb = (body.match(HEBREW) || []).length;
    if (!heb) return false;
    return heb >= (body.match(LATIN) || []).length;
  }

  function textOf(el) {
    return el.tagName === 'TEXTAREA' ? el.value : el.textContent;
  }

  function flip(el, rtl) {
    const marked = el.hasAttribute(MARK);
    if (rtl && !marked) {
      el.setAttribute(ORIG, el.getAttribute('dir') || '');
      el.setAttribute(MARK, '');
      el.setAttribute('dir', 'rtl');
    } else if (!rtl && marked) {
      restore(el);
    }
  }

  function restore(el) {
    const orig = el.getAttribute(ORIG);
    if (orig) el.setAttribute('dir', orig); else el.removeAttribute('dir');
    el.removeAttribute(ORIG);
    el.removeAttribute(MARK);
  }

  function judge(el) {
    // A block that merely wraps other blocks (a page section) is not lyrics;
    // its own text is whatever its children say, so only judge leaves.
    if (el.tagName !== 'TEXTAREA' && el.querySelector(SELECTOR)) return;
    const text = textOf(el);
    flip(el, !!text && isHebrew(text));
  }

  function scan() {
    if (!enabled) return;
    document.querySelectorAll(SELECTOR).forEach(judge);
  }

  function onInput(e) {
    if (enabled && e.target && e.target.tagName === 'TEXTAREA') judge(e.target);
  }

  function start() {
    enabled = true;
    scan();
    document.addEventListener('input', onInput, true);
    if (!observer) {
      let queued = false;
      observer = new MutationObserver(() => {
        if (queued) return;
        queued = true;
        requestAnimationFrame(() => { queued = false; scan(); });
      });
      observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    }
    // Suno fills a text box by setting its value from code, which no event or
    // mutation reports — so check the boxes again once a second.
    if (!timer) timer = setInterval(scan, 1000);
  }

  function stop() {
    enabled = false;
    document.removeEventListener('input', onInput, true);
    if (observer) { observer.disconnect(); observer = null; }
    if (timer) { clearInterval(timer); timer = null; }
    document.querySelectorAll(`[${MARK}]`).forEach(restore);
  }

  function apply(s) {
    if (s.sunoRtl) { if (!enabled) start(); } else if (enabled) stop();
  }

  chrome.storage.sync.get(DEFAULTS, apply);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync' && changes.sunoRtl) apply({ sunoRtl: changes.sunoRtl.newValue !== false });
  });
})();
