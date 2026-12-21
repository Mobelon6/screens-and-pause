import { ONLINE_FONTS } from "./defaults.js";

const loadedOnline = new Set();
const onlinePromises = new Map();
const notifiedOnline = new Set();

export function getLocalFonts() {
  try {
    const FontConfig = foundry.applications.settings.menus.FontConfig;
    return FontConfig.getAvailableFonts().slice().sort((a, b) => a.localeCompare(b));
  } catch (_) {
    return ["Amiri", "Arial", "Georgia", "serif", "sans-serif"];
  }
}

export function getOnlineFonts() {
  return ONLINE_FONTS.slice();
}

export function loadOnlineFont(family) {
  const clean = String(family || "").trim();
  if (!clean) return Promise.resolve(false);
  if (loadedOnline.has(clean)) return Promise.resolve(true);
  if (onlinePromises.has(clean)) return onlinePromises.get(clean);

  const id = `alternative-pause-font-${slug(clean)}`;
  const existingLink = document.getElementById(id);
  /** @type {HTMLLinkElement|null} */
  let link = existingLink instanceof HTMLLinkElement ? existingLink : null;
  if (!link) {
    link = document.createElement("link");
    link.id = id;
    link.rel = "stylesheet";
    link.href = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(clean).replace(/%20/g, "+")}&display=swap`;
    document.head.appendChild(link);
  }

  const promise = waitForStylesheet(link, clean);
  onlinePromises.set(clean, promise);
  return promise;
}

export async function ensureConfiguredFont(font) {
  if (font?.source === "online") await loadOnlineFont(font.family);
  return true;
}

function waitForStylesheet(link, family) {
  return new Promise(resolve => {
    let settled = false;
    let timer = null;

    const finishInitialWait = result => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      // A failed/timed-out wait is not cached forever. The same existing link may
      // still finish later, and a later caller must be allowed to wait again.
      if (!result) onlinePromises.delete(family);
      resolve(result);
    };

    const onLoad = () => {
      loadedOnline.add(family);
      onlinePromises.set(family, Promise.resolve(true));
      notifyOnlineFontLoaded(family);
      finishInitialWait(true);
    };
    const onError = () => finishInitialWait(false);

    link.addEventListener("load", onLoad, { once: true });
    link.addEventListener("error", onError, { once: true });

    // Do not let a blocked font host stall the pause reveal. A late stylesheet
    // load still runs onLoad above and triggers a targeted text-background refit.
    timer = setTimeout(() => finishInitialWait(false), 700);
  });
}

function notifyOnlineFontLoaded(family) {
  if (notifiedOnline.has(family)) return;
  notifiedOnline.add(family);
  try { Hooks?.callAll?.("alternativePauseFontLoaded", family); } catch (_) {}
}

function slug(text) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}
