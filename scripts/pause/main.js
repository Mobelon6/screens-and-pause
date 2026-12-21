import { MODULE_ID } from "./defaults.js";
import { registerSettings, migrateGeneralPositionToViewport, getConfig } from "./settings.js";
import { ensureConfiguredFont } from "./fonts.js";
import { clearSourceCache } from "./source.js";
import { clearVisualSourceCache } from "./resource-cache.js";
import { preloadConfiguredPauseSounds } from "./audio.js";
import {
  createCompositionSnapshot as compileCompositionSnapshot,
  filterCompositionSnapshot,
  warmCompositionResources,
  FULL_COMPOSITION_CHANNELS
} from "./composition.js";
import {
  registerSocket,
  refreshPauseUI,
  onPauseChanged,
  resetRuntimeState,
  captureCompositionSeed,
  showTransitionComposition,
  setTransitionCompositionOpacity,
  getRuntimeCompositionLayer,
  waitForTransitionCompositionReady,
  warmRendererResources,
  getCompositionAnimationSettings,
  playRuntimeCompositionHandoffExit,
  playRuntimeCompositionHandoffEntrance,
  playTransitionCompositionEntrance,
  playTransitionCompositionExit,
  hideTransitionComposition,
  suspendRuntimeActivity,
  resumeRuntimeActivity,
  isRuntimeActivitySuspended,
  refitConfiguredOnlineFont
} from "./render.js";

// Guard only rapid Space-initiated pause toggles. The first press is always
// immediate; subsequent Space toggles inside this short protection window are
// ignored so key-repeat/double-taps cannot churn the pause runtime state.
const PAUSE_SPACE_GUARD_MS = 700;
const PAUSE_GUARD_MARKER = Symbol.for("alternative-pause.pause-space-guard");
let pauseSpaceGuardUntil = 0;

function isSpacePauseGesture() {
  try {
    const downKeys = game.keyboard?.downKeys;
    if (!downKeys?.has) return false;
    return downKeys.has("Space") || downKeys.has("Spacebar") || downKeys.has(" ");
  } catch (_) {
    return false;
  }
}

function installPauseSpaceGuard() {
  if (!game.user?.isGM || typeof game.togglePause !== "function") return;
  const current = game.togglePause;
  if (current?.[PAUSE_GUARD_MARKER]) return;

  function guardedTogglePause(pause, options = {}) {
    // Preserve Foundry's own keybinding context decisions. We only intervene
    // once core has actually decided to call togglePause while Space is down;
    // mouse/UI controls, macros, sockets and other modules are unaffected.
    if (isSpacePauseGesture()) {
      const desiredState = Boolean(pause);
      const currentState = Boolean(game.paused);
      if (desiredState !== currentState) {
        const now = performance.now();
        if (now < pauseSpaceGuardUntil) return currentState;
        pauseSpaceGuardUntil = now + PAUSE_SPACE_GUARD_MS;
      }
    }
    return current.call(this, pause, options);
  }

  Object.defineProperty(guardedTogglePause, PAUSE_GUARD_MARKER, {
    value: true,
    configurable: false,
    enumerable: false,
    writable: false
  });
  game.togglePause = guardedTogglePause;
}

async function createApiSnapshot(options = {}) {
  const purpose = String(options.purpose ?? "external");
  const channels = options.channels ?? FULL_COMPOSITION_CHANNELS;
  const seedPurpose = purpose === "gst" || purpose === "transition" ? "transition" : "runtime";
  const seed = options.seed ?? captureCompositionSeed({ purpose: seedPurpose });
  return compileCompositionSnapshot({
    purpose,
    channels,
    config: getConfig(),
    seed,
    startDelayMs: options.startDelayMs ?? 0
  });
}

Hooks.once("init", () => registerSettings());

Hooks.once("ready", async () => {
  // Expose the local integration API before any migration/network work yields.
  // Scene Transitions starts in the same ready phase and needs this contract.
  const module = game.modules.get(MODULE_ID);
  if (module) {
    module.api = {
      ...(module.api ?? {}),
      pause: {
        createCompositionSnapshot: createApiSnapshot,
        getActiveCompositionSnapshot: () => null,
        filterCompositionSnapshot,
        showTransitionComposition,
        setTransitionCompositionOpacity,
        getRuntimeCompositionLayer,
        waitForTransitionCompositionReady,
        getCompositionAnimationSettings,
        playRuntimeCompositionHandoffExit,
        playRuntimeCompositionHandoffEntrance,
        playTransitionCompositionEntrance,
        playTransitionCompositionExit,
        hideTransitionComposition,
        suspendRuntimeActivity,
        resumeRuntimeActivity,
        isRuntimeActivitySuspended
      }
    };
  }

  // Normal Pause is deliberately NOT gated by Composition Snapshot. Preload all
  // optional resources in the background, then let pauseGame drive the renderer
  // immediately as it did in the audited 0.2.39 runtime.
  preloadConfiguredPauseSounds();
  registerSocket();
  installPauseSpaceGuard();

  const config = getConfig();
  void warmCompositionResources(config);
  void warmRendererResources();
  void ensureConfiguredFont(config.text.font);

  try {
    await migrateGeneralPositionToViewport();
  } catch (error) {
    console.warn(`${MODULE_ID} | Could not migrate pause position`, error);
  }

  if (game.paused) void refreshPauseUI({ animateEntrance: true });
});

Hooks.on("pauseGame", paused => {
  // Renderer lifecycle owns the audible edge so Pause/Unpause sound cannot run
  // seconds before a slow client finally reveals the atomic composition.
  onPauseChanged(Boolean(paused));
});

Hooks.on("alternativePauseConfigChanged", () => {
  clearSourceCache();
  clearVisualSourceCache();
  preloadConfiguredPauseSounds();
  const config = getConfig();
  void warmCompositionResources(config);
  resetRuntimeState();
  if (game.paused) void refreshPauseUI({ animateEntrance: false });
});

Hooks.on("alternativePauseFontLoaded", family => {
  void refitConfiguredOnlineFont(family);
});
