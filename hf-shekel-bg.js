// Higgsfield shekel prices — the background half.
//
// The page script (hf-shekel.js) needs today's dollar→shekel rate. It cannot
// fetch it itself: a content script is bound by the host page's rules, and the
// rate sources do not allow higgsfield.ai to read them. The background worker
// has no such limit, so it fetches the rate, remembers it, and hands it over.
//
// The rate is kept for a few hours. If a refresh fails (offline, a source is
// down) the last known rate is still returned, marked as old, so the prices
// never disappear just because of a bad moment on the network.

const HF_ILS_TTL_MS = 3 * 60 * 60 * 1000;
const HF_ILS_KEY = 'hfIlsRate';

// Two independent free sources, no key needed. The second is only a backup.
const HF_ILS_SOURCES = [
  {
    url: 'https://open.er-api.com/v6/latest/USD',
    pick: (j) => j && j.result === 'success' && j.rates && j.rates.ILS,
  },
  {
    url: 'https://api.frankfurter.dev/v1/latest?base=USD&symbols=ILS',
    pick: (j) => j && j.rates && j.rates.ILS,
  },
];

async function hfFetchIlsRate() {
  for (const src of HF_ILS_SOURCES) {
    try {
      const res = await fetch(src.url, { cache: 'no-store' });
      if (!res.ok) continue;
      const rate = Number(src.pick(await res.json()));
      // A sane dollar→shekel rate sits between 1 and 10; anything else means
      // the source changed its format and we must not show garbage prices.
      if (rate > 1 && rate < 10) return rate;
    } catch (_) { /* try the next source */ }
  }
  return 0;
}

async function hfGetIlsRate() {
  const stored = (await chrome.storage.local.get(HF_ILS_KEY))[HF_ILS_KEY];
  const fresh = stored && stored.rate && Date.now() - stored.ts < HF_ILS_TTL_MS;
  if (fresh) return { ok: true, rate: stored.rate, ts: stored.ts, stale: false };

  const rate = await hfFetchIlsRate();
  if (rate) {
    const entry = { rate, ts: Date.now() };
    await chrome.storage.local.set({ [HF_ILS_KEY]: entry });
    return { ok: true, rate, ts: entry.ts, stale: false };
  }
  if (stored && stored.rate) return { ok: true, rate: stored.rate, ts: stored.ts, stale: true };
  return { ok: false };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'HF_ILS_RATE') {
    hfGetIlsRate().then(sendResponse, () => sendResponse({ ok: false }));
    return true; // the answer arrives after the network call
  }
});
