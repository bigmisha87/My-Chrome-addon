// Higgsfield project cost — page-world worker.
//
// To add up what a project cost, we need two things from Higgsfield's server:
//   1. the list of every creation in the project (each one carries its model,
//      resolution, length, quality…), and
//   2. the site's own price list ("how many credits does model X cost at
//      resolution Y"). The site itself uses this table to print the number on
//      the Generate button, so the figures here match what the button shows.
// Nothing is bought or generated: both are plain reads, exactly what the page
// already does when it opens a project.
//
// The server wants the signed-in user's token, and that token lives in the
// page's world (window.Clerk). A normal content script can't reach it, so this
// file runs in the PAGE's world (manifest "world": "MAIN") — like hf-hook.js.
// The part that draws the box (hf-cost.js, isolated world) asks us over
// window.postMessage and we answer the same way.
//
// HOW ONE CREATION IS PRICED
// The price list comes in a few shapes — per image ("credits"), per second of
// video ("cost_per_second"), sometimes split by "with a video attached or not",
// sometimes nested one level deeper (a model with a list of resolutions). Each
// row of the list says which settings it is for (model, quality, resolution…).
// We take the row whose settings agree with the creation's own and read the
// price off it. A creation whose model or shape we can't read is NOT guessed:
// it is counted separately as "unpriced", so the total is never silently wrong.

(() => {
  if (window.__gdcHfCostMain) return;
  window.__gdcHfCostMain = true;

  const API = 'https://fnf-api-gw.higgsfield.ai';
  const TABLE_TTL_MS = 30 * 60 * 1000;
  const PAGE_SIZE = 50;
  const MAX_PAGES = 60; // 3,000 creations is far beyond any real project

  // Failed / blocked / cancelled jobs are refunded by the site, so they cost
  // nothing. Everything else — finished, or still rendering — counts.
  const REFUNDED = /^(failed|error|errored|nsfw|moderated|cancell?ed|rejected|timeout)$/i;

  // Keys of a price row that are numbers about price, not "which settings".
  const PRICE_KEYS = new Set([
    'credits', 'original_credits', 'cost_per_second', 'original_cost_per_second',
    'is_estimate', 'reference_fps', 'max_frames', 'input_fps', 'output_fps',
  ]);

  let table = null;
  let tableAt = 0;

  async function token() {
    const clerk = window.Clerk;
    if (!clerk || !clerk.session) throw new Error('not signed in yet');
    return clerk.session.getToken();
  }

  async function api(path) {
    const res = await fetch(API + path, { headers: { authorization: 'Bearer ' + (await token()) } });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  }

  async function priceTable() {
    if (table && Date.now() - tableAt < TABLE_TTL_MS) return table;
    const j = await api('/fnf/job-sets/costs');
    const map = new Map();
    for (const row of j.data || []) map.set(row.job_set_type, row.cost);
    table = map;
    tableAt = Date.now();
    return table;
  }

  /* ---------------- pricing one creation ---------------- */

  const isNum = (v) => typeof v === 'number' && isFinite(v);

  // How well does a price row's "which settings" fit this creation? -1 = a
  // setting disagrees (wrong row); otherwise the number of settings that agree.
  function fit(row, params) {
    let score = 0;
    for (const k in row) {
      if (PRICE_KEYS.has(k)) continue;
      const v = row[k];
      if (typeof v !== 'string' && typeof v !== 'boolean' && !isNum(v)) continue;
      const p = params[k];
      if (p === undefined || p === null) continue; // the creation doesn't say — neutral
      if (String(p).toLowerCase() === String(v).toLowerCase()) score += 1;
      else return -1;
    }
    return score;
  }

  function bestRow(rows, params) {
    let best = null;
    let bestScore = -1;
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      const s = fit(row, params);
      if (s > bestScore) { bestScore = s; best = row; }
    }
    return best;
  }

  // A row's price as { flat } (credits for the whole creation) or { perSec }.
  function readPrice(row, hasVideoInput, params) {
    if (!row) return null;
    if (isNum(row.credits)) return { flat: row.credits };
    if (isNum(row.cost_per_second)) return { perSec: row.cost_per_second };
    if (row.video && typeof row.video === 'object') {
      const v = row.video;
      const pick = (hasVideoInput ? v.with_video : v.without_video) || v.without_video || v.with_video || v;
      if (pick && isNum(pick.cost_per_second)) return { perSec: pick.cost_per_second };
    }
    if (Array.isArray(row.resolutions)) return readPrice(bestRow(row.resolutions, params), hasVideoInput, params);
    return null;
  }

  function creditsFor(job, prices) {
    const cost = prices.get(job.job_set_type);
    if (cost === undefined) return null;
    const params = job.params || {};
    const rows = Array.isArray(cost) ? cost : [cost];
    const hasVideoInput = (params.medias || []).some(
      (m) => m && (m.role === 'video' || (m.data && m.data.type === 'video_input'))
    );
    const price = readPrice(bestRow(rows, params), hasVideoInput, params);
    if (!price) return null;
    if (price.flat !== undefined) return price.flat;
    const secs = Number(params.duration);
    return secs > 0 ? price.perSec * secs : null;
  }

  /* ---------------- the whole project ---------------- */

  async function projectFolder(owner, slug) {
    const f = await api('/fnf/generate/' + encodeURIComponent(owner) + '/' + encodeURIComponent(slug) + '?include_folders_count=true');
    if (!f || !f.id) throw new Error('project not found');
    return f.id;
  }

  async function allJobs(folderId) {
    const jobs = [];
    let cursor = null;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const q = new URLSearchParams({ ordering: 'asc', include_subfolders: 'true', size: String(PAGE_SIZE) });
      if (cursor) q.set('cursor', cursor);
      const j = await api('/fnf/folders/' + folderId + '/items/v2?' + q);
      for (const it of j.items || []) if (it && it.type === 'job' && it.job) jobs.push(it.job);
      cursor = j.cursor;
      if (!cursor) break;
    }
    return jobs;
  }

  async function costOfProject(owner, slug) {
    const [prices, folderId] = await Promise.all([priceTable(), projectFolder(owner, slug)]);
    const jobs = await allJobs(folderId);
    let credits = 0;
    let counted = 0;
    let unpriced = 0;
    const unpricedTypes = {};
    const byType = {};
    for (const job of jobs) {
      if (REFUNDED.test(String(job.status))) continue;
      const c = creditsFor(job, prices);
      if (c === null) {
        unpriced += 1;
        unpricedTypes[job.job_set_type] = (unpricedTypes[job.job_set_type] || 0) + 1;
        continue;
      }
      credits += c;
      counted += 1;
      byType[job.job_set_type] = (byType[job.job_set_type] || 0) + c;
    }
    return { credits, counted, unpriced, unpricedTypes, byType, total: jobs.length };
  }

  /* ---------------- talking to hf-cost.js ---------------- */

  window.addEventListener('message', (ev) => {
    if (ev.source !== window) return;
    const d = ev.data;
    if (!d || d.__gdcCost !== 'req') return;
    costOfProject(String(d.owner), String(d.slug)).then(
      (result) => window.postMessage({ __gdcCost: 'res', id: d.id, ok: true, result }, '*'),
      (err) => window.postMessage({ __gdcCost: 'res', id: d.id, ok: false, error: String((err && err.message) || err) }, '*')
    );
  });
})();
