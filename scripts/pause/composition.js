import { MODULE_ID } from "./defaults.js";
import { getConfig } from "./settings.js";
import { resolveSource, isFolderSource, prepareInitialPath } from "./source.js";
import { preloadVisualSource } from "./resource-cache.js";

export const COMPOSITION_SNAPSHOT_SCHEMA = 1;

export const FULL_COMPOSITION_CHANNELS = Object.freeze({
  background: true,
  backgroundImage: true,
  mainMedia: true,
  textBackground: true,
  text: true
});

function clone(value) {
  try {
    if (globalThis.foundry?.utils?.deepClone) return foundry.utils.deepClone(value);
  } catch (_) {}
  return structuredClone(value);
}

function randomId() {
  try {
    const id = foundry.utils.randomID();
    if (id) return id;
  } catch (_) {}
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function number(value, fallback = 0) {
  value = Number(value);
  return Number.isFinite(value) ? value : fallback;
}

function synchronizedNow() {
  try {
    const serverTime = Number(globalThis.game?.time?.serverTime);
    if (Number.isFinite(serverTime) && serverTime > 0) return serverTime;
  } catch (_) {}
  return Date.now();
}

export function normalizeCompositionChannels(channels = FULL_COMPOSITION_CHANNELS) {
  return {
    background: channels?.background !== false,
    backgroundImage: channels?.backgroundImage !== false,
    mainMedia: channels?.mainMedia !== false,
    textBackground: channels?.textBackground !== false,
    text: channels?.text !== false
  };
}

function sourceSelection(sourceConfig, preferredPath, selectionMode, resolvedFiles = []) {
  const source = String(sourceConfig?.source ?? "").trim();
  if (!source) return { path: "", index: -1, sourceMode: "empty", choiceRoll: 0, files: [], sequenceSeed: 0 };

  // Single-file sources are already fully determined by settings and require no
  // FilePicker/network work during the pause edge.
  if (!isFolderSource(source)) {
    return { path: source, index: 0, sourceMode: "file", choiceRoll: 0, files: [source], sequenceSeed: 0 };
  }

  // For inter-client snapshots, carry the GM-resolved manifest itself. File paths
  // are tiny compared with the media and this removes Player-side FilePicker
  // browsing from the loading-screen critical path. It also gives every client
  // the same ordered/random playlist universe for the full GST HOLD phase.
  const files = Array.from(resolvedFiles ?? []).map(String).filter(Boolean);
  const preferred = String(preferredPath ?? "").trim();
  const choiceRoll = selectionMode === "random" ? Math.random() : 0;
  let index = preferred ? files.indexOf(preferred) : -1;
  if (index < 0 && files.length) {
    index = selectionMode === "random"
      ? Math.min(files.length - 1, Math.floor(choiceRoll * files.length))
      : 0;
  }
  const path = index >= 0 ? files[index] : preferred;
  return {
    path,
    index,
    sourceMode: "folder",
    choiceRoll,
    files,
    sequenceSeed: (Math.floor(Math.random() * 0xffffffff) >>> 0) || 0x9e3779b9
  };
}

function playbackTarget(media) {
  if (media?.randomInterval) return 1 + Math.floor(Math.random() * 5);
  return Math.max(1, Math.trunc(number(media?.changeInterval, 1)));
}

function initialMediaDelay(media) {
  const maximum = Math.max(0, number(media?.startDelay, 0));
  return media?.randomStart ? Math.random() * maximum : maximum;
}

async function safeResolve(sourceConfig, kind) {
  try {
    return await resolveSource(sourceConfig, { kind });
  } catch (error) {
    console.warn(`${MODULE_ID} | Could not resolve ${kind} source for composition snapshot`, error);
    return { mode: "empty", files: [] };
  }
}

export async function warmCompositionResources(config = getConfig()) {
  const tasks = [];

  if (config?.backgroundImage?.source) {
    tasks.push((async () => {
      const resolved = await safeResolve(config.backgroundImage, "image");
      const path = prepareInitialPath(
        config.backgroundImage,
        "image",
        resolved.files,
        config.backgroundImage.selectionMode
      );
      if (path) await preloadVisualSource(path, { kind: "image" });
      return resolved;
    })());
  }

  if (config?.media?.source) {
    tasks.push((async () => {
      const kind = isFolderSource(config.media.source) ? "video" : "media";
      const resolved = await safeResolve(config.media, kind);
      const path = prepareInitialPath(config.media, kind, resolved.files, config.media.selectionMode);
      if (path) await preloadVisualSource(path, { kind: kind === "video" ? "video" : "auto" });
      return resolved;
    })());
  }

  await Promise.allSettled(tasks);
}

/**
 * Compile world settings + current runtime decisions into a serializable
 * composition contract. Folder snapshots include the GM-resolved path manifest
 * (not file bytes), so Player clients can render the same loading composition
 * without independently browsing the folder. Media still loads from normal
 * Foundry URLs on each client.
 */
export async function createCompositionSnapshot({
  purpose = "pause",
  channels = FULL_COMPOSITION_CHANNELS,
  config = getConfig(),
  seed = {},
  startDelayMs = 80
} = {}) {
  const normalizedChannels = normalizeCompositionChannels(channels);
  const frozenConfig = clone(config);

  // Snapshot generation is not on the normal Pause critical path. For GST it is
  // launched in parallel with OUT, so resolving the manifest here buys deterministic
  // Player rendering without delaying the blackout itself. Cached warm results make
  // this effectively synchronous during normal play.
  const [backgroundResolved, mediaResolved] = await Promise.all([
    normalizedChannels.backgroundImage && isFolderSource(frozenConfig?.backgroundImage?.source)
      ? safeResolve(frozenConfig.backgroundImage, "image")
      : Promise.resolve({ mode: "empty", files: [] }),
    normalizedChannels.mainMedia && isFolderSource(frozenConfig?.media?.source)
      ? safeResolve(frozenConfig.media, "video")
      : Promise.resolve({ mode: "empty", files: [] })
  ]);

  const backgroundImage = normalizedChannels.backgroundImage
    ? sourceSelection(
        frozenConfig?.backgroundImage,
        seed.backgroundImagePath,
        frozenConfig?.backgroundImage?.selectionMode,
        backgroundResolved.files
      )
    : { path: "", index: -1, sourceMode: "empty", choiceRoll: 0, files: [], sequenceSeed: 0 };
  const media = normalizedChannels.mainMedia
    ? sourceSelection(
        frozenConfig?.media,
        seed.mediaPath,
        frozenConfig?.media?.selectionMode,
        mediaResolved.files
      )
    : { path: "", index: -1, sourceMode: "empty", choiceRoll: 0, files: [], sequenceSeed: 0 };

  const suppliedText = seed.text !== undefined && seed.text !== null;
  const createdAt = synchronizedNow();

  return {
    schema: COMPOSITION_SNAPSHOT_SCHEMA,
    id: randomId(),
    purpose: String(purpose || "pause"),
    createdAt,
    startAt: createdAt + Math.max(0, Math.trunc(number(startDelayMs, 0))),
    channels: normalizedChannels,
    config: frozenConfig,
    text: {
      mode: suppliedText ? "snapshot" : "local",
      value: suppliedText ? String(seed.text) : null
    },
    backgroundImage: {
      path: backgroundImage.path,
      index: backgroundImage.index,
      sourceMode: backgroundImage.sourceMode,
      choiceRoll: backgroundImage.choiceRoll,
      files: backgroundImage.files,
      sequenceSeed: backgroundImage.sequenceSeed
    },
    media: {
      path: media.path,
      index: media.index,
      sourceMode: media.sourceMode,
      choiceRoll: media.choiceRoll,
      files: media.files,
      sequenceSeed: media.sequenceSeed,
      playbackTarget: Math.max(1, Math.trunc(
        seed.mediaPlaybackTarget == null
          ? playbackTarget(frozenConfig?.media)
          : number(seed.mediaPlaybackTarget, 1)
      )),
      startDelaySeconds: Math.max(0,
        seed.mediaStartDelaySeconds == null
          ? initialMediaDelay(frozenConfig?.media)
          : number(seed.mediaStartDelaySeconds, 0)
      )
    },
    sound: {
      pause: String(frozenConfig?.general?.pauseSound ?? "").trim(),
      unpause: String(frozenConfig?.general?.unpauseSound ?? "").trim()
    }
  };
}

export function filterCompositionSnapshot(snapshot, channels, { purpose = null, startDelayMs = null } = {}) {
  const normalized = normalizeCompositionSnapshot(snapshot);
  if (!normalized) return null;
  const copy = clone(normalized);
  copy.id = randomId();
  copy.channels = normalizeCompositionChannels(channels);
  if (purpose) copy.purpose = String(purpose);
  copy.createdAt = synchronizedNow();
  copy.startAt = copy.createdAt + Math.max(0, Math.trunc(number(startDelayMs, 0)));
  return copy;
}

export function normalizeCompositionSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== "object") return null;
  if (Number(snapshot.schema) !== COMPOSITION_SNAPSHOT_SCHEMA) return null;
  if (!snapshot.config || typeof snapshot.config !== "object") return null;

  const copy = clone(snapshot);
  copy.id = String(copy.id || randomId());
  copy.purpose = String(copy.purpose || "pause");
  copy.createdAt = Math.max(0, number(copy.createdAt, synchronizedNow()));
  copy.startAt = Math.max(0, number(copy.startAt, copy.createdAt));
  copy.channels = normalizeCompositionChannels(copy.channels);
  copy.text = {
    mode: copy.text?.mode === "snapshot" ? "snapshot" : "local",
    value: copy.text?.mode === "snapshot" ? String(copy.text?.value ?? "") : null
  };
  copy.backgroundImage = {
    path: String(copy.backgroundImage?.path ?? ""),
    index: Math.trunc(number(copy.backgroundImage?.index, -1)),
    sourceMode: String(copy.backgroundImage?.sourceMode ?? "empty"),
    choiceRoll: Math.max(0, Math.min(0.999999999, number(copy.backgroundImage?.choiceRoll, 0))),
    files: Array.isArray(copy.backgroundImage?.files) ? copy.backgroundImage.files.map(String).filter(Boolean) : [],
    sequenceSeed: Math.trunc(number(copy.backgroundImage?.sequenceSeed, 0)) >>> 0
  };
  copy.media = {
    path: String(copy.media?.path ?? ""),
    index: Math.trunc(number(copy.media?.index, -1)),
    sourceMode: String(copy.media?.sourceMode ?? "empty"),
    choiceRoll: Math.max(0, Math.min(0.999999999, number(copy.media?.choiceRoll, 0))),
    files: Array.isArray(copy.media?.files) ? copy.media.files.map(String).filter(Boolean) : [],
    sequenceSeed: Math.trunc(number(copy.media?.sequenceSeed, 0)) >>> 0,
    playbackTarget: Math.max(1, Math.trunc(number(copy.media?.playbackTarget, 1))),
    startDelaySeconds: Math.max(0, number(copy.media?.startDelaySeconds, 0))
  };
  copy.sound = {
    pause: String(copy.sound?.pause ?? copy.config?.general?.pauseSound ?? "").trim(),
    unpause: String(copy.sound?.unpause ?? copy.config?.general?.unpauseSound ?? "").trim()
  };
  return copy;
}

export function waitForSnapshotStart(snapshot) {
  const normalized = normalizeCompositionSnapshot(snapshot);
  if (!normalized) return Promise.resolve();
  const remaining = normalized.startAt - synchronizedNow();
  if (remaining <= 0) return Promise.resolve();
  return new Promise(resolve => setTimeout(resolve, remaining));
}
