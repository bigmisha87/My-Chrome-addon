// Sound player for the Higgsfield render alert. Lives in a hidden extension
// page because Chrome's background worker can't play audio itself.
//
// If the user picked their own sound file in the popup it's stored in
// chrome.storage.local and played here; otherwise we synthesize a short
// two-note chime so the feature works out of the box.

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'HF_PLAY_SOUND') playSound(msg.volume);
  if (msg?.type === 'DM_PLAY_SOUND') beep(Math.max(0, Math.min(1, (Number(msg.volume) || 80) / 100)));
});

async function playSound(volumePct) {
  const volume = Math.max(0, Math.min(1, (Number(volumePct) || 80) / 100));

  try {
    const { hfCustomSound } = await chrome.storage.local.get('hfCustomSound');
    if (hfCustomSound) {
      const audio = new Audio(hfCustomSound);
      audio.volume = volume;
      await audio.play();
      return;
    }
  } catch (_) {
    // fall through to the built-in chime
  }

  chime(volume);
}

// A pleasant rising two-note "ding-dong" (A5 then D6), ~1 second.
function chime(volume) {
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const master = ctx.createGain();
  master.gain.value = volume;
  master.connect(ctx.destination);

  const notes = [
    { freq: 880.0, at: 0.0 },
    { freq: 1174.66, at: 0.18 },
  ];

  for (const { freq, at } of notes) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0, ctx.currentTime + at);
    gain.gain.linearRampToValueAtTime(0.9, ctx.currentTime + at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + at + 0.9);
    osc.connect(gain);
    gain.connect(master);
    osc.start(ctx.currentTime + at);
    osc.stop(ctx.currentTime + at + 1);
  }

  setTimeout(() => ctx.close().catch(() => {}), 1600);
}

// Dreamina's alert: a short retro double-beep (square wave, 880 Hz then
// 1318 Hz). Deliberately nothing like the Higgsfield chime above, so the two
// sites can be told apart by ear. The user's own sound file (Higgsfield only)
// never applies here.
function beep(volume) {
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const master = ctx.createGain();
  master.gain.value = volume;
  master.connect(ctx.destination);

  const notes = [
    { freq: 880.0, at: 0.0, len: 0.11 },
    { freq: 1318.5, at: 0.15, len: 0.18 },
  ];

  for (const { freq, at, len } of notes) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0, ctx.currentTime + at);
    gain.gain.linearRampToValueAtTime(0.25, ctx.currentTime + at + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + at + len);
    osc.connect(gain);
    gain.connect(master);
    osc.start(ctx.currentTime + at);
    osc.stop(ctx.currentTime + at + len + 0.05);
  }

  setTimeout(() => ctx.close().catch(() => {}), 1000);
}
