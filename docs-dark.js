/* Runs in the page's MAIN world on docs.google.com only (see manifest).
 *
 * Google Docs / Sheets paint text AND images onto the same <canvas>, so a
 * CSS filter can never darken the text without also turning the images into
 * colour-negatives. Instead of filtering the finished picture, we change the
 * PAINT: every colour the page is about to draw with (fillStyle/strokeStyle)
 * is flipped light<->dark while keeping its hue, and drawImage() is left
 * completely alone — so the paper is drawn dark, the text is drawn light,
 * and photos keep their true colours.
 *
 * The extension's content script (isolated world) turns this on/off through
 * the data-gdc-docs-dark attribute on <html>; that's the only channel
 * between the two worlds.
 */
(() => {
  const ATTR = 'data-gdc-docs-dark';
  const de = document.documentElement;

  // The attribute value is "T,G" (percent): T = lightness dark text is
  // painted at (the popup's text-brightness slider), G = lightness the white
  // paper is painted at (the bg-brightness slider). Because the sliders act
  // HERE — on the paint — and not on a page filter, they cannot touch images.
  let raw = de.getAttribute(ATTR);
  let enabled = raw != null;
  let T = 0.92, G = 0.08;

  function parseTargets() {
    T = 0.92; G = 0.08;
    const m = raw && raw.match(/(\d+)\s*,\s*(\d+)/);
    if (m) {
      T = Math.max(30, Math.min(100, +m[1])) / 100;
      G = Math.max(0, Math.min(45, +m[2])) / 100;
      if (G > T - 0.05) G = Math.max(0, T - 0.05);
    }
  }
  parseTargets();

  // Docs repaints its already-painted tiles only when the layout REALLY
  // changes size (the user proved it: opening/closing a side panel fixed the
  // colours; a synthetic resize event with unchanged dimensions is ignored).
  // So on toggle we nudge the page 1px narrower for a moment — the editor's
  // own size observers fire, everything re-lays out and repaints with the
  // new colours — then restore.
  let repainting = false;
  function forceRepaint() {
    if (repainting) return;                    // coalesce slider-drag bursts
    repainting = true;
    const st = de.style;
    const prev = st.paddingRight;
    st.paddingRight = '1px';
    void de.offsetWidth;                       // flush the layout change
    window.dispatchEvent(new Event('resize'));
    setTimeout(() => {
      st.paddingRight = prev;
      void de.offsetWidth;
      window.dispatchEvent(new Event('resize'));
      repainting = false;
    }, 150);
  }

  new MutationObserver(() => {
    const now = de.getAttribute(ATTR);
    if (now === raw) return;
    raw = now;
    enabled = now != null;
    parseTargets();
    cache.clear();
    // Only worth nudging when tiles were already painted in the old colours.
    if (document.querySelector('canvas')) forceRepaint();
  }).observe(de, { attributes: true, attributeFilter: [ATTR] });

  const proto = CanvasRenderingContext2D.prototype;
  const orig = {
    fillStyle: Object.getOwnPropertyDescriptor(proto, 'fillStyle'),
    strokeStyle: Object.getOwnPropertyDescriptor(proto, 'strokeStyle'),
  };
  if (!orig.fillStyle || !orig.strokeStyle) return;

  // Private context used only to normalise any colour string ('red',
  // 'hsl(…)') to '#rrggbb' / 'rgba(…)' — via the ORIGINAL accessors, so it
  // bypasses the patch below and can't recurse.
  const norm = document.createElement('canvas').getContext('2d');

  function parseColor(str) {
    if (str[0] === '#') {
      return {
        r: parseInt(str.slice(1, 3), 16),
        g: parseInt(str.slice(3, 5), 16),
        b: parseInt(str.slice(5, 7), 16),
        a: 1,
      };
    }
    const m = str.match(/[\d.]+/g);
    if (!m || m.length < 3) return null;
    return { r: +m[0], g: +m[1], b: +m[2], a: m.length >= 4 ? +m[3] : 1 };
  }

  // Flip lightness, keep hue and saturation. The remap is anchored to the
  // slider targets: black text lands at T, the white paper lands at G, and
  // colours in between move proportionally — coloured text keeps its hue.
  function flipped(r, g, b, a) {
    const R = r / 255, Gc = g / 255, B = b / 255;
    const mx = Math.max(R, Gc, B), mn = Math.min(R, Gc, B);
    const l = (mx + mn) / 2;
    const d = mx - mn;
    let h = 0, s = 0;
    if (d) {
      s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
      if (mx === R) h = (Gc - B) / d + (Gc < B ? 6 : 0);
      else if (mx === Gc) h = (B - R) / d + 2;
      else h = (R - Gc) / d + 4;
      h /= 6;
    }
    const l2 = G + (1 - l) * (T - G);
    return `hsla(${(h * 360).toFixed(1)}, ${(s * 100).toFixed(1)}%, ${(l2 * 100).toFixed(1)}%, ${a})`;
  }

  const cache = new Map();

  function darkened(value) {
    if (typeof value !== 'string') return value;   // gradients / patterns
    let out = cache.get(value);
    if (out !== undefined) return out;
    out = value;
    try {
      orig.fillStyle.set.call(norm, value);
      const c = parseColor(orig.fillStyle.get.call(norm));
      if (c && c.a > 0) out = flipped(c.r, c.g, c.b, c.a);
    } catch (_) { /* unknown colour string — draw it unchanged */ }
    if (cache.size > 1000) cache.clear();
    cache.set(value, out);
    return out;
  }

  // Patch the regular 2D context AND the offscreen one — Docs has been seen
  // rendering tiles through OffscreenCanvas on the main thread, and a patch
  // on only the regular prototype silently misses that path (text stays
  // black). Worker-side rendering can't be reached from here at all.
  const targets = [CanvasRenderingContext2D];
  if (typeof OffscreenCanvasRenderingContext2D !== 'undefined') {
    targets.push(OffscreenCanvasRenderingContext2D);
  }

  for (const ctor of targets) {
    for (const prop of ['fillStyle', 'strokeStyle']) {
      const o = Object.getOwnPropertyDescriptor(ctor.prototype, prop);
      if (!o || !o.set || !o.get) continue;
      Object.defineProperty(ctor.prototype, prop, {
        configurable: true,
        get() { return o.get.call(this); },
        set(v) { o.set.call(this, enabled ? darkened(v) : v); },
      });
    }
  }
})();
