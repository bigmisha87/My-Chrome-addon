/* ------------------------------------------------------------------ *
 * The result tab.
 *
 * Asks the background page for the strips it just collected, glues them
 * onto one tall canvas, shows the result, and exports it as PNG, JPEG or
 * PDF. Nothing leaves the browser.
 *
 * A canvas cannot be arbitrarily tall — Chrome refuses somewhere past a
 * few hundred million pixels — so a very long page is stitched onto
 * several canvases ("parts") and saved as several files, or as several
 * runs of pages inside one PDF.
 * ------------------------------------------------------------------ */

const MAX_PART_DIM = 32000;      // px per side, well inside Chrome's ceiling
const MAX_PART_AREA = 50e6;      // px total per part (~200 MB of memory)

const els = {
  title: document.getElementById('pageTitle'),
  meta: document.getElementById('pageMeta'),
  shots: document.getElementById('shots'),
  splitnote: document.getElementById('splitnote'),
  status: document.getElementById('status'),
  saveBtn: document.getElementById('saveBtn'),
  copyBtn: document.getElementById('copyBtn'),
  formatInputs: document.querySelectorAll('input[name="fmt"]'),
  qualityGroup: document.getElementById('qualityGroup'),
  quality: document.getElementById('quality'),
  qualityVal: document.getElementById('qualityVal'),
  paperGroup: document.getElementById('paperGroup'),
  paper: document.getElementById('paper'),
  stamp: document.getElementById('stamp'),
  stampGroup: document.getElementById('stampGroup'),
};

let parts = [];        // [{ canvas, w, h }]
let shotMeta = null;

function setStatus(text, kind = '') {
  els.status.textContent = text;
  els.status.className = kind;
}

/* ---------- stitching ---------- */

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('decode failed'));
    img.src = src;
  });
}

function planParts(outW, outH) {
  const perPart = Math.max(1, Math.min(MAX_PART_DIM, Math.floor(MAX_PART_AREA / outW)));
  if (outH <= perPart) return [{ top: 0, h: outH }];

  const plan = [];
  for (let top = 0; top < outH; top += perPart) {
    plan.push({ top, h: Math.min(perPart, outH - top) });
  }
  return plan;
}

async function stitch(meta) {
  // The captured picture covers one whole screen including its scrollbar,
  // so the scale between page units and picture pixels is read off the
  // first strip rather than assumed from the device pixel ratio.
  const firstStrip = await getStrip(0);
  const first = await loadImage(firstStrip.dataUrl);
  const scale = first.width / meta.innerW;

  const fullW = Math.round(meta.viewW * scale);
  const fullH = Math.round(meta.docH * scale);

  // An absurdly wide page gets scaled down rather than failing outright.
  const shrink = Math.min(1, MAX_PART_DIM / fullW);
  const outW = Math.round(fullW * shrink);
  const outH = Math.round(fullH * shrink);

  const plan = planParts(outW, outH);
  parts = plan.map((p) => {
    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = p.h;
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, outW, p.h);
    return { canvas, ctx, top: p.top, w: outW, h: p.h };
  });

  const srcW = meta.viewW * scale;   // crop the scrollbar off the right edge
  const srcH = meta.viewH * scale;

  for (let i = 0; i < meta.count; i++) {
    const strip = i === 0 ? firstStrip : await getStrip(i);
    const img = i === 0 ? first : await loadImage(strip.dataUrl);
    const dx = Math.round(strip.x * scale * shrink);
    const dy = Math.round(strip.y * scale * shrink);
    const dw = Math.round(srcW * shrink);
    const dh = Math.round(srcH * shrink);

    for (const part of parts) {
      if (dy + dh <= part.top || dy >= part.top + part.h) continue;
      part.ctx.drawImage(img, 0, 0, srcW, srcH, dx, dy - part.top, dw, dh);
    }
    setStatus(`Stitching ${i + 1} / ${meta.count}…`);
  }

  return { outW, outH };
}

async function getStrip(index) {
  const res = await chrome.runtime.sendMessage({ type: 'FP_STRIP', index });
  if (!res?.ok) throw new Error('strip missing');
  return res;
}

/* ---------- preview ---------- */

async function showPreview() {
  els.shots.textContent = '';
  for (let i = 0; i < parts.length; i++) {
    if (parts.length > 1) {
      const label = document.createElement('div');
      label.className = 'partlabel';
      label.textContent = `Part ${i + 1} of ${parts.length}`;
      els.shots.appendChild(label);
    }
    const blob = await canvasToBlob(parts[i].canvas, 'image/png');
    const img = document.createElement('img');
    img.src = URL.createObjectURL(blob);
    els.shots.appendChild(img);
  }
}

function canvasToBlob(canvas, mime, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('encode failed'))), mime, quality);
  });
}

/* ---------- file naming ---------- */

function sanitize(name) {
  return (
    (name || 'page')
      .replace(/[\\/:*?"<>|]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 70) || 'page'
  );
}

function stampText() {
  const d = new Date(shotMeta.at || Date.now());
  const p = (n) => String(n).padStart(2, '0');
  // Israeli order: day first.
  const date = `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()}`;
  const time = `${p(d.getHours())}:${p(d.getMinutes())}`;
  return `${shotMeta.url}  —  ${date} ${time}`;
}

function baseName() {
  const d = new Date(shotMeta.at || Date.now());
  const p = (n) => String(n).padStart(2, '0');
  const stamp = `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()}_${p(d.getHours())}-${p(
    d.getMinutes()
  )}-${p(d.getSeconds())}`;
  return `${sanitize(shotMeta.title)}_${stamp}`;
}

function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 20000);
}

/* ------------------------------------------------------------------ *
 * Packing several images into one download.
 *
 * A page too tall for one image comes out as several. Handing those to the
 * browser one after another means several downloads in a row — and Chrome
 * stops to ask permission halfway through. One zip is one download.
 *
 * Nothing inside is compressed: a PNG or a JPEG is already squeezed, so
 * storing it as-is costs no space and keeps this writer small.
 * ------------------------------------------------------------------ */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function concatBytes(list) {
  let total = 0;
  for (const a of list) total += a.length;
  const out = new Uint8Array(total);
  let at = 0;
  for (const a of list) {
    out.set(a, at);
    at += a.length;
  }
  return out;
}

function buildZip(files, when) {
  const enc = new TextEncoder();
  const d = when || new Date();
  const time = ((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)) & 0xffff;
  const date = (((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xffff;

  const u16 = (n) => new Uint8Array([n & 0xff, (n >>> 8) & 0xff]);
  const u32 = (n) =>
    new Uint8Array([n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff]);

  const body = [];
  const central = [];
  let offset = 0;

  for (const file of files) {
    const name = enc.encode(file.name);
    const crc = crc32(file.bytes);
    const size = file.bytes.length;

    const header = concatBytes([
      u32(0x04034b50), u16(20), u16(0), u16(0),      // signature, version, flags, stored
      u16(time), u16(date),
      u32(crc), u32(size), u32(size),
      u16(name.length), u16(0), name,
    ]);
    body.push(header, file.bytes);

    central.push(
      concatBytes([
        u32(0x02014b50), u16(20), u16(20), u16(0), u16(0),
        u16(time), u16(date),
        u32(crc), u32(size), u32(size),
        u16(name.length), u16(0), u16(0), u16(0), u16(0), u32(0),
        u32(offset), name,
      ])
    );
    offset += header.length + size;
  }

  const directory = concatBytes(central);
  const end = concatBytes([
    u32(0x06054b50), u16(0), u16(0),
    u16(files.length), u16(files.length),
    u32(directory.length), u32(offset), u16(0),
  ]);

  return new Blob([...body, directory, end], { type: 'application/zip' });
}

/* ------------------------------------------------------------------ *
 * PDF writing.
 *
 * The PDF holds the screenshot as pictures, exactly like the original
 * extension did — no live text. That keeps the file a faithful copy of
 * what was on screen, and keeps the writer small: a PDF that only has to
 * carry JPEG pictures needs no compression library, because a JPEG can be
 * dropped into a PDF byte for byte (the "DCTDecode" filter).
 * ------------------------------------------------------------------ */

const PAPER = {
  a4: [595.28, 841.89],
  letter: [612, 792],
};
const PDF_MAX_PT = 14400;  // readers reject pages larger than 200 inches

// Look a little way up from the intended cut for a row of pixels that is
// identical to the row above it — blank space between paragraphs. Cutting
// there avoids slicing a line of text in half across two pages.
function smartCut(ctx, w, targetY, minY) {
  const band = targetY - minY;
  if (band < 4) return targetY;

  let data;
  try {
    data = ctx.getImageData(0, minY, w, band + 1).data;
  } catch (_) {
    return targetY;
  }

  const stride = Math.max(4, Math.floor(w / 240) * 4);
  const samples = Math.ceil(w / (stride / 4));

  for (let row = band; row >= 1; row--) {
    const a = row * w * 4;
    const b = (row - 1) * w * 4;
    let diff = 0;
    for (let px = 0; px < w * 4; px += stride) {
      diff += Math.abs(data[a + px] - data[b + px]);
      diff += Math.abs(data[a + px + 1] - data[b + px + 1]);
      diff += Math.abs(data[a + px + 2] - data[b + px + 2]);
      if (diff > samples * 3 * 2) break;   // already too busy, give up early
    }
    if (diff / (samples * 3) < 1.5) return minY + row;
  }
  return targetY;
}

// Work out every page before anything is encoded: what sits on it, where,
// and at what size.
//
// A paper size cuts the shot into page-shaped pieces. "One long page" does
// NOT — even when the shot was too tall to stitch onto a single canvas, all
// the parts go onto one single page, stacked so they touch. That way there
// is no page break anywhere down its length, and nothing marks the seams.
function pdfPagePlans(paper) {
  if (paper === 'long') {
    const totalW = parts[0].w;
    const totalH = parts.reduce((sum, p) => sum + p.h, 0);

    let pageW = (totalW * 72) / 96;   // CSS pixels are 96 to the inch
    let pageH = (totalH * 72) / 96;
    const over = Math.max(pageW, pageH) / PDF_MAX_PT;
    if (over > 1) { pageW /= over; pageH /= over; }

    const k = pageW / totalW;
    const items = [];
    let top = 0;
    for (const part of parts) {
      let drawY = pageH - (top + part.h) * k;
      let drawH = part.h * k;
      // Stretch every piece a hair past the one below it, so a rounding
      // difference in the reader can never show up as a hairline.
      if (top + part.h < totalH) { drawY -= 0.06; drawH += 0.06; }
      items.push({
        canvas: part.canvas, sx: 0, sy: 0, sw: part.w, sh: part.h,
        drawX: 0, drawY, drawW: pageW, drawH,
      });
      top += part.h;
    }
    return [{ pageW, pageH, items }];
  }

  const [pw, ph] = PAPER[paper] || PAPER.a4;
  const pages = [];

  for (const part of parts) {
    const pageHpx = Math.max(1, Math.round((part.w * ph) / pw));
    const hunt = Math.round(pageHpx * 0.09);   // how far up we may look

    let y = 0;
    while (y < part.h) {
      let end = Math.min(part.h, y + pageHpx);
      if (end < part.h) end = smartCut(part.ctx, part.w, end, Math.max(y + 1, end - hunt));
      const sh = end - y;
      const drawH = (sh / part.w) * pw;       // the last page is usually shorter
      pages.push({
        pageW: pw,
        pageH: ph,
        items: [{
          canvas: part.canvas, sx: 0, sy: y, sw: part.w, sh,
          drawX: 0, drawY: ph - drawH, drawW: pw, drawH,
        }],
      });
      y = end;
    }
  }
  return pages;
}

async function itemToJpeg(item, quality) {
  const c = document.createElement('canvas');
  c.width = item.sw;
  c.height = item.sh;
  const ctx = c.getContext('2d', { alpha: false });
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(item.canvas, item.sx, item.sy, item.sw, item.sh, 0, 0, item.sw, item.sh);
  const blob = await canvasToBlob(c, 'image/jpeg', quality);
  c.width = c.height = 0;   // let the scratch canvas go straight away
  return new Uint8Array(await blob.arrayBuffer());
}

function pdfString(s) {
  return String(s)
    .replace(/[^\x20-\x7e]/g, '?')     // the built-in font is Latin only
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

async function buildPdf(paper, quality, withStamp) {
  const pages = pdfPagePlans(paper);
  const enc = new TextEncoder();
  const chunks = [];
  let len = 0;

  const put = (data) => {
    const bytes = typeof data === 'string' ? enc.encode(data) : data;
    chunks.push(bytes);
    len += bytes.length;
  };

  // Object 1 is the catalog and object 2 the page list. After that every
  // page takes one object for itself, one for its drawing instructions, and
  // one for each picture on it — usually one, but a long page carries all
  // the parts at once.
  let next = 3;
  for (const page of pages) {
    page.num = next++;
    page.contentNum = next++;
    page.imageNums = page.items.map(() => next++);
  }
  const fontNum = withStamp ? next++ : 0;
  const objCount = next - 1;
  const offsets = new Array(objCount + 1).fill(0);

  const begin = (num) => {
    offsets[num] = len;
    put(`${num} 0 obj\n`);
  };

  put('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');

  begin(1);
  put('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  begin(2);
  put(
    `<< /Type /Pages /Kids [${pages.map((p) => `${p.num} 0 R`).join(' ')}] ` +
      `/Count ${pages.length} >>\nendobj\n`
  );

  const stampLine = withStamp ? pdfString(stampText()) : '';

  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    setStatus(`Building the PDF — page ${i + 1} / ${pages.length}…`);

    let content = '';
    page.items.forEach((item, n) => {
      content +=
        `q\n${item.drawW.toFixed(2)} 0 0 ${item.drawH.toFixed(2)} ` +
        `${item.drawX.toFixed(2)} ${item.drawY.toFixed(2)} cm\n/Im${n} Do\nQ\n`;
    });
    if (withStamp) {
      content += `BT /F1 7 Tf 0.45 0.45 0.45 rg 10 6 Td (${stampLine}   ·   page ${i + 1}/${pages.length}) Tj ET\n`;
    }
    const contentBytes = enc.encode(content);

    const xobjects = page.items.map((item, n) => `/Im${n} ${page.imageNums[n]} 0 R`).join(' ');
    const fontRes = withStamp ? ` /Font << /F1 ${fontNum} 0 R >>` : '';

    begin(page.num);
    put(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${page.pageW.toFixed(2)} ${page.pageH.toFixed(2)}] ` +
        `/Resources << /XObject << ${xobjects} >>${fontRes} >> ` +
        `/Contents ${page.contentNum} 0 R >>\nendobj\n`
    );

    begin(page.contentNum);
    put(`<< /Length ${contentBytes.length} >>\nstream\n`);
    put(contentBytes);
    put('\nendstream\nendobj\n');

    for (let n = 0; n < page.items.length; n++) {
      const item = page.items[n];
      const jpeg = await itemToJpeg(item, quality);
      begin(page.imageNums[n]);
      put(
        `<< /Type /XObject /Subtype /Image /Width ${item.sw} /Height ${item.sh} ` +
          `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`
      );
      put(jpeg);
      put('\nendstream\nendobj\n');
    }
  }

  if (withStamp) {
    begin(fontNum);
    put('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n');
  }

  const xrefAt = len;
  put(`xref\n0 ${objCount + 1}\n`);
  put('0000000000 65535 f\r\n');
  for (let i = 1; i <= objCount; i++) {
    put(`${String(offsets[i]).padStart(10, '0')} 00000 n\r\n`);
  }
  put(`trailer\n<< /Size ${objCount + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`);

  return new Blob(chunks, { type: 'application/pdf' });
}

/* ---------- saving ---------- */

async function save() {
  const format = document.querySelector('input[name="fmt"]:checked').value;
  const quality = Number(els.quality.value) / 100;
  const name = baseName();

  els.saveBtn.disabled = true;
  try {
    if (format === 'pdf') {
      setStatus('Building the PDF…');
      const blob = await buildPdf(els.paper.value, quality, els.stamp.checked);
      download(blob, `${name}.pdf`);
      setStatus('Saved ✓', 'ok');
      return;
    }

    const mime = format === 'jpg' ? 'image/jpeg' : 'image/png';
    const ext = format === 'jpg' ? 'jpg' : 'png';
    const encode = (canvas) => canvasToBlob(canvas, mime, format === 'jpg' ? quality : undefined);

    if (parts.length === 1) {
      setStatus('Saving…');
      download(await encode(parts[0].canvas), `${name}.${ext}`);
      setStatus('Saved ✓', 'ok');
      return;
    }

    // Several images go out as one zip, so this stays a single download.
    const files = [];
    for (let i = 0; i < parts.length; i++) {
      setStatus(`Packing part ${i + 1} / ${parts.length}…`);
      const blob = await encode(parts[i].canvas);
      files.push({
        name: `${name}_part${i + 1}.${ext}`,
        bytes: new Uint8Array(await blob.arrayBuffer()),
      });
    }
    download(buildZip(files, new Date(shotMeta.at || Date.now())), `${name}.zip`);
    setStatus(`Saved ${files.length} images in one zip ✓`, 'ok');
  } catch (e) {
    setStatus('Could not save this one. Try JPEG, or a smaller page.', 'err');
  } finally {
    els.saveBtn.disabled = false;
  }
}

async function copyImage() {
  els.copyBtn.disabled = true;
  try {
    // The clipboard only reliably takes PNG, and only one image.
    const blob = await canvasToBlob(parts[0].canvas, 'image/png');
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    setStatus(parts.length > 1 ? 'Copied part 1 ✓' : 'Copied ✓', 'ok');
  } catch (e) {
    setStatus('Could not copy — the image is probably too big. Save it instead.', 'err');
  } finally {
    els.copyBtn.disabled = false;
  }
}

/* ---------- wiring ---------- */

function reflectFormat(format) {
  els.qualityGroup.classList.toggle('hidden', format === 'png');
  els.paperGroup.classList.toggle('hidden', format !== 'pdf');
  els.stampGroup.classList.toggle('hidden', format !== 'pdf');
}

els.formatInputs.forEach((input) =>
  input.addEventListener('change', () => {
    reflectFormat(input.value);
    chrome.storage.sync.set({ fpFormat: input.value });
  })
);

els.quality.addEventListener('input', () => {
  els.qualityVal.textContent = `${els.quality.value}%`;
});
els.quality.addEventListener('change', () => {
  chrome.storage.sync.set({ fpQuality: Number(els.quality.value) });
});
els.paper.addEventListener('change', () => {
  chrome.storage.sync.set({ fpPdfPaper: els.paper.value });
});
els.saveBtn.addEventListener('click', save);
els.copyBtn.addEventListener('click', copyImage);

(async function init() {
  let res;
  try {
    res = await chrome.runtime.sendMessage({ type: 'FP_META' });
  } catch (_) {
    res = null;
  }

  if (!res?.ok) {
    els.title.textContent = 'Nothing to show';
    setStatus('This capture has expired. Take a new one from the menu.', 'err');
    return;
  }

  shotMeta = res.meta;
  const prefs = res.prefs || {};

  els.formatInputs.forEach((i) => (i.checked = i.value === (prefs.fpFormat || 'png')));
  els.quality.value = prefs.fpQuality ?? 92;
  els.qualityVal.textContent = `${els.quality.value}%`;
  els.paper.value = prefs.fpPdfPaper || 'a4';
  reflectFormat(prefs.fpFormat || 'png');

  els.title.textContent = shotMeta.title || shotMeta.url;
  els.title.title = shotMeta.url;

  try {
    const { outW, outH } = await stitch(shotMeta);
    await showPreview();

    els.meta.textContent = `${outW} × ${outH} px · ${shotMeta.count} screens`;
    if (parts.length > 1) {
      els.splitnote.classList.remove('hidden');
      els.splitnote.textContent =
        `This page is too tall for one image, so it was cut into ${parts.length} parts. ` +
        `PNG and JPEG come down as one zip holding all ${parts.length}. PDF puts them in one ` +
        `document — and "one long page" joins them back into a single unbroken page.`;
    }
    els.saveBtn.disabled = false;
    els.copyBtn.disabled = false;
    setStatus('Ready.', 'ok');
  } catch (e) {
    setStatus('Could not put the screenshot together. Take it again.', 'err');
    return;
  }

  // The background page can let go of the strips now that they are drawn.
  chrome.runtime.sendMessage({ type: 'FP_RELEASE' }).catch(() => {});
})();
