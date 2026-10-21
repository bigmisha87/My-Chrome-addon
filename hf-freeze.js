// Higgsfield "freeze videos" — settings half (isolated world).
//
// All the real work happens in hf-freeze-main.js, which has to run in the
// page's own world to be able to replace video.play(). Page-world code can't
// read chrome.storage, so this tiny companion reads the two popup switches and
// posts them across, then keeps posting whenever the user flips one — the
// change takes effect on the open tab, no refresh needed.

(() => {
  const KEYS = { hfFreezeVideos: true, hfFreezeClickPlay: true };

  function post(s) {
    try {
      window.postMessage(
        {
          __gdcHfFreeze: true,
          enabled: !!s.hfFreezeVideos,
          clickPlay: !!s.hfFreezeClickPlay,
        },
        '*'
      );
    } catch (_) {}
  }

  chrome.storage.sync.get(KEYS, post);

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    if (!('hfFreezeVideos' in changes) && !('hfFreezeClickPlay' in changes)) return;
    chrome.storage.sync.get(KEYS, post);
  });
})();
