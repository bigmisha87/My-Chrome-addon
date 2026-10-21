if (location.hostname.endsWith('docs.google.com')) {
  console.log('[gdocs-cleaner] content.js v2.0.0 loaded');
}
const STYLE_ID = 'gdocs-cleaner-style';
const ACCEPT_ALL_MAX_CLICKS = 300;
const ACCEPT_ALL_DELAY_MS = 120;
const ACCEPT_ALL_SCROLL_DELAY_MS = 220;
const CLEAN_SHORT_DELAY_MS = 180;
const CLEAN_LONG_DELAY_MS = 340;

const RULES = {
  hideSelectionPopup: `
    #docs-instant-bubble,
    .inlineFabBubbleContainer,
    .docs-bubble.docs-material.inlineFabBubbleContainer {
      display: none !important;
      visibility: hidden !important;
      pointer-events: none !important;
    }
  `,
  hideSideBubble: `
    .docs-gm-icon-button.inlineFabBubble,
    .inlineFabBubbleContainer {
      visibility: hidden !important;
    }
  `,
  hideTopGemini: `
    .appsElementsSidekickEntryPointRoot,
    [aria-label*="Gemini"][role="button"] {
      display: none !important;
    }
  `,
  hideBottomGemini: `
    .kixWizBarkickWrapper,
    .docs-gemini-entry-point-container {
      display: none !important;
    }
  `,
};

const DEFAULTS = {
  hideSelectionPopup: true,
  hideSideBubble: true,
  hideTopGemini: true,
  hideBottomGemini: true,
};

function applyState(state) {
  let style = document.getElementById(STYLE_ID);
  if (!style) {
    style = document.createElement('style');
    style.id = STYLE_ID;
    (document.head || document.documentElement).appendChild(style);
  }
  const css = Object.keys(RULES)
    .filter((key) => state[key])
    .map((key) => RULES[key])
    .join('\n');
  style.textContent = css;
}

chrome.storage.sync.get(DEFAULTS, applyState);

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'sync') return;
  chrome.storage.sync.get(DEFAULTS, applyState);
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === 'ACCEPT_ALL_SUGGESTIONS') {
    acceptAllSuggestions()
      .then((accepted) => sendResponse({ ok: true, accepted }))
      .catch((error) => sendResponse({
        ok: false,
        error: error?.message || 'Could not approve suggestions.',
      }));
    return true;
  }

  if (message?.type === 'CLEAN_FORMATTING') {
    console.log('[gdocs-cleaner] CLEAN_FORMATTING received', message);
    cleanFormatting({ font: message.font })
      .then((result) => {
        console.log('[gdocs-cleaner] CLEAN_FORMATTING result', result);
        sendResponse({ ok: true, font: message.font, ...result });
      })
      .catch((error) => {
        console.warn('[gdocs-cleaner] CLEAN_FORMATTING error', error);
        sendResponse({
          ok: false,
          error: error?.message || 'Could not clean formatting.',
        });
      });
    return true;
  }
});

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getElementText(element) {
  const attrs = [
    'aria-label',
    'data-tooltip',
    'data-tooltip-unhoverable',
    'title',
    'alt',
  ];

  return attrs
    .map((attr) => element.getAttribute?.(attr) || '')
    .concat(element.innerText || '', element.textContent || '')
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isVisible(element) {
  if (!element || !element.isConnected) return false;

  const rect = element.getBoundingClientRect();
  if (rect.width < 6 || rect.height < 6) return false;
  if (rect.bottom < 0 || rect.right < 0) return false;
  if (rect.top > window.innerHeight || rect.left > window.innerWidth) return false;

  const style = window.getComputedStyle(element);
  return style.display !== 'none'
    && style.visibility !== 'hidden'
    && style.opacity !== '0'
    && style.pointerEvents !== 'none';
}

function isAcceptLabel(text) {
  const normalized = text.toLowerCase();
  const hasAcceptWord = /\b(accept|approve|apply)\b/.test(normalized)
    || /אשר|אישור|קבל|קבלת|החל/.test(text);
  const hasChangeContext = /suggest|change|edit|correction|replacement/.test(normalized)
    || /הצעה|שינוי|תיקון|עריכה|החלפה/.test(text);

  return hasAcceptWord && (hasChangeContext || normalized.trim() === 'accept');
}

function isRejectLabel(text) {
  const normalized = text.toLowerCase();
  return /\b(reject|dismiss|discard|decline)\b/.test(normalized)
    || /דחה|דחייה|בטל|ביטול/.test(text);
}

function hasCheckIcon(element) {
  const text = getElementText(element).toLowerCase().trim();
  if (/^(check|done|✓|✔)$/.test(text)) return true;
  if (element.querySelector('svg, [class*="check" i], [aria-label*="check" i]')) return true;
  return false;
}

function hasRejectPartner(element) {
  let container = element.parentElement;

  for (let depth = 0; container && depth < 5; depth += 1) {
    const controls = Array.from(container.querySelectorAll('button, [role="button"], [aria-label], [data-tooltip]'));
    const hasRejectControl = controls.some((control) => {
      if (control === element || !isVisible(control)) return false;
      const text = getElementText(control);
      return isRejectLabel(text) || /^([x×✕]|close)$/i.test(text.trim());
    });

    if (hasRejectControl) return true;
    container = container.parentElement;
  }

  return false;
}

function findAcceptButtons() {
  const directSelectors = [
    '.docos-accept-suggestion',
    '.docos-accept-suggestion-button',
    '.docs-suggestiondialog-accept-button',
    '[aria-label*="Accept suggestion" i]',
    '[aria-label*="Accept change" i]',
    '[aria-label*="Approve suggestion" i]',
    '[data-tooltip*="Accept suggestion" i]',
    '[data-tooltip*="Accept change" i]',
    '[title*="Accept suggestion" i]',
    '[title*="Accept change" i]',
    '[aria-label*="אישור הצעה"]',
    '[aria-label*="אישור שינוי"]',
    '[aria-label*="אשר הצעה"]',
    '[aria-label*="אשר שינוי"]',
    '[aria-label*="קבל הצעה"]',
    '[aria-label*="קבל שינוי"]',
    '[data-tooltip*="אישור הצעה"]',
    '[data-tooltip*="אישור שינוי"]',
    '[data-tooltip*="אשר הצעה"]',
    '[data-tooltip*="אשר שינוי"]',
    '[data-tooltip*="קבל הצעה"]',
    '[data-tooltip*="קבל שינוי"]',
  ].join(',');

  const broadSelectors = [
    directSelectors,
    'button',
    '[role="button"]',
  ].join(',');

  return Array.from(document.querySelectorAll(broadSelectors))
    .filter((element, index, all) => all.indexOf(element) === index)
    .filter(isVisible)
    .filter((element) => {
      const text = getElementText(element);
      const hasStandaloneHebrewAccept = /אשר|אישור|קבל|קבלת/.test(text);
      return element.matches(directSelectors)
        || isAcceptLabel(text)
        || (hasStandaloneHebrewAccept && hasRejectPartner(element))
        || (hasCheckIcon(element) && hasRejectPartner(element));
    });
}

function clickElement(element) {
  element.scrollIntoView({ block: 'center', inline: 'nearest' });
  element.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window }));
  element.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window }));
  element.click();
}

function getScrollableElements() {
  const elements = [document.scrollingElement, document.documentElement, document.body]
    .concat(Array.from(document.querySelectorAll('*')))
    .filter(Boolean);

  return elements
    .filter((element, index, all) => all.indexOf(element) === index)
    .filter((element) => element.scrollHeight > element.clientHeight + 120)
    .sort((a, b) => (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight))
    .slice(0, 6);
}

function saveScrollPositions(elements) {
  return elements.map((element) => ({
    element,
    left: element.scrollLeft,
    top: element.scrollTop,
  }));
}

function restoreScrollPositions(positions) {
  positions.forEach(({ element, left, top }) => {
    if (element?.isConnected) element.scrollTo(left, top);
  });
}

function scrollToTop(elements) {
  elements.forEach((element) => element.scrollTo(element.scrollLeft, 0));
}

function scrollForward(elements) {
  let moved = false;

  elements.forEach((element) => {
    const before = element.scrollTop;
    const amount = Math.max(360, Math.floor(element.clientHeight * 0.85));
    element.scrollTo(element.scrollLeft, before + amount);
    if (Math.abs(element.scrollTop - before) > 5) moved = true;
  });

  return moved;
}

async function clickCurrentAcceptButtons(clickedElements) {
  let accepted = 0;

  while (accepted < ACCEPT_ALL_MAX_CLICKS) {
    const button = findAcceptButtons().find((candidate) => !clickedElements.has(candidate));
    if (!button) break;

    clickedElements.add(button);
    clickElement(button);
    accepted += 1;
    await wait(ACCEPT_ALL_DELAY_MS);
  }

  return accepted;
}

async function acceptAllSuggestions() {
  const scrollableElements = getScrollableElements();
  const positions = saveScrollPositions(scrollableElements);
  const clickedElements = new WeakSet();
  let accepted = 0;
  let safety = 0;

  scrollToTop(scrollableElements);
  await wait(ACCEPT_ALL_SCROLL_DELAY_MS);

  try {
    while (accepted < ACCEPT_ALL_MAX_CLICKS && safety < 200) {
      safety += 1;
      accepted += await clickCurrentAcceptButtons(clickedElements);

      if (accepted >= ACCEPT_ALL_MAX_CLICKS) break;

      const moved = scrollForward(scrollableElements);
      if (!moved) {
        accepted += await clickCurrentAcceptButtons(clickedElements);
        break;
      }

      await wait(ACCEPT_ALL_SCROLL_DELAY_MS);
    }
  } finally {
    restoreScrollPositions(positions);
  }

  return accepted;
}

async function cleanFormatting({ font }) {
  focusEditor();
  await wait(CLEAN_SHORT_DELAY_MS);

  if (!selectAllInDocument()) {
    throw new Error('Could not reach the document editor. Refresh and try again.');
  }
  await wait(CLEAN_SHORT_DELAY_MS);

  dispatchEditorKey('\\', 'Backslash', 220, { ctrlKey: true });
  console.log('[gdocs-cleaner] Ctrl+\\ dispatched (clear character formatting)');
  await wait(CLEAN_SHORT_DELAY_MS);

  selectAllInDocument();
  await wait(CLEAN_SHORT_DELAY_MS);

  const highlightCleared = await removeHighlightColor();
  console.log('[gdocs-cleaner] highlightCleared via toolbar:', highlightCleared);
  await wait(CLEAN_SHORT_DELAY_MS);

  selectAllInDocument();
  await wait(CLEAN_SHORT_DELAY_MS);

  const textColorReset = await setTextColorBlack();
  console.log('[gdocs-cleaner] textColorReset via toolbar:', textColorReset);
  await wait(CLEAN_SHORT_DELAY_MS);

  selectAllInDocument();
  await wait(CLEAN_SHORT_DELAY_MS);

  let fontApplied = false;
  if (font && font.trim()) {
    fontApplied = await setFontFamily(font.trim());
    console.log('[gdocs-cleaner] fontApplied:', fontApplied);
  }

  return { highlightCleared, textColorReset, fontApplied };
}

function focusEditor() {
  const iframe = document.querySelector('iframe.docs-texteventtarget-iframe');
  const body = iframe?.contentDocument?.body;
  if (body?.focus) body.focus();
}

function dispatchEditorKey(key, code, keyCode, modifiers = {}) {
  const iframe = document.querySelector('iframe.docs-texteventtarget-iframe');
  const targets = [iframe?.contentDocument?.body, iframe?.contentDocument, document.body].filter(Boolean);
  if (!targets.length) return false;

  const init = {
    key,
    code,
    keyCode,
    which: keyCode,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    bubbles: true,
    cancelable: true,
    composed: true,
    ...modifiers,
  };

  let dispatched = false;
  for (const target of targets) {
    try {
      target.dispatchEvent(new KeyboardEvent('keydown', init));
      target.dispatchEvent(new KeyboardEvent('keypress', init));
      target.dispatchEvent(new KeyboardEvent('keyup', init));
      dispatched = true;
    } catch (_) {
      // try next target
    }
  }
  return dispatched;
}

function selectAllInDocument() {
  return dispatchEditorKey('a', 'KeyA', 65, { ctrlKey: true });
}

function closeOpenMenus() {
  dispatchEditorKey('Escape', 'Escape', 27);
  document.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'Escape', code: 'Escape', keyCode: 27, which: 27,
    bubbles: true, cancelable: true,
  }));
}

async function removeHighlightColor() {
  const dropdown = findHighlightDropdown();
  if (!dropdown) return false;

  clickElement(dropdown);
  await wait(CLEAN_LONG_DELAY_MS);

  const noneCell = findColorPaletteResetCell();
  if (!noneCell) {
    closeOpenMenus();
    return false;
  }

  clickElement(noneCell);
  return true;
}

function findHighlightDropdown() {
  const candidates = [
    '#docs-highlightcolor-button',
    '[id^="docs-highlightcolor"]',
    '[aria-label*="Highlight color" i]',
    '[aria-label*="Text highlight" i]',
    '[aria-label*="Background color" i]',
    '[data-tooltip*="Highlight color" i]',
    '[data-tooltip*="Text highlight" i]',
    '[data-tooltip*="Background color" i]',
    '[aria-label*="צבע הדגשה"]',
    '[aria-label*="צבע סימון"]',
    '[aria-label*="צבע רקע"]',
    '[data-tooltip*="צבע הדגשה"]',
    '[data-tooltip*="צבע סימון"]',
  ];

  for (const sel of candidates) {
    const els = document.querySelectorAll(sel);
    for (const el of els) {
      if (!isVisible(el)) continue;
      console.log('[gdocs-cleaner] highlight button matched selector:', sel);
      const arrow = el.querySelector('.goog-toolbar-menu-button-dropdown, [aria-label*="dropdown" i]');
      if (arrow && isVisible(arrow)) return arrow;
      return el;
    }
  }
  console.log('[gdocs-cleaner] no highlight button found');
  return null;
}

function findTextColorButton() {
  const candidates = [
    '#docs-textcolor-button',
    '[id^="docs-textcolor"]',
    '[aria-label*="Text color" i]',
    '[data-tooltip*="Text color" i]',
    '[aria-label*="צבע טקסט"]',
    '[data-tooltip*="צבע טקסט"]',
  ];

  for (const sel of candidates) {
    const els = document.querySelectorAll(sel);
    for (const el of els) {
      if (!isVisible(el)) continue;
      console.log('[gdocs-cleaner] text color button matched selector:', sel);
      const arrow = el.querySelector('.goog-toolbar-menu-button-dropdown, [aria-label*="dropdown" i]');
      if (arrow && isVisible(arrow)) return arrow;
      return el;
    }
  }
  console.log('[gdocs-cleaner] no text color button found');
  return null;
}

async function setTextColorBlack() {
  const button = findTextColorButton();
  if (!button) return false;

  clickElement(button);
  await wait(CLEAN_LONG_DELAY_MS);

  const blackCell = findColorPaletteBlackCell();
  if (!blackCell) {
    closeOpenMenus();
    return false;
  }

  clickElement(blackCell);
  return true;
}

function findColorPaletteBlackCell() {
  const palette = Array.from(document.querySelectorAll(
    '.docs-material-colorpalette, .goog-palette, [role="dialog"], [role="menu"]'
  )).find(isVisible);
  if (!palette) {
    console.log('[gdocs-cleaner] no visible palette for black cell');
    return null;
  }

  const cells = palette.querySelectorAll('[role="button"], button, td, [aria-label]');
  for (const cell of cells) {
    if (!isVisible(cell)) continue;
    const aria = (cell.getAttribute('aria-label') || '').toLowerCase().trim();
    const tooltip = (cell.getAttribute('data-tooltip') || '').toLowerCase().trim();
    if (aria === 'black' || aria === 'שחור' || tooltip === 'black' || tooltip === 'שחור') {
      return cell;
    }
  }
  console.log('[gdocs-cleaner] black cell not found in palette');
  return null;
}

function findColorPaletteResetCell() {
  const directSelectors = [
    '.docs-material-colorpalette-reset',
    '.goog-palette-cell-none',
    '[aria-label="None" i]',
    '[aria-label="reset" i]',
    '[aria-label*="No color" i]',
    '[aria-label*="No highlight" i]',
    '[aria-label*="Reset color" i]',
    '[aria-label*="ללא"]',
    '[aria-label*="איפוס"]',
    '[data-tooltip="None" i]',
    '[data-tooltip*="No color" i]',
    '[data-tooltip*="No highlight" i]',
  ];
  for (const sel of directSelectors) {
    const els = document.querySelectorAll(sel);
    for (const el of els) {
      if (isVisible(el)) {
        console.log('[gdocs-cleaner] reset cell matched:', sel);
        return el;
      }
    }
  }

  const palette = Array.from(document.querySelectorAll(
    '.docs-material-colorpalette, .goog-palette, [role="dialog"], [role="menu"]'
  )).find(isVisible);
  if (palette) {
    console.log('[gdocs-cleaner] palette found, scanning cells');
    const items = palette.querySelectorAll('[role="button"], button, td, .goog-palette-cell, [aria-label]');
    for (const item of items) {
      if (!isVisible(item)) continue;
      const text = getElementText(item).toLowerCase().trim();
      const aria = (item.getAttribute('aria-label') || '').toLowerCase().trim();
      const tooltip = (item.getAttribute('data-tooltip') || '').toLowerCase().trim();
      const tokens = [text, aria, tooltip];
      if (tokens.some((t) => ['none', 'no color', 'no highlight', 'reset', 'ללא', 'איפוס'].includes(t))) {
        return item;
      }
    }
  } else {
    console.log('[gdocs-cleaner] no visible palette to search');
  }
  return null;
}

async function setFontFamily(fontName) {
  const fontButton = findFontButton();
  if (!fontButton) return false;

  clickElement(fontButton);
  await wait(CLEAN_LONG_DELAY_MS);

  let matched = findFontMenuItem(fontName);

  if (!matched) {
    const scrollable = findOpenFontMenu();
    if (scrollable) {
      const maxScroll = scrollable.scrollHeight - scrollable.clientHeight;
      let pos = 0;
      let safety = 0;
      while (pos < maxScroll && !matched && safety < 40) {
        pos += Math.max(220, scrollable.clientHeight - 40);
        scrollable.scrollTo(0, pos);
        await wait(120);
        matched = findFontMenuItem(fontName);
        safety += 1;
      }
    }
  }

  if (!matched) {
    closeOpenMenus();
    return false;
  }

  clickElement(matched);
  return true;
}

function findFontButton() {
  const idCandidates = [
    '#docs-font-family',
    '#docs-font-family-select',
    '[id*="font-family"][role="combobox"]',
    '[id*="font-family"][role="button"]',
  ];
  for (const sel of idCandidates) {
    const el = document.querySelector(sel);
    if (el && isVisible(el)) return el;
  }

  const labelCandidates = [
    '[aria-label="Font" i][role="combobox"]',
    '[aria-label*="Font name" i]',
    '[aria-label*="גופן"]',
    '[aria-label*="פונט"]',
    '[data-tooltip*="Font" i][role="button"]',
  ];
  for (const sel of labelCandidates) {
    const el = document.querySelector(sel);
    if (el && isVisible(el)) return el;
  }
  return null;
}

function findOpenFontMenu() {
  const candidates = document.querySelectorAll('.docs-fontmenu-fonts, [role="menu"]');
  for (const el of candidates) {
    if (isVisible(el) && el.querySelector('[role="menuitem"], .goog-menuitem')) {
      return el;
    }
  }
  return null;
}

function findFontMenuItem(fontName) {
  const target = fontName.toLowerCase();
  const items = Array.from(document.querySelectorAll('[role="menuitem"], .goog-menuitem'))
    .filter(isVisible);

  const exact = items.find((item) => (item.textContent || '').trim().toLowerCase() === target);
  if (exact) return exact;

  const aria = items.find((item) => (item.getAttribute('aria-label') || '').trim().toLowerCase() === target);
  if (aria) return aria;

  return items.find((item) => (item.textContent || '').trim().toLowerCase().startsWith(target));
}

/* ------------------------------------------------------------------ *
 * Night viewing tools — two independent switches:
 *
 *   1. Dark mode: inverts the whole page to a dark theme (the standard
 *      one-button approach), then flips photos/videos back so they look
 *      normal instead of colour-negative.
 *   2. Dim images: lowers photo/video brightness so they don't glare.
 *
 * They compose: with both on you get a dark page AND dimmed images.
 * Everything is driven from one <style> element, rebuilt on change.
 * ------------------------------------------------------------------ */
(() => {
  const STYLE_ID = 'gdocs-cleaner-dim-style';
  const DEFAULTS = {
    darkEnabled: false,     // invert the whole page to dark, everywhere
    darkSites: [],          // hostnames darkened on their own, even with darkEnabled off
    dimEnabled: false,      // dim photos/videos
    dimBrightness: 50,      // percent (10..100); lower = dimmer
    keepColors: true,       // preserve hues (red/blue/… stay) vs a full colour negative
    textBrightness: 100,    // percent (50..100); how bright light text is
    bgBrightness: 8,        // percent (0..40); how light the dark background is
    invertImages: false,    // ON = photos/canvas invert with the page (colour-negative)
    invertVideos: false,    // ON = videos go negative as well (independent of invertImages)
  };

  // NB: never filter <picture> itself. The <img> inside it is often
  // position:absolute, and a filter on <picture> becomes that img's
  // containing block (width 0 on Behance etc.), collapsing the image to
  // nothing. Re-inverting the <img> alone is enough.
  //
  // <canvas> is re-inverted too: some sites (Google Docs/Sheets, chart
  // libraries, whiteboards) paint their real content — photos AND text —
  // onto a canvas instead of <img> tags. The page invert flips that canvas
  // to a colour-negative; re-inverting the canvas cancels it so the drawn
  // photos show in their true colours. On Google Docs the text painted on
  // that same canvas is darkened at the SOURCE by docs-dark.js (it rewrites
  // the colours Docs draws with), so Docs gets light readable text AND
  // true-colour images together. A page that is MOSTLY one big canvas is
  // skipped entirely by hasDominantCanvas(), so Figma/Canva/games are
  // unaffected.
  //
  // [data-gdc-media] marks elements that show a photo via CSS
  // background-image (thumbnails, avatars, gallery cards) — tagged by
  // scanDarkSurfaces(). Known video-embed iframes (YouTube/Vimeo players)
  // are restored too: the player chrome plus the video keep their real look
  // instead of going negative.
  //
  // The list is kept in two halves — still pictures and moving ones — because
  // "Invert images" is allowed to flip the stills while video keeps its true
  // colours: a negative photo is a look you may want, a negative video is
  // almost always a mistake.
  const STILLS = 'img:not([data-gdc-skip]), canvas, [data-gdc-media]';
  // The three named players are listed literally so a YouTube/Vimeo embed is
  // right from the very first paint, before any scanning happens. Every other
  // player — Hotmart, Wistia, JW, Loom, a player nobody has heard of yet — is
  // found while scanning and marked with [data-gdc-video]; see isVideoFrame().
  const VIDEOS = 'video, [data-gdc-video], '
    + 'iframe[src*="youtube.com/embed"], iframe[src*="youtube-nocookie.com/embed"], '
    + 'iframe[src*="player.vimeo.com"], iframe[src*="dailymotion.com/embed"]';
  const MEDIA = `${STILLS}, ${VIDEOS}`;

  function brightnessFactor(v) {
    v = Number(v);
    if (!isFinite(v)) v = 50;
    return Math.max(10, Math.min(100, v)) / 100; // 0.10 .. 1.00
  }

  /* ---- Keep already-dark UI dark ------------------------------------- *
   * Invert flips the WHOLE page, so a bar/banner/footer that the site
   * already styles dark comes out light. We tag those elements; CSS then
   * re-inverts each tagged element, which (against the page invert)
   * restores its original dark look. Photos inside a tagged element are
   * reset to no filter so the tag's invert + the page invert cancel and
   * leave the photo original. We tag only the outermost dark block in a
   * chain and skip near-full-screen wrappers (re-inverting those would
   * undo dark mode for the whole page).
   * ------------------------------------------------------------------- */
  const KEEPDARK = 'data-gdc-keepdark';
  const MEDIATAG = 'data-gdc-media';
  const VIDEOTAG = 'data-gdc-video';

  function ownBgLuminance(cs) {
    const bg = cs.backgroundColor;
    const m = bg.match(/[\d.]+/g);
    if (!m || m.length < 3) return null;
    const a = m.length >= 4 ? Number(m[3]) : 1;
    if (a < 0.5) return null; // mostly transparent — not a solid surface
    return (0.299 * +m[0] + 0.587 * +m[1] + 0.114 * +m[2]) / 255;
  }

  // A photo painted as a CSS background (thumbnail, avatar, gallery card)
  // rather than an <img>. Restored to true colour like any other image.
  // Guards: must be a real url() with no gradient overlay (heroes with text
  // over a darkened photo keep their designed look), not page-sized (a
  // wallpaper background also carries the page's text — restoring it would
  // undo dark mode wholesale), and effectively text-free (so we never flip
  // a text block back to blinding white just because it has a bg texture).
  function isBgPhoto(el, cs, w, h, vw, vh) {
    const bgi = cs.backgroundImage;
    if (!bgi || bgi.indexOf('url(') < 0 || bgi.indexOf('gradient') >= 0) return false;
    if (w < 40 || h < 40) return false;            // sprites/icons — leave them
    if (w > vw * 0.7 && h > vh * 0.7) return false;
    return (el.textContent || '').trim().length < 2;
  }

  /* ---- Is this <iframe> a video player? ------------------------------- *
   * A page cannot look inside a third-party frame, so the only clues are the
   * address and the shape of the box. Getting this right matters: a player
   * that is NOT recognised gets inverted along with the page, and the video
   * plays as a colour negative — white paper turns black, faces turn blue.
   *
   * Two ways in:
   *   1. The address belongs to a known video service. Cheap and certain.
   *   2. The address looks like a player ("/embed/", "player." and friends)
   *      AND the box is shaped like a video — wider than tall, roughly
   *      between 4:3 and 21:9, and big enough to actually watch. The shape
   *      test is what keeps embedded tweets, comment boxes, sign-up forms and
   *      newsletter widgets out: those are narrow and tall, so they keep
   *      inverting with the page and stay dark, as they should.
   * -------------------------------------------------------------------- */
  const VIDEO_HOSTS = /(youtube\.com|youtube-nocookie|youtu\.be|vimeo\.com|dailymotion\.com|wistia|hotmart|jwplayer|jwplat|brightcove|kaltura|vidyard|loom\.com|streamable|twitch\.tv|videodelivery|cloudflarestream|mediadelivery|b-cdn\.net|pandavideo|muse\.ai|sproutvideo|vturb|vzaar|gumlet|api\.video|flowplayer|rumble\.com|odysee|vooplayer|spotlightr|bunny(cdn|stream))/i;
  const PLAYERISH = /(^|[/.])players?[/.]|\/(embed|player|players|watch|video|stream)([/?#]|$)/i;

  function isVideoFrame(el) {
    const src = el.getAttribute('src') || el.getAttribute('data-src') || '';
    if (!src) return false;
    if (VIDEO_HOSTS.test(src)) return true;
    if (!PLAYERISH.test(src)) return false;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    if (w < 280 || h < 140) return false;   // too small to be something you watch
    const ratio = w / h;
    return ratio >= 1.2 && ratio <= 2.8;    // 4:3 through 21:9
  }

  function scanDarkSurfaces() {
    const root = document.body;
    if (!root) return;
    const vw = window.innerWidth || 1;
    const vh = window.innerHeight || 1;
    const els = root.getElementsByTagName('*');
    const n = Math.min(els.length, 6000); // safety cap on huge pages
    const keep = new Set();
    const media = new Set();
    const videos = new Set();

    // Frames are skipped by the main loop below (their insides are none of our
    // business), so the players among them are picked out separately.
    const frames = root.getElementsByTagName('iframe');
    for (let i = 0; i < Math.min(frames.length, 200); i += 1) {
      if (isVideoFrame(frames[i])) videos.add(frames[i]);
    }

    // Read-only pass first (no writes) to avoid layout thrashing.
    for (let i = 0; i < n; i += 1) {
      const el = els[i];
      if (!(el instanceof HTMLElement)) continue; // skip SVG/MathML internals
      const tag = el.tagName;
      if (tag === 'IMG' || tag === 'VIDEO' || tag === 'CANVAS'
        || tag === 'IFRAME' || tag === 'PICTURE') continue;
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      if (w < 40 || h < 20) continue;               // too small to matter
      const cs = getComputedStyle(el);

      if (isBgPhoto(el, cs, w, h, vw, vh)) {        // photo, not UI chrome
        media.add(el);
        continue;
      }

      if (w < 60) continue;
      if (w > vw * 0.7 && h > vh * 0.7) continue;    // page-sized wrapper — leave it
      const lum = ownBgLuminance(cs);
      if (lum == null || lum >= 0.35) continue;      // not a dark surface (rgb ~89)
      // Skip image cards / thumbnails: a dark background here is usually a
      // photo's dominant colour, not UI chrome. Re-inverting those would flip
      // the photo. Real chrome (banners, bars, footers) has no photo inside.
      if (el.querySelector('img, video, canvas')) continue;
      let anc = el.parentElement;
      let nested = false;
      while (anc && anc !== root) {
        if (keep.has(anc)) { nested = true; break; } // only the outermost
        anc = anc.parentElement;
      }
      if (!nested) keep.add(el);
    }

    // Reconcile tags (batched writes).
    root.querySelectorAll('[' + KEEPDARK + ']').forEach((el) => {
      if (!keep.has(el)) el.removeAttribute(KEEPDARK);
    });
    keep.forEach((el) => {
      if (!el.hasAttribute(KEEPDARK)) el.setAttribute(KEEPDARK, '');
    });
    root.querySelectorAll('[' + MEDIATAG + ']').forEach((el) => {
      if (!media.has(el)) el.removeAttribute(MEDIATAG);
    });
    media.forEach((el) => {
      if (!el.hasAttribute(MEDIATAG)) el.setAttribute(MEDIATAG, '');
    });
    root.querySelectorAll('[' + VIDEOTAG + ']').forEach((el) => {
      if (!videos.has(el)) el.removeAttribute(VIDEOTAG);
    });
    videos.forEach((el) => {
      if (!el.hasAttribute(VIDEOTAG)) el.setAttribute(VIDEOTAG, '');
    });
  }

  let darkObserver = null;
  let scanTimer = null;

  function scheduleScan() {
    if (scanTimer) return;
    scanTimer = setTimeout(() => {
      scanTimer = null;
      scanDarkSurfaces();
      if (!verdictLocked) startMeasuring(reapply);  // catch a dark theme that paints late
    }, 350);
  }

  function startDarkScan() {
    if (!document.body) {
      document.addEventListener('DOMContentLoaded', startDarkScan, { once: true });
      return;
    }
    scanDarkSurfaces();
    if (!darkObserver) {
      // New content (scroll, SPA navigation) may add more dark bars.
      darkObserver = new MutationObserver(scheduleScan);
      darkObserver.observe(document.body, { childList: true, subtree: true });
    }
  }

  function stopDarkScan() {
    if (darkObserver) { darkObserver.disconnect(); darkObserver = null; }
    if (scanTimer) { clearTimeout(scanTimer); scanTimer = null; }
    document.querySelectorAll('[' + KEEPDARK + '], [' + MEDIATAG + '], [' + VIDEOTAG + ']')
      .forEach((el) => {
        el.removeAttribute(KEEPDARK);
        el.removeAttribute(MEDIATAG);
        el.removeAttribute(VIDEOTAG);
      });
  }

  /* ---- Decide whether a page is ALREADY dark (so we DON'T invert it) --- *
   * The invert filter flips the WHOLE page, so running it on a site that is
   * already dark turns it LIGHT — the exact bug we must avoid. We opt a page
   * OUT of inverting when any of these hold:
   *   1. It DECLARES itself dark — color-scheme:dark, prefers-color-scheme, a
   *      self-invert filter, or a dark class/data-theme. Cheap and precise.
   *   2. The pixels we actually SAMPLE across the viewport read dark. We look at
   *      the REAL painted surface (document.elementsFromPoint), not just the
   *      declared <body> colour — many sites paint their dark background on a
   *      deeply nested container (#root, #__next, ytd-app) or via a gradient,
   *      which the old body-only check missed and wrongly inverted to white.
   *   3. It renders into a big <canvas> (Figma, Canva, games) — inverting flips
   *      the whole artwork and there are no <img> tags to flip back. Google
   *      Docs/Sheets also use canvas but ARE meant to darken, so they're exempt.
   * The verdict is REVISABLE for a few seconds and re-judged on SPA navigation,
   * so a theme that paints late (after hydration) un-flips instead of staying
   * wrong forever. Everything is in memory per page load — never persisted
   * per-domain (an old per-domain cache once wrongly skipped all of Pinterest).
   * -------------------------------------------------------------------- */
  const CANVAS_APP_EXEMPT = location.hostname === 'docs.google.com';

  // Per-site dark mode. The popup stores hostnames stripped of a leading
  // "www.", and a stored entry also covers its subdomains ("reddit.com"
  // darkens old.reddit.com too), so the user doesn't have to re-add a site
  // that greets them on a different subdomain.
  const HOST = location.hostname.replace(/^www\./, '');

  function siteListed(s) {
    const list = s && s.darkSites;
    if (!Array.isArray(list)) return false;
    return list.some((h) => h === HOST || HOST.endsWith(`.${h}`));
  }

  // Dark mode runs when the global switch is on OR this site is on the list.
  function wantsDark(s) { return !!s.darkEnabled || siteListed(s); }
  const OS_DARK = window.matchMedia('(prefers-color-scheme: dark)');
  const REVISE_WINDOW_MS = 4000;   // keep re-judging this long after first paint
  const reapply = () => chrome.storage.sync.get(DEFAULTS, apply);

  let pageVerdict = null;          // 'invert' | 'skip' | null (not measured yet)
  let committedVerdict = null;     // last verdict actually pushed to apply()
  let verdictLocked = false;       // true once we stop re-judging this page load
  let measuring = false;           // a poll loop is currently running
  let measureStart = 0;            // when the current measurement window opened
  let darkModeOn = false;          // mirrors s.darkEnabled, for the SPA hook
  let lastReset = 0;               // coalesces bursts of SPA navigations

  /* ---- Colour helpers ------------------------------------------------- */
  // Rec.709 luma (what the eye perceives), 0 (black) .. 1 (white).
  function rec709(r, g, b) { return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255; }

  function parseCssColor(str) {
    if (!str) return null;
    if (str === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
    const m = str.match(/[\d.]+/g);
    if (!m || m.length < 3) return null;
    return { r: +m[0], g: +m[1], b: +m[2], a: m.length >= 4 ? +m[3] : 1 };
  }

  function hexToRgb(h) {
    h = h.replace('#', '');
    if (h.length === 3) h = h.split('').map((c) => c + c).join('');
    if (h.length !== 6 && h.length !== 8) return null;
    const r = parseInt(h.slice(0, 2), 16);
    const g = parseInt(h.slice(2, 4), 16);
    const b = parseInt(h.slice(4, 6), 16);
    if (isNaN(r) || isNaN(g) || isNaN(b)) return null;
    const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
    return { r, g, b, a };
  }

  // Luma of a colour composited over the browser's default white viewport.
  function lightnessOverWhite(c) { return (1 - c.a) * 1 + c.a * rec709(c.r, c.g, c.b); }

  // Average luma of the colour stops in a CSS gradient. A dark background
  // painted with a gradient reads as a transparent backgroundColor, so we peek
  // at the stops instead of wrongly treating it as "no background = light".
  function gradientLightness(bgImage) {
    if (!bgImage || bgImage.indexOf('gradient') < 0) return null;
    const stops = bgImage.match(/rgba?\([^)]*\)|#[0-9a-fA-F]{3,8}/g);
    if (!stops) return null;
    let sum = 0, n = 0;
    for (const s of stops) {
      const c = s[0] === '#' ? hexToRgb(s) : parseCssColor(s);
      if (c) { sum += lightnessOverWhite(c); n += 1; }
    }
    return n ? sum / n : null;
  }

  /* ---- Readiness gate ------------------------------------------------- *
   * Don't trust a light reading (which would trigger an invert) until the page
   * has actually rendered something styled. Otherwise an empty white shell mid-
   * load reads "light" and we'd invert it before its dark theme even paints.
   * -------------------------------------------------------------------- */
  function canCheckForStyle() {
    const b = document.body;
    if (!b || b.scrollHeight <= 0 || document.documentElement.clientHeight <= 0) return false;
    let hasChild = false;
    for (const c of b.children) {
      const t = c.tagName;
      if (t !== 'SCRIPT' && t !== 'STYLE' && t !== 'LINK' && t !== 'TEMPLATE') { hasChild = true; break; }
    }
    if (!hasChild) return false;
    return document.styleSheets.length > 0
      || getComputedStyle(document.documentElement).backgroundColor !== 'rgba(0, 0, 0, 0)'
      || !!document.querySelector('meta[name="color-scheme"]');
  }

  /* ---- Layer 1: cheap "the site declares itself dark" checks ---------- */
  function fastStyleVerdict() {
    const de = document.documentElement;
    const rs = getComputedStyle(de);
    const osDark = OS_DARK.matches;
    const cs = (rs.colorScheme || '').toLowerCase();
    if (cs === 'dark') return 'skip';
    if (cs.includes('dark') && osDark) return 'skip';        // 'light dark' honoured only when the OS is dark
    // A site that already inverts itself — but NOT our own gdc-dark filter.
    if (!de.classList.contains('gdc-dark') && (rs.filter || '').includes('invert(')) return 'skip';
    const meta = (document.querySelector('meta[name="color-scheme"]')?.content || '').toLowerCase().trim();
    if (meta === 'dark') return 'skip';
    if (meta.includes('dark') && osDark) return 'skip';
    for (const el of [de, document.body]) {
      if (!el) continue;
      if (el.classList.contains('dark')) return 'skip';
      const d = el.dataset || {};
      if (d.theme === 'dark' || d.colorMode === 'dark' || d.mode === 'dark') return 'skip';
    }
    return null;
  }

  // True when a single <canvas> covers most of the viewport (design apps/games).
  function hasDominantCanvas() {
    if (CANVAS_APP_EXEMPT) return false;
    const area = window.innerWidth * window.innerHeight;
    if (!area) return false;
    for (const c of document.querySelectorAll('canvas')) {
      const r = c.getBoundingClientRect();
      if (r.width > 200 && r.height > 200 && r.width * r.height >= area * 0.5) {
        return true;
      }
    }
    return false;
  }

  /* ---- Layer 2: sample the REAL painted surface across the viewport --- *
   * A 4x4 (3x3 on narrow screens) grid of interior points. At each point we
   * read the actual stack of painted elements (elementsFromPoint) and take the
   * first one that really paints a colour — opaque background, else a gradient,
   * else we infer the surface from the text colour (light text ⇒ dark surface).
   * Points landing on photos/videos/canvas don't vote. Majority (>=60%) rules,
   * so a lone light modal on a dark page can't force a white-flash invert.
   * -------------------------------------------------------------------- */
  function gridVote() {
    const vw = window.innerWidth, vh = window.innerHeight;
    if (!vw || !vh) return 'unknown';
    const cols = vw < 600 ? 3 : 4;
    const rows = vw < 600 ? 3 : 4;
    const seen = new Set();
    let dark = 0, light = 0;

    for (let i = 1; i <= cols; i += 1) {
      for (let j = 1; j <= rows; j += 1) {
        const x = vw * i / (cols + 1);
        const y = vh * j / (rows + 1);
        const stack = document.elementsFromPoint(x, y) || [];
        let steps = 0;
        for (const el of stack) {
          if (steps >= 8) break;             // cap the walk on deep DOMs
          steps += 1;
          if (seen.has(el)) continue;
          const tag = el.tagName;
          if (tag === 'IMG' || tag === 'VIDEO' || tag === 'CANVAS'
            || tag === 'PICTURE' || tag === 'SVG') break;    // media point — no vote
          const cs = getComputedStyle(el);
          const bg = parseCssColor(cs.backgroundColor);
          if (bg && bg.a >= 0.5) {           // opaque surface — decisive
            seen.add(el);
            const L = lightnessOverWhite(bg);
            if (L < 0.32) dark += 1; else if (L > 0.55) light += 1;
            break;
          }
          const gl = gradientLightness(cs.backgroundImage);
          if (gl != null) {
            seen.add(el);
            if (gl < 0.32) dark += 1; else if (gl > 0.55) light += 1;
            break;
          }
          if (bg && bg.a > 0 && bg.a < 0.5) continue;        // translucent — keep walking down
          const txt = parseCssColor(cs.color);               // transparent bg — infer from text
          if (txt) {
            seen.add(el);
            if (rec709(txt.r, txt.g, txt.b) > 0.5) dark += 1; else light += 1;
            break;
          }
        }
      }
    }

    const decisive = dark + light;
    if (decisive === 0) return 'unknown';    // all-grey / all-media — defer, don't guess
    return (dark / decisive) >= 0.6 ? 'skip' : 'invert';
  }

  // Returns 'invert' (light page, safe to darken), 'skip' (already dark or a
  // canvas app — leave it alone), or 'unknown' (page not settled yet).
  function measurePage() {
    if (!document.body) return 'unknown';
    if (fastStyleVerdict()) return 'skip';
    if (hasDominantCanvas()) return 'skip';
    if (!canCheckForStyle()) return 'unknown';
    return gridVote();
  }

  /* ---- Apply the verdict, and keep re-judging for a few seconds ------- *
   * 'skip' (already dark) locks IMMEDIATELY — a dark reading is trustworthy and
   * locking it means we never invert the page, not even for one frame. 'invert'
   * is applied PROVISIONALLY but we keep sampling for REVISE_WINDOW_MS so a dark
   * theme that paints late flips us back to 'skip' (un-inverting). When nothing
   * is measurable by the deadline we default to 'skip': leaving a light page un-
   * darkened is a mild miss; blinding-white-flashing a dark page is the failure
   * we must never ship.
   * -------------------------------------------------------------------- */
  function startMeasuring(reapplyFn) {
    if (verdictLocked || measuring) return;
    measuring = true;
    if (!measureStart) measureStart = Date.now();

    const tick = () => {
      if (verdictLocked) { measuring = false; return; }
      const v = measurePage();
      const elapsed = Date.now() - measureStart;

      if (v === 'skip') {
        if (committedVerdict !== 'skip') { committedVerdict = 'skip'; pageVerdict = 'skip'; reapplyFn(); }
        verdictLocked = true; measuring = false;
        return;
      }
      if (v === 'invert' && committedVerdict !== 'invert') {
        committedVerdict = 'invert'; pageVerdict = 'invert'; reapplyFn();
      }

      if (elapsed < REVISE_WINDOW_MS) {
        setTimeout(tick, elapsed < 800 ? 100 : 200);
      } else {
        if (pageVerdict == null) { pageVerdict = 'skip'; committedVerdict = 'skip'; reapplyFn(); }
        verdictLocked = true; measuring = false;
      }
    };

    if (document.body) tick();
    else document.addEventListener('DOMContentLoaded', tick, { once: true });
  }

  // A single-page-app route change is a brand-new page: re-judge it. We keep the
  // current verdict until a fresh reading differs, so a same-theme route doesn't
  // flash. Only while dark mode is actually on. Never persisted.
  function resetVerdict() {
    if (!darkModeOn) return;
    const now = Date.now();
    if (now - lastReset < 500) return;
    lastReset = now;
    verdictLocked = false;
    measuring = false;
    measureStart = 0;
    startMeasuring(reapply);
  }

  function apply(s) {
    const root = document.documentElement;
    let style = document.getElementById(STYLE_ID);

    darkModeOn = wantsDark(s);
    const dim = !!s.dimEnabled;

    // Text/background brightness targets (shared by the generic page filter
    // and the Docs source-paint below).
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const t = clamp((Number(s.textBrightness) || 100) / 100, 0.5, 1);      // text target luminance
    let g = clamp((Number(s.bgBrightness) || 0) / 100, 0, 0.45);           // background target luminance
    if (g > t - 0.05) g = Math.max(0, t - 0.05);                           // bg must stay darker than text

    // Google Docs: the canvas colours must be right from the very FIRST tile
    // Docs paints — Docs repaints already-painted tiles only on a REAL window
    // resize (a synthetic resize event with unchanged dimensions is ignored),
    // so switching the flag on late leaves the first screens black-on-dark.
    // The flag therefore follows the stored SETTING immediately, not the
    // async page verdict: docs.google.com is a light site that always ends
    // up 'invert' anyway, and storage arrives long before Docs first paints.
    // The attribute value carries the text/bg brightness targets (percent) so
    // the sliders shape the SOURCE paint — and never touch images.
    const docsDark = CANVAS_APP_EXEMPT && darkModeOn && !s.invertImages;
    if (root && CANVAS_APP_EXEMPT) {
      if (docsDark) {
        root.setAttribute('data-gdc-docs-dark',
          `${Math.round(t * 100)},${Math.round(g * 100)}`);
      } else {
        root.removeAttribute('data-gdc-docs-dark');
      }
    }
    // Only actually invert when the user wants dark AND the page qualifies
    // (light, not already-dark, not a canvas app). Until measured, hold off
    // inverting so an already-dark or canvas site is never flipped, not even
    // for a frame.
    let dark = false;
    if (darkModeOn) {
      if (pageVerdict === 'invert') dark = true;
      else if (pageVerdict == null) startMeasuring(reapply);
    }

    if (!dark && !dim) {
      if (style) style.textContent = '';
      if (root) root.classList.remove('gdc-dark');
      stopDarkScan();
      return;
    }

    if (!style) {
      style = document.createElement('style');
      style.id = STYLE_ID;
      (document.head || document.documentElement).appendChild(style);
    }

    // ---- Build the dark-mode filters ------------------------------------
    // Page filter = invert (flip light<->dark) + optional hue-rotate(180) (keep
    // hues, so red stays red) + contrast(C) & brightness(B). C and B are chosen
    // so the BACKGROUND lands at the "bg brightness" level and the TEXT lands at
    // the "text brightness" level:
    //   after invert, white bg -> 0 (black), black text -> 1 (white);
    //   contrast(C) then brightness(B) map 0 -> g and 1 -> t, where
    //   B = t + g  and  C = (t - g) / (t + g).
    // Photos/video/canvas get the INVERSE of the C/B extra prepended, so it
    // cancels and images keep true colours (only the optional dimmer changes
    // them). ORDER MATTERS: dimmer first (survives the double invert), then the
    // restore chain; the two invert+hue-rotate pairs cancel.
    //
    // On Google Docs the C/B shaping is SKIPPED (B = C = 1): squeezing the
    // whole page into the [g,t] brightness range would also squeeze the
    // images drawn on the Docs canvas — no restore chain can undo that
    // (values pushed outside 0..1 are clipped, information is gone), which
    // made the text-brightness slider visibly dim photos. Instead the t/g
    // targets ride the data attribute above and docs-dark.js paints the text
    // and paper AT those levels, so the page filter can stay a pure lossless
    // flip and images pass through mathematically untouched.
    const hue = s.keepColors === false ? '' : ' hue-rotate(180deg)';
    const p0 = `invert(1)${hue}`;                                          // the colour-preserving invert
    const useCB = !docsDark;
    const B = useCB ? clamp(t + g, 0.1, 2) : 1;
    const C = useCB ? clamp((t - g) / (t + g), 0.3, 1) : 1;
    const pageFilter = useCB
      ? `${p0} contrast(${C.toFixed(3)}) brightness(${B.toFixed(3)})`
      : p0;
    const restore = useCB
      ? `brightness(${(1 / B).toFixed(3)}) contrast(${(1 / C).toFixed(3)}) ${p0}`
      : p0;

    const dimF = brightnessFactor(s.dimBrightness).toFixed(3);

    // Which media KEEP their true colours (i.e. get the restore filter). In dark
    // mode:
    //   • default            -> all media restored to true colour. (Google
    //     Docs text stays readable because docs-dark.js darkens the canvas
    //     at the source — no trade-off between text and images anymore.)
    //   • "Invert images" ON -> photos and canvas go negative with the page.
    //   • "Invert videos" ON -> video does. The two are separate switches
    //     because a negative photo is a look somebody may want, while a
    //     negative video is almost always just wrong.
    let restoreList = [];
    if (!(dark && s.invertImages)) restoreList = restoreList.concat(STILLS.split(', '));
    if (!(dark && s.invertVideos)) restoreList = restoreList.concat(VIDEOS.split(', '));

    const scope = dark ? 'html.gdc-dark ' : '';

    let css = '';
    if (dark) {
      // Force a light background on <html> so the invert has something to turn
      // dark. Sites like Pinterest leave <html>/<body> transparent, so without
      // this the browser's default white viewport (which sits *behind* <html>
      // and is not covered by the filter) shows through and stays white.
      css += `html.gdc-dark { background-color: #ffffff !important; filter: ${pageFilter} !important; }\n`;
      // Re-invert already-dark bars/banners so they keep their original look...
      css += `html.gdc-dark [${KEEPDARK}] { filter: ${restore} !important; }\n`;
      // ...but let media inside them fall back to no filter, so the tag's invert
      // and the page invert cancel and the photo shows normally.
      css += `html.gdc-dark [${KEEPDARK}] img, html.gdc-dark [${KEEPDARK}] video, html.gdc-dark [${KEEPDARK}] canvas, html.gdc-dark [${KEEPDARK}] [${MEDIATAG}], html.gdc-dark [${KEEPDARK}] iframe { filter: none !important; }\n`;
      // Restore true colour on the chosen media (dimmer first, then the cancel
      // chain). Media NOT listed here simply inherit the page invert = negative.
      if (restoreList.length) {
        const sel = restoreList.map((m) => scope + m).join(',\n      ');
        const f = (dim ? `brightness(${dimF}) ` : '') + restore;
        css += `${sel} { filter: ${f} !important; }`;
      }
    } else if (dim) {
      // Dimmer only (page not inverted): just lower media brightness.
      const sel = MEDIA.split(', ').join(',\n      ');
      css += `${sel} { filter: brightness(${dimF}) !important; }`;
    }

    style.textContent = css;
    if (root) root.classList.toggle('gdc-dark', dark);

    if (dark) startDarkScan();
    else stopDarkScan();
  }

  chrome.storage.sync.get(DEFAULTS, apply);

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    chrome.storage.sync.get(DEFAULTS, apply);
  });

  // Re-judge on single-page-app navigations. Client-side route changes don't
  // reload the page, so a verdict from the previous route would otherwise stick
  // (e.g. a dark route -> light route staying un-darkened). Wrapped once, never
  // throws, always calls the original.
  (function hookSpaNavigation() {
    for (const method of ['pushState', 'replaceState']) {
      const original = history[method];
      if (typeof original !== 'function') continue;
      history[method] = function () {
        let result;
        try { result = original.apply(this, arguments); }
        finally { try { resetVerdict(); } catch (_) { /* never break the site's router */ } }
        return result;
      };
    }
    window.addEventListener('popstate', () => { try { resetVerdict(); } catch (_) {} });
  })();
})();

/* ------------------------------------------------------------------ *
 * Video timeline overlay — draws a slim progress bar + time readout on
 * top of playing videos that hide their own timeline (Instagram), plus a
 * playback-speed pill.
 *
 *   • vtInstagram  (default ON):  overlay on instagram.com videos
 *   • vtShorts     (default ON):  speed pill + time on YouTube Shorts
 *   • vtEverywhere (default OFF): overlay on every site's videos
 *
 * The bar is click/drag-seekable. Videos that already show native
 * browser controls are skipped (they have a timeline of their own).
 * Everything lives in one absolutely-positioned element per video,
 * repositioned every animation frame from the video's on-screen rect,
 * so it survives Instagram's constant re-layouts and scrolling.
 * ------------------------------------------------------------------ */
(() => {
  const VT_DEFAULTS = { vtInstagram: true, vtShorts: true, vtEverywhere: false };
  const IS_INSTAGRAM = location.hostname === 'instagram.com'
    || location.hostname.endsWith('.instagram.com');
  const IS_YOUTUBE = location.hostname === 'youtube.com'
    || location.hostname.endsWith('.youtube.com');
  // YouTube is a single-page app: the path flips in and out of /shorts/
  // without a reload, so this has to be asked again on every navigation.
  const isShorts = () => IS_YOUTUBE && /^\/shorts(\/|$)/.test(location.pathname);
  const STYLE_ID = 'gdc-vt-style';
  const MIN_W = 150;   // ignore tiny preview/thumbnail videos
  const MIN_H = 80;

  let enabled = false;
  let vtObserver = null;
  let vtScanTimer = null;
  let rafId = null;
  const records = new Set();      // { video, root, fill, time, dragging, lastText }
  const attached = new WeakSet(); // videos that already have an overlay

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      .gdc-vt {
        position: absolute;
        z-index: 2147483646;
        pointer-events: none;
        font: 11px/1 -apple-system, "Segoe UI", Roboto, Arial, sans-serif;
        user-select: none;
        -webkit-user-select: none;
      }
      .gdc-vt-track {
        position: absolute;
        left: 10px; right: 10px; bottom: 12px;
        height: 4px;
        border-radius: 3px;
        background: rgba(255, 255, 255, 0.35);
        box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.25);
        pointer-events: auto;
        cursor: pointer;
      }
      .gdc-vt-track::before {
        content: "";
        position: absolute;
        left: 0; right: 0; top: -10px; bottom: -8px;
      }
      .gdc-vt-track:hover { height: 6px; }
      .gdc-vt-fill {
        position: absolute;
        left: 0; top: 0; bottom: 0;
        width: 100%;
        border-radius: 3px;
        background: #fff;
        transform-origin: 0 50%;
        transform: scaleX(0);
      }
      .gdc-vt-time {
        position: absolute;
        right: 10px; bottom: 22px;
        color: #fff;
        background: rgba(0, 0, 0, 0.55);
        padding: 3px 6px;
        border-radius: 4px;
        font-variant-numeric: tabular-nums;
        letter-spacing: 0.02em;
      }
      /* Instagram parks its round mute/speaker button in the bottom-right
         corner of the video, right on top of our time readout. Shift the
         time left so the button no longer covers it. */
      .gdc-vt-ig .gdc-vt-time { right: 64px; }
      /* That same button's lower edge sits right where the track (and its
         invisible grab padding) begins, so aiming at the speaker often hit
         the very end of the bar and jumped the video to its last frame.
         Drop the whole strip closer to the bottom edge and trim the grab
         padding above it, leaving clear air under the button. */
      .gdc-vt-ig .gdc-vt-track { bottom: 4px; }
      .gdc-vt-ig .gdc-vt-track::before { top: -6px; }
      .gdc-vt-ig .gdc-vt-time,
      .gdc-vt-ig .gdc-vt-speed { bottom: 14px; }
      .gdc-vt-speed {
        position: absolute;
        left: 10px; bottom: 22px;
        display: flex;
        align-items: stretch;
        color: #fff;
        background: rgba(0, 0, 0, 0.55);
        border-radius: 4px;
        overflow: hidden;
        pointer-events: auto;
      }
      .gdc-vt-speed > span {
        padding: 3px 7px;
        cursor: pointer;
        font-variant-numeric: tabular-nums;
      }
      .gdc-vt-speed > span:hover { background: rgba(255, 255, 255, 0.25); }
      .gdc-vt-rate { min-width: 34px; text-align: center; }
      /* YouTube Shorts draws its own seekable progress bar along the bottom
         edge, so ours would only fight for those pixels — drop the track.
         Of the four corners none is free: the channel row and the video
         title cover the bottom-left, and YouTube's own play / mute and
         caption / menu buttons sit in both top corners. The top centre is
         the one strip nothing claims, so the speed pill goes there. The
         time readout stays bottom-right, where it still reads clearly. */
      .gdc-vt-yt .gdc-vt-track { display: none; }
      .gdc-vt-yt .gdc-vt-speed {
        left: 50%; right: auto; top: 12px; bottom: auto;
        transform: translateX(-50%);
      }
      .gdc-vt-yt .gdc-vt-time { right: 12px; bottom: 16px; top: auto; }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  function removeStyle() {
    document.getElementById(STYLE_ID)?.remove();
  }

  function fmtTime(sec) {
    if (!isFinite(sec) || sec < 0) sec = 0;
    sec = Math.floor(sec);
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = String(sec % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
  }

  /* Playback-speed control: −  1×  +  pill at the bottom-left of the video.
   * One page-wide rate, re-applied every frame because Instagram and
   * YouTube both reset playbackRate when they swap video sources. */
  const RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];
  let rate = 1;
  let rateTouched = false;  // never touch playbackRate until the user does

  function fmtRate(r) {
    return (r % 1 ? r.toFixed(2).replace(/0$/, '') : String(r)) + '×';
  }

  function stepRate(dir) {
    rateTouched = true;
    if (dir === 0) {
      rate = 1;
    } else {
      const i = RATES.indexOf(rate);
      rate = RATES[Math.max(0, Math.min(RATES.length - 1, i + dir))];
    }
    for (const rec of records) {
      rec.rateLabel.textContent = fmtRate(rate);
      try { rec.video.playbackRate = rate; } catch (_) {}
    }
  }

  function seekTo(rec, clientX) {
    const { video, track } = rec;
    const d = video.duration;
    if (!d || !isFinite(d)) return;
    const rect = track.getBoundingClientRect();
    if (rect.width <= 0) return;
    const frac = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    try { video.currentTime = frac * d; } catch (_) { /* not seekable yet */ }
  }

  /* Instagram covers its videos with transparent click-catcher layers that
   * stack above our overlay, so events aimed at the track may never reach
   * it. Instead of element listeners, handle pointer events at the document
   * level in the CAPTURE phase: hit-test the pointer against every visible
   * track ourselves, seek, and stop the event before the site's own
   * tap-to-pause / open-post handlers see it. */
  const HIT_ABOVE = 12;     // extra grab room around the slim 4px track
  const HIT_BELOW = 10;
  const HIT_ABOVE_IG = 6;   // less, to stay clear of Instagram's mute button

  let dragRec = null;            // record currently being dragged, if any
  let swallowClickUntil = 0;     // suppress the click that follows a drag

  function hitRec(x, y) {
    for (const rec of records) {
      if (rec.root.style.display === 'none') continue;
      const r = rec.track.getBoundingClientRect();
      if (r.width <= 0) continue;
      const above = IS_INSTAGRAM ? HIT_ABOVE_IG : HIT_ABOVE;
      if (x >= r.left && x <= r.right
        && y >= r.top - above && y <= r.bottom + HIT_BELOW) return rec;
    }
    return null;
  }

  function pointOf(e) {
    if (typeof e.clientX === 'number') return e;
    return (e.touches && e.touches[0]) || (e.changedTouches && e.changedTouches[0]) || null;
  }

  // Returns -1 (slower), 0 (reset to 1×), +1 (faster), or null (no hit).
  function hitSpeed(x, y) {
    for (const rec of records) {
      if (rec.root.style.display === 'none') continue;
      const parts = [[rec.slower, -1], [rec.rateLabel, 0], [rec.faster, 1]];
      for (const [el, dir] of parts) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && x >= r.left && x <= r.right
          && y >= r.top - 4 && y <= r.bottom + 4) return dir;
      }
    }
    return null;
  }

  function onDocPointerDown(e) {
    if (e.isPrimary === false) return;
    const dir = hitSpeed(e.clientX, e.clientY);
    if (dir !== null) {
      if (e.cancelable) e.preventDefault();
      e.stopImmediatePropagation();
      stepRate(dir);
      swallowClickUntil = Date.now() + 400;
      return;
    }
    const rec = hitRec(e.clientX, e.clientY);
    if (!rec) return;
    if (e.cancelable) e.preventDefault();
    e.stopImmediatePropagation();
    dragRec = rec;
    seekTo(rec, e.clientX);
  }

  function onDocPointerMove(e) {
    if (!dragRec) return;
    if (e.cancelable) e.preventDefault();
    e.stopImmediatePropagation();
    seekTo(dragRec, e.clientX);
  }

  function onDocPointerEnd(e) {
    if (!dragRec) return;
    e.stopImmediatePropagation();
    dragRec = null;
    swallowClickUntil = Date.now() + 400;
  }

  // Companion mouse/touch/click events fired alongside the pointer events
  // (or right after a drag) must not leak through to the site.
  function onDocSwallow(e) {
    if (dragRec || Date.now() < swallowClickUntil) {
      e.stopImmediatePropagation();
      if (e.cancelable) e.preventDefault();
      return;
    }
    const p = pointOf(e);
    if (p && (hitRec(p.clientX, p.clientY) || hitSpeed(p.clientX, p.clientY) !== null)) {
      e.stopImmediatePropagation();
    }
  }

  const DOC_LISTENERS = [
    ['pointerdown', onDocPointerDown],
    ['pointermove', onDocPointerMove],
    ['pointerup', onDocPointerEnd],
    ['pointercancel', onDocPointerEnd],
    ['mousedown', onDocSwallow],
    ['mouseup', onDocSwallow],
    ['click', onDocSwallow],
    ['touchstart', onDocSwallow],
    ['touchmove', onDocSwallow],
    ['touchend', onDocSwallow],
  ];
  let docListenersOn = false;

  function addDocListeners() {
    if (docListenersOn) return;
    docListenersOn = true;
    for (const [type, fn] of DOC_LISTENERS) {
      document.addEventListener(type, fn, { capture: true, passive: false });
    }
  }

  function removeDocListeners() {
    if (!docListenersOn) return;
    docListenersOn = false;
    dragRec = null;
    for (const [type, fn] of DOC_LISTENERS) {
      document.removeEventListener(type, fn, { capture: true });
    }
  }

  function attach(video) {
    if (attached.has(video)) return;
    const parent = video.parentElement;
    if (!parent) return;
    // A video with native browser controls already shows a timeline.
    if (video.controls) return;
    attached.add(video);

    // The overlay is placed from its offsetParent's rect, so making the
    // parent the offsetParent is only a convenience. On YouTube it is a
    // hazard: the player positions the <video> itself, and turning its
    // container into a containing block would move the picture. Leave
    // YouTube's layout alone and position against whatever is above it.
    if (!IS_YOUTUBE && getComputedStyle(parent).position === 'static') {
      parent.style.position = 'relative';
    }

    const root = document.createElement('div');
    root.className = 'gdc-vt'
      + (IS_INSTAGRAM ? ' gdc-vt-ig' : '')
      + (isShorts() ? ' gdc-vt-yt' : '');
    const track = document.createElement('div');
    track.className = 'gdc-vt-track';
    const fill = document.createElement('div');
    fill.className = 'gdc-vt-fill';
    const time = document.createElement('div');
    time.className = 'gdc-vt-time';
    const speed = document.createElement('div');
    speed.className = 'gdc-vt-speed';
    const slower = document.createElement('span');
    slower.textContent = '−';
    const rateLabel = document.createElement('span');
    rateLabel.className = 'gdc-vt-rate';
    rateLabel.textContent = fmtRate(rate);
    const faster = document.createElement('span');
    faster.textContent = '+';
    speed.append(slower, rateLabel, faster);
    track.appendChild(fill);
    root.appendChild(track);
    root.appendChild(time);
    root.appendChild(speed);
    parent.appendChild(root);

    const rec = { video, root, track, fill, time, slower, rateLabel, faster, lastText: '' };
    if (rateTouched) { try { video.playbackRate = rate; } catch (_) {} }

    records.add(rec);
    startLoop();
  }

  function detach(rec) {
    if (dragRec === rec) dragRec = null;
    records.delete(rec);
    attached.delete(rec.video);
    rec.root.remove();
  }

  function updateRec(rec) {
    const { video, root, fill, time } = rec;

    if (!video.isConnected || !root.isConnected) {
      detach(rec);           // site re-rendered; the scanner re-attaches
      return;
    }
    if (video.controls) { root.style.display = 'none'; return; }

    const d = video.duration;
    const vr = video.getBoundingClientRect();
    if (vr.width < MIN_W || vr.height < MIN_H || !d || !isFinite(d)) {
      root.style.display = 'none';
      return;
    }
    // Feeds (Instagram) and the Shorts carousel keep the neighbouring clips
    // alive off-screen. Their overlays can't be seen, but they would still
    // answer hit-tests, so take them out of play while they're out of view.
    if (vr.bottom <= 0 || vr.top >= innerHeight
      || vr.right <= 0 || vr.left >= innerWidth) {
      root.style.display = 'none';
      return;
    }
    root.style.display = 'block';

    const host = root.offsetParent || root.parentElement;
    if (host) {
      const hr = host.getBoundingClientRect();
      root.style.left = `${vr.left - hr.left + host.scrollLeft}px`;
      root.style.top = `${vr.top - hr.top + host.scrollTop}px`;
      root.style.width = `${vr.width}px`;
      root.style.height = `${vr.height}px`;
    }

    // Instagram and YouTube silently reset playbackRate on source swaps.
    if (rateTouched && video.playbackRate !== rate) {
      try { video.playbackRate = rate; } catch (_) {}
    }

    const frac = Math.max(0, Math.min(1, video.currentTime / d));
    fill.style.transform = `scaleX(${frac.toFixed(4)})`;

    const text = `${fmtTime(video.currentTime)} / ${fmtTime(d)}`;
    if (text !== rec.lastText) {
      rec.lastText = text;
      time.textContent = text;
    }
  }

  function tick() {
    rafId = null;
    if (!enabled) return;
    for (const rec of Array.from(records)) updateRec(rec);
    if (records.size) rafId = requestAnimationFrame(tick);
  }

  function startLoop() {
    if (enabled && rafId == null && records.size) {
      rafId = requestAnimationFrame(tick);
    }
  }

  function scanVideos() {
    document.querySelectorAll('video').forEach(attach);
  }

  function scheduleVtScan() {
    if (vtScanTimer) return;
    vtScanTimer = setTimeout(() => {
      vtScanTimer = null;
      if (enabled) { scanVideos(); startLoop(); }
    }, 300);
  }

  function start() {
    ensureStyle();
    addDocListeners();
    scanVideos();
    startLoop();
    if (!vtObserver) {
      // Instagram adds/removes videos constantly as you scroll.
      vtObserver = new MutationObserver(scheduleVtScan);
      vtObserver.observe(document.documentElement, { childList: true, subtree: true });
    }
  }

  function stop() {
    if (vtObserver) { vtObserver.disconnect(); vtObserver = null; }
    if (vtScanTimer) { clearTimeout(vtScanTimer); vtScanTimer = null; }
    if (rafId != null) { cancelAnimationFrame(rafId); rafId = null; }
    removeDocListeners();
    if (rateTouched) {
      for (const rec of records) { try { rec.video.playbackRate = 1; } catch (_) {} }
      rate = 1;
      rateTouched = false;
    }
    Array.from(records).forEach(detach);
    removeStyle();
  }

  function setEnabled(on) {
    if (on === enabled) return;
    enabled = on;
    if (on) {
      if (document.body) start();
      else document.addEventListener('DOMContentLoaded', () => { if (enabled) start(); }, { once: true });
    } else {
      stop();
    }
  }

  let settings = { ...VT_DEFAULTS };

  function computeEnabled(s) {
    return !!s.vtEverywhere
      || (!!s.vtInstagram && IS_INSTAGRAM)
      || (!!s.vtShorts && isShorts());
  }

  function refresh() {
    setEnabled(computeEnabled(settings));
  }

  /* YouTube never reloads the page, so nothing here would ever re-run when
   * you go from the home feed into Shorts (or back out). Watch for the
   * navigation and ask again. yt-navigate-finish covers the in-app clicks;
   * the poll is the safety net for the routes that don't fire it. */
  if (IS_YOUTUBE) {
    let lastPath = location.pathname;
    const onNav = () => {
      if (location.pathname === lastPath) return;
      lastPath = location.pathname;
      refresh();
    };
    document.addEventListener('yt-navigate-finish', onNav, true);
    window.addEventListener('popstate', onNav);
    setInterval(onNav, 700);
  }

  chrome.storage.sync.get(VT_DEFAULTS, (s) => { settings = s; refresh(); });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    if (!('vtInstagram' in changes) && !('vtShorts' in changes)
      && !('vtEverywhere' in changes)) return;
    chrome.storage.sync.get(VT_DEFAULTS, (s) => { settings = s; refresh(); });
  });
})();
