import { isVideo } from "./source.js";

const MAX_ENTRIES = 10;
const visualCache = new Map();

function normalizeSource(src) {
  return String(src ?? "").trim();
}

function touch(key, entry) {
  visualCache.delete(key);
  visualCache.set(key, entry);
  while (visualCache.size > MAX_ENTRIES) {
    const oldestKey = Array.from(visualCache).find(([, value]) => !value.pending)?.[0];
    if (oldestKey === undefined) break;
    const oldest = visualCache.get(oldestKey);
    visualCache.delete(oldestKey);
    try {
      if (oldest?.element instanceof HTMLVideoElement) {
        oldest.element.pause();
        oldest.element.removeAttribute("src");
        oldest.element.load();
      }
    } catch (_) {}
  }
}

function waitForImageDecode(img, timeoutMs = 12000) {
  return new Promise(resolve => {
    let settled = false;
    const finish = ok => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      img.removeEventListener("load", onLoad);
      img.removeEventListener("error", onError);
      resolve(Boolean(ok));
    };
    const decodeLoaded = async () => {
      if (!img.naturalWidth) { finish(false); return; }
      try { if (typeof img.decode === "function") await img.decode(); } catch (_) {}
      finish(Boolean(img.naturalWidth));
    };
    const onLoad = () => { void decodeLoaded(); };
    const onError = () => finish(false);
    const timer = setTimeout(() => finish(Boolean(img.complete && img.naturalWidth)), timeoutMs);

    if (img.complete) {
      void decodeLoaded();
      return;
    }
    img.addEventListener("load", onLoad, { once: true });
    img.addEventListener("error", onError, { once: true });
  });
}

function waitForVideoWarm(video, timeoutMs = 12000) {
  if (video.readyState >= 3) return Promise.resolve(true);
  return new Promise(resolve => {
    let settled = false;
    const finish = ok => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.removeEventListener("canplay", onReady);
      video.removeEventListener("loadeddata", onReady);
      video.removeEventListener("error", onError);
      resolve(ok);
    };
    const onReady = () => finish(video.readyState >= 2);
    const onError = () => finish(false);
    const timer = setTimeout(() => finish(video.readyState >= 2), timeoutMs);
    video.addEventListener("canplay", onReady, { once: true });
    video.addEventListener("loadeddata", onReady, { once: true });
    video.addEventListener("error", onError, { once: true });
  });
}

export function preloadVisualSource(src, { kind = "auto" } = {}) {
  const key = normalizeSource(src);
  if (!key) return Promise.resolve(false);
  const existing = visualCache.get(key);
  if (existing) {
    touch(key, existing);
    return existing.promise;
  }

  const videoLike = kind === "video" || (kind === "auto" && isVideo(key));
  let element;
  let promise;
  if (videoLike) {
    element = document.createElement("video");
    element.muted = true;
    element.playsInline = true;
    element.preload = "auto";
    element.src = key;
    try { element.load(); } catch (_) {}
    promise = waitForVideoWarm(element);
  } else {
    element = new Image();
    element.decoding = "async";
    element.src = key;
    promise = waitForImageDecode(element);
  }

  const entry = { element, promise: null, pending: true, ready: false };
  entry.promise = Promise.resolve(promise).catch(() => false).then(ok => {
    entry.pending = false;
    entry.ready = Boolean(ok);
    // A previous load must never repopulate a cleared cache or replace a new load.
    if (visualCache.get(key) !== entry) return false;
    if (entry.ready) touch(key, entry);
    else visualCache.delete(key);
    return entry.ready;
  });
  touch(key, entry);
  return entry.promise;
}

export function isVisualSourceWarm(src) {
  const key = normalizeSource(src);
  return Boolean(key && visualCache.get(key)?.ready);
}

export function clearVisualSourceCache() {
  for (const entry of visualCache.values()) {
    try {
      if (entry?.element instanceof HTMLVideoElement) {
        entry.element.pause();
        entry.element.removeAttribute("src");
        entry.element.load();
      }
    } catch (_) {}
  }
  visualCache.clear();
}
