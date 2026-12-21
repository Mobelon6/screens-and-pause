import { MODULE_ID } from "./defaults.js";
import { getConfig } from "./settings.js";

const soundCache = new Map();

function normalizeSource(src) {
  return String(src ?? "").trim();
}

export function canPlayAudioImmediately() {
  const audio = game.audio;
  if (!audio || audio.locked === true) return false;

  // Foundry v14 queues sounds requested before the first user gesture and
  // flushes all of them when audio unlocks. A suspended interface context can
  // produce the same delayed burst, so only create playback while it is live.
  const state = audio.interface?.state;
  return !state || state === "running";
}

function getCachedEntry(src) {
  const key = normalizeSource(src);
  if (!key) return null;
  let entry = soundCache.get(key);
  if (!entry) {
    entry = { src: key, sound: null, loadPromise: null };
    soundCache.set(key, entry);
  }
  return entry;
}

export function preloadSoundSource(src) {
  const entry = getCachedEntry(src);
  if (!entry) return Promise.resolve(null);
  if (entry.sound?.loaded) return Promise.resolve(entry.sound);
  if (entry.loadPromise) return entry.loadPromise;

  try {
    const sound = game.audio?.create?.({
      src: entry.src,
      context: game.audio.interface,
      singleton: false,
      preload: false
    });
    if (!sound) return Promise.resolve(null);
    entry.sound = sound;
    entry.loadPromise = Promise.resolve(sound.load())
      .then(() => {
        if (entry.sound !== sound) return null;
        entry.loadPromise = null;
        return sound;
      })
      .catch(error => {
        if (entry.sound === sound) {
          entry.sound = null;
          entry.loadPromise = null;
        }
        console.warn(`${MODULE_ID} | Failed to preload sound: ${entry.src}`, error);
        return null;
      });
    return entry.loadPromise;
  } catch (error) {
    console.warn(`${MODULE_ID} | Failed to prepare sound: ${entry.src}`, error);
    return Promise.resolve(null);
  }
}

export function preloadConfiguredPauseSounds(config = getConfig()) {
  const general = config?.general ?? {};
  void preloadSoundSource(general.pauseSound);
  void preloadSoundSource(general.unpauseSound);
}

export function playSoundSource(src) {
  const key = normalizeSource(src);
  if (!key) return false;
  if (!canPlayAudioImmediately()) return false;

  // A new helper playback is requested for every one-shot. Reusing the exact
  // preloaded Sound instance can leave subsequent Pause/Unpause calls attached
  // to an already-ended v14 source node. The preload entry still warms caches.
  try {
    if (typeof game.audio?.play === "function") {
      const result = game.audio.play(key, { context: game.audio.interface });
      result?.catch?.(error => {
        console.warn(`${MODULE_ID} | Direct sound playback failed: ${key}`, error);
        playFreshSoundSource(key);
      });
      return true;
    }
  } catch (error) {
    console.warn(`${MODULE_ID} | Direct sound playback threw: ${key}`, error);
  }
  return playFreshSoundSource(key);
}

function playFreshSoundSource(src) {
  if (!canPlayAudioImmediately()) return false;
  try {
    const sound = game.audio?.create?.({
      src,
      context: game.audio.interface,
      singleton: false,
      preload: false
    });
    if (!sound) return false;
    const start = () => {
      if (!canPlayAudioImmediately()) return;
      try {
        const result = sound.play({ loop: false, offset: 0 });
        result?.catch?.(error => console.warn(`${MODULE_ID} | Fresh sound playback failed: ${src}`, error));
      } catch (error) {
        console.warn(`${MODULE_ID} | Fresh sound playback threw: ${src}`, error);
      }
    };
    if (sound.loaded) start();
    else void Promise.resolve(sound.load()).then(start).catch(error => {
      console.warn(`${MODULE_ID} | Fresh sound load failed: ${src}`, error);
    });
    return true;
  } catch (error) {
    console.warn(`${MODULE_ID} | Could not create fresh sound: ${src}`, error);
    return false;
  }
}

export function clearSoundCache() {
  soundCache.clear();
}
