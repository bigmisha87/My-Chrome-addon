/* Misha Tools — site width limit
 *
 * Some sites lay themselves out as "100% of the window", which is fine on a
 * normal screen and awful on an ultra-wide one: a 100%-wide video becomes
 * taller than the screen, so the bottom of it is cut off and the only way to
 * watch is full screen or shrinking the browser window by hand.
 *
 * This caps the page at a width you choose and centres what is left, exactly
 * as if the window were narrower — but only on the sites you asked for.
 *
 * HOW: the cap goes on <html> itself, not on some inner container, because
 * every "width: 100%" on the page ultimately measures against <html>. One rule
 * therefore narrows the whole layout — header, sidebar, video, everything —
 * without knowing anything about how the site is built.
 *
 * Elements that FLOAT above the page (position: fixed — top bars, cookie
 * strips) are the exception: the browser measures those against the window,
 * not against <html>, so they stay full width. Turning on "narrow floating
 * bars too" gives <html> a transform, which makes the browser measure them
 * against <html> instead. That is also why it is off by default: the same
 * change means such a bar scrolls away with the page instead of sticking to
 * the top of the window.
 */
(() => {
  const STYLE_ID = 'mt-wl-style';
  const CLASS = 'mt-wl';

  const DEFAULTS = {
    wlSites: {},        // { "keshart.in": 2400 } — hostname -> max width in px
    wlAllSites: false,  // cap every site, using wlWidth
    wlWidth: 1600,      // the width used by sites without one of their own
    wlAlign: 'center',  // 'center' | 'left' — where the narrowed page sits
    wlFixed: false,     // also narrow bars that float above the page
  };

  // Hostnames are stored without a leading "www.", and an entry covers its
  // subdomains too ("keshart.in" also caps learn.keshart.in), so a site does
  // not have to be added again when it greets you on a different subdomain.
  const HOST = location.hostname.replace(/^www\./, '');

  // The width to use here, or 0 for "leave this site alone". A site's own
  // entry wins over the global "every site" width, and the most specific
  // entry wins over a parent domain.
  function widthFor(s) {
    const sites = (s && s.wlSites) || {};
    let match = '';
    for (const host of Object.keys(sites)) {
      if (host === HOST || HOST.endsWith(`.${host}`)) {
        if (host.length > match.length) match = host;
      }
    }
    if (match) return Number(sites[match]) || 0;
    return s.wlAllSites ? Number(s.wlWidth) || 0 : 0;
  }

  function apply(s) {
    const width = widthFor(s);
    const root = document.documentElement;

    let style = document.getElementById(STYLE_ID);
    if (!style) {
      style = document.createElement('style');
      style.id = STYLE_ID;
      (document.head || root).appendChild(style);
    }

    if (!width) {
      style.textContent = '';
      root.classList.remove(CLASS);
      return;
    }

    // margin-left decides where the leftover space goes: "auto" on both sides
    // centres the page, 0 on the left pins it to the left edge.
    const left = s.wlAlign === 'left' ? '0' : 'auto';

    let css = `html.${CLASS} {\n`
      + `  max-width: ${width}px !important;\n`
      + `  margin-left: ${left} !important;\n`
      + `  margin-right: auto !important;\n`
      + `}\n`
      // A few sites size <body> off the window ("100vw") instead of off
      // <html>, which would push it back out to full width and add a
      // horizontal scrollbar. Keep it inside its parent.
      + `html.${CLASS} > body { max-width: 100% !important; }\n`;

    if (s.wlFixed) css += `html.${CLASS} { transform: translateZ(0) !important; }\n`;

    style.textContent = css;
    root.classList.add(CLASS);
  }

  chrome.storage.sync.get(DEFAULTS, apply);

  // Moving the slider in the popup writes to storage, so the page re-lays out
  // live while you drag — no reload needed to see the new width.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    chrome.storage.sync.get(DEFAULTS, apply);
  });
})();
