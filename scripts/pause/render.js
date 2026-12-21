import { MODULE_ID } from "./defaults.js";
import { getConfig } from "./settings.js";
import { applyElementMask } from "./mask.js";
import { ensureConfiguredFont } from "./fonts.js";
import { resolveSource, chooseInitialIndex, chooseNextIndex, isFolderSource, isVideo, getPreparedInitialPath } from "./source.js";
import { preloadVisualSource } from "./resource-cache.js";
import { normalizeCompositionSnapshot, waitForSnapshotStart } from "./composition.js";
import { playSoundSource } from "./audio.js";

const ROOT_CLASS = "alternative-pause-v2-root";
const RUNTIME_LAYER_ID = "alternative-pause-runtime-layer";
const RUNTIME_ROOT_ID = "alternative-pause-runtime-root";
const NATIVE_PAUSE_HIDDEN_CLASS = "alternative-pause-native-hidden";
const TRANSITION_LAYER_ID = "alternative-pause-transition-layer";
const BRUSH_FULL_URL = new URL("../../assets/text-label-brush-full.svg", import.meta.url).href;
const BRUSH_SOURCE_WIDTH = 2018;
const BRUSH_SOURCE_HEIGHT = 188;
const ASSET_READY_TIMEOUT_MS = 12000;

let brushImagePromise = null;

let textTimer = null;
let textTimerDueAt = 0;
let textTimerRemainingMs = null;
let textTimerRoot = null;
let mediaState = createPlaylistState();
let backgroundState = createPlaylistState();
let textHistory = { lines: [], history: [], limit: 0, lastIndex: -1 };
let pendingSyncedText = null;
let transitionLayer = null;
let runtimeLifecycleSerial = 0;
let runtimeActivitySuspended = false;
let suspendedRuntimeAnimations = [];
let suspendedRuntimeVideos = [];
let transitionTextHistory = { lines: [], history: [], limit: 0, lastIndex: -1 };
let transitionCompositionSerial = 0;
let lastSyncTextRequestAt = 0;

function createPlaylistState() {
  return { files: [], index: -1, nextIndex: -1, playbackCount: 0, playbackTarget: 1, key: "", randomSeed: 0, delayTimer: null, delayToken: 0, delayDueAt: 0, delayRemainingMs: null, delayCallback: null, hasStarted: false };
}

function nextPlaylistRandom(state) {
  let seed = Math.trunc(Number(state?.randomSeed ?? 0)) >>> 0;
  if (!seed) return Math.random();
  // xorshift32: tiny deterministic PRNG for snapshot-scoped playlist decisions.
  // It is not used for security; the only goal is that all clients consuming the
  // same authoritative snapshot choose the same subsequent item sequence.
  seed ^= seed << 13;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  seed >>>= 0;
  state.randomSeed = seed || 0x9e3779b9;
  return state.randomSeed / 0x100000000;
}

function snapshotManifest(channelSnapshot) {
  const files = Array.isArray(channelSnapshot?.files)
    ? channelSnapshot.files.map(String).filter(Boolean)
    : [];
  return files.length ? { mode: "folder", files } : null;
}

function beginCompositionPreparation(root) {
  if (!root) return 0;
  root._apPreparationToken = (root._apPreparationToken ?? 0) + 1;
  return root._apPreparationToken;
}

function isCompositionPreparationCurrent(root, token) {
  return Boolean(root?.isConnected && root._apPreparationToken === token);
}

function getBackgroundCycle(root, state = null) {
  if (!root) return null;
  if (!root._apBackgroundCycle) {
    root._apBackgroundCycle = {
      root,
      state: state ?? (isRuntimeRoot(root) ? backgroundState : createPlaylistState()),
      config: null,
      timer: null,
      dueAt: 0,
      remainingMs: null,
      active: false,
      transitioning: false,
      transitionSerial: 0,
      lastTransitionStartedAt: 0,
      animationGeneration: 0,
      animationFrame: null,
      animationCycles: new Set()
    };
  } else if (state) {
    root._apBackgroundCycle.state = state;
  }
  return root._apBackgroundCycle;
}

function backgroundActivityAllowed(root) {
  if (!root?.isConnected) return false;
  if (isRuntimeRoot(root)) return Boolean(game.paused) && !runtimeActivitySuspended;
  return Boolean(root.closest?.(`#${TRANSITION_LAYER_ID}`));
}

function cancelBackgroundCycle(root, { invalidateTransition = true, clearAnimation = true } = {}) {
  const cycle = root?._apBackgroundCycle;
  if (!cycle) return;
  if (cycle.timer) clearTimeout(cycle.timer);
  cycle.timer = null;
  cycle.dueAt = 0;
  cycle.remainingMs = null;
  cycle.active = false;
  cycle.transitioning = false;
  if (invalidateTransition) cycle.transitionSerial += 1;
  if (clearAnimation) clearBackgroundDynamicAnimation(root);
}

function cancelMediaDelay(state) {
  if (!state) return;
  if (state.delayTimer) clearTimeout(state.delayTimer);
  state.delayTimer = null;
  state.delayDueAt = 0;
  state.delayRemainingMs = null;
  state.delayCallback = null;
  state.delayToken = (state.delayToken ?? 0) + 1;
}

function scheduleMediaDelay(state, callback, delayMs) {
  if (!state || typeof callback !== "function") return;
  if (state.delayTimer) clearTimeout(state.delayTimer);
  const ms = Math.max(0, number(delayMs, 0));
  const token = (state.delayToken ?? 0) + 1;
  state.delayToken = token;
  state.delayCallback = callback;
  state.delayRemainingMs = ms;
  if (state === mediaState && runtimeActivitySuspended) {
    state.delayDueAt = 0;
    state.delayTimer = null;
    return token;
  }
  state.delayDueAt = performance.now() + ms;
  state.delayTimer = setTimeout(() => {
    if (token !== state.delayToken) return;
    state.delayTimer = null;
    state.delayDueAt = 0;
    state.delayRemainingMs = null;
    const cb = state.delayCallback;
    state.delayCallback = null;
    cb?.();
  }, ms);
  return token;
}

function suspendMediaDelay(state) {
  if (!state?.delayTimer) return;
  state.delayRemainingMs = Math.max(0, state.delayDueAt - performance.now());
  clearTimeout(state.delayTimer);
  state.delayTimer = null;
  state.delayDueAt = 0;
}

function resumeMediaDelay(state) {
  if (!state || state.delayTimer || typeof state.delayCallback !== "function" || state.delayRemainingMs === null) return;
  const callback = state.delayCallback;
  const remaining = Math.max(0, number(state.delayRemainingMs, 0));
  const token = state.delayToken;
  state.delayDueAt = performance.now() + remaining;
  state.delayTimer = setTimeout(() => {
    if (token !== state.delayToken) return;
    state.delayTimer = null;
    state.delayDueAt = 0;
    state.delayRemainingMs = null;
    state.delayCallback = null;
    callback();
  }, remaining);
}

function requestSynchronizedText() {
  if (game.user?.isGM || !getConfig().text.sync) return;
  const now = performance.now();
  // Rebuilds can happen several times in quick succession (config apply, GST
  // handoff, render hooks). One request per second is enough to recover the
  // authoritative phrase without spamming the module socket.
  if ((now - lastSyncTextRequestAt) < 1000) return;
  lastSyncTextRequestAt = now;
  try {
    game.socket?.emit(`module.${MODULE_ID}`, { type: "pauseTextRequest", userId: game.user?.id ?? null });
  } catch (_) {}
}

export function registerSocket() {
  game.socket?.on(`module.${MODULE_ID}`, payload => {
    if (!payload || typeof payload !== "object") return;

    if (payload.type === "pauseTextRequest") {
      if (!game.user?.isGM) return;
      const runtimeText = document.querySelector(`#${RUNTIME_ROOT_ID} .ap-text-main`)?.textContent?.trim();
      const transitionText = transitionLayer?.querySelector?.(".ap-text-main")?.textContent?.trim();
      const text = pendingSyncedText ?? runtimeText ?? transitionText;
      if (text == null) return;
      game.socket?.emit(`module.${MODULE_ID}`, {
        type: "pauseText",
        text,
        targetUserId: payload.userId ?? null
      });
      return;
    }

    if (payload.type !== "pauseText" || game.user?.isGM) return;
    if (payload.targetUserId && payload.targetUserId !== game.user?.id) return;
    pendingSyncedText = String(payload.text ?? "");
    const config = getConfig();
    if (game.paused && !runtimeActivitySuspended) {
      displayText(document.getElementById(RUNTIME_ROOT_ID), pendingSyncedText, config);
    }
    const transitionRoot = transitionLayer?.querySelector?.(".alternative-pause-transition-root");
    if (transitionRoot?.isConnected) displayText(transitionRoot, pendingSyncedText, config);
  });

  // A player can join or reload while the world is already paused after the GM's
  // initial text broadcast. Ask the GM for the current synchronized phrase rather
  // than waiting until the next text interval.
  if (!game.user?.isGM && getConfig().text.sync) {
    setTimeout(() => requestSynchronizedText(), 0);
  }
}

export async function refreshPauseUI({ animateEntrance = true, snapshot = null, playEntranceSound = false } = {}) {
  if (!game.paused) {
    cleanupRuntime();
    return;
  }

  snapshot = normalizeCompositionSnapshot(snapshot);
  const serial = ++runtimeLifecycleSerial;
  const pause = document.getElementById("pause");
  const root = ensureRuntimeRoot(pause);
  const preparationToken = beginCompositionPreparation(root);
  const layer = document.getElementById(RUNTIME_LAYER_ID);
  const firstReveal = layer?.dataset.apReady !== "true";
  if (layer) {
    layer._apLifecycleToken = (layer._apLifecycleToken ?? 0) + 1;
    for (const animation of layer.getAnimations?.() ?? []) try { animation.cancel(); } catch (_) {}
    layer.style.opacity = "1";
    layer.style.webkitMaskImage = "";
    layer.style.maskImage = "";

    // A real Pause entrance must never expose a partially rebuilt composition.
    if (animateEntrance) layer.style.visibility = "hidden";
    else if (firstReveal) layer.style.visibility = "hidden";

    const motion = root?.querySelector?.(".ap-motion");
    if (motion instanceof HTMLElement) {
      for (const animation of motion.getAnimations?.() ?? []) try { animation.cancel(); } catch (_) {}
      motion.style.opacity = "1";
      motion.style.transform = "scale(1)";
    }
  }

  // Snapshot config is the immutable contract for this reveal. This prevents a
  // world-setting update or client-local random choice from changing one layer
  // while the rest of the composition is still preparing.
  const config = snapshot?.config ?? getConfig();
  buildComposition(root, config);

  if (animateEntrance) {
    const motion = root?.querySelector?.(".ap-motion");
    if (motion instanceof HTMLElement) {
      motion.style.opacity = "0";
      motion.style.transform = "scale(1)";
    }
  }

  await Promise.allSettled([
    refreshBackground(root, config, snapshot, preparationToken),
    refreshMedia(root, config, snapshot, preparationToken)
  ]);
  if (serial !== runtimeLifecycleSerial || !game.paused || !isCompositionPreparationCurrent(root, preparationToken)) return;

  startText(root, config, {
    deferInitialFit: true,
    deferCycle: true,
    initialText: snapshot?.text?.mode === "snapshot" ? snapshot.text.value : null
  });
  await settleComposition(root, config);
  if (serial !== runtimeLifecycleSerial || !game.paused || !isCompositionPreparationCurrent(root, preparationToken)) return;

  // Clients can receive the same snapshot at slightly different times. A short
  // not-before timestamp gives cached clients one common reveal edge while late
  // clients still reveal immediately after they become ready.
  if (snapshot) await waitForSnapshotStart(snapshot);
  if (serial !== runtimeLifecycleSerial || !game.paused || !isCompositionPreparationCurrent(root, preparationToken)) return;

  revealRuntimeComposition(root, animateEntrance, config, {
    playEntranceSound,
    soundSource: snapshot?.sound?.pause ?? config?.general?.pauseSound ?? ""
  });
}

export function onPauseChanged(paused, { snapshot = null, animateEntrance = true, playEntranceSound = true, playExitSound = true } = {}) {
  if (!paused) {
    pendingSyncedText = null;
    const config = getConfig();
    void animateOutRuntimeComposition({
      playExitSound,
      soundSource: config?.general?.unpauseSound ?? ""
    });
    return;
  }

  const config = normalizeCompositionSnapshot(snapshot)?.config ?? getConfig();

  // Prime synchronized text at the actual pause-state edge, before Background
  // Image/Main Media perform asynchronous loading. This is the audited 0.2.39
  // ordering which prevents a late player socket phrase from forcing a heavy
  // Text Background repaint in the middle of Bounce.
  if (!snapshot && config.text.sync) {
    if (game.user?.isGM) {
      pendingSyncedText = selectPauseText(config.text);
      try { game.socket?.emit(`module.${MODULE_ID}`, { type: "pauseText", text: pendingSyncedText }); } catch (_) {}
    } else {
      requestSynchronizedText();
    }
  }

  // Every real Pause activation starts a fresh Main Media playback session.
  // Preserve the resolved source/index so ordered playlists do not jump back to
  // their first file, but never carry queue timing state across unpause/pause.
  cancelMediaDelay(mediaState);
  mediaState.playbackCount = 0;
  mediaState.playbackTarget = playbackTarget(config.media);
  mediaState.hasStarted = false;

  void refreshPauseUI({ animateEntrance, snapshot, playEntranceSound });
}

export function captureCompositionSeed({ purpose = "runtime" } = {}) {
  const config = getConfig();
  const runtimeText = document.querySelector(`#${RUNTIME_ROOT_ID} .ap-text-main`)?.textContent?.trim();
  let text = runtimeText || pendingSyncedText;

  if (purpose === "pause") {
    // Keep the Text Sync option meaningful. In synchronized mode the GM makes
    // the initial phrase decision once and embeds it in the snapshot. In local
    // mode the snapshot deliberately leaves text unset so every client retains
    // the existing independent-text behavior.
    if (config.text.sync && game.user?.isGM) {
      pendingSyncedText = selectPauseText(config.text);
      text = pendingSyncedText;
    } else if (!config.text.sync) {
      text = null;
    }
  } else if (purpose === "transition") {
    // GST copies what the user can currently see. When there is no live Pause,
    // choose one transition phrase here so all clients receive the same snapshot.
    if (!text && game.user?.isGM) {
      text = selectPauseText(config.text, transitionTextHistory);
    }
  } else if (!config.text.sync) {
    text = null;
  }

  return {
    text: text ?? null,
    backgroundImagePath: backgroundState.files[backgroundState.index] ?? null,
    mediaPath: mediaState.files[mediaState.index] ?? null,
    mediaPlaybackTarget: (purpose === "pause" || !mediaState.key || !mediaState.files.length)
      ? null
      : (mediaState.playbackTarget > 0 ? mediaState.playbackTarget : null),
    mediaStartDelaySeconds: null
  };
}

export function suspendRuntimeActivity() {
  if (runtimeActivitySuspended) return;
  runtimeActivitySuspended = true;

  const root = document.getElementById(RUNTIME_ROOT_ID);
  if (!root) return;

  const backgroundCycle = getBackgroundCycle(root, backgroundState);
  if (backgroundCycle?.timer) {
    backgroundCycle.remainingMs = Math.max(0, backgroundCycle.dueAt - performance.now());
    clearTimeout(backgroundCycle.timer);
    backgroundCycle.timer = null;
    backgroundCycle.dueAt = 0;
  }
  if (textTimer) {
    textTimerRemainingMs = Math.max(0, textTimerDueAt - performance.now());
    clearTimeout(textTimer);
    textTimer = null;
    textTimerDueAt = 0;
  }
  suspendMediaDelay(mediaState);

  // Suspend every animation owned by the real runtime layer, including the
  // composition lifecycle animation on the layer/.ap-motion itself. Restricting
  // this to individual visual elements allowed Bounce/Fade to keep progressing
  // invisibly while GST owned the temporary transition composition.
  const runtimeLayer = root.parentElement;
  suspendedRuntimeAnimations = Array.from(new Set(
    Array.from(runtimeLayer?.getAnimations?.({ subtree: true }) ?? [])
      .filter(animation => animation.playState === "running")
  ));
  for (const animation of suspendedRuntimeAnimations) {
    try { animation.pause(); } catch (_) {}
  }

  suspendedRuntimeVideos = Array.from(root.querySelectorAll('video')).filter(video => !video.paused);
  for (const video of suspendedRuntimeVideos) {
    try { video.pause(); } catch (_) {}
  }
}

export function resumeRuntimeActivity() {
  if (!runtimeActivitySuspended) return;
  runtimeActivitySuspended = false;

  const root = document.getElementById(RUNTIME_ROOT_ID);
  if (!root?.isConnected || !game.paused) {
    suspendedRuntimeAnimations = [];
    suspendedRuntimeVideos = [];
    return;
  }

  const liveConfig = getConfig();
  if (liveConfig.text.sync && !game.user?.isGM && pendingSyncedText !== null) {
    displayText(root, pendingSyncedText, liveConfig);
  }
  triggerPendingMediaStart(root);
  triggerPendingTextCycle(root);

  for (const animation of suspendedRuntimeAnimations) {
    if (!animation?.effect?.target?.isConnected || animation.playState !== 'paused') continue;
    try { animation.play(); } catch (_) {}
  }
  suspendedRuntimeAnimations = [];

  for (const video of suspendedRuntimeVideos) {
    if (!video?.isConnected) continue;
    try { video.play().catch(() => {}); } catch (_) {}
  }
  suspendedRuntimeVideos = [];

  resumeMediaDelay(mediaState);

  if (root._apPendingEntranceSound) {
    const source = root._apPendingEntranceSound;
    delete root._apPendingEntranceSound;
    playSoundSource(source);
  }

  const backgroundCycle = getBackgroundCycle(root, backgroundState);
  if (backgroundCycle?.active && backgroundCycle.remainingMs !== null) {
    const remaining = Math.max(0, number(backgroundCycle.remainingMs, 0));
    backgroundCycle.remainingMs = null;
    scheduleBackgroundTick(root, remaining);
  }
  if (textTimerRoot?.isConnected && textTimerRemainingMs !== null) {
    const remaining = Math.max(0, number(textTimerRemainingMs, 0));
    textTimerRemainingMs = null;
    scheduleTextTick(textTimerRoot, remaining);
  }
}

export function isRuntimeActivitySuspended() {
  return runtimeActivitySuspended;
}

export function resetRuntimeState() {
  const wasSuspended = runtimeActivitySuspended;
  cleanupRuntime();
  runtimeActivitySuspended = wasSuspended;
  suspendedRuntimeAnimations = [];
  suspendedRuntimeVideos = [];
  mediaState = createPlaylistState();
  backgroundState = createPlaylistState();
}

export function showTransitionComposition({
  snapshot = null,
  opacity = 0,
  zIndex = 2147483647,
  includeBackground = true,
  includeBackgroundImage = includeBackground,
  includeMedia = true,
  includeText = true,
  includeTextBackground = true
} = {}) {
  hideTransitionComposition();
  const serial = ++transitionCompositionSerial;
  snapshot = normalizeCompositionSnapshot(snapshot);
  const config = snapshot?.config ?? getConfig();
  const channels = snapshot?.channels ?? null;
  if (channels) {
    includeBackground = channels.background;
    includeBackgroundImage = channels.backgroundImage;
    includeMedia = channels.mainMedia;
    includeText = channels.text;
    includeTextBackground = channels.textBackground;
  }

  const layer = document.createElement("div");
  layer.id = TRANSITION_LAYER_ID;
  layer.className = "alternative-pause-transition-layer";
  layer.style.opacity = String(clamp(opacity, 0, 1));
  layer.style.zIndex = String(Math.trunc(Number(zIndex) || 2147483647));
  layer.apSnapshot = snapshot;

  const root = document.createElement("div");
  root.className = `${ROOT_CLASS} alternative-pause-transition-root`;
  root._apConfig = config;
  const preparationToken = beginCompositionPreparation(root);
  layer.appendChild(root);
  document.body.appendChild(layer);
  transitionLayer = layer;

  buildComposition(root, config, {
    includeBackground,
    includeBackgroundImage,
    includeMedia,
    includeText,
    includeTextBackground
  });

  const current = () => transitionCompositionSerial === serial && transitionLayer === layer && layer.isConnected;

  layer.apReady = (async () => {
    await Promise.allSettled([
      includeBackgroundImage ? refreshBackground(root, config, snapshot, preparationToken) : Promise.resolve(),
      includeMedia ? refreshMedia(root, config, snapshot, preparationToken) : Promise.resolve()
    ]);
    if (!current() || !isCompositionPreparationCurrent(root, preparationToken)) return null;

    if (includeText || includeTextBackground) {
      let text = snapshot?.text?.mode === "snapshot" ? snapshot.text.value : null;
      if (text == null) {
        const sourceText = document.querySelector(`#${RUNTIME_ROOT_ID} .ap-text-main`)?.textContent?.trim();
        text = sourceText || pendingSyncedText;
      }
      if (text == null || text === "") {
        if (config.text.sync && !game.user?.isGM) {
          requestSynchronizedText();
          text = text ?? "";
        } else if (!snapshot || (snapshot?.text?.mode === "local" && !config.text.sync)) {
          text = selectPauseText(config.text, transitionTextHistory);
          if (config.text.sync && game.user?.isGM) {
            pendingSyncedText = text;
            game.socket?.emit(`module.${MODULE_ID}`, { type: "pauseText", text });
          }
        } else {
          text = text ?? "";
        }
      }
      displayText(root, text, config, { scheduleFit: false });
    }
    await settleComposition(root, config);
    if (!current() || !isCompositionPreparationCurrent(root, preparationToken)) return null;
    return layer;
  })();
  return layer;
}

export function setTransitionCompositionOpacity(opacity) {
  const layer = transitionLayer ?? document.getElementById(TRANSITION_LAYER_ID);
  if (layer) layer.style.opacity = String(clamp(opacity, 0, 1));
}

export function getRuntimeCompositionLayer() {
  return document.getElementById(RUNTIME_LAYER_ID);
}

export function waitForTransitionCompositionReady() {
  const layer = transitionLayer ?? document.getElementById(TRANSITION_LAYER_ID);
  return layer?.apReady ?? Promise.resolve(layer ?? null);
}

export async function refitConfiguredOnlineFont(family) {
  const config = getConfig();
  const configured = String(config?.text?.font?.family || "").trim();
  if (config?.text?.font?.source !== "online" || configured !== String(family || "").trim()) return;

  const roots = [
    document.getElementById(RUNTIME_ROOT_ID),
    transitionLayer?.querySelector?.(".alternative-pause-transition-root")
  ].filter(root => root?.isConnected);
  if (!roots.length) return;

  const font = config.text.font ?? {};
  const cleanFamily = configured.replace(/["\\]/g, "");
  const size = Math.max(1, number(font.size, 32));
  const weight = font.bold ? "700" : "400";
  const style = font.italic ? "italic" : "normal";

  for (const root of roots) {
    const main = root.querySelector?.(".ap-text-main");
    if (!main) continue;
    try {
      // This runs after the bounded initial reveal wait, so it is intentionally
      // allowed to wait for the actual font face without delaying the UI.
      await document.fonts?.load?.(`${style} ${weight} ${size}px "${cleanFamily}"`, main.textContent || "M");
    } catch (_) {}
    if (!root.isConnected) continue;
    await fitTextBackground(root, config);
  }
}

export async function warmRendererResources() {
  // Text Background uses a rasterized SVG brush. Decode it during idle/ready so
  // the first real Pause never waits on this module-owned asset before atomic reveal.
  try { await getBrushImage(); } catch (_) {}
}

export function getCompositionAnimationSettings() {
  const general = getConfig().general ?? {};
  return {
    pauseAnimation: String(general.pauseAnimation ?? "bounce"),
    pauseDuration: Math.max(0, number(general.pauseDuration, 0.7)),
    unpauseAnimation: String(general.unpauseAnimation ?? "fade"),
    unpauseDuration: Math.max(0, number(general.unpauseDuration, 0.4))
  };
}

export async function playRuntimeCompositionHandoffExit(options = {}) {
  const layer = document.getElementById(RUNTIME_LAYER_ID);
  const root = document.getElementById(RUNTIME_ROOT_ID);
  if (!layer?.isConnected || !root?.isConnected || layer.dataset.apReady !== "true") return false;

  // GST needs the real Pause to stop consuming its internal playlist/media clocks
  // while it is hidden, but the configured outer exit animation itself must still
  // be allowed to run. Suspend first, then temporarily exempt only the lifecycle
  // animation from that suspension.
  suspendRuntimeActivity();
  const config = root._apConfig ?? getConfig();
  const general = config?.general ?? {};
  const defaults = {
    unpauseAnimation: String(general.unpauseAnimation ?? "fade"),
    unpauseDuration: Math.max(0, number(general.unpauseDuration, 0.4))
  };
  root._apLifecycleSuspensionBypass = true;
  try {
    await playPauseLabelLifecycle(root, config, false);
    await playCompositionLifecycleAnimation(
      root,
      String(options.type ?? options.animation ?? defaults.unpauseAnimation ?? ""),
      Math.max(0, number(options.duration, defaults.unpauseDuration)),
      false
    );
    return true;
  } finally {
    delete root._apLifecycleSuspensionBypass;
  }
}

export async function playRuntimeCompositionHandoffEntrance(options = {}) {
  const layer = document.getElementById(RUNTIME_LAYER_ID);
  const root = document.getElementById(RUNTIME_ROOT_ID);
  if (!game.paused || !layer?.isConnected || !root?.isConnected || layer.dataset.apReady !== "true") return false;

  const config = root._apConfig ?? getConfig();
  const general = config?.general ?? {};
  const defaults = {
    pauseAnimation: String(general.pauseAnimation ?? "bounce"),
    pauseDuration: Math.max(0, number(general.pauseDuration, 0.7))
  };
  root._apLifecycleSuspensionBypass = true;
  try {
    preparePauseLabelLifecycleEntrance(root);
    await Promise.all([
      playPauseLabelLifecycle(root, config, true),
      playCompositionLifecycleAnimation(
        root,
        String(options.type ?? options.animation ?? defaults.pauseAnimation ?? ""),
        Math.max(0, number(options.duration, defaults.pauseDuration)),
        true
      )
    ]);
  } finally {
    delete root._apLifecycleSuspensionBypass;
  }

  if (game.paused && root.isConnected) resumeRuntimeActivity();
  return true;
}

export function playTransitionCompositionEntrance(options = {}) {
  const layer = transitionLayer ?? document.getElementById(TRANSITION_LAYER_ID);
  const root = layer?.querySelector?.(".alternative-pause-transition-root");
  if (!root) return Promise.resolve();
  const config = layer?.apSnapshot?.config ?? root._apConfig ?? getConfig();
  triggerPendingMediaStart(root);
  if (root.dataset.apBackgroundCycleStarted !== "true") {
    root.dataset.apBackgroundCycleStarted = "true";
    startBackgroundCycle(root, config);
  }
  if (root.dataset.apVisualActivityStarted !== "true") {
    root.dataset.apVisualActivityStarted = "true";
    applyPauseLabelAnimation(root, config);
  }
  const defaults = getCompositionAnimationSettings();
  const type = String(options.type ?? options.animation ?? defaults.pauseAnimation ?? "");
  const duration = Math.max(0, number(options.duration, defaults.pauseDuration));
  return playCompositionLifecycleAnimation(root, type, duration, true);
}

export function playTransitionCompositionExit(options = {}) {
  const layer = transitionLayer ?? document.getElementById(TRANSITION_LAYER_ID);
  const root = layer?.querySelector?.(".alternative-pause-transition-root");
  if (!root) return Promise.resolve();
  freezeBackgroundVisualForLifecycleExit(root);
  const defaults = getCompositionAnimationSettings();
  const type = String(options.type ?? options.animation ?? defaults.unpauseAnimation ?? "");
  const duration = Math.max(0, number(options.duration, defaults.unpauseDuration));
  return playCompositionLifecycleAnimation(root, type, duration, false);
}

export function hideTransitionComposition() {
  transitionCompositionSerial += 1;
  const layer = transitionLayer ?? document.getElementById(TRANSITION_LAYER_ID);
  if (!layer) { transitionLayer = null; return; }
  for (const animation of layer.getAnimations?.({ subtree: true }) ?? []) {
    try { animation.cancel(); } catch (_) {}
  }
  const root = layer.querySelector?.('.alternative-pause-transition-root');
  if (root) beginCompositionPreparation(root);
  cancelBackgroundCycle(root);
  cancelMediaDelay(root?._apMediaState);
  if (root) delete root.apStartMedia;
  for (const video of layer.querySelectorAll("video")) {
    try { video.pause(); } catch (_) {}
    video.removeAttribute("src");
    try { video.load(); } catch (_) {}
  }
  layer.remove();
  transitionLayer = null;
}

function buildComposition(root, config, options = {}) {
  root._apConfig = config;
  const includeBackground = options.includeBackground ?? true;
  const includeBackgroundImage = options.includeBackgroundImage ?? true;
  const includeMedia = options.includeMedia ?? true;
  const includeText = options.includeText ?? true;
  const includeTextBackground = options.includeTextBackground ?? true;
  root.classList.add(ROOT_CLASS);
  root.innerHTML = `
    <div class="ap-anchor">
      <div class="ap-motion">
      <div class="ap-stage">
        <div class="ap-composition">
        <div class="ap-element ap-background"></div>
        <div class="ap-element ap-pause-label">
          <div class="ap-pause-label-animatable">
            <div class="ap-pause-label-surface"></div>
            <div class="ap-pause-label-rail ap-pause-label-rail-top"></div>
            <div class="ap-pause-label-rail ap-pause-label-rail-bottom"></div>
          </div>
        </div>
        <div class="ap-element ap-background-image"><div class="ap-background-image-stack"></div></div>
        <div class="ap-element ap-text-background-2"></div>
        <div class="ap-element ap-media"></div>
        <div class="ap-element ap-text-background">
          <canvas class="ap-brush-canvas" aria-hidden="true"></canvas>
        </div>
        <div class="ap-element ap-text">
          <span class="ap-text-effect"></span>
          <span class="ap-text-main"></span>
        </div>
      </div>
      </div>
    </div>
  </div>`;

  const anchor = root.querySelector(".ap-anchor");
  const stage = root.querySelector(".ap-stage");
  const composition = root.querySelector(".ap-composition");

  // Preserve the geometry used by the known-good 0.1.47 build:
  // 1) the global anchor is viewport-relative and never UI-scaled;
  // 2) Foundry UI Scale applies exactly once to the complete inner composition.
  const positionUnit = config.general.positionUnit === "legacyPx" ? "px" : "viewport";
  const centerX = number(config.general.centerX);
  const centerY = number(config.general.centerY);
  anchor.style.left = positionUnit === "px" ? `calc(50vw + ${centerX}px)` : `calc(50vw + ${centerX}vw)`;
  anchor.style.top = positionUnit === "px" ? `calc(50vh + ${centerY}px)` : `calc(50vh + ${centerY}vh)`;

  const uiScale = config.general.respectUiScale ? getUserUiScale() : 1;
  stage.style.transform = `scale(${uiScale})`;
  composition.style.left = "0px";
  composition.style.top = "0px";

  setupBox(root.querySelector(".ap-background"), config.background, includeBackground && config.background.enabled);
  const background = root.querySelector(".ap-background");
  background.style.backgroundColor = normalizeHex(config.background.color, "#0b0a13");
  if (includeBackground && config.background.enabled) applyElementMask(background, config.background.mask);

  const pauseLabel = root.querySelector(".ap-pause-label");
  setupBox(pauseLabel, {
    x: 0,
    y: 0,
    width: computePauseLabelLogicalWidth(config),
    height: config.pauseLabel?.height,
    opacity: 100
  }, includeBackground && config.pauseLabel?.enabled);
  applyPauseLabelAppearance(pauseLabel, config, includeBackground && config.pauseLabel?.enabled);

  setupBox(root.querySelector(".ap-background-image"), config.backgroundImage, includeBackgroundImage && Boolean(config.backgroundImage.source));
  const bgImage = root.querySelector(".ap-background-image");
  if (includeBackgroundImage && config.backgroundImage.source) applyElementMask(bgImage, config.backgroundImage.mask);

  setupBox(root.querySelector(".ap-media"), config.media, includeMedia && Boolean(config.media.source));
  const mediaHost = root.querySelector(".ap-media");
  if (includeMedia && config.media.source) applyElementMask(mediaHost, config.media.mask);

  const textBg2 = root.querySelector(".ap-text-background-2");
  textBg2.dataset.includeTextBackground = String(Boolean(includeTextBackground));
  textBg2.hidden = !(includeTextBackground && config.textBackground.background2?.enabled);

  const textBg = root.querySelector(".ap-text-background");
  setupBox(textBg, { ...config.textBackground, width: config.textBackground.width }, includeTextBackground && config.textBackground.enabled);
  textBg.style.height = `${Math.max(1, number(config.textBackground.height, 92))}px`;
  textBg.style.color = normalizeHex(config.textBackground.color, "#ffffff");
  if (includeTextBackground && config.textBackground.enabled) applyElementMask(textBg, config.textBackground.mask);

  const text = root.querySelector(".ap-text");
  text.style.visibility = includeText ? "visible" : "hidden";
  text.style.left = `${number(config.text.x)}px`;
  text.style.top = `${number(config.text.y)}px`;
  text.style.color = normalizeHex(config.text.color, "#ada7b8");
  text.style.textAlign = config.text.align || "center";
  text.style.lineHeight = String(Math.max(0.1, number(config.text.lineHeight, 1)));
  text.style.fontSize = `${Math.max(1, number(config.text.font.size, 32))}px`;
  text.style.fontWeight = config.text.font.bold ? "700" : "400";
  text.style.fontStyle = config.text.font.italic ? "italic" : "normal";
  text.style.fontVariant = config.text.capitalization === "smallCaps" ? "small-caps" : "normal";
  text.style.fontFamily = quoteFont(config.text.font.family || "Amiri");
  ensureConfiguredFont(config.text.font);
}

function setupBox(element, cfg, visible = true) {
  if (!element) return;
  element.hidden = !visible;
  element.style.left = `${number(cfg.x)}px`;
  element.style.top = `${number(cfg.y)}px`;
  element.style.width = `${Math.max(1, number(cfg.width, 1))}px`;
  element.style.height = `${Math.max(1, number(cfg.height, 1))}px`;
  element.style.opacity = String(clamp(number(cfg.opacity, 100) / 100, 0, 1));
}

function computePauseLabelLogicalWidth(config) {
  const viewportWidth = Math.max(1,
    Number(globalThis.innerWidth) ||
    document.documentElement?.clientWidth ||
    1
  );
  const uiScale = config?.general?.respectUiScale ? getUserUiScale() : 1;
  return viewportWidth / Math.max(0.01, uiScale);
}

function chooseSnapshotInitialIndex(files, selectionMode, channelSnapshot) {
  if (!Array.isArray(files) || !files.length) return -1;
  const preferredPath = String(channelSnapshot?.path ?? "").trim();
  if (preferredPath) {
    const preferredIndex = files.indexOf(preferredPath);
    if (preferredIndex >= 0) return preferredIndex;
  }
  if (channelSnapshot && Number.isFinite(Number(channelSnapshot.choiceRoll))) {
    if (selectionMode === "random") {
      const roll = Math.max(0, Math.min(0.999999999, Number(channelSnapshot.choiceRoll)));
      return Math.min(files.length - 1, Math.floor(roll * files.length));
    }
    return 0;
  }
  return chooseInitialIndex(files, selectionMode);
}

async function refreshBackground(root, config, snapshot = null, preparationToken = root?._apPreparationToken) {
  const host = root.querySelector(".ap-background-image");
  const stack = host?.querySelector(".ap-background-image-stack");
  if (!host || !stack || !config.backgroundImage.source) {
    if (host) host.hidden = true;
    cancelBackgroundCycle(root);
    return;
  }

  const snapshotPath = String(snapshot?.backgroundImage?.path ?? "").trim();
  // A GST snapshot carries the GM-resolved folder manifest. Consume it directly
  // so Player clients do not need FilePicker permission or a second asynchronous
  // browse on the loading-screen critical path. Normal Pause still resolves the
  // local configured source as before.
  const authoritativeManifest = snapshotManifest(snapshot?.backgroundImage);
  let resolved = authoritativeManifest ?? await resolveSource(config.backgroundImage, { kind: "image" });
  if (!isCompositionPreparationCurrent(root, preparationToken)) return;
  if (!authoritativeManifest && snapshotPath && isFolderSource(config.backgroundImage.source) && !resolved.files.includes(snapshotPath)) {
    // Compatibility path for older snapshots that carried only the selected path.
    resolved = await resolveSource(config.backgroundImage, { kind: "image", refresh: true });
    if (!isCompositionPreparationCurrent(root, preparationToken)) return;
  }
  if (!resolved.files.length) {
    host.hidden = true;
    cancelBackgroundCycle(root);
    return;
  }

  const runtimeRoot = isRuntimeRoot(root);
  const state = runtimeRoot ? backgroundState : (root._apBackgroundState ?? createPlaylistState());
  root._apBackgroundState = state;
  const cycle = getBackgroundCycle(root, state);
  cancelBackgroundCycle(root);
  cycle.config = config;

  const key = `${config.backgroundImage.sourceStorage}|${config.backgroundImage.sourceBucket}|${config.backgroundImage.source}`;
  if (snapshot?.backgroundImage?.sequenceSeed != null) {
    state.randomSeed = Math.trunc(Number(snapshot.backgroundImage.sequenceSeed) || 0) >>> 0;
  } else if (state.key !== key) {
    state.randomSeed = 0;
  }
  const sourceChanged = state.key !== key;
  if (sourceChanged) {
    state.files = resolved.files;
    state.key = key;
    state.nextIndex = -1;

    if (snapshot) {
      state.index = chooseSnapshotInitialIndex(state.files, config.backgroundImage.selectionMode, snapshot.backgroundImage);
    } else {
      const preparedPath = getPreparedInitialPath(config.backgroundImage, "image", state.files);
      if (preparedPath) state.index = state.files.indexOf(preparedPath);
      else if (!runtimeRoot && backgroundState.key === key) {
        const currentPath = backgroundState.files[backgroundState.index];
        state.index = currentPath ? state.files.indexOf(currentPath) : -1;
      }
    }
    if (state.index < 0) state.index = chooseInitialIndex(state.files, config.backgroundImage.selectionMode);
  } else {
    state.files = resolved.files;
    if (snapshot) {
      const snapshotIndex = chooseSnapshotInitialIndex(state.files, config.backgroundImage.selectionMode, snapshot.backgroundImage);
      if (snapshotIndex >= 0) state.index = snapshotIndex;
    }
  }
  if (state.index < 0 || state.index >= state.files.length) state.index = 0;

  const path = snapshotPath && state.files.includes(snapshotPath)
    ? snapshotPath
    : state.files[state.index];
  const loaded = await setBackgroundImmediate(stack, path, config.backgroundImage, { cycle });
  if (!isCompositionPreparationCurrent(root, preparationToken)) return;
  if (!loaded) {
    host.hidden = true;
    stack.replaceChildren();
    cancelBackgroundCycle(root);
    return;
  }
  state.index = Math.max(0, state.files.indexOf(path));
  state.nextIndex = -1;
  primeNextBackgroundSource(root, config);
}

function ensureNextBackgroundIndex(state, mode) {
  if (!state?.files?.length) return -1;
  if (state.nextIndex >= 0 && state.nextIndex < state.files.length && state.nextIndex !== state.index) {
    return state.nextIndex;
  }
  const roll = mode === "random" ? nextPlaylistRandom(state) : 0;
  state.nextIndex = chooseNextIndex(state.files, state.index, mode, roll);
  return state.nextIndex;
}

function primeNextBackgroundSource(root, config) {
  const cycle = getBackgroundCycle(root);
  const state = cycle?.state;
  if (!cycle || !state || !isFolderSource(config?.backgroundImage?.source) || state.files.length <= 1) return;
  const next = ensureNextBackgroundIndex(state, config.backgroundImage.selectionMode);
  const path = next >= 0 ? state.files[next] : "";
  if (path) void preloadVisualSource(path, { kind: "image" });
}

function startBackgroundCycle(root, config, delayMs = null) {
  const cycle = getBackgroundCycle(root);
  const state = cycle?.state;
  if (!cycle || !state) return;

  if (cycle.timer) clearTimeout(cycle.timer);
  cycle.timer = null;
  cycle.dueAt = 0;
  cycle.remainingMs = null;
  cycle.config = config;
  cycle.active = true;

  // One Background dynamic cycle belongs to one Background Image lifecycle.
  // The first image is already visible at the outer composition reveal, so its
  // unavailable pre-roll is intentionally omitted.
  startInitialBackgroundDynamicCycle(root, config);

  if (!isFolderSource(config.backgroundImage.source) || state.files.length <= 1) return;
  const full = Math.max(0.1, number(config.backgroundImage.changeInterval, 10)) * 1000;
  const delay = delayMs === null ? full : Math.max(0, number(delayMs, full));
  cycle.remainingMs = delay;
  if (!backgroundActivityAllowed(root)) return;
  scheduleBackgroundTick(root, delay);
}

function scheduleBackgroundTick(root, delayMs) {
  const cycle = getBackgroundCycle(root);
  if (!cycle?.active) return;
  if (!backgroundActivityAllowed(root)) {
    cycle.remainingMs = Math.max(0, number(delayMs, 0));
    return;
  }

  if (cycle.timer) clearTimeout(cycle.timer);
  const delay = Math.max(0, number(delayMs, 0));
  cycle.dueAt = performance.now() + delay;
  cycle.remainingMs = null;
  cycle.timer = setTimeout(async () => {
    cycle.timer = null;
    cycle.dueAt = 0;
    if (!cycle.active || !root.isConnected) return;
    if (!backgroundActivityAllowed(root)) {
      // The timeout may already be queued when GST suspends the real Pause.
      // Preserve an immediate-due tick so resume restarts the cycle instead of
      // silently losing it forever.
      cycle.remainingMs = 0;
      return;
    }

    const liveConfig = isRuntimeRoot(root) ? getConfig() : (cycle.config ?? getConfig());
    cycle.config = liveConfig;
    const fallbackAnchor = performance.now();
    const transitionStartedAt = await changeBackground(root, liveConfig);
    if (!cycle.active || !root.isConnected) return;

    // The cadence is anchored to the real image transition start, after the
    // incoming image has decoded. Slow decode therefore lengthens one cycle
    // instead of permanently shifting every later Background/Background Image
    // phase or allowing a free-running timer to overtake the visual pipeline.
    const intervalMs = Math.max(0.1, number(liveConfig.backgroundImage.changeInterval, 10)) * 1000;
    const anchor = Number.isFinite(transitionStartedAt) ? transitionStartedAt : fallbackAnchor;
    const nextDelay = Math.max(0, (anchor + intervalMs) - performance.now());
    if (!backgroundActivityAllowed(root)) {
      cycle.remainingMs = nextDelay;
      return;
    }
    scheduleBackgroundTick(root, nextDelay);
  }, delay);
}

async function setBackgroundImmediate(stack, path, cfg, { cycle = null } = {}) {
  if (cycle) {
    cycle.transitionSerial += 1;
    cycle.transitioning = false;
  }
  const img = createBackgroundImage(path, cfg);
  img.classList.add("ap-background-current");
  stack.replaceChildren(img);
  stack.dataset.path = path;
  return waitForImage(img.querySelector("img"));
}

function getBackgroundTransitionTiming(config) {
  const transition = config?.backgroundImage?.transition ?? {};
  const total = Math.max(0, number(transition.duration, 3)) * 1000;
  const delay = Math.min(total, Math.max(0, number(transition.delay, 0)) * 1000);
  const fadeOut = transition.fadeOut === "centerFade";
  const fadeIn = transition.fadeIn === "centerFade";
  const phases = Number(fadeOut) + Number(fadeIn);
  const phase = phases ? Math.max(0, total - delay) / phases : 0;
  return {
    fadeOutAnimation: String(transition.fadeOut ?? "none"),
    fadeInAnimation: String(transition.fadeIn ?? "none"),
    totalDurationMs: total,
    delayMs: delay,
    phaseDurationMs: phase,
    fadeOutDurationMs: fadeOut ? phase : 0,
    fadeInDurationMs: fadeIn ? phase : 0
  };
}

function getBackgroundAnimationOffsetMs(config) {
  return clamp(number(config?.background?.animation?.offset, 0), 0, 1) * 1000;
}

function canRunBackgroundDynamicAnimation(root, config) {
  if (!root?.isConnected || !config?.background?.enabled) return false;
  if (!config?.backgroundImage?.source) return false;
  const type = String(config?.background?.animation?.type ?? "none").trim().toLowerCase();
  if (!["pulse", "rainbow", "breath", "glow", "shine"].includes(type)) return false;
  const background = root.querySelector?.(".ap-background");
  const stack = root.querySelector?.(".ap-background-image-stack");
  return Boolean(background && !background.hidden && stack?.querySelector?.(".ap-background-current, .ap-background-incoming"));
}

function startInitialBackgroundDynamicCycle(root, config) {
  clearBackgroundDynamicAnimation(root);
  if (!canRunBackgroundDynamicAnimation(root, config)) return;
  const intervalMs = Math.max(0.1, number(config.backgroundImage.changeInterval, 10)) * 1000;
  const { fadeOutDurationMs } = getBackgroundTransitionTiming(config);
  const offsetMs = getBackgroundAnimationOffsetMs(config);
  const durationMs = Math.max(100, intervalMs + fadeOutDurationMs + offsetMs);
  playBackgroundDynamicCycle(root, config, durationMs);
}

async function runIncomingBackgroundDynamicCycle(root, config, timing, transitionId) {
  if (!canRunBackgroundDynamicAnimation(root, config)) return;
  const cycle = getBackgroundCycle(root);
  if (!cycle) return;
  const generation = cycle.animationGeneration;
  const intervalMs = Math.max(0.1, number(config.backgroundImage.changeInterval, 10)) * 1000;
  const offsetMs = getBackgroundAnimationOffsetMs(config);
  const fadeInStartsAfterMs = timing.fadeOutDurationMs + timing.delayMs;
  const preRollStartAfterMs = Math.max(0, fadeInStartsAfterMs - offsetMs);
  if (preRollStartAfterMs > 0) {
    if (isRuntimeRoot(root)) await waitRuntimeAware(preRollStartAfterMs, root);
    else await wait(preRollStartAfterMs);
  }

  if (
    generation !== cycle.animationGeneration
    || transitionId !== cycle.transitionSerial
    || !cycle.active
    || !canRunBackgroundDynamicAnimation(root, config)
  ) return;

  const actualTransitionMs = timing.fadeOutDurationMs + timing.delayMs + timing.fadeInDurationMs;
  const effectiveCadenceMs = Math.max(intervalMs, actualTransitionMs);
  const imageLifecycleMs = Math.max(100, effectiveCadenceMs - timing.delayMs);
  const cycleDurationMs = Math.max(100, imageLifecycleMs + (offsetMs * 2));
  playBackgroundDynamicCycle(root, config, cycleDurationMs);
}

async function changeBackground(root, config) {
  const stack = root.querySelector(".ap-background-image-stack");
  const cycle = getBackgroundCycle(root);
  const state = cycle?.state;
  if (!stack || !cycle || !state || state.files.length < 2 || cycle.transitioning) return null;

  const next = ensureNextBackgroundIndex(state, config.backgroundImage.selectionMode);
  if (next < 0) return null;
  const path = state.files[next];
  if (!path || stack.dataset.path === path) {
    state.nextIndex = -1;
    primeNextBackgroundSource(root, config);
    return null;
  }

  cycle.transitioning = true;
  const old = stack.querySelector(".ap-background-current");
  const incoming = createBackgroundImage(path, config.backgroundImage);
  incoming.classList.add("ap-background-incoming");
  incoming.style.zIndex = "1";
  incoming.style.opacity = "0";
  incoming.style.setProperty("-webkit-mask-image", buildCenterOutRevealMask(0));
  incoming.style.setProperty("mask-image", buildCenterOutRevealMask(0));
  if (old) old.style.zIndex = "2";
  stack.prepend(incoming);

  let transitionStartedAt = null;
  let transitionId = cycle.transitionSerial;
  try {
    // Preload normally makes this resolve immediately. If the browser evicted
    // the decoded bitmap, we still wait here before disturbing the old image so
    // a slow fetch can only lengthen the hold, never expose a half-built frame.
    const loaded = await waitForImage(incoming.querySelector("img"));
    if (!loaded || !incoming.isConnected || !cycle.active || !backgroundActivityAllowed(root)) {
      incoming.remove();
      if (old?.isConnected) old.style.removeProperty("z-index");
      if (cycle.active && root.isConnected && !backgroundActivityAllowed(root)) cycle.remainingMs = 0;
      return null;
    }

    transitionStartedAt = performance.now();
    cycle.lastTransitionStartedAt = transitionStartedAt;
    transitionId = ++cycle.transitionSerial;
    const timing = getBackgroundTransitionTiming(config);
    void runIncomingBackgroundDynamicCycle(root, config, timing, transitionId);

    if (old) {
      if (timing.fadeOutAnimation === "centerFade" && timing.fadeOutDurationMs > 0) {
        await animateBackgroundFadeOut(old, cycle, transitionId, timing.fadeOutDurationMs);
      }
      if (transitionId !== cycle.transitionSerial || !incoming.isConnected) return transitionStartedAt;
      old.remove();
    }

    if (timing.delayMs > 0) {
      if (isRuntimeRoot(root)) await waitRuntimeAware(timing.delayMs, incoming);
      else await wait(timing.delayMs);
    } else {
      await nextAnimationFrame();
    }
    if (transitionId !== cycle.transitionSerial || !incoming.isConnected) return transitionStartedAt;

    if (timing.fadeInAnimation === "centerFade" && timing.fadeInDurationMs > 0) {
      await animateBackgroundFadeIn(incoming, cycle, transitionId, timing.fadeInDurationMs);
    } else {
      incoming.style.opacity = "1";
      incoming.style.removeProperty("-webkit-mask-image");
      incoming.style.removeProperty("mask-image");
    }
    if (transitionId !== cycle.transitionSerial || !incoming.isConnected) return transitionStartedAt;

    incoming.classList.remove("ap-background-incoming");
    incoming.classList.add("ap-background-current");
    incoming.style.opacity = "1";
    incoming.style.removeProperty("z-index");
    incoming.style.removeProperty("-webkit-mask-image");
    incoming.style.removeProperty("mask-image");
    stack.dataset.path = path;
    state.index = next;
    state.nextIndex = -1;
    primeNextBackgroundSource(root, config);
    return transitionStartedAt;
  } finally {
    if (transitionId === cycle.transitionSerial) cycle.transitioning = false;
    else if (!incoming.isConnected) cycle.transitioning = false;
  }
}

function animateBackgroundFadeOut(frame, cycle, transitionId, durationMs) {
  return animateWithRaf(durationMs, cycle, transitionId, raw => {
    const eased = smootherStep(raw);
    const mask = buildEdgeToCenterWipeMask(eased);
    frame.style.setProperty("-webkit-mask-image", mask);
    frame.style.setProperty("mask-image", mask);
    if (raw >= 1) frame.style.opacity = "0";
  }, frame);
}

function animateBackgroundFadeIn(frame, cycle, transitionId, durationMs) {
  frame.style.opacity = "0";
  frame.style.setProperty("-webkit-mask-image", buildCenterOutRevealMask(0));
  frame.style.setProperty("mask-image", buildCenterOutRevealMask(0));
  return animateWithRaf(durationMs, cycle, transitionId, raw => {
    const eased = smootherStep(raw);
    const mask = buildCenterOutRevealMask(eased);
    const opacityProgress = smootherStep(clamp(raw / 0.72, 0, 1));
    frame.style.opacity = String(opacityProgress);
    frame.style.setProperty("-webkit-mask-image", mask);
    frame.style.setProperty("mask-image", mask);
    if (raw >= 1) {
      frame.style.opacity = "1";
      frame.style.removeProperty("-webkit-mask-image");
      frame.style.removeProperty("mask-image");
    }
  }, frame);
}

function animateWithRaf(durationMs, cycle, transitionId, applyFrame, element) {
  return new Promise(resolve => {
    let startedAt = performance.now();
    let suspendedAt = null;
    const step = now => {
      if (transitionId !== cycle?.transitionSerial || !element?.isConnected) {
        resolve();
        return;
      }
      if (isRuntimeRoot(cycle.root) && runtimeActivitySuspended) {
        if (suspendedAt === null) suspendedAt = now;
        requestAnimationFrame(step);
        return;
      }
      if (suspendedAt !== null) {
        startedAt += now - suspendedAt;
        suspendedAt = null;
      }
      const raw = clamp((now - startedAt) / Math.max(1, number(durationMs, 1)), 0, 1);
      applyFrame(raw);
      if (raw >= 1) resolve();
      else requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}

function buildEdgeToCenterWipeMask(progress) {
  const t = clamp(number(progress), 0, 1);
  const feather = 0.10;
  const edgePhase = smootherStep(clamp(t / 0.84, 0, 1));
  const front = (-feather * 0.55) + ((0.46 + (feather * 0.55)) * edgePhase);
  const centerFade = smootherStep(clamp((t - 0.78) / 0.22, 0, 1));
  const centerOpacity = 1 - centerFade;
  const stops = [];
  const samples = 48;
  for (let i = 0; i <= samples; i += 1) {
    const x = i / samples;
    const edgeDistance = Math.min(x, 1 - x);
    const localAlpha = smoothStep(front - feather, front + feather, edgeDistance);
    const alpha = clamp(localAlpha * centerOpacity, 0, 1);
    stops.push(`rgba(255,255,255,${alpha.toFixed(4)}) ${(x * 100).toFixed(3)}%`);
  }
  return `linear-gradient(to right, ${stops.join(", ")})`;
}

function buildCenterOutRevealMask(progress) {
  const t = clamp(number(progress), 0, 1);
  const centerOpacity = smootherStep(clamp(t / 0.30, 0, 1));
  const expansion = smootherStep(clamp((t - 0.08) / 0.92, 0, 1));
  const radius = 0.015 + (1.085 * expansion);
  const feather = 0.22 - (0.08 * expansion);
  const stops = [];
  const samples = 64;
  for (let i = 0; i <= samples; i += 1) {
    const x = i / samples;
    const radialDistance = Math.abs(x - 0.5) / 0.5;
    const inside = 1 - smoothStep(radius - feather, radius + feather, radialDistance);
    const alpha = clamp(inside * centerOpacity, 0, 1);
    stops.push(`rgba(255,255,255,${alpha.toFixed(4)}) ${(x * 100).toFixed(3)}%`);
  }
  return `linear-gradient(to right, ${stops.join(", ")})`;
}

function smoothStep(edge0, edge1, value) {
  if (edge1 <= edge0) return value >= edge1 ? 1 : 0;
  const x = clamp((value - edge0) / (edge1 - edge0), 0, 1);
  return x * x * (3 - (2 * x));
}

function smootherStep(value) {
  const x = clamp(value, 0, 1);
  return x * x * x * (x * (x * 6 - 15) + 10);
}

function nextAnimationFrame() {
  return new Promise(resolve => requestAnimationFrame(() => resolve()));
}

function lifecycleWave(progress) {
  const p = clamp(progress, 0, 1);
  return p <= 0.5 ? smootherStep(p * 2) : smootherStep((1 - p) * 2);
}

function clearBackgroundDynamicAnimation(root) {
  const cycle = root?._apBackgroundCycle;
  if (!cycle) return;
  cycle.animationGeneration += 1;
  cycle.animationCycles.clear();
  cycle.animationSuspendedAt = null;
  if (cycle.animationFrame !== null) {
    cancelAnimationFrame(cycle.animationFrame);
    cycle.animationFrame = null;
  }
  const background = root.querySelector?.(".ap-background");
  background?.style?.removeProperty("filter");
  for (const band of root.querySelectorAll?.(".ap-background-dynamic-shine") ?? []) band.remove();
}

function playBackgroundDynamicCycle(root, config, durationMs) {
  if (!canRunBackgroundDynamicAnimation(root, config)) return;
  const cycle = getBackgroundCycle(root);
  if (!cycle) return;
  const background = root.querySelector(".ap-background");
  if (!background || background.hidden) return;

  const type = String(config?.background?.animation?.type ?? "none").trim().toLowerCase();
  const color = normalizeHex(config?.background?.animation?.color, "#ffffff");
  const now = performance.now();
  const record = {
    type,
    color,
    startAt: now,
    endAt: now + Math.max(100, number(durationMs, 100)),
    band: null
  };

  if (type === "shine") {
    const band = document.createElement("div");
    band.className = "ap-background-dynamic-shine";
    band.style.position = "absolute";
    band.style.top = "0";
    band.style.bottom = "0";
    band.style.left = "0";
    band.style.width = "28%";
    band.style.pointerEvents = "none";
    band.style.opacity = "0";
    band.style.background = `linear-gradient(90deg, transparent, ${hexToRgba(color, 0.18)}, ${hexToRgba(color, 0.72)}, ${hexToRgba(color, 0.18)}, transparent)`;
    background.appendChild(band);
    record.band = band;
  }

  cycle.animationCycles.add(record);
  ensureBackgroundDynamicAnimationFrame(root);
}

function ensureBackgroundDynamicAnimationFrame(root) {
  const cycle = getBackgroundCycle(root);
  if (!cycle || cycle.animationFrame !== null) return;
  cycle.animationFrame = requestAnimationFrame(now => renderBackgroundDynamicAnimationFrame(root, now));
}

function renderBackgroundDynamicAnimationFrame(root, now) {
  const cycle = getBackgroundCycle(root);
  if (!cycle) return;
  cycle.animationFrame = null;

  if (isRuntimeRoot(root) && runtimeActivitySuspended) {
    if (cycle.animationSuspendedAt == null) cycle.animationSuspendedAt = now;
    cycle.animationFrame = requestAnimationFrame(t => renderBackgroundDynamicAnimationFrame(root, t));
    return;
  }
  if (cycle.animationSuspendedAt != null) {
    const delta = now - cycle.animationSuspendedAt;
    for (const record of cycle.animationCycles) {
      record.startAt += delta;
      record.endAt += delta;
    }
    cycle.animationSuspendedAt = null;
  }

  const background = root.querySelector?.(".ap-background");
  if (!background?.isConnected) {
    clearBackgroundDynamicAnimation(root);
    return;
  }

  let brightness = 0;
  let hue = 0;
  let glowAmount = 0;
  let glowColor = "#ffffff";
  let hasActive = false;

  for (const record of Array.from(cycle.animationCycles)) {
    if (now >= record.endAt || !root.isConnected) {
      record.band?.remove?.();
      cycle.animationCycles.delete(record);
      continue;
    }
    if (now < record.startAt) continue;
    hasActive = true;
    const progress = (now - record.startAt) / Math.max(1, record.endAt - record.startAt);
    const wave = lifecycleWave(progress);

    switch (record.type) {
      case "pulse":
        brightness = Math.max(brightness, 0.18 * wave);
        break;
      case "rainbow":
        hue = Math.max(hue, 180 * wave);
        break;
      case "breath": {
        brightness = Math.max(brightness, 0.08 * wave);
        const amount = 12 * wave;
        if (amount >= glowAmount) {
          glowAmount = amount;
          glowColor = record.color;
        }
        break;
      }
      case "glow": {
        const amount = 18 * wave;
        if (amount >= glowAmount) {
          glowAmount = amount;
          glowColor = record.color;
        }
        break;
      }
      case "shine": {
        if (record.band?.isConnected) {
          const x = -115 + (330 * smootherStep(progress));
          record.band.style.transform = `translateX(${x}%) skewX(-12deg)`;
          record.band.style.opacity = String(Math.min(1, wave * 1.15));
        }
        break;
      }
    }
  }

  const filters = [];
  if (brightness > 0.0001) filters.push(`brightness(${(1 + brightness).toFixed(4)})`);
  if (hue > 0.01) filters.push(`hue-rotate(${hue.toFixed(2)}deg)`);
  if (glowAmount > 0.01) {
    const alpha = Math.min(0.9, 0.06 * glowAmount);
    filters.push(`drop-shadow(0 0 ${glowAmount.toFixed(2)}px ${hexToRgba(glowColor, alpha)})`);
  }
  if (filters.length) background.style.filter = filters.join(" ");
  else background.style.removeProperty("filter");

  if (hasActive && cycle.animationCycles.size) {
    cycle.animationFrame = requestAnimationFrame(t => renderBackgroundDynamicAnimationFrame(root, t));
  }
}

function freezeBackgroundVisualForLifecycleExit(root) {
  const cycle = root?._apBackgroundCycle;
  if (!cycle) return;
  if (cycle.timer) clearTimeout(cycle.timer);
  cycle.timer = null;
  cycle.dueAt = 0;
  cycle.remainingMs = null;
  cycle.active = false;
  cycle.transitionSerial += 1;
  cycle.transitioning = false;

  // Outer composition EXIT must begin from the exact frame the user is already
  // seeing. Do not collapse an in-progress Background Image transition to the
  // incoming image and do not remove a pulse/glow/shine filter at this edge: both
  // create a visible one-frame jump before the composition itself starts fading.
  // Stop the dynamic clock while preserving its last painted DOM/filter state.
  cycle.animationGeneration += 1;
  cycle.animationCycles.clear();
  cycle.animationSuspendedAt = null;
  if (cycle.animationFrame !== null) {
    cancelAnimationFrame(cycle.animationFrame);
    cycle.animationFrame = null;
  }

  // changeBackground writes every transition frame directly to the current and
  // incoming elements. Incrementing transitionSerial above stops further RAF
  // writes, so leaving both frames untouched is a faithful visual freeze. The
  // parent lifecycle animation can now remove the complete composition as one
  // unit, and normal cleanup destroys these frozen nodes afterwards.
}


function createBackgroundImage(path, cfg) {
  const frame = document.createElement("div");
  frame.className = "ap-background-image-frame";
  frame.dataset.path = String(path ?? "");

  const panZoom = document.createElement("div");
  panZoom.className = "ap-background-image-panzoom";
  const imageCfg = cfg.image ?? {};
  const imageX = number(imageCfg.x, 0);
  const imageY = number(imageCfg.y, 0);
  const imageScale = clamp(number(imageCfg.scale, 1), 0.1, 1.9);
  panZoom.style.transform = `translate(${imageX}px, ${imageY}px) scale(${imageScale})`;

  const img = document.createElement("img");
  img.className = "ap-background-image-content";
  img.src = path;
  img.alt = "";
  img.draggable = false;
  img.decoding = "async";
  img.loading = "eager";
  try { img.fetchPriority = "high"; } catch (_) {}

  const tint = document.createElement("div");
  tint.className = "ap-background-image-tint";
  const color = normalizeHex(cfg.color, "#ffffff");
  if (color === "#ffffff") tint.hidden = true;
  else {
    tint.style.backgroundColor = color;
    const escapedPath = String(path).replace(/["\\]/g, "\\$&");
    tint.style.webkitMaskImage = `url("${escapedPath}")`;
    tint.style.maskImage = `url("${escapedPath}")`;
  }

  panZoom.append(img, tint);
  frame.appendChild(panZoom);
  return frame;
}

function mediaShadowSettings(config) {
  const shadow = config?.media?.shadow ?? {};
  const enabled = Boolean(shadow.enabled);
  const groundY = clamp(number(shadow.groundY, 93.5), 0, 100);
  const length = clamp(number(shadow.length, 60), 10, 120) / 100;
  const pitch = clamp(number(shadow.pitch, 67), 0, 82);
  const perspective = Math.max(100, number(shadow.perspective, 700));
  const opacity = clamp(number(shadow.opacity, 32) / 100, 0, 1);
  const blur = clamp(number(shadow.blur, 4), 0, 32);

  // rotateX foreshortens the shadow by cos(pitch). Compensate with scaleY so
  // the user-facing Projected Length remains approximately proportional to the
  // original silhouette height while perspective still provides convergence.
  const cosine = Math.max(0.08, Math.cos(pitch * Math.PI / 180));
  const lengthScale = clamp(length / cosine, 0.1, 8);
  return { enabled, groundY, length, pitch, perspective, opacity, blur, lengthScale };
}

function createShadowMedia(path, playlistMode, config) {
  const settings = mediaShadowSettings(config);
  if (!settings.enabled) return { host: null, media: null };

  const shadowHost = document.createElement("div");
  shadowHost.className = "ap-media-shadow";
  shadowHost.setAttribute("aria-hidden", "true");
  shadowHost.style.setProperty("--ap-media-shadow-ground-y", `${settings.groundY}%`);
  shadowHost.style.setProperty("--ap-media-shadow-pitch", `${settings.pitch}deg`);
  shadowHost.style.setProperty("--ap-media-shadow-perspective", `${settings.perspective}px`);
  shadowHost.style.setProperty("--ap-media-shadow-opacity", String(settings.opacity));
  shadowHost.style.setProperty("--ap-media-shadow-blur", `${settings.blur}px`);
  shadowHost.style.setProperty("--ap-media-shadow-length-scale", String(settings.lengthScale));

  let shadowMedia;
  if (isVideo(path)) {
    shadowMedia = document.createElement("video");
    shadowMedia.autoplay = false;
    shadowMedia.muted = true;
    shadowMedia.playsInline = true;
    shadowMedia.loop = !playlistMode;
    shadowMedia.preload = "auto";
    shadowMedia.src = path;
  } else {
    shadowMedia = document.createElement("img");
    shadowMedia.src = path;
    shadowMedia.alt = "";
    shadowMedia.draggable = false;
  }
  shadowMedia.className = "ap-media-shadow-content";
  shadowHost.appendChild(shadowMedia);
  return { host: shadowHost, media: shadowMedia };
}

function linkShadowPlayback(primary, shadow) {
  if (!(primary instanceof HTMLVideoElement) || !(shadow instanceof HTMLVideoElement)) return;

  const syncTime = (force = false) => {
    if (!Number.isFinite(primary.currentTime) || !Number.isFinite(shadow.currentTime)) return;
    const delta = Math.abs(primary.currentTime - shadow.currentTime);
    // Even seeking to the same timestamp can invalidate the decoded frame.
    if (delta === 0 || (!force && delta < 0.08)) return;
    try { shadow.currentTime = primary.currentTime; } catch (_) {}
  };

  const syncRate = () => {
    try { shadow.playbackRate = primary.playbackRate; } catch (_) {}
  };

  const playShadow = () => {
    syncRate();
    syncTime(true);
    if (!shadow.isConnected) return;
    try { shadow.play().catch(() => {}); } catch (_) {}
  };

  primary.addEventListener("loadedmetadata", () => syncTime(true));
  shadow.addEventListener("loadeddata", () => {
    syncTime(true);
    if (!primary.paused && !primary.ended) playShadow();
  });
  primary.addEventListener("seeking", () => syncTime(true));
  primary.addEventListener("seeked", () => syncTime(true));
  primary.addEventListener("ratechange", syncRate);
  primary.addEventListener("play", playShadow);
  primary.addEventListener("playing", playShadow);
  primary.addEventListener("pause", () => { try { shadow.pause(); } catch (_) {} });
  primary.addEventListener("ended", () => { try { shadow.pause(); } catch (_) {} });
  primary.addEventListener("timeupdate", () => {
    syncTime(false);
    if (!primary.paused && shadow.paused && shadow.readyState >= 2) playShadow();
  });
}

async function waitForMediaBundleReady(media) {
  if (!media) return false;
  const shadow = media._apShadowMedia;
  const results = await Promise.all([
    waitForMediaReady(media),
    shadow ? waitForMediaReady(shadow) : Promise.resolve(true)
  ]);
  return results.every(Boolean);
}

async function refreshMedia(root, config, snapshot = null, preparationToken = root?._apPreparationToken) {
  const host = root.querySelector(".ap-media");
  if (!host || !config.media.source) return;
  // A folder playlist is playback-based, so only video files can participate in
  // it. Single-file sources may still be either images or videos.
  const mediaKind = isFolderSource(config.media.source) ? "video" : "media";
  const snapshotPath = String(snapshot?.media?.path ?? "").trim();
  const authoritativeManifest = snapshotManifest(snapshot?.media);
  let resolved = authoritativeManifest ?? await resolveSource(config.media, { kind: mediaKind });
  if (!isCompositionPreparationCurrent(root, preparationToken)) return;
  if (!authoritativeManifest && snapshotPath && isFolderSource(config.media.source) && !resolved.files.includes(snapshotPath)) {
    resolved = await resolveSource(config.media, { kind: mediaKind, refresh: true });
    if (!isCompositionPreparationCurrent(root, preparationToken)) return;
  }
  if (!resolved.files.length) {
    host.hidden = true;
    return;
  }

  const runtimeRoot = isRuntimeRoot(root);
  const state = runtimeRoot ? mediaState : createPlaylistState();
  if (!runtimeRoot) root._apMediaState = state;
  cancelMediaDelay(state);
  const key = `${config.media.sourceStorage}|${config.media.sourceBucket}|${config.media.source}`;
  if (snapshot?.media?.sequenceSeed != null) {
    state.randomSeed = Math.trunc(Number(snapshot.media.sequenceSeed) || 0) >>> 0;
  } else if (state.key !== key) {
    state.randomSeed = 0;
  }

  if (state.key !== key) {
    state.files = resolved.files;
    state.key = key;

    if (snapshot) {
      state.index = chooseSnapshotInitialIndex(state.files, config.media.selectionMode, snapshot.media);
    } else {
      const preparedPath = getPreparedInitialPath(config.media, mediaKind, state.files);
      if (preparedPath) state.index = state.files.indexOf(preparedPath);
      else if (!runtimeRoot && mediaState.key === key) {
        const currentPath = mediaState.files[mediaState.index];
        state.index = currentPath ? state.files.indexOf(currentPath) : -1;
      }
    }
    if (state.index < 0) state.index = chooseInitialIndex(state.files, config.media.selectionMode);
    state.playbackCount = 0;
    state.playbackTarget = Math.max(1, Math.trunc(number(snapshot?.media?.playbackTarget, playbackTarget(config.media))));
    state.hasStarted = false;
  } else {
    state.files = resolved.files;
    if (snapshot) {
      const snapshotIndex = chooseSnapshotInitialIndex(state.files, config.media.selectionMode, snapshot.media);
      if (snapshotIndex >= 0) state.index = snapshotIndex;
    }
    if (snapshot?.media?.playbackTarget != null) {
      state.playbackTarget = Math.max(1, Math.trunc(number(snapshot.media.playbackTarget, state.playbackTarget)));
    }
  }
  if (state.index < 0 || state.index >= state.files.length) state.index = 0;

  const playlistMode = resolved.mode === "folder";
  if (playlistMode && !state.hasStarted) {
    state.hasStarted = true;
    const delaySeconds = snapshot?.media?.startDelaySeconds != null
      ? Math.max(0, number(snapshot.media.startDelaySeconds, 0))
      : effectiveStartDelay(config.media);
    if (delaySeconds > 0) {
      host.replaceChildren();
      root.apStartMedia = () => {
        if (!host.isConnected || !state.files.length) return;
        delete root.apStartMedia;
        scheduleMediaDelay(state, () => {
          if (!host.isConnected || !state.files.length) return;
          renderMedia(host, state.files[state.index], config, true, state);
        }, delaySeconds * 1000);
      };
      return;
    }
  }

  const path = snapshotPath && state.files.includes(snapshotPath)
    ? snapshotPath
    : state.files[state.index];
  if (path) void preloadVisualSource(path, { kind: isVideo(path) ? "video" : "image" });
  const media = renderMedia(host, path, config, playlistMode, state, { deferActivity: true });
  if (media) {
    const ready = await waitForMediaBundleReady(media);
    if (!isCompositionPreparationCurrent(root, preparationToken)) return;
    if (!ready) {
      host.hidden = true;
      host.replaceChildren();
      cancelMediaDelay(state);
      return;
    }
    deferInitialMediaActivity(root, media);
  }
}

function renderMedia(host, path, config, playlistMode, state, { deferActivity = false } = {}) {
  host.replaceChildren();
  let media;
  if (isVideo(path)) {
    media = document.createElement("video");
    media.autoplay = false;
    media.muted = true;
    media.playsInline = true;
    media.loop = !playlistMode;
    media.preload = "auto";
    media.src = path;
    if (playlistMode) {
      media.addEventListener("ended", () => {
        state.playbackCount += 1;

        // Still inside the current queue: replay the same selected file.
        if (state.playbackCount < state.playbackTarget) {
          renderMedia(host, state.files[state.index], config, true, state);
          return;
        }

        // Queue complete. Main Media stays empty for Delay seconds, then the
        // next file is selected and a fresh playback queue begins. Random
        // Interval only changes the size of that next queue; it does not change
        // the delay duration.
        state.playbackCount = 0;
        const delaySeconds = effectiveQueueDelay(config.media, state);
        host.replaceChildren();

        const startNextQueue = () => {
          if (!host.isConnected || !state.files.length) return;
          const roll = config.media.selectionMode === "random" ? nextPlaylistRandom(state) : 0;
          state.index = chooseNextIndex(state.files, state.index, config.media.selectionMode, roll);
          state.playbackTarget = playbackTarget(config.media, state);
          renderMedia(host, state.files[state.index], config, true, state);
        };

        if (delaySeconds <= 0) startNextQueue();
        else scheduleMediaDelay(state, startNextQueue, delaySeconds * 1000);
      });
    }
  } else {
    media = document.createElement("img");
    media.src = path;
    media.alt = "";
    media.draggable = false;
  }
  media.className = "ap-media-content";

  // Shadow is a visual derivative of the currently selected Main Media. It has
  // no source selection or playlist state of its own and lives below the main
  // element inside the same masked host.
  const shadow = createShadowMedia(path, playlistMode, config);
  if (shadow.host && shadow.media) {
    host.appendChild(shadow.host);
    media._apShadowMedia = shadow.media;
    applyMediaAnimation(shadow.media, config.media.animation, { startPaused: deferActivity });
    linkShadowPlayback(media, shadow.media);
  }
  host.appendChild(media);
  applyMediaAnimation(media, config.media.animation, { startPaused: deferActivity });

  if (!deferActivity && media instanceof HTMLVideoElement) media.play().catch(() => {});

  if (runtimeActivitySuspended && host.closest?.(`#${RUNTIME_ROOT_ID}`)) {
    const runtimeVideos = [media, media._apShadowMedia].filter(video => video instanceof HTMLVideoElement);
    for (const video of runtimeVideos) {
      try { video.pause(); } catch (_) {}
      if (!suspendedRuntimeVideos.includes(video)) suspendedRuntimeVideos.push(video);
    }
    for (const element of [media, media._apShadowMedia].filter(Boolean)) {
      for (const animation of element.getAnimations?.({ subtree: true }) ?? []) {
        if (animation.playState !== "running") continue;
        try { animation.pause(); } catch (_) {}
        if (!suspendedRuntimeAnimations.includes(animation)) suspendedRuntimeAnimations.push(animation);
      }
    }
  }
  return media;
}

function deferInitialMediaActivity(root, media) {
  if (!root || !media) return;
  const relatedMedia = [media, media._apShadowMedia].filter(Boolean);
  const animations = relatedMedia.flatMap(element => Array.from(element.getAnimations?.({ subtree: true }) ?? []));
  for (const animation of animations) {
    if (animation.playState === "running") try { animation.pause(); } catch (_) {}
  }
  for (const element of relatedMedia) {
    if (!(element instanceof HTMLVideoElement)) continue;
    try { element.pause(); } catch (_) {}
  }
  root.apStartMedia = () => {
    delete root.apStartMedia;
    for (const animation of animations) {
      if (!animation?.effect?.target?.isConnected || animation.playState !== "paused") continue;
      try { animation.play(); } catch (_) {}
    }
    if (media instanceof HTMLVideoElement && media.isConnected) {
      // Primary playback owns the shadow clock. Its play event synchronizes and
      // starts the derived shadow video.
      try { media.play().catch(() => {}); } catch (_) {}
    }
  };
}

function playbackTarget(media, state = null) {
  if (media.randomInterval) {
    const roll = state ? nextPlaylistRandom(state) : Math.random();
    return 1 + Math.floor(roll * 5);
  }
  return Math.max(1, Math.trunc(number(media.changeInterval, 1)));
}

function effectiveStartDelay(media) {
  const maximum = Math.max(0, number(media.startDelay, 0));
  return media.randomStart ? Math.random() * maximum : maximum;
}

function effectiveQueueDelay(media, state = null) {
  const maximum = Math.max(0, number(media.delay, 0));
  if (!media.randomDelay) return maximum;
  const roll = state ? nextPlaylistRandom(state) : Math.random();
  return roll * maximum;
}

function applyMediaAnimation(media, animation, { startPaused = false } = {}) {
  if (!media) return null;
  const initial = number(animation.initialRotation, 0);
  media.style.transform = `rotate(${initial}deg)`;
  if (animation.type !== "rotation") return null;
  const duration = Math.max(0.05, number(animation.rotationSpeed, 3)) * 1000;
  const handle = media.animate([
    { transform: `rotate(${initial}deg)` },
    { transform: `rotate(${initial + (animation.reverse ? -360 : 360)}deg)` }
  ], { duration, iterations: Infinity, easing: "linear" });
  if (startPaused) {
    try { handle.pause(); } catch (_) {}
  }
  return handle;
}

function startText(root, config, { deferInitialFit = false, deferCycle = false, initialText = null } = {}) {
  clearTextTimer();
  delete root.apStartTextCycle;
  const hasInitialText = initialText !== null && initialText !== undefined;

  if (config.text.sync) {
    if (!game.user.isGM) {
      if (hasInitialText) {
        pendingSyncedText = String(initialText);
        displayText(root, pendingSyncedText, config, { scheduleFit: !deferInitialFit });
      } else if (pendingSyncedText !== null) {
        displayText(root, pendingSyncedText, config, { scheduleFit: !deferInitialFit });
      }
      // Snapshot delivery is authoritative for the initial phrase. Only ask the
      // GM when no phrase was embedded (join/recovery compatibility path).
      if (!hasInitialText) requestSynchronizedText();
      return;
    }

    if (hasInitialText) {
      pendingSyncedText = String(initialText);
    } else if (pendingSyncedText === null) {
      pendingSyncedText = selectPauseText(config.text);
      try { game.socket?.emit(`module.${MODULE_ID}`, { type: "pauseText", text: pendingSyncedText }); } catch (_) {}
    }
    displayText(root, pendingSyncedText, config, { scheduleFit: !deferInitialFit });
  } else if (hasInitialText) {
    displayText(root, String(initialText), config, { scheduleFit: !deferInitialFit });
  } else {
    updateText(root, config, { scheduleFit: !deferInitialFit });
  }

  const seconds = number(config.text.changeInterval, 15);
  if (seconds > 0) {
    if (deferCycle) root.apStartTextCycle = () => { delete root.apStartTextCycle; startTextCycle(root, seconds * 1000); };
    else startTextCycle(root, seconds * 1000);
  }
}

function startTextCycle(root, delayMs) {
  clearTextTimer();
  if (!isRuntimeRoot(root)) return;
  textTimerRoot = root;
  textTimerRemainingMs = Math.max(0, number(delayMs, 0));
  if (runtimeActivitySuspended) return;
  scheduleTextTick(root, textTimerRemainingMs);
}

function scheduleTextTick(root, delayMs) {
  if (!root?.isConnected || runtimeActivitySuspended) {
    textTimerRemainingMs = Math.max(0, number(delayMs, 0));
    return;
  }
  const delay = Math.max(0, number(delayMs, 0));
  textTimerDueAt = performance.now() + delay;
  textTimerRemainingMs = null;
  textTimer = setTimeout(() => {
    textTimer = null;
    textTimerDueAt = 0;
    if (!game.paused || runtimeActivitySuspended || !root.isConnected) return;
    const liveConfig = getConfig();
    updateText(root, liveConfig);
    const next = Math.max(0, number(liveConfig.text.changeInterval, 15)) * 1000;
    if (next > 0) scheduleTextTick(root, next);
  }, delay);
}

function updateText(root, config, { scheduleFit = true } = {}) {
  const selected = selectPauseText(config.text);
  if (config.text.sync) {
    if (!game.user.isGM) return;
    pendingSyncedText = selected;
    game.socket?.emit(`module.${MODULE_ID}`, { type: "pauseText", text: selected });
  }
  displayText(root, selected, config, { scheduleFit });
}

function displayText(root, raw, config, { scheduleFit = true } = {}) {
  const main = root?.querySelector(".ap-text-main");
  const effect = root?.querySelector(".ap-text-effect");
  if (!main || !effect) return;
  const text = transformCapitalization(String(raw ?? ""), config.text.capitalization);
  main.textContent = text;
  effect.textContent = text;
  styleTextEffect(effect, main, config.text);
  if (scheduleFit) scheduleTextBackgroundFit(root, config);
}

function scheduleTextBackgroundFit(root, config) {
  if (!root?.isConnected) return;

  // Never rasterize the auto-width brush in the middle of Pause/Unpause
  // lifecycle motion. At high DPI paintBrushCanvas() intentionally performs
  // hundreds of narrow drawImage() calls; doing that during Bounce can stall the
  // renderer for one or more frames on a player receiving late socket text.
  if (root._apLifecycleAnimating) {
    root._apPendingTextFitConfig = config;
    return;
  }

  const serial = (root._apTextFitSerial ?? 0) + 1;
  root._apTextFitSerial = serial;
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (!root.isConnected || root._apTextFitSerial !== serial) return;
    void fitTextBackground(root, config);
  }));
}

function finishLifecycleTracking(root, layer, token) {
  if (!root || !layer || layer._apLifecycleToken !== token) return;
  root._apLifecycleAnimating = false;
  const pendingConfig = root._apPendingTextFitConfig;
  root._apPendingTextFitConfig = null;
  if (pendingConfig && root.isConnected) scheduleTextBackgroundFit(root, pendingConfig);
}

function styleTextEffect(effect, main, textConfig) {
  const fx = textConfig.effect ?? {};
  effect.style.cssText = "";
  effect.className = "ap-text-effect";
  if (fx.type === "shadow") {
    const s = fx.shadow ?? {};
    const angle = clamp(number(s.direction, 0), 0, 1) * Math.PI * 2;
    const distance = number(s.distance, 0);
    const dx = Math.cos(angle) * distance;
    const dy = Math.sin(angle) * distance;
    const base = Math.max(1, number(textConfig.font.size, 32));
    const scale = Math.max(0.05, (base + number(s.size, 0)) / base);
    effect.style.color = normalizeHex(s.color, "#000000");
    effect.style.transform = `translate(${dx}px, ${dy}px) scale(${scale})`;
    effect.style.transformOrigin = "center center";
    effect.style.webkitTextStroke = "0 transparent";
    effect.style.opacity = "1";
  } else if (fx.type === "outline") {
    const o = fx.outline ?? {};
    const size = Math.max(0, number(o.size, 0));
    const angle = clamp(number(o.direction, 0), 0, 1) * Math.PI * 2;
    const bias = size * 0.45;
    const dx = Math.cos(angle) * bias;
    const dy = Math.sin(angle) * bias;
    effect.style.color = "transparent";
    effect.style.webkitTextStroke = `${Math.max(0.5, size)}px ${normalizeHex(o.color, "#000000")}`;
    effect.style.transform = `translate(${dx}px, ${dy}px)`;
    effect.style.filter = `drop-shadow(${-dx}px ${-dy}px 0 ${normalizeHex(o.color, "#000000")})`;
  } else effect.textContent = "";
}

async function fitTextBackground(root, config) {
  const bg = root?.querySelector(".ap-text-background");
  const main = root?.querySelector(".ap-text-main");
  if (!bg || !main) return;

  const tb = config.textBackground;
  const height = Math.max(1, number(tb.height, 92));
  const textWidth = Math.max(1, measureWidestLine(main, config));
  let width = Math.max(1, number(tb.width, 900));

  if (tb.widthMode === "auto") {
    const anchors = clamp(number(tb.auto?.anchors, 0.35), 0, 1);
    // Set Anchors marks positions on the *source sprite*. The outer source
    // regions keep their natural aspect ratio at the configured height, while
    // only the region between the anchors is fitted to the rendered text.
    const sourceEdge = Math.min(BRUSH_SOURCE_WIDTH / 2 - 0.5, BRUSH_SOURCE_WIDTH * anchors * 0.5);
    const targetEdge = sourceEdge * (height / BRUSH_SOURCE_HEIGHT);
    width = textWidth + targetEdge * 2;
  }

  if (tb.enabled) {
    bg.style.width = `${width}px`;
    await paintBrushCanvas(bg, config, width, textWidth, height);
  }
  updateTextBackground2(root, config, width, textWidth);
}

function updateTextBackground2(root, config, textBackgroundWidth, textWidth) {
  const element = root?.querySelector(".ap-text-background-2");
  const tb = config.textBackground;
  const tb2 = tb.background2 ?? {};
  const enabled = Boolean(element?.dataset.includeTextBackground !== "false" && tb2.enabled);
  if (!element || !enabled) {
    if (element) element.hidden = true;
    return;
  }

  const anchors = clamp(number(tb.auto?.anchors, 0.35), 0, 1);
  // Width 0 means exactly the distance between the calibrated anchor points.
  // Negative/positive values narrow/widen that base symmetrically.
  const anchorWidth = Math.max(1, tb.widthMode === "auto"
    ? textWidth
    : textBackgroundWidth * Math.max(0.001, 1 - anchors));
  const widthCoefficient = clamp(number(tb2.width, 0), -1, 1);
  const width = Math.max(1, anchorWidth * (1 + widthCoefficient));
  const height = Math.max(1, number(tb2.height, 180));

  element.hidden = false;
  element.style.left = `${number(tb.x)}px`;
  element.style.top = `${number(tb.y)}px`;
  element.style.width = `${width}px`;
  element.style.height = `${height}px`;
  element.style.opacity = String(clamp(number(tb2.opacity, 100) / 100, 0, 1));
  element.style.backgroundColor = normalizeHex(tb2.color, "#ffffff");

  // Text Background 2 mask width is a coefficient relative to the element's
  // resolved runtime width. 0 = exactly the element width, negative values
  // narrow it, positive values widen it symmetrically.
  const maskWidthCoefficient = clamp(number(tb2.mask?.width, 0), -1, 1);
  const resolvedMask = {
    ...(tb2.mask ?? {}),
    width: Math.max(1, width * (1 + maskWidthCoefficient))
  };
  applyElementMask(element, resolvedMask);
}

function getBrushImage() {
  if (brushImagePromise) return brushImagePromise;
  const pending = new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = "async";
    let settled = false;
    const finish = (ok, error = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      image.onload = null;
      image.onerror = null;
      if (ok) resolve(image);
      else reject(error ?? new Error(`Alternative Pause brush sprite readiness timed out: ${BRUSH_FULL_URL}`));
    };
    image.onload = () => finish(true);
    image.onerror = () => finish(false, new Error(`Alternative Pause could not load brush sprite: ${BRUSH_FULL_URL}`));
    const timer = setTimeout(() => finish(false), ASSET_READY_TIMEOUT_MS);
    image.src = BRUSH_FULL_URL;
  });
  // A transient local asset failure must not poison every future Pause forever.
  // Keep the successful decoded sprite cached, but allow a later attempt after a
  // timeout/error while the current reveal continues without the decorative brush.
  brushImagePromise = pending.catch(error => {
    brushImagePromise = null;
    console.warn("screens-and-pause | Brush unavailable, will retry", error);
    throw error;
  });
  return brushImagePromise;
}

async function paintBrushCanvas(bg, config, totalWidth, textWidth, height) {
  const canvas = bg?.querySelector(".ap-brush-canvas");
  if (!canvas) return;
  const serial = (Number(canvas.dataset.renderSerial) || 0) + 1;
  canvas.dataset.renderSerial = String(serial);

  // Do not race the paint against reveal. The shared request has its own
  // failure deadline and a late response must not paint over a visible layer.
  let image;
  try { image = await getBrushImage(); } catch { return; }
  if (canvas.dataset.renderSerial !== String(serial) || !canvas.isConnected) return;

  // Render above CSS resolution when possible, but cap backing-store dimensions
  // so a very long phrase or accidental large Height cannot allocate a huge canvas.
  const cssW = Math.max(1, number(totalWidth, 1));
  const cssH = Math.max(1, number(height, 1));
  const preferredScale = Math.max(1, Math.min(3, Math.ceil(globalThis.devicePixelRatio || 1)));
  const maxDimension = 4096;
  const maxPixels = 4_000_000;
  let rasterScale = Math.min(
    preferredScale,
    maxDimension / Math.max(cssW, cssH),
    Math.sqrt(maxPixels / Math.max(1, cssW * cssH))
  );
  rasterScale = Math.max(0.01, rasterScale);
  const rasterW = Math.max(1, Math.min(maxDimension, Math.round(cssW * rasterScale)));
  const rasterH = Math.max(1, Math.min(maxDimension, Math.round(cssH * rasterScale)));
  rasterScale = Math.min(rasterW / cssW, rasterH / cssH);
  canvas.width = Math.max(1, Math.round(cssW * rasterScale));
  canvas.height = Math.max(1, Math.round(cssH * rasterScale));
  canvas.style.width = `${cssW}px`;
  canvas.style.height = `${cssH}px`;

  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(rasterScale, 0, 0, rasterScale, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";

  if (config.textBackground.widthMode === "auto") {
    const anchors = clamp(number(config.textBackground.auto?.anchors, 0.35), 0, 1);
    const sourceEdge = Math.min(BRUSH_SOURCE_WIDTH / 2 - 0.5, BRUSH_SOURCE_WIDTH * anchors * 0.5);
    const targetEdge = sourceEdge * (cssH / BRUSH_SOURCE_HEIGHT);
    const targetCenter = Math.max(1, textWidth);

    // The anchors are calibration points, not visual slice boundaries. Earlier
    // builds drew three differently-scaled regions, which made the anchor
    // positions visible as vertical kinks in the brush. Instead, warp the full
    // sprite with a monotone cubic mapping which passes through both anchors
    // exactly while changing horizontal scale smoothly around them.
    const sx = [0, sourceEdge, BRUSH_SOURCE_WIDTH - sourceEdge, BRUSH_SOURCE_WIDTH];
    const dx = [0, targetEdge, targetEdge + targetCenter, cssW];

    const secant = [];
    for (let i = 0; i < 3; i++) secant.push((dx[i + 1] - dx[i]) / Math.max(1e-6, sx[i + 1] - sx[i]));
    const slope = [secant[0], 0, 0, secant[2]];
    for (let i = 1; i <= 2; i++) {
      const a = secant[i - 1];
      const b = secant[i];
      slope[i] = (a <= 0 || b <= 0) ? 0 : (2 * a * b) / (a + b);
    }

    const mapX = (x) => {
      let i = x <= sx[1] ? 0 : (x <= sx[2] ? 1 : 2);
      const x0 = sx[i], x1 = sx[i + 1];
      const y0 = dx[i], y1 = dx[i + 1];
      const h = Math.max(1e-6, x1 - x0);
      const t = clamp((x - x0) / h, 0, 1);
      const t2 = t * t, t3 = t2 * t;
      const h00 = 2 * t3 - 3 * t2 + 1;
      const h10 = t3 - 2 * t2 + t;
      const h01 = -2 * t3 + 3 * t2;
      const h11 = t3 - t2;
      return h00 * y0 + h10 * h * slope[i] + h01 * y1 + h11 * h * slope[i + 1];
    };

    // Render many narrow vertical strips from the same source image. A small
    // overlap prevents sampling hairlines after fractional browser/UI scaling.
    const strip = 3;
    const overlap = 0.65;
    for (let x0 = 0; x0 < BRUSH_SOURCE_WIDTH; x0 += strip) {
      const x1 = Math.min(BRUSH_SOURCE_WIDTH, x0 + strip);
      const d0 = mapX(x0);
      const d1 = mapX(x1);
      const dw = Math.max(0.01, d1 - d0);
      ctx.drawImage(image, x0, 0, x1 - x0, BRUSH_SOURCE_HEIGHT, d0 - overlap * 0.5, 0, dw + overlap, cssH);
    }
  } else {
    ctx.drawImage(image, 0, 0, BRUSH_SOURCE_WIDTH, BRUSH_SOURCE_HEIGHT, 0, 0, cssW, cssH);
  }

  // The source is an alpha sprite. Tint the final, already-composited bitmap
  // once instead of tinting independent slices.
  ctx.globalCompositeOperation = "source-in";
  ctx.fillStyle = normalizeHex(config.textBackground.color, "#ffffff");
  ctx.fillRect(0, 0, cssW, cssH);
  ctx.globalCompositeOperation = "source-over";
}

function applyPauseLabelAppearance(label, config, visible = true) {
  if (!label) return;
  const surface = label.querySelector(".ap-pause-label-surface");
  const rails = label.querySelectorAll(".ap-pause-label-rail");
  if (!visible) {
    label.hidden = true;
    return;
  }
  label.hidden = false;
  const height = Math.max(1, number(config?.pauseLabel?.height, 180));
  const railThickness = Math.max(2, Math.min(6, Math.round(height * 0.022)));
  label.style.setProperty("--ap-pause-label-rail-thickness", `${railThickness}px`);

  const gradient = config?.pauseLabel?.gradient ?? {};
  if (surface) {
    surface.style.background = buildHorizontalColorGradient(
      gradient.color,
      gradient.opacity,
      gradient.edgeFade,
      "#0b0a13"
    );
  }

  const border = config?.pauseLabel?.border ?? {};
  const railMask = buildHorizontalOpacityMask(border.edgeFade);
  const railFill = buildRailVerticalGradient(border);
  for (const rail of rails) {
    rail.style.background = railFill;
    rail.style.setProperty("-webkit-mask-image", railMask);
    rail.style.setProperty("mask-image", railMask);
  }
}

function edgeFadeProfile(edgeFade, fallback = 80) {
  const value = clamp(number(edgeFade, fallback), 0, 100);

  // Edge Fade expresses how deeply each side is allowed to consume the label.
  // 0%   -> no fade at all (the element begins at the viewport edge).
  // 60%  -> a long feather reaches 30% into the width from each side.
  // >60% -> a fully transparent dead-zone starts growing at the edges while
  //         the remaining feather is pushed farther toward the centre.
  // 100% -> the dead-zone reaches 40% from each edge and the feather ends at
  //         the exact centre, so only a very narrow central remnant survives.
  const opaqueStart = value * 0.5; // 0..50% from each viewport edge.
  if (value <= 60) return { transparentEnd: 0, opaqueStart };

  const high = clamp((value - 60) / 40, 0, 1);
  const eased = high * high * high * (high * (high * 6 - 15) + 10);
  const transparentEnd = opaqueStart * 0.8 * eased;
  return { transparentEnd, opaqueStart };
}

function buildHorizontalColorGradient(color, opacity, edgeFade, fallback = "#ffffff") {
  const hex = normalizeHex(color, fallback);
  const alpha = clamp(number(opacity, 100) / 100, 0, 1);
  const { transparentEnd, opaqueStart } = edgeFadeProfile(edgeFade, 80);

  if (opaqueStart <= 0.0001) return hexToRgba(hex, alpha);

  return `linear-gradient(to right, ` +
    `${hexToRgba(hex, 0)} 0%, ` +
    `${hexToRgba(hex, 0)} ${transparentEnd.toFixed(3)}%, ` +
    `${hexToRgba(hex, alpha)} ${opaqueStart.toFixed(3)}%, ` +
    `${hexToRgba(hex, alpha)} ${(100 - opaqueStart).toFixed(3)}%, ` +
    `${hexToRgba(hex, 0)} ${(100 - transparentEnd).toFixed(3)}%, ` +
    `${hexToRgba(hex, 0)} 100%)`;
}

function buildHorizontalOpacityMask(edgeFade) {
  const { transparentEnd, opaqueStart } = edgeFadeProfile(edgeFade, 80);

  if (opaqueStart <= 0.0001) return "linear-gradient(to right, #fff 0%, #fff 100%)";

  return `linear-gradient(to right, ` +
    `rgba(255,255,255,0) 0%, ` +
    `rgba(255,255,255,0) ${transparentEnd.toFixed(3)}%, ` +
    `rgba(255,255,255,1) ${opaqueStart.toFixed(3)}%, ` +
    `rgba(255,255,255,1) ${(100 - opaqueStart).toFixed(3)}%, ` +
    `rgba(255,255,255,0) ${(100 - transparentEnd).toFixed(3)}%, ` +
    `rgba(255,255,255,0) 100%)`;
}

function buildRailVerticalGradient(border) {
  const opacity = clamp(number(border?.opacity, 60) / 100, 0, 1);
  const highlight = normalizeHex(border?.highlightColor, "#d9dde5");
  const base = normalizeHex(border?.baseColor, "#7d838f");
  const shadow = normalizeHex(border?.shadowColor, "#3f4652");
  return `linear-gradient(to bottom, ${hexToRgba(highlight, opacity * 0.95)} 0%, ${hexToRgba(base, opacity)} 42%, ${hexToRgba(shadow, opacity * 0.95)} 100%)`;
}

function pauseLabelElement(root) {
  const label = root?.querySelector?.(".ap-pause-label");
  return label && !label.hidden ? label : null;
}

function setPauseLabelMask(label, mask) {
  if (!label) return;
  if (mask) {
    label.style.setProperty("-webkit-mask-image", mask);
    label.style.setProperty("mask-image", mask);
  } else {
    label.style.removeProperty("-webkit-mask-image");
    label.style.removeProperty("mask-image");
  }
}

function preparePauseLabelLifecycleEntrance(root) {
  const label = pauseLabelElement(root);
  if (!label) return;
  root._apPauseLabelLifecycleToken = (root._apPauseLabelLifecycleToken ?? 0) + 1;
  root._apPauseLabelLifecycleState = "hidden";
  label.style.opacity = "0";
  setPauseLabelMask(label, buildCenterOutRevealMask(0));
}

function setPauseLabelLifecycleFinalState(root, visible) {
  const label = pauseLabelElement(root);
  if (!label) return;
  root._apPauseLabelLifecycleToken = (root._apPauseLabelLifecycleToken ?? 0) + 1;
  label.style.willChange = "auto";
  root._apPauseLabelLifecycleState = visible ? "visible" : "hidden";
  label.style.opacity = visible ? "1" : "0";
  if (visible) setPauseLabelMask(label, "");
  else setPauseLabelMask(label, buildCenterOutRevealMask(0));
}

async function playPauseLabelLifecycle(root, config, entering) {
  const label = pauseLabelElement(root);
  if (!label) return;

  const lifecycle = config?.pauseLabel?.lifecycle ?? {};
  const token = (root._apPauseLabelLifecycleToken ?? 0) + 1;
  root._apPauseLabelLifecycleToken = token;
  label.style.willChange = "-webkit-mask-image, mask-image";

  if (entering) {
    // The label is closed before the composition is revealed. Start Delay is
    // measured from that reveal edge, independently of the main Pause Animation.
    root._apPauseLabelLifecycleState = "delay";
    label.style.opacity = "0";
    setPauseLabelMask(label, buildCenterOutRevealMask(0));
    const delayMs = Math.max(0, number(lifecycle.startDelay, 0)) * 1000;
    if (delayMs > 0) {
      const ready = await waitPauseLabelLifecycle(root, label, token, delayMs, true);
      if (!ready) return;
    }
    if (root._apPauseLabelLifecycleToken !== token || !label.isConnected || !game.paused) return;
    applyPauseLabelAnimation(root, config);
    root._apPauseLabelLifecycleState = "entering";
    const durationMs = Math.max(0, number(lifecycle.fadeInDuration, 0.7)) * 1000;
    if (durationMs <= 0) {
      if (root._apPauseLabelLifecycleToken === token && label.isConnected && game.paused) {
        root._apPauseLabelLifecycleState = "visible";
        label.style.opacity = "1";
        setPauseLabelMask(label, "");
        label.style.willChange = "auto";
      }
      return;
    }
    const completed = await animatePauseLabelMask(root, label, token, durationMs, true);
    if (completed && root._apPauseLabelLifecycleToken === token && label.isConnected && game.paused) {
      root._apPauseLabelLifecycleState = "visible";
      label.style.opacity = "1";
      setPauseLabelMask(label, "");
      label.style.willChange = "auto";
    }
    return;
  }

  // If Unpause interrupts Start Delay or Fade In, do not jump the mask to a
  // fully-visible state just to run the normal edge-to-centre exit. Hide the
  // partial label directly; the normal Fade Out is reserved for a fully visible
  // Pause Label and therefore cannot produce a one-frame expansion flash.
  if (root._apPauseLabelLifecycleState !== "visible") {
    root._apPauseLabelLifecycleState = "hidden";
    label.style.opacity = "0";
    setPauseLabelMask(label, buildCenterOutRevealMask(0));
    label.style.willChange = "auto";
    return;
  }
  root._apPauseLabelLifecycleState = "exiting";
  const durationMs = Math.max(0, number(lifecycle.fadeOutDuration, 0.4)) * 1000;
  if (durationMs <= 0) {
    if (root._apPauseLabelLifecycleToken === token && label.isConnected) {
      root._apPauseLabelLifecycleState = "hidden";
      label.style.opacity = "0";
      setPauseLabelMask(label, buildCenterOutRevealMask(0));
      label.style.willChange = "auto";
    }
    return;
  }
  const completed = await animatePauseLabelMask(root, label, token, durationMs, false);
  if (completed && root._apPauseLabelLifecycleToken === token && label.isConnected) {
    root._apPauseLabelLifecycleState = "hidden";
    label.style.opacity = "0";
    setPauseLabelMask(label, buildCenterOutRevealMask(0));
    label.style.willChange = "auto";
  }
}

function waitPauseLabelLifecycle(root, label, token, durationMs, requirePaused) {
  return new Promise(resolve => {
    let startedAt = performance.now();
    let suspendedAt = null;
    const step = now => {
      if (!label?.isConnected || root._apPauseLabelLifecycleToken !== token || (requirePaused && !game.paused)) {
        resolve(false);
        return;
      }
      if (isRuntimeRoot(root) && runtimeActivitySuspended && !root._apLifecycleSuspensionBypass) {
        if (suspendedAt === null) suspendedAt = now;
        requestAnimationFrame(step);
        return;
      }
      if (suspendedAt !== null) {
        startedAt += now - suspendedAt;
        suspendedAt = null;
      }
      if ((now - startedAt) >= durationMs) resolve(true);
      else requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}

function animatePauseLabelMask(root, label, token, durationMs, revealing) {
  return new Promise(resolve => {
    let startedAt = performance.now();
    let suspendedAt = null;
    const step = now => {
      if (!label?.isConnected || root._apPauseLabelLifecycleToken !== token) {
        resolve(false);
        return;
      }
      if (revealing && !game.paused) {
        resolve(false);
        return;
      }
      if (isRuntimeRoot(root) && runtimeActivitySuspended && !root._apLifecycleSuspensionBypass) {
        if (suspendedAt === null) suspendedAt = now;
        requestAnimationFrame(step);
        return;
      }
      if (suspendedAt !== null) {
        startedAt += now - suspendedAt;
        suspendedAt = null;
      }
      const raw = clamp((now - startedAt) / Math.max(1, number(durationMs, 1)), 0, 1);
      const eased = smootherStep(raw);
      const mask = revealing
        ? buildCenterOutRevealMask(eased)
        : buildEdgeToCenterWipeMask(eased);
      setPauseLabelMask(label, mask);
      if (revealing) {
        // Match Background Image Center Fade: opacity reaches full strength a
        // little before the centre-out mask finishes expanding.
        label.style.opacity = String(smootherStep(clamp(raw / 0.72, 0, 1)));
      } else if (raw >= 1) {
        label.style.opacity = "0";
      }
      if (raw >= 1) resolve(true);
      else requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}

function applyPauseLabelAnimation(root, config) {
  const label = root.querySelector(".ap-pause-label");
  const target = label?.querySelector(".ap-pause-label-animatable");
  for (const a of label?.getAnimations?.({ subtree: true }) ?? []) try { a.cancel(); } catch (_) {}
  if (!label || label.hidden || !target) return;
  const anim = config?.pauseLabel?.animation ?? {};
  if (String(anim.type ?? "none") === "none") return;

  const duration = Math.max(0.05, number(anim.duration, 3)) * 1000;
  const color = normalizeHex(anim.color, "#ffffff");
  let handle;
  switch (anim.type) {
    case "pulse":
      handle = target.animate([
        { transform: "scale(1)" },
        { transform: "scale(1.03)" },
        { transform: "scale(1)" }
      ], { duration, iterations: Infinity, easing: "ease-in-out", fill: "both" });
      break;
    case "rainbow":
      handle = target.animate([
        { filter: "hue-rotate(0deg)" },
        { filter: "hue-rotate(360deg)" }
      ], { duration, iterations: Infinity, easing: "linear", fill: "both" });
      break;
    case "breath":
      handle = target.animate([
        { transform: "scale(1) translateY(0px)", filter: `drop-shadow(0 0 0 ${color})` },
        { transform: "scale(1.1) translateY(-5px)", filter: `drop-shadow(0 0 10px ${color})` }
      ], { duration, iterations: Infinity, direction: "alternate", easing: "ease-in-out", fill: "both" });
      break;
    case "glow":
      handle = target.animate([
        { filter: `drop-shadow(0 0 0 ${color})` },
        { filter: `drop-shadow(0 0 12px ${color})` },
        { filter: `drop-shadow(0 0 0 ${color})` }
      ], { duration, iterations: Infinity, easing: "ease-in-out", fill: "both" });
      break;
  }
  if (handle && isRuntimeRoot(root) && runtimeActivitySuspended) {
    try { handle.pause(); } catch (_) {}
    if (!suspendedRuntimeAnimations.includes(handle)) suspendedRuntimeAnimations.push(handle);
  }
}

function selectPauseText(textConfig, state = textHistory) {
  const lines = String(textConfig.messages || "").split(/\n/).map(s => s.trim()).filter(Boolean);
  if (!lines.length) return "";
  if (state.lines.join("\n") !== lines.join("\n")) {
    state.lines = lines;
    state.history = [];
    state.limit = Math.ceil(lines.length / 2);
    state.lastIndex = -1;
  }
  if (textConfig.selectionMode === "ordered") {
    state.lastIndex = (state.lastIndex + 1) % lines.length;
    return lines[state.lastIndex];
  }
  if (textConfig.selectionMode === "perceivedRandom") {
    let candidate = lines[0];
    for (let i = 0; i < 6; i++) {
      candidate = lines[Math.floor(Math.random() * lines.length)];
      if (!state.history.includes(candidate)) break;
    }
    state.history.push(candidate);
    if (state.history.length > state.limit) state.history.shift();
    return candidate;
  }
  return lines[Math.floor(Math.random() * lines.length)];
}

function transformCapitalization(text, mode) {
  if (!text) return text;
  if (mode === "allCaps") return text.toLocaleUpperCase();
  if (mode === "firstLetters") return text.toLocaleLowerCase().replace(/(^|[\s\-–—])([\p{L}])/gu, (_, p, c) => p + c.toLocaleUpperCase());
  if (mode === "regular") {
    const lower = text.toLocaleLowerCase();
    return lower.replace(/\p{L}/u, c => c.toLocaleUpperCase());
  }
  return text;
}

function measureWidestLine(element, config = null) {
  const range = document.createRange();
  range.selectNodeContents(element);
  const widths = Array.from(range.getClientRects()).map(r => r.width).filter(w => w > 0.25);
  range.detach?.();
  const visualWidth = widths.length ? Math.max(...widths) : element.getBoundingClientRect().width;

  // Range/client rects include every ancestor transform. Auto Width needs the
  // logical text width before both Foundry UI Scale and the temporary lifecycle
  // scale are applied. The latter is especially important for synchronized
  // players: their first GM phrase can arrive while Bounce is still between
  // scale(0.16) and scale(1), otherwise the brush is fitted to that transient
  // on-screen width and stays wrong until the next phrase change.
  const uiScale = config?.general?.respectUiScale ? getUserUiScale() : 1;
  const motion = element.closest?.(".ap-motion");
  const motionScale = getRenderedScaleX(motion);
  return visualWidth / Math.max(0.01, uiScale * motionScale);
}

function getRenderedScaleX(element) {
  if (!(element instanceof Element)) return 1;
  let transform = "none";
  try { transform = getComputedStyle(element).transform || "none"; } catch (_) { return 1; }
  if (!transform || transform === "none") return 1;

  try {
    const Matrix = globalThis.DOMMatrixReadOnly ?? globalThis.DOMMatrix;
    if (Matrix) {
      const matrix = new Matrix(transform);
      const scale = Math.hypot(Number(matrix.a) || 0, Number(matrix.b) || 0);
      if (Number.isFinite(scale) && scale > 0.0001) return scale;
    }
  } catch (_) {}

  // Chromium normally exposes computed transforms as matrix()/matrix3d(). Keep
  // a small parser fallback so the measurement remains safe in embedded clients.
  const match2d = transform.match(/^matrix\(([^)]+)\)$/);
  if (match2d) {
    const values = match2d[1].split(",").map(Number);
    const scale = Math.hypot(values[0] || 0, values[1] || 0);
    if (Number.isFinite(scale) && scale > 0.0001) return scale;
  }
  const match3d = transform.match(/^matrix3d\(([^)]+)\)$/);
  if (match3d) {
    const values = match3d[1].split(",").map(Number);
    const scale = Math.hypot(values[0] || 0, values[1] || 0, values[2] || 0);
    if (Number.isFinite(scale) && scale > 0.0001) return scale;
  }
  return 1;
}

function triggerPendingMediaStart(root) {
  const start = root?.apStartMedia;
  if (typeof start !== "function") return;
  if (isRuntimeRoot(root) && runtimeActivitySuspended) return;
  start();
}

function triggerPendingTextCycle(root) {
  const start = root?.apStartTextCycle;
  if (typeof start !== "function") return;
  if (isRuntimeRoot(root) && runtimeActivitySuspended) return;
  start();
}

async function settleComposition(root, config) {
  // Auto Width must use the exact glyph metrics of the phrase that will be
  // revealed. document.fonts.ready by itself is not sufficient here: a font can
  // be registered/linked during buildComposition and the first layout can still
  // briefly expose provisional metrics. Explicitly request the configured face
  // for the actual phrase, then wait until the measured width is stable across
  // consecutive paints before painting the brush.
  const main = root?.querySelector?.(".ap-text-main");
  const font = config?.text?.font ?? {};
  const family = String(font.family || "Amiri").replace(/["\\]/g, "");
  const size = Math.max(1, number(font.size, 32));
  const weight = font.bold ? "700" : "400";
  const style = font.italic ? "italic" : "normal";
  const sample = main?.textContent || "M";

  // Wait for this client's glyphs before measuring. A stalled font host
  // must still allow a fallback. This does not control animation durations.
  let timer;
  try {
    await Promise.race([
      (async () => {
        await ensureConfiguredFont(font);
        await document.fonts?.load?.(`${style} ${weight} ${size}px "${family}"`, sample);
      })(),
      new Promise(resolve => { timer = setTimeout(resolve, ASSET_READY_TIMEOUT_MS); })
    ]);
  } catch (_) {
    // Browser fallback font.
  } finally {
    clearTimeout(timer);
  }

  let previous = -1;
  for (let i = 0; i < 5; i++) {
    await nextAnimationFrame();
    const current = main ? measureWidestLine(main) : 0;
    if (previous >= 0 && Math.abs(current - previous) < 0.25) break;
    previous = current;
  }

  await fitTextBackground(root, config);
  await nextAnimationFrame();
}

function revealRuntimeComposition(root, animateEntrance, config, { playEntranceSound = false, soundSource = "" } = {}) {
  const layer = document.getElementById(RUNTIME_LAYER_ID);
  if (!layer) return;
  layer.dataset.apReady = "true";

  // Runtime clocks and animations begin at reveal time, not during hidden asset
  // preparation. This keeps their phase stable across slow loads and entrances.
  startBackgroundCycle(root, config);
  triggerPendingTextCycle(root);
  triggerPendingMediaStart(root);

  const general = config?.general ?? getConfig().general ?? {};
  // Fire the one-shot immediately beside the lifecycle start, after all heavy
  // preparation work has completed. This keeps audible and visual onset aligned.
  if (playEntranceSound) {
    if (isRuntimeRoot(root) && runtimeActivitySuspended) root._apPendingEntranceSound = soundSource;
    else playSoundSource(soundSource);
  }
  if (animateEntrance) {
    // Pause Label has its own lifecycle. Start Delay is measured from the same
    // reveal edge as the main Pause Animation, not from the end of that
    // animation. Therefore Start Delay = 0 begins the centre-out Label Fade In
    // immediately alongside the composition entrance.
    preparePauseLabelLifecycleEntrance(root);
    void playPauseLabelLifecycle(root, config, true);
    void playCompositionLifecycleAnimation(
      root,
      String(general.pauseAnimation ?? "bounce"),
      Math.max(0, number(general.pauseDuration, 0.7)),
      true
    );
  } else {
    setCompositionLifecycleFinalState(root, true);
    setPauseLabelLifecycleFinalState(root, true);
    applyPauseLabelAnimation(root, config);
  }
}

function setCompositionLifecycleFinalState(root, visible) {
  const layer = root?.parentElement;
  const motion = root?.querySelector?.(".ap-motion");
  if (root) {
    root._apLifecycleAnimating = false;
    root._apPendingTextFitConfig = null;
  }
  if (layer) {
    layer._apLifecycleToken = (layer._apLifecycleToken ?? 0) + 1;
    for (const animation of layer.getAnimations?.() ?? []) try { animation.cancel(); } catch (_) {}
    layer.style.opacity = visible ? "1" : "0";
    layer.style.visibility = visible ? "visible" : "hidden";
    layer.style.webkitMaskImage = "";
    layer.style.maskImage = "";
  }
  if (motion) {
    for (const animation of motion.getAnimations?.() ?? []) try { animation.cancel(); } catch (_) {}
    motion.style.opacity = "1";
    motion.style.transform = "scale(1)";
  }
}

function pauseNewRuntimeAnimationIfSuspended(root, animation) {
  if (!animation || !isRuntimeRoot(root) || !runtimeActivitySuspended || root._apLifecycleSuspensionBypass) return;
  try { animation.pause(); } catch (_) {}
  if (!suspendedRuntimeAnimations.includes(animation)) suspendedRuntimeAnimations.push(animation);
}

async function playCompositionLifecycleAnimation(root, type, durationSeconds, entering) {
  const layer = root?.parentElement;
  const motion = root?.querySelector?.(".ap-motion");
  if (!layer || !motion) return;

  const normalized = String(type || "");
  const duration = Math.max(0, number(durationSeconds, 0)) * 1000;
  const wasAnimating = Boolean(root._apLifecycleAnimating);

  // If EXIT interrupts an unfinished entrance, capture the compositor's current
  // frame before cancelling WAAPI. Resetting .ap-motion to scale(1)/opacity(1)
  // first produces a very visible full-composition flash on rapid Unpause or a
  // Scene activation during Bounce. A partial entrance is removed from exactly
  // the frame already on screen; for this interruption path we use opacity fade
  // rather than attempting to restart a directional mask from a mismatched phase.
  let renderedLayerOpacity = 1;
  let renderedMotionOpacity = 1;
  let renderedMotionTransform = "scale(1)";
  if (!entering) {
    try {
      renderedLayerOpacity = clamp(Number.parseFloat(getComputedStyle(layer).opacity), 0, 1);
      renderedMotionOpacity = clamp(Number.parseFloat(getComputedStyle(motion).opacity), 0, 1);
      const transform = String(getComputedStyle(motion).transform || "").trim();
      renderedMotionTransform = transform && transform !== "none" ? transform : "scale(1)";
    } catch (_) {
      renderedLayerOpacity = clamp(Number.parseFloat(layer.style.opacity), 0, 1);
      renderedMotionOpacity = clamp(Number.parseFloat(motion.style.opacity), 0, 1);
      renderedMotionTransform = motion.style.transform || "scale(1)";
    }
  }

  const token = (layer._apLifecycleToken ?? 0) + 1;
  layer._apLifecycleToken = token;
  root._apLifecycleAnimating = true;

  for (const animation of layer.getAnimations?.() ?? []) try { animation.cancel(); } catch (_) {}
  for (const animation of motion.getAnimations?.() ?? []) try { animation.cancel(); } catch (_) {}
  layer.style.webkitMaskImage = "";
  layer.style.maskImage = "";
  if (!entering) {
    layer.style.opacity = String(renderedLayerOpacity);
    layer.style.visibility = "visible";
    motion.style.opacity = String(renderedMotionOpacity);
    motion.style.transform = renderedMotionTransform;
  }

  // Give Chromium an explicit compositor hint while lifecycle motion is active.
  // The hint is removed again when this token completes so the full composition
  // is not kept in an unnecessary promoted layer for the entire pause session.
  motion.style.willChange = "transform, opacity";
  layer.style.willChange = normalized === "fade" ? "opacity" : "auto";

  const finish = () => {
    if (layer._apLifecycleToken !== token) return;
    motion.style.willChange = "auto";
    layer.style.willChange = "auto";
    finishLifecycleTracking(root, layer, token);
  };

  if (!normalized || duration <= 0) {
    motion.style.opacity = "1";
    motion.style.transform = "scale(1)";
    layer.style.opacity = entering ? "1" : "0";
    layer.style.visibility = entering ? "visible" : "hidden";
    finish();
    return;
  }

  if (normalized === "bounce" && entering) {
    // Apply the first keyframe before exposing the layer. Web Animations does
    // not guarantee that its first keyframe is painted synchronously.
    motion.style.opacity = "0";
    motion.style.transform = "scale(0.16)";
    layer.style.opacity = "1";
    layer.style.visibility = "visible";
    const animation = motion.animate([
      { transform: "scale(0.16)", opacity: 0, offset: 0 },
      { transform: "scale(1.09)", opacity: 1, offset: 0.60 },
      { transform: "scale(0.965)", opacity: 1, offset: 0.76 },
      { transform: "scale(1.018)", opacity: 1, offset: 0.90 },
      { transform: "scale(1)", opacity: 1, offset: 1 }
    ], { duration, easing: "linear", fill: "both" });
    pauseNewRuntimeAnimationIfSuspended(root, animation);
    try { await animation.finished; } catch (_) { finish(); return; }
    if (layer._apLifecycleToken !== token || !motion.isConnected) return;
    motion.style.opacity = "1";
    motion.style.transform = "scale(1)";
    try { animation.cancel(); } catch (_) {}
    finish();
    return;
  }

  if (normalized === "leftFade" && (entering || !wasAnimating)) {
    motion.style.opacity = "1";
    motion.style.transform = "scale(1)";
    layer.style.opacity = "1";
    // animateLeftFade applies its initial fully-hidden mask synchronously.
    const pending = animateLeftFade(layer, root, entering, duration, token);
    layer.style.visibility = "visible";
    await pending;
    if (layer._apLifecycleToken !== token || !layer.isConnected) return;
    layer.style.webkitMaskImage = "";
    layer.style.maskImage = "";
    layer.style.opacity = entering ? "1" : "0";
    finish();
    return;
  }

  // Fade intentionally mirrors GST's opacity fade: one ease-in-out opacity pair.
  // During an interrupted entrance keep the frozen .ap-motion frame captured
  // above. For a normal entrance, or a normal completed-state exit, the motion
  // element is already at its final state.
  if (entering || !wasAnimating) {
    motion.style.opacity = "1";
    motion.style.transform = "scale(1)";
  }
  const from = entering ? 0 : renderedLayerOpacity;
  const to = entering ? 1 : 0;
  layer.style.opacity = String(from);
  if (entering) layer.style.visibility = "visible";
  const animation = layer.animate(
    [{ opacity: from }, { opacity: to }],
    { duration, easing: "ease-in-out", fill: "forwards" }
  );
  pauseNewRuntimeAnimationIfSuspended(root, animation);
  try { await animation.finished; } catch (_) { finish(); return; }
  if (layer._apLifecycleToken !== token || !layer.isConnected) return;
  layer.style.opacity = String(to);
  try { animation.cancel(); } catch (_) {}
  finish();
}

function getCompositionHorizontalBounds(root) {
  const elements = Array.from(root?.querySelectorAll?.(".ap-element") ?? []);
  const rects = elements
    .filter(element => !element.hidden && getComputedStyle(element).display !== "none")
    .map(element => element.getBoundingClientRect())
    .filter(rect => rect.width > 0.5 && rect.height > 0.5);
  if (!rects.length) return { left: innerWidth * 0.25, right: innerWidth * 0.75 };
  return {
    left: Math.min(...rects.map(rect => rect.left)),
    right: Math.max(...rects.map(rect => rect.right))
  };
}

function buildLeftFadeMask(front, feather, revealing, viewportWidth) {
  const width = Math.max(1, viewportWidth);
  const a = ((front - feather) / width) * 100;
  const b = ((front + feather) / width) * 100;
  if (revealing) {
    return `linear-gradient(to right, rgba(255,255,255,1) 0%, rgba(255,255,255,1) ${a.toFixed(3)}%, rgba(255,255,255,0) ${b.toFixed(3)}%, rgba(255,255,255,0) 100%)`;
  }
  return `linear-gradient(to right, rgba(255,255,255,0) 0%, rgba(255,255,255,0) ${a.toFixed(3)}%, rgba(255,255,255,1) ${b.toFixed(3)}%, rgba(255,255,255,1) 100%)`;
}

function animateLeftFade(layer, root, revealing, duration, token) {
  const bounds = getCompositionHorizontalBounds(root);
  const span = Math.max(1, bounds.right - bounds.left);
  const feather = Math.max(18, Math.min(180, span * 0.12));
  const start = bounds.left - feather;
  const end = bounds.right + feather;
  let startedAt = performance.now();
  let suspendedAt = null;

  // Apply the fully hidden/visible starting mask synchronously before yielding
  // to the first animation frame, preventing a one-frame flash of the full composition.
  const initialMask = buildLeftFadeMask(start, feather, revealing, innerWidth);
  layer.style.webkitMaskImage = initialMask;
  layer.style.maskImage = initialMask;

  return new Promise(resolve => {
    const frame = now => {
      if (!layer.isConnected || layer._apLifecycleToken !== token) { resolve(); return; }
      if (isRuntimeRoot(root) && runtimeActivitySuspended && !root._apLifecycleSuspensionBypass) {
        if (suspendedAt === null) suspendedAt = now;
        requestAnimationFrame(frame);
        return;
      }
      if (suspendedAt !== null) {
        startedAt += now - suspendedAt;
        suspendedAt = null;
      }
      const raw = clamp((now - startedAt) / Math.max(1, duration), 0, 1);
      const t = smootherStep(raw);
      const front = start + ((end - start) * t);
      const mask = buildLeftFadeMask(front, feather, revealing, innerWidth);
      layer.style.webkitMaskImage = mask;
      layer.style.maskImage = mask;
      if (raw >= 1) resolve();
      else requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
}

function waitForMediaReady(media, timeoutMs = ASSET_READY_TIMEOUT_MS) {
  if (!media) return Promise.resolve(false);
  if (media instanceof HTMLImageElement) return waitForImage(media, timeoutMs);
  if (media instanceof HTMLVideoElement) {
    if (media.readyState >= 2) return Promise.resolve(true);
    return new Promise(resolve => {
      let settled = false;
      const finish = ok => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        media.removeEventListener("loadeddata", onReady);
        media.removeEventListener("canplay", onReady);
        media.removeEventListener("seeked", onReady);
        media.removeEventListener("error", onError);
        resolve(Boolean(ok));
      };
      // A shadow seek can temporarily drop readyState during loadeddata.
      const onReady = () => { if (media.readyState >= 2) finish(true); };
      const onError = () => finish(false);
      const timer = setTimeout(() => finish(media.readyState >= 2), Math.max(0, number(timeoutMs, ASSET_READY_TIMEOUT_MS)));
      media.addEventListener("loadeddata", onReady);
      media.addEventListener("canplay", onReady);
      media.addEventListener("seeked", onReady);
      media.addEventListener("error", onError, { once: true });
    });
  }
  return Promise.resolve(true);
}


function cleanupRuntime() {
  clearTextTimer();
  cancelMediaDelay(mediaState);
  const root = document.getElementById(RUNTIME_ROOT_ID);
  if (root) beginCompositionPreparation(root);
  cancelBackgroundCycle(root);
  if (root) delete root._apPendingEntranceSound;
  for (const a of root?.getAnimations?.({ subtree: true }) ?? []) try { a.cancel(); } catch (_) {}
  const layer = document.getElementById(RUNTIME_LAYER_ID);
  for (const a of layer?.getAnimations?.() ?? []) try { a.cancel(); } catch (_) {}
  for (const video of root?.querySelectorAll?.("video") ?? []) {
    try { video.pause(); } catch (_) {}
    video.removeAttribute("src");
    try { video.load(); } catch (_) {}
  }
  layer?.remove();
  runtimeActivitySuspended = false;
  suspendedRuntimeAnimations = [];
  suspendedRuntimeVideos = [];
  document.getElementById("pause")?.classList.remove(NATIVE_PAUSE_HIDDEN_CLASS);
}

async function animateOutRuntimeComposition({ playExitSound = true, soundSource = "" } = {}) {
  const serial = ++runtimeLifecycleSerial;
  clearTextTimer();
  cancelMediaDelay(mediaState);
  const layer = document.getElementById(RUNTIME_LAYER_ID);
  const root = document.getElementById(RUNTIME_ROOT_ID);
  freezeBackgroundVisualForLifecycleExit(root);
  if (!layer || !root) {
    cleanupRuntime();
    return;
  }

  // If unpause happens while the composition is still preparing, there is
  // nothing visible to animate out. Destroy it immediately. Running an exit
  // lifecycle on a hidden partial DOM can make just the already-laid-out text
  // flash for one frame before cleanup.
  if (layer.dataset.apReady !== "true") {
    cleanupRuntime();
    return;
  }

  // Mark it as no longer revealed immediately. If Pause is pressed again while
  // this exit is still running, the next refresh gets a fresh entrance animation.
  layer.dataset.apReady = "false";
  const liveConfig = getConfig();
  const general = liveConfig.general ?? {};

  // The sound belongs to the visible exit edge, not to the pauseGame event.
  // If the composition never reached READY there is no exit animation and no
  // orphaned cue; if it is ready, audio and the first exit frame start together.
  if (playExitSound) playSoundSource(soundSource || general.unpauseSound || "");

  // Unpause is the reverse segmented sequence: Pause Label first closes from
  // the outer edges toward the centre using its own Fade Out Duration, then the
  // main composition performs its configured Unpause Animation. Keeping these
  // phases sequential prevents the main layer opacity/mask from truncating a
  // longer Pause Label Fade Out.
  await playPauseLabelLifecycle(root, liveConfig, false);
  if (serial !== runtimeLifecycleSerial || game.paused || !root.isConnected) return;
  await playCompositionLifecycleAnimation(
    root,
    String(general.unpauseAnimation ?? "fade"),
    Math.max(0, number(general.unpauseDuration, 0.4)),
    false
  );
  if (serial !== runtimeLifecycleSerial || game.paused) return;
  cleanupRuntime();
}

function ensureRuntimeRoot(nativePause) {
  let layer = document.getElementById(RUNTIME_LAYER_ID);
  let root = document.getElementById(RUNTIME_ROOT_ID);
  if (!layer || !root || !layer.contains(root)) {
    layer?.remove();
    layer = document.createElement("div");
    layer.id = RUNTIME_LAYER_ID;
    layer.className = "alternative-pause-runtime-layer";
    layer.style.visibility = "hidden";
    layer.style.opacity = "1";
    layer.dataset.apReady = "false";

    root = document.createElement("div");
    root.id = RUNTIME_ROOT_ID;
    root.className = `${ROOT_CLASS} alternative-pause-runtime-root`;
    root.dataset.apRuntime = "true";
    layer.appendChild(root);
    document.body.appendChild(layer);
  }

  // Keep the runtime pause below Foundry application windows and standard UI.
  // Do not sample #pause here: with the snapshot pipeline the layer may be
  // created later in Foundry's own pause update, when #pause can temporarily
  // report a much higher stacking value than it did in the audited runtime.
  // Keep the complete runtime Pause composition below Foundry UI, including
  // low-z interface controls. The canvas remains beneath this layer, while GST
  // continues to use its own independent transition layer/z-index.
  layer.style.zIndex = "1";
  nativePause?.classList.add(NATIVE_PAUSE_HIDDEN_CLASS);
  return root;
}

function isRuntimeRoot(root) {
  return root?.id === RUNTIME_ROOT_ID || root?.dataset?.apRuntime === "true";
}

function clearTextTimer() {
  if (textTimer) clearTimeout(textTimer);
  textTimer = null;
  textTimerDueAt = 0;
  textTimerRemainingMs = null;
  textTimerRoot = null;
}
function wait(ms) { return new Promise(resolve => setTimeout(resolve, Math.max(0, number(ms)))); }
function waitRuntimeAware(ms, element) {
  const total = Math.max(0, number(ms, 0));
  if (!element?.closest?.(`#${RUNTIME_ROOT_ID}`)) return wait(total);
  return new Promise(resolve => {
    let remaining = total;
    let last = performance.now();
    const step = now => {
      if (!element?.isConnected) { resolve(); return; }
      if (!runtimeActivitySuspended) remaining -= Math.max(0, now - last);
      last = now;
      if (remaining <= 0) resolve();
      else requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}
function waitForImage(img, timeoutMs = ASSET_READY_TIMEOUT_MS) {
  if (!img) return Promise.resolve(false);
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
    const onLoad = async () => {
      if (img.naturalWidth && typeof img.decode === "function") {
        try { await img.decode(); } catch (_) { /* use browser fallback */ }
      }
      finish(img.naturalWidth > 0);
    };
    const onError = () => finish(false);
    const timer = setTimeout(() => finish(Boolean(img.complete && img.naturalWidth)), Math.max(0, number(timeoutMs, ASSET_READY_TIMEOUT_MS)));
    img.addEventListener("load", onLoad, { once: true });
    img.addEventListener("error", onError, { once: true });
    if (img.complete) void onLoad();
  });
}
function number(value, fallback = 0) { const n = Number(value); return Number.isFinite(n) ? n : fallback; }
function clamp(value, min, max) { return Math.min(max, Math.max(min, number(value, min))); }
function quoteFont(value) { const v = String(value || "sans-serif").replace(/["\\]/g, ""); return `"${v}", serif`; }
function getUserUiScale() {
  const candidates = [];

  // This is intentionally the same guarded lookup strategy used by the
  // known-good 0.1.47 build. Foundry's UI configuration is client-specific.
  for (const [namespace, key] of [
    ["core", "uiScale"],
    ["core", "interfaceScale"],
    ["core", "uiConfig"],
    ["core", "uiConfiguration"]
  ]) {
    try {
      const value = game.settings.get(namespace, key);
      if (value && typeof value === "object" && "uiScale" in value) candidates.push(value.uiScale);
      else candidates.push(value);
    } catch (_) {}
  }

  try {
    const cssValue = getComputedStyle(document.documentElement).getPropertyValue("--ui-scale").trim();
    if (cssValue) candidates.push(cssValue);
  } catch (_) {}

  for (let value of candidates) {
    value = Number(value);
    if (!Number.isFinite(value) || value <= 0) continue;
    if (value > 3) value /= 100;
    if (value >= 0.25 && value <= 3) return value;
  }
  return 1;
}

function hexToRgba(value, alpha = 1) {
  const hex = normalizeHex(value, "#ffffff").slice(1);
  const r = Number.parseInt(hex.slice(0, 2), 16);
  const g = Number.parseInt(hex.slice(2, 4), 16);
  const b = Number.parseInt(hex.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${clamp(number(alpha, 1), 0, 1)})`;
}

function normalizeHex(value, fallback = "#ffffff") {
  const v = String(value || "").trim();
  if (/^#[0-9a-f]{6}$/i.test(v)) return v.toLowerCase();
  if (/^[0-9a-f]{6}$/i.test(v)) return `#${v.toLowerCase()}`;
  return fallback;
}
