// Higgsfield render alert — network layer (runs in the page's own world).
//
// Higgsfield's app talks to its server about every render job, and each job
// carries a status like "queued" / "in_progress" and later "completed" or
// "failed". We quietly listen to those same server replies: when a job we
// saw as in-progress comes back finished, we post a message that the
// companion script (hf-notify.js) forwards to the extension to play the
// sound. Nothing is sent anywhere — we only read what the page already
// receives.
//
// IMPORTANT: real render jobs (video AND image generations) always carry a
// "job_set_type" / "job_set_id" field (verified against the live API —
// /fnf/jobs/status-batch and the jobs history both have it). Background
// chores like uploading a reference file, saving a draft, or account info
// do NOT have it, so requiring it kills the false beeps the user reported
// (typing in the prompt box / a file finishing an upload would ring the
// bell before this filter existed).

(() => {
  if (window.__gdcHfHooked) return;
  window.__gdcHfHooked = true;

  const PENDING = /^(queued|in[_-]?progress|processing|pending|running|generating|started|starting|submitted)$/i;
  const DONE = /^(completed|complete|succeeded|success|done|finished)$/i;
  const FAILED = /^(failed|error|errored|nsfw|moderated|cancell?ed|rejected|timeout)$/i;

  // A completion must arrive at least this long after we first saw the job
  // pending — an extra guard against any instant bookkeeping "jobs".
  const MIN_JOB_MS = 4000;

  const pendingJobs = new Map(); // job id -> { firstSeen, jobType }
  const MAX_IDS = 500;

  // The job's true start time (server "created_at", in seconds) only rides
  // along on the history reply, never on the quick status poll. A page reload
  // starts a fresh session that sees the status poll first, so the render-time
  // stopwatch would have nothing to count from and restart at zero until the
  // slower history reply finally arrived. We keep every start time we ever
  // learn in the tab's sessionStorage — it survives a refresh (manual or one
  // the site does to itself) and is cleared when the tab closes — and fill it
  // straight back in below, so the stopwatch resumes mid-render with no reset.
  const CACHE_KEY = 'gdcHfCreated';
  const CACHE_MAX = 200;
  const createdCache = new Map(); // job id -> createdAt (server seconds)

  function loadCache() {
    try {
      const obj = JSON.parse(sessionStorage.getItem(CACHE_KEY) || '{}');
      for (const k in obj) {
        const v = obj[k];
        if (typeof v === 'number' && v > 1000000000) createdCache.set(k, v);
      }
    } catch (_) {}
  }

  function saveCache() {
    try {
      let entries = [...createdCache.entries()];
      if (entries.length > CACHE_MAX) {
        entries = entries.slice(entries.length - CACHE_MAX);
        createdCache.clear();
        for (const [k, v] of entries) createdCache.set(k, v);
      }
      sessionStorage.setItem(CACHE_KEY, JSON.stringify(Object.fromEntries(entries)));
    } catch (_) {}
  }

  function rememberCreated(id, createdAt) {
    if (!createdAt || createdCache.get(id) === createdAt) return;
    createdCache.set(id, createdAt);
    saveCache();
  }

  function forgetCreated(id) {
    if (createdCache.delete(id)) saveCache();
  }

  loadCache();

  function post(payload) {
    try {
      window.postMessage({ __gdcHf: true, ...payload }, '*');
    } catch (_) {}
  }

  // Tell the extension side the network layer is installed and working, so
  // it knows the visual fallback can stay in log-only mode.
  post({ status: 'alive' });

  // Who is rendering right now, and since when. hf-notify.js uses this to
  // put a true-elapsed stopwatch on the tile — true even if the page was
  // reloaded halfway through, which a DOM-only counter can't know.
  function postPendingList() {
    const jobs = [];
    for (const [id, e] of pendingJobs) jobs.push({ id, createdAt: e.createdAt || 0 });
    post({ status: 'pending-list', jobs });
  }

  function considerStatus(id, raw, jobType, createdAt) {
    const s = String(raw);
    if (PENDING.test(s)) {
      // Fill the start time from the tab cache when this reply didn't carry
      // one (the quick status poll after a reload), and bank it when it did
      // (the history reply) so the next reload has it ready.
      if (!createdAt && createdCache.has(id)) createdAt = createdCache.get(id);
      else if (createdAt) rememberCreated(id, createdAt);

      const entry = pendingJobs.get(id);
      if (entry) {
        // The history reply carries the job's creation time; the quick
        // status poll doesn't. Keep whichever source had it.
        if (!entry.createdAt && createdAt) {
          entry.createdAt = createdAt;
          postPendingList();
        }
      } else {
        if (pendingJobs.size >= MAX_IDS) pendingJobs.clear();
        pendingJobs.set(id, { firstSeen: Date.now(), jobType, createdAt });
        postPendingList();
      }
      return;
    }
    // Only fire for jobs we actually saw as pending in THIS page session —
    // otherwise loading the history of old completed videos would ring the
    // bell on every page open.
    if (!DONE.test(s) && !FAILED.test(s)) return;
    const seen = pendingJobs.get(id);
    if (!seen) return;
    pendingJobs.delete(id);
    forgetCreated(id); // finished — its start time is no longer needed
    postPendingList(); // this one stopped rendering — drop its stopwatch
    const now = Date.now();
    const elapsed = now - seen.firstSeen;
    if (elapsed < MIN_JOB_MS) return;
    // True wall-clock duration, like a stopwatch: from the moment the job
    // was created (= the Generate click) until the server said "finished"
    // right now — which is also the moment the result shows up in the UI.
    const startAt = seen.createdAt || createdAt;
    const durationSec = startAt ? Math.round(now / 1000 - startAt) : 0;
    post({
      status: DONE.test(s) ? 'done' : 'failed',
      via: 'network',
      jobType: seen.jobType || jobType || '',
      elapsedSec: Math.round(elapsed / 1000),
      jobId: id,
      durationSec,
    });
  }

  // Walk a parsed JSON reply looking for render-job objects. Only objects
  // that carry a job_set marker count as render jobs (see note at top).
  function scan(node, depth) {
    if (!node || typeof node !== 'object' || depth > 7) return;
    if (Array.isArray(node)) {
      const n = Math.min(node.length, 200);
      for (let i = 0; i < n; i += 1) scan(node[i], depth + 1);
      return;
    }
    const jobType = node.job_set_type ?? node.jobSetType;
    const jobSetId = node.job_set_id ?? node.jobSetId;
    if (jobType != null || jobSetId != null) {
      const status = node.status ?? node.state ?? node.job_status ?? node.jobStatus;
      const id = node.id ?? node.job_id ?? node.jobId ?? jobSetId;
      const created = node.created_at ?? node.createdAt;
      if (typeof status === 'string' && (typeof id === 'string' || typeof id === 'number')) {
        considerStatus(
          String(id),
          status,
          typeof jobType === 'string' ? jobType : '',
          typeof created === 'number' && created > 1000000000 ? created : 0
        );
      }
    }
    let count = 0;
    for (const key in node) {
      if (++count > 60) break;
      const value = node[key];
      if (value && typeof value === 'object') scan(value, depth + 1);
    }
  }

  function handleText(text) {
    if (!text || text.length > 3000000) return;
    const t = text.trim();
    if (!t || (t[0] !== '{' && t[0] !== '[')) return;
    // Cheap pre-check: skip replies that can't possibly contain a job.
    if (t.indexOf('job_set') < 0 && t.indexOf('jobSet') < 0) return;
    try {
      scan(JSON.parse(t), 0);
    } catch (_) {}
  }

  // fetch()
  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function (...args) {
      const promise = origFetch.apply(this, args);
      try {
        promise
          .then((res) => {
            try {
              const ct = res.headers.get('content-type') || '';
              if (ct.includes('json')) {
                res.clone().text().then(handleText).catch(() => {});
              }
            } catch (_) {}
          })
          .catch(() => {});
      } catch (_) {}
      return promise;
    };
  }

  // XMLHttpRequest
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (...args) {
    try {
      this.addEventListener('load', function () {
        try {
          const ct = this.getResponseHeader('content-type') || '';
          if (ct.includes('json') && (this.responseType === '' || this.responseType === 'text')) {
            handleText(this.responseText);
          }
        } catch (_) {}
      });
    } catch (_) {}
    return origSend.apply(this, args);
  };

  // WebSocket (live push updates, if the site ever uses them)
  const OrigWS = window.WebSocket;
  if (typeof OrigWS === 'function') {
    window.WebSocket = new Proxy(OrigWS, {
      construct(target, args) {
        const ws = new target(...args);
        try {
          ws.addEventListener('message', (ev) => {
            if (typeof ev.data === 'string') handleText(ev.data);
          });
        } catch (_) {}
        return ws;
      },
    });
  }
})();
