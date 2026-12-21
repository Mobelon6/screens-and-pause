const IMAGE_EXT = /\.(?:apng|avif|gif|jpe?g|png|svg|webp)(?:[?#].*)?$/i;
const MEDIA_EXT = /\.(?:apng|avif|gif|jpe?g|png|svg|webp|webm|mp4|m4v|ogv)(?:[?#].*)?$/i;
const VIDEO_EXT = /\.(?:webm|mp4|m4v|ogv)(?:[?#].*)?$/i;
const SOURCE_CACHE_TTL_MS = 300000;
const sourceCache = new Map();
const sourceRequestGeneration = new Map();
const preparedInitialPaths = new Map();

export function isFolderSource(path) {
  return /\/\*\s*$/.test(String(path || "").trim());
}

export function folderPathFromSource(path) {
  return String(path || "").trim().replace(/\/\*\s*$/, "").replace(/\/$/, "");
}

function cacheKey(sourceConfig, kind) {
  return [
    kind,
    String(sourceConfig?.sourceStorage || "data"),
    String(sourceConfig?.sourceBucket || ""),
    String(sourceConfig?.source || "").trim()
  ].join("|");
}

function cloneResult(result) {
  return { mode: result?.mode ?? "empty", files: Array.from(result?.files ?? []) };
}

export function clearSourceCache() {
  sourceCache.clear();
  sourceRequestGeneration.clear();
  preparedInitialPaths.clear();
}

export function prepareInitialPath(sourceConfig, kind, files, mode = "order") {
  const list = Array.from(files ?? []);
  if (!list.length) return "";
  const key = cacheKey(sourceConfig, kind);
  const existing = preparedInitialPaths.get(key);
  if (existing && list.includes(existing)) return existing;
  const index = chooseInitialIndex(list, mode);
  const path = index >= 0 ? String(list[index] ?? "") : "";
  if (path) preparedInitialPaths.set(key, path);
  return path;
}

export function getPreparedInitialPath(sourceConfig, kind, files) {
  const list = Array.from(files ?? []);
  if (!list.length) return "";
  const path = preparedInitialPaths.get(cacheKey(sourceConfig, kind));
  return path && list.includes(path) ? path : "";
}


export async function resolveSource(sourceConfig, { kind = "media", refresh = false } = {}) {
  const sourcePath = String(sourceConfig?.source || "").trim();
  if (!sourcePath) return { mode: "empty", files: [] };
  if (!isFolderSource(sourcePath)) return { mode: "file", files: [sourcePath] };

  const key = cacheKey(sourceConfig, kind);
  const now = Date.now();
  const cached = sourceCache.get(key);
  if (!refresh && cached && (now - cached.at) < SOURCE_CACHE_TTL_MS) {
    if (cached.result) return cloneResult(cached.result);
    if (cached.promise) return cloneResult(await cached.promise);
  }

  const folder = folderPathFromSource(sourcePath);
  const storage = String(sourceConfig?.sourceStorage || "data") || "data";
  const bucket = String(sourceConfig?.sourceBucket || "");
  const FilePicker = foundry.applications.apps.FilePicker;
  const generation = (sourceRequestGeneration.get(key) ?? 0) + 1;
  sourceRequestGeneration.set(key, generation);

  const promise = Promise.resolve(FilePicker.browse(storage, folder, bucket ? { bucket } : {}))
    .then(result => {
      const regex = kind === "image" ? IMAGE_EXT : (kind === "video" ? VIDEO_EXT : MEDIA_EXT);
      const files = (result?.files ?? [])
        .filter(path => regex.test(String(path)))
        .sort((a, b) => String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" }));
      const resolved = { mode: "folder", files };

      // A forced refresh may overtake an older slow browse. Only the newest
      // request for this exact source is allowed to replace the shared cache.
      if (sourceRequestGeneration.get(key) === generation) {
        sourceCache.set(key, { at: Date.now(), result: resolved, promise: null });
      }
      return resolved;
    })
    .catch(error => {
      if (sourceRequestGeneration.get(key) === generation) sourceCache.delete(key);
      throw error;
    });

  sourceCache.set(key, { at: now, result: null, promise, generation });
  return cloneResult(await promise);
}

export function chooseNextIndex(files, currentIndex, mode = "order", randomRoll = Math.random()) {
  if (!files.length) return -1;
  if (mode !== "random") return currentIndex < 0 ? 0 : (currentIndex + 1) % files.length;
  if (files.length === 1) return 0;
  // Pick from the N-1 alternatives directly. This guarantees progress without
  // an unbounded retry loop if Math.random is stubbed or pathological. An
  // optional roll lets a shared snapshot drive the same sequence on every client.
  const base = currentIndex >= 0 && currentIndex < files.length ? currentIndex : 0;
  const roll = Math.max(0, Math.min(0.999999999, Number(randomRoll) || 0));
  const offset = 1 + Math.floor(roll * (files.length - 1));
  return (base + offset) % files.length;
}

export function chooseInitialIndex(files, mode = "order") {
  if (!files.length) return -1;
  return mode === "random" ? Math.floor(Math.random() * files.length) : 0;
}

export function isVideo(path) {
  return /\.(?:webm|mp4|m4v|ogv)(?:[?#].*)?$/i.test(String(path || ""));
}
