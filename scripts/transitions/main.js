import { DEFAULT_PROFILE_SETTINGS } from "./profile-defaults.js";
import { GlobalSceneTransitionsConfig } from "./config-app.js";
import { installSceneActivationClassifier } from "./scene-activation-adapter.js";

const MODULE_ID = "screens-and-pause";
const SOCKET_NAME = `module.${MODULE_ID}`;
const CUSTOM_FADE_BLACK = "custom:fade-through-black";
const OVERLAY_ID = "global-scene-transitions-blackout";
const SIGNAL_SETTING = "transitionSignal";
const ALTERNATIVE_PAUSE_ID = MODULE_ID;

const TRANSITION_NONE = "none";
const TRANSITION_FADE = "fade";

const PLAY_ALL = "all";
const PLAY_PLAYERS = "players";
const PLAY_NONE = "none";

const HIDE_PLAYERS = "players";
const HIDE_ALL = "all";
const HIDE_GM_LEGACY = "gm";
const HIDE_NONE = "none";

const TRIGGER_SWITCH = "switch";
const TRIGGER_ACTIVATE = "activate";

let originalSceneActivate = null;
let originalSceneView = null;
let pendingTransition = null;
let overlayAnimations = [];
let recentActivationSceneId = null;
let recentActivationUntil = 0;
let startupOverlayPrimed = false;
let startupCanvasReadySceneId = null;
let startupInitialized = false;
const earlyPauseSnapshots = new Map();
let lastIssuedTransitionOrder = 0;
let lastAuthoritativeTransitionOrderSeen = 0;
let activationRequestSerial = 0;
let viewRequestSerial = 0;

Hooks.once("init", () => {
  const choices = buildTransitionChoices();

  game.settings.registerMenu(MODULE_ID, "transitionsConfigure", {
    name: "Scene Transitions",
    label: "Configure Scene Transitions",
    hint: "Open the screens&pause Scene Transitions configuration window.",
    icon: "fa-solid fa-film",
    type: GlobalSceneTransitionsConfig,
    restricted: true
  });

  game.settings.register(MODULE_ID, "enabled", {
    name: "Enabled",
    hint: "Use the selected global transition for scenes whose Transition Type is None.",
    scope: "world",
    config: false,
    type: Boolean,
    default: DEFAULT_PROFILE_SETTINGS.enabled
  });

  game.settings.register(MODULE_ID, "overwrite", {
    name: "Overwrite",
    hint: "Force the selected global transition for every scene, even if that scene has its own Transition Type.",
    scope: "world",
    config: false,
    type: Boolean,
    default: DEFAULT_PROFILE_SETTINGS.overwrite
  });

  const playChoices = {
    [PLAY_ALL]: "For All",
    [PLAY_PLAYERS]: "Players Only",
    [PLAY_NONE]: "None"
  };

  game.settings.register(MODULE_ID, "playOnSwitch", {
    name: "Play on Switch",
    hint: "Who sees the transition when they switch their own view to another Scene without activating it for the world.",
    scope: "world",
    config: false,
    type: String,
    choices: playChoices,
    default: DEFAULT_PROFILE_SETTINGS.playOnSwitch
  });

  game.settings.register(MODULE_ID, "playOnActivate", {
    name: "Play on Activate",
    hint: "Who sees the transition when a GM activates a Scene for the world.",
    scope: "world",
    config: false,
    type: String,
    choices: playChoices,
    default: DEFAULT_PROFILE_SETTINGS.playOnActivate
  });

  game.settings.register(MODULE_ID, "hideUi", {
    name: "Hide UI",
    hint: "Choose whose Foundry interface is covered by the transition. The pause display always remains visible above the transition.",
    scope: "world",
    config: false,
    type: String,
    choices: {
      [HIDE_PLAYERS]: "Players Only",
      [HIDE_ALL]: "All",
      [HIDE_NONE]: "None"
    },
    default: DEFAULT_PROFILE_SETTINGS.hideUi
  });

  game.settings.register(MODULE_ID, "showPauseComposition", {
    name: "Show Pause Composition",
    hint: "Show the configured Alternative Pause image and text during Fade Through Black even when the game is not paused. The composition appears only after the OUT fade has reached black, then disappears together with the IN reveal. It is displayed above the transition and Foundry UI.",
    scope: "world",
    config: false,
    type: Boolean,
    default: false
  });

  // Legacy compatibility only. The compact UI now exposes independent transfer flags.
  game.settings.register(MODULE_ID, "transferBackground", {
    name: "Transfer Background", scope: "world", config: false, type: Boolean, default: DEFAULT_PROFILE_SETTINGS.transferBackground
  });
  game.settings.register(MODULE_ID, "transferText", {
    name: "Transfer Text", scope: "world", config: false, type: Boolean, default: DEFAULT_PROFILE_SETTINGS.transferText
  });
  game.settings.register(MODULE_ID, "transferTextBackground", {
    name: "Transfer Text Background", scope: "world", config: false, type: Boolean, default: DEFAULT_PROFILE_SETTINGS.transferTextBackground
  });
  game.settings.register(MODULE_ID, "transferMainMedia", {
    name: "Transfer Main Media", scope: "world", config: false, type: Boolean, default: DEFAULT_PROFILE_SETTINGS.transferMainMedia
  });
  game.settings.register(MODULE_ID, "transferBackgroundImage", {
    name: "Transfer Background Image", scope: "world", config: false, type: Boolean, default: DEFAULT_PROFILE_SETTINGS.transferBackgroundImage
  });
  game.settings.register(MODULE_ID, "transferSettingsMigration", {
    name: "Transfer settings migration", scope: "world", config: false, type: Boolean, default: false
  });

  game.settings.register(MODULE_ID, "syncAlternativePauseAnimations", {
    name: "Sync with Pause", scope: "world", config: false, type: Boolean, default: DEFAULT_PROFILE_SETTINGS.syncAlternativePauseAnimations
  });
  game.settings.register(MODULE_ID, "pauseCompositionAnimation", {
    name: "Pause Animation", scope: "world", config: false, type: String,
    choices: { "": "", fade: "Fade", bounce: "Bounce", leftFade: "Left Fade" }, default: DEFAULT_PROFILE_SETTINGS.pauseCompositionAnimation
  });
  game.settings.register(MODULE_ID, "pauseCompositionDuration", {
    name: "Pause Duration", scope: "world", config: false, type: Number,
    range: { min: 0, max: 10, step: 0.1 }, default: DEFAULT_PROFILE_SETTINGS.pauseCompositionDuration
  });
  game.settings.register(MODULE_ID, "unpauseCompositionAnimation", {
    name: "Unpause Animation", scope: "world", config: false, type: String,
    choices: { "": "", fade: "Fade", leftFade: "Left Fade" }, default: DEFAULT_PROFILE_SETTINGS.unpauseCompositionAnimation
  });
  game.settings.register(MODULE_ID, "unpauseCompositionDuration", {
    name: "Unpause Duration", scope: "world", config: false, type: Number,
    range: { min: 0, max: 10, step: 0.1 }, default: DEFAULT_PROFILE_SETTINGS.unpauseCompositionDuration
  });

  game.settings.register(MODULE_ID, "transitionType", {
    name: "Transition type",
    hint: "Choose a Foundry scene transition or the custom Fade Through Black transition.",
    scope: "world",
    config: false,
    type: String,
    choices,
    default: DEFAULT_PROFILE_SETTINGS.transitionType
  });

  game.settings.register(MODULE_ID, "outTransition", {
    name: "Out transition",
    hint: "How the current scene leaves when Fade Through Black is selected.",
    scope: "world",
    config: false,
    type: String,
    choices: {
      [TRANSITION_NONE]: "None (cut to black)",
      [TRANSITION_FADE]: "Fade to Black"
    },
    default: DEFAULT_PROFILE_SETTINGS.outTransition
  });

  game.settings.register(MODULE_ID, "fadeOutDuration", {
    name: "Fade out duration",
    hint: "Seconds for the current scene to fade to black.",
    scope: "world",
    config: false,
    type: Number,
    range: { min: 0, max: 10, step: 0.1 },
    default: DEFAULT_PROFILE_SETTINGS.fadeOutDuration
  });

  game.settings.register(MODULE_ID, "inTransition", {
    name: "In transition",
    hint: "How the newly loaded scene appears when Fade Through Black is selected.",
    scope: "world",
    config: false,
    type: String,
    choices: {
      [TRANSITION_NONE]: "None (cut from black)",
      [TRANSITION_FADE]: "Fade from Black"
    },
    default: DEFAULT_PROFILE_SETTINGS.inTransition
  });

  game.settings.register(MODULE_ID, "fadeInDuration", {
    name: "Fade in duration",
    hint: "Seconds for the newly loaded scene to appear from black.",
    scope: "world",
    config: false,
    type: Number,
    range: { min: 0, max: 10, step: 0.1 },
    default: DEFAULT_PROFILE_SETTINGS.fadeInDuration
  });

  // Hidden world-level transport. Module sockets remain the low-latency path, but
  // this Setting gives us a second Foundry-native broadcast path for clients where
  // a module socket message is missed or never delivered.
  game.settings.register(MODULE_ID, SIGNAL_SETTING, {
    name: "Transition signal",
    hint: "Internal synchronization state.",
    scope: "world",
    config: false,
    type: String,
    default: "",
    onChange: value => handleSettingSignal(value)
  });

});

// Settings are registered during init, but the startup cover should only be
// primed when GST is actually enabled and the custom Fade Through Black mode
// is selected. This avoids a black flash for disabled/native-transition worlds.
Hooks.once("setup", () => {
  try {
    if (game.settings.get(MODULE_ID, "enabled")
      && game.settings.get(MODULE_ID, "transitionType") === CUSTOM_FADE_BLACK) {
      primeStartupOverlay();
    }
  } catch (error) {
    console.warn(`${MODULE_ID} | Could not evaluate startup transition settings`, error);
  }
});

Hooks.once("ready", () => {
  try {
    game.socket?.on(SOCKET_NAME, handleSocketMessage);
    installSceneActivationClassifier(markRecentActivation);
    installSceneViewWrapper();
    installSceneActivateWrapper();
    void migrateLegacyHideUiSetting();
    void migrateLegacyPauseCompositionSetting();
  } catch (error) {
    console.error(`${MODULE_ID} | Could not install Scene transition hooks`, error);
  } finally {
    // Even an unexpected installation error must not strand the startup cover.
    setTimeout(() => {
      void initializeStartupTransition().catch(error => {
        console.error(`${MODULE_ID} | Startup transition failed`, error);
        if (pendingTransition?.fallbackTimer) clearTimeout(pendingTransition.fallbackTimer);
        try {
          if (pendingTransition) cleanupPauseIntegration(pendingTransition);
        } catch (cleanupError) {
          console.warn(`${MODULE_ID} | Startup cleanup failed`, cleanupError);
        } finally {
          pendingTransition = null;
          const overlay = document.getElementById(OVERLAY_ID);
          if (overlay) {
            cancelOverlayAnimation();
            overlay.style.opacity = "0";
            overlay.style.display = "none";
            overlay.classList.remove("gst-startup-cover");
            setOverlayUiCoverage(overlay, false);
          }
        }
      });
    }, 0);
  }
});

// Each client completes its own IN transition only after its own Canvas is ready.
Hooks.on("canvasReady", async readyCanvas => {
  const sceneId = readyCanvas?.scene?.id ?? canvas?.scene?.id;
  startupCanvasReadySceneId = sceneId ?? startupCanvasReadySceneId;
  if (!pendingTransition) return;
  if (sceneId !== pendingTransition.targetSceneId) return;

  await finishLocalInTransition(pendingTransition.transactionId);
});

// Last-resort client-local fallback. canvasTearDown fires on every client and tells
// us which Scene is about to be drawn. Normally the socket or hidden world Setting
// has already started the OUT animation before this point. If neither transport
// reached a client, start the transition here so that client still remains covered
// during loading and gets the IN animation after canvasReady.
Hooks.on("canvasTearDown", (_currentCanvas, options = {}) => {
  const nextScene = options?.nextScene;
  if (!nextScene?.id) return;
  if (pendingTransition?.targetSceneId === nextScene.id) {
    // The authoritative transition already classified this activation. Consume
    // any one-shot marker so it cannot affect a later manual Scene switch.
    clearRecentActivation(nextScene.id);
    return;
  }
  const selection = getGlobalTransitionSelectionForScene(nextScene);
  if (selection?.kind !== "custom") return;

  const activationTarget = isRecentActivationTarget(nextScene.id);
  const trigger = activationTarget ? TRIGGER_ACTIVATE : TRIGGER_SWITCH;
  if (activationTarget) clearRecentActivation(nextScene.id);
  if (!shouldPlayForCurrentUser(trigger)) return;

  const fallbackMessage = buildTransitionMessage(
    nextScene.id,
    `fallback-${trigger}-${nextScene.id}-${Date.now()}`,
    trigger
  );
  void beginLocalTransition(fallbackMessage);
});

// If the world is paused or unpaused while a transition is running, keep the real
// Foundry pause composition in sync with the temporary loading composition. This
// lets a pause enabled mid-transition crossfade in cleanly as the Scene is revealed.
Hooks.on("pauseGame", paused => {
  const state = pendingTransition;
  if (!state) return;

  // Suspension ownership belongs to the GST transaction, not to the temporary
  // loading layer. During activation that layer can still be waiting for the GM
  // snapshot while the real Pause has already entered its handoff. Requiring
  // state.pauseLayer here could miss an Unpause and leave AP suspended for the
  // rest of the transition. Conversely, a Pause enabled mid-transition must be
  // frozen immediately even before the loading composition exists.
  if (paused) suspendAlternativePauseRuntime(state);
  else resumeAlternativePauseRuntime(state);
  if (state.pauseLayer) syncRealPauseForTransition(state, Boolean(paused));
});

Hooks.on("renderGamePause", () => {
  const state = pendingTransition;
  if (!state?.pauseLayer || !game.paused) return;
  // Apply the transition state synchronously to a freshly rendered #pause node.
  // Delaying this by a task allowed one visible frame of the real pause during hold.
  syncRealPauseForTransition(state, true);
});

function buildTransitionChoices() {
  const choices = {
    [CUSTOM_FADE_BLACK]: "Fade Through Black"
  };

  const transitions = CONFIG?.Canvas?.sceneTransitions ?? {};
  for (const [key, definition] of Object.entries(transitions)) {
    let label = definition?.label ?? definition?.id ?? key;
    try {
      label = game.i18n.localize(label);
    } catch (_err) {
      // Keep the raw label as a fallback.
    }
    choices[`native:${key}`] = label;
  }

  return choices;
}

function installSceneViewWrapper() {
  const SceneClass = foundry?.documents?.Scene;
  if (!SceneClass?.prototype?.view) {
    console.error(`${MODULE_ID} | Could not locate foundry.documents.Scene#view`);
    return;
  }

  if (SceneClass.prototype.view.__globalSceneTransitionsWrapped) return;

  originalSceneView = SceneClass.prototype.view;

  async function wrappedView(options = {}) {
    if (!game.settings.get(MODULE_ID, "enabled") || canvas?.scene?.id === this.id) {
      return originalSceneView.call(this, options);
    }

    // A core Scene.view invoked by the activation already owned by GST targets
    // the same pending Scene and belongs to that request. Any different target is
    // a newer user/API request and supersedes an older delayed custom view.
    const continuingActivation = pendingTransition?.targetSceneId === this.id
      && (pendingTransition.trigger === TRIGGER_ACTIVATE || isRecentActivationTarget(this.id));
    const requestSerial = continuingActivation ? viewRequestSerial : ++viewRequestSerial;

    const selection = getGlobalTransitionSelectionForScene(this, options?.transition?.type);
    if (!selection) {
      if (pendingTransition?.targetSceneId && pendingTransition.targetSceneId !== this.id) {
        await cancelLocalTransition(pendingTransition.transactionId, true);
      }
      return originalSceneView.call(this, options);
    }

    if (selection.kind === "native") {
      if (pendingTransition?.targetSceneId && pendingTransition.targetSceneId !== this.id) {
        await cancelLocalTransition(pendingTransition.transactionId, true);
      }
      return originalSceneView.call(this, withNativeViewTransition(options, selection.key));
    }

    const activationTarget = isRecentActivationTarget(this.id);
    const trigger = activationTarget ? TRIGGER_ACTIVATE : TRIGGER_SWITCH;

    // Keep the one-shot activation marker alive until the underlying Scene.view
    // has passed canvasTearDown. Clearing it before the core view call caused a
    // Players-Only activation on the GM to be reclassified by the local fallback
    // as a personal Switch. The marker is consumed in a finally block so it
    // cannot leak into a later manual switch.
    try {
      // If the activation workflow already started this exact transition, do not
      // add a second switch transition on top of it.
      if (pendingTransition?.targetSceneId === this.id) {
        if (!continuingActivation) {
          // A repeated personal view must not load the Canvas before OUT ends.
          // Only its newest caller may perform the underlying Scene.view.
          const existing = pendingTransition;
          await existing.outPromise;
          if (requestSerial !== viewRequestSerial || pendingTransition !== existing) return this;
        }
        return await originalSceneView.call(this, options);
      }

      if (!shouldPlayForCurrentUser(trigger)) {
        return await originalSceneView.call(this, options);
      }

      const transactionId = foundry.utils.randomID();
      const pauseTransfers = getPauseTransfers();
      // A personal Switch is local-only, so do not hold Scene.view while AP builds.
      // beginLocalTransition starts OUT immediately and compiles the snapshot in
      // parallel for the black hold.
      const message = buildTransitionMessage(this.id, transactionId, trigger, { pauseTransfers });
      await beginLocalTransition(message);

      // A newer Scene request may supersede this one while its OUT animation is
      // awaiting completion. Never let the stale API call load its old target
      // after the newer transaction has already taken ownership. Scene#view is
      // documented to resolve to the Scene, so resolve this superseded call with
      // its own Scene document without performing the obsolete view operation.
      if (requestSerial !== viewRequestSerial || pendingTransition?.transactionId !== transactionId) return this;

      try {
        return await originalSceneView.call(this, options);
      } catch (error) {
        await cancelLocalTransition(transactionId, true);
        throw error;
      }
    } finally {
      if (activationTarget) clearRecentActivation(this.id);
    }
  }

  wrappedView.__globalSceneTransitionsWrapped = true;
  wrappedView.__globalSceneTransitionsOriginal = originalSceneView;
  SceneClass.prototype.view = wrappedView;
}

function installSceneActivateWrapper() {
  const SceneClass = foundry?.documents?.Scene;
  if (!SceneClass?.prototype?.activate) {
    console.error(`${MODULE_ID} | Could not locate foundry.documents.Scene#activate`);
    return;
  }

  if (SceneClass.prototype.activate.__globalSceneTransitionsWrapped) return;

  originalSceneActivate = SceneClass.prototype.activate;

  async function wrappedActivate(options = {}) {
    if (!game.settings.get(MODULE_ID, "enabled")) {
      return originalSceneActivate.call(this, options);
    }

    // Every GM activation request supersedes any older custom activation still
    // waiting in its OUT phase, including a newer request which chooses a native
    // transition. This token prevents an older delayed call from activating its
    // Scene after the user has already requested another one.
    const requestSerial = game.user?.isGM ? ++activationRequestSerial : 0;

    // The authoritative activation request is performed by a GM. Players receive
    // the visual transition from the socket / world Setting / Canvas lifecycle.
    if (!game.user?.isGM) {
      return originalSceneActivate.call(this, options);
    }

    const requestedTransitionType = options?.viewOptions?.transition?.type
      ?? options?.updateData?.transition?.type;
    const selection = getGlobalTransitionSelectionForScene(this, requestedTransitionType);
    if (!selection) return originalSceneActivate.call(this, options);

    if (selection.kind === "custom") {
      return activateWithFadeThroughBlack.call(this, options, requestSerial);
    }

    if (selection.kind === "native") {
      return activateWithNativeTransition.call(this, options, selection.key);
    }

    return originalSceneActivate.call(this, options);
  }

  wrappedActivate.__globalSceneTransitionsWrapped = true;
  wrappedActivate.__globalSceneTransitionsOriginal = originalSceneActivate;
  SceneClass.prototype.activate = wrappedActivate;
}

async function activateWithNativeTransition(options, transitionKey) {
  const definition = CONFIG?.Canvas?.sceneTransitions?.[transitionKey];
  if (!definition) {
    ui.notifications?.warn(`screens&pause: transition '${transitionKey}' is not available.`);
    return originalSceneActivate.call(this, options);
  }

  const patchedOptions = {
    ...options,
    viewOptions: withNativeViewTransition(options?.viewOptions ?? {}, transitionKey)
  };
  try {
    const result = await originalSceneActivate.call(this, patchedOptions);
    clearRecentActivation(this.id);
    return result;
  } catch (error) {
    clearRecentActivation(this.id);
    throw error;
  }
}

async function activateWithFadeThroughBlack(options, requestSerial = 0) {
  const playMode = getPlayMode(TRIGGER_ACTIVATE);
  if (playMode === PLAY_NONE) {
    // Mark this as an activation before Foundry tears down the current Canvas.
    // _onActivate fires too late for the canvasTearDown fallback classifier.
    markRecentActivation(this.id);
    try {
      const result = await originalSceneActivate.call(this, options);
      clearRecentActivation(this.id);
      return result;
    } catch (error) {
      clearRecentActivation(this.id);
      throw error;
    }
  }

  const transactionId = foundry.utils.randomID();
  const pauseTransfers = getPauseTransfers();
  const snapshotCapable = hasPauseTransfers(pauseTransfers)
    && Boolean(getAlternativePauseApi()?.createCompositionSnapshot);
  const pauseSnapshotPromise = snapshotCapable
    ? createAlternativePauseTransitionSnapshot(pauseTransfers)
    : null;
  let snapshotDispatchOpen = true;
  const message = buildTransitionMessage(this.id, transactionId, TRIGGER_ACTIVATE, {
    pauseTransfers,
    pauseSnapshot: null,
    pauseSnapshotPending: snapshotCapable
  });

  // Start immediately on the activating client only if that client is included
  // by Play on Activate. Players-only mode deliberately skips the GM locally.
  const localOutPromise = shouldPlayForCurrentUser(TRIGGER_ACTIVATE)
    ? beginLocalTransition(message)
    : Promise.resolve();

  // Low-latency transport to the other clients.
  try {
    game.socket?.emit(SOCKET_NAME, message);
  } catch (error) {
    console.warn(`${MODULE_ID} | Module socket emit failed`, error);
  }

  // Snapshot compilation is deliberately not awaited. OUT begins immediately;
  // the transaction-scoped render plan is delivered while the screen is fading.
  if (pauseSnapshotPromise) {
    void pauseSnapshotPromise.then(async snapshot => {
      if (!snapshotDispatchOpen || (requestSerial && requestSerial !== activationRequestSerial)) return;
      const snapshotMessage = {
        action: "alternative-pause-snapshot",
        transactionId,
        targetSceneId: this.id,
        trigger: TRIGGER_ACTIVATE,
        transitionOrder: message.transitionOrder,
        pauseSnapshot: snapshot ?? null,
        emittedAt: synchronizedNow()
      };
      handleSocketMessage(snapshotMessage);
      try {
        game.socket?.emit(SOCKET_NAME, snapshotMessage);
      } catch (error) {
        console.warn(`${MODULE_ID} | Alternative Pause snapshot emit failed`, error);
      }
      // Mirror the transaction-scoped AP snapshot through the same reliable
      // Foundry Setting transport as the begin/complete packets. A client which
      // misses the low-latency module socket must still receive the GM-resolved
      // folder manifest instead of falling back to a Player-side FilePicker browse.
      try {
        if (!snapshotDispatchOpen || (requestSerial && requestSerial !== activationRequestSerial)) return;
        await game.settings.set(MODULE_ID, SIGNAL_SETTING, JSON.stringify(snapshotMessage));
      } catch (error) {
        console.warn(`${MODULE_ID} | Could not write Alternative Pause snapshot signal Setting`, error);
      }
    }).catch(error => {
      console.warn(`${MODULE_ID} | Could not dispatch Pause snapshot`, error);
    });
  }

  // Reliable secondary transport using a hidden world Setting. The activation is
  // not sent until this server round-trip has completed and the GM is fully black.
  // This gives remote clients the entire fade-out interval to process the signal.
  let settingSignalPromise = Promise.resolve();
  try {
    settingSignalPromise = game.settings.set(MODULE_ID, SIGNAL_SETTING, JSON.stringify({
      ...message,
      emittedAt: synchronizedNow()
    }));
  } catch (error) {
    console.warn(`${MODULE_ID} | Could not write transition signal Setting`, error);
  }

  // Even when the activating GM is excluded (Players Only), wait long enough
  // for remote players to complete the OUT fade before the Scene actually changes.
  const audienceOutWait = (message.outTransition === TRANSITION_FADE)
    ? wait(message.fadeOutMs)
    : Promise.resolve();

  await Promise.allSettled([localOutPromise, settingSignalPromise, audienceOutWait]);

  // A later activation request won while this one was waiting for OUT. Do not
  // commit the obsolete Scene activation. Remote clients either already adopted
  // the newer transaction or will ignore this cancellation by transaction ID.
  if (requestSerial && requestSerial !== activationRequestSerial) {
    snapshotDispatchOpen = false;
    const cancelMessage = {
      action: "cancel-transition",
      transactionId,
      targetSceneId: this.id,
      transitionOrder: message.transitionOrder,
      emittedAt: synchronizedNow()
    };
    await cancelLocalTransition(transactionId, true);
    try { game.socket?.emit(SOCKET_NAME, cancelMessage); } catch (_) {}
    try { await game.settings.set(MODULE_ID, SIGNAL_SETTING, JSON.stringify(cancelMessage)); } catch (_) {}
    clearRecentActivation(this.id);
    return this;
  }

  try {
    // Mark the target before Foundry starts tearing down the current Canvas.
    // Otherwise canvasTearDown can misclassify a Players-Only activation as a
    // personal Switch on the activating GM and start an unwanted local fallback.
    markRecentActivation(this.id);
    const result = await originalSceneActivate.call(this, options);

    // If a client was already viewing the Scene which was just activated, Foundry
    // may not redraw the Canvas and therefore no canvasReady hook will fire. Send a
    // separate completion signal after activation succeeds so those clients can
    // reveal immediately, while clients which are still loading keep waiting for
    // their own canvasReady.
    const completeMessage = {
      action: "complete-activation",
      transactionId,
      targetSceneId: this.id,
      trigger: TRIGGER_ACTIVATE,
      transitionOrder: message.transitionOrder,
      emittedAt: synchronizedNow()
    };

    handleSocketMessage(completeMessage);

    try {
      game.socket?.emit(SOCKET_NAME, completeMessage);
    } catch (error) {
      console.warn(`${MODULE_ID} | Module socket activation-complete emit failed`, error);
    }

    try {
      await game.settings.set(MODULE_ID, SIGNAL_SETTING, JSON.stringify(completeMessage));
    } catch (error) {
      console.warn(`${MODULE_ID} | Could not write activation-complete signal Setting`, error);
    }

    clearRecentActivation(this.id);
    return result;
  } catch (error) {
    snapshotDispatchOpen = false;
    clearRecentActivation(this.id);
    const cancelMessage = {
      action: "cancel-transition",
      transactionId,
      targetSceneId: this.id,
      transitionOrder: message.transitionOrder,
      emittedAt: synchronizedNow()
    };

    await cancelLocalTransition(transactionId, true);

    try {
      game.socket?.emit(SOCKET_NAME, cancelMessage);
    } catch (_err) {
      // The Setting fallback below is sufficient.
    }

    try {
      await game.settings.set(MODULE_ID, SIGNAL_SETTING, JSON.stringify(cancelMessage));
    } catch (_err) {
      // Nothing else to do; the safety timer will recover remote clients.
    }

    throw error;
  }
}

function buildTransitionMessage(
  targetSceneId,
  transactionId = foundry.utils.randomID(),
  trigger = TRIGGER_ACTIVATE,
  { pauseTransfers = null, pauseSnapshot = null, pauseSnapshotPending = false } = {}
) {
  return {
    action: "begin-fade-through-black",
    transactionId,
    transitionOrder: nextTransitionOrder(),
    targetSceneId,
    trigger,
    outTransition: game.settings.get(MODULE_ID, "outTransition"),
    fadeOutMs: secondsToMs(game.settings.get(MODULE_ID, "fadeOutDuration")),
    inTransition: game.settings.get(MODULE_ID, "inTransition"),
    fadeInMs: secondsToMs(game.settings.get(MODULE_ID, "fadeInDuration")),
    pauseTransfers: normalizePauseTransfers(pauseTransfers ?? getPauseTransfers()),
    // v0.2.19+: the activating client compiles Alternative Pause once. Remote
    // clients render this exact lightweight snapshot instead of independently
    // choosing random text/media while the scene is already transitioning.
    pauseSnapshot: pauseSnapshot ?? null,
    pauseSnapshotPending: Boolean(pauseSnapshotPending)
  };
}

function handleSocketMessage(message) {
  if (!message || typeof message !== "object") return;

  if (message.action === "begin-fade-through-black") {
    const trigger = normalizeTrigger(message.trigger);
    if (!shouldPlayForCurrentUser(trigger)) return;
    const fallback = isFallbackTransactionId(message.transactionId);
    const order = Math.max(0, Number(message.transitionOrder) || 0);
    if (!fallback && order > 0) {
      // Socket and world-Setting transports can complete out of order. Keep a
      // client-local high-water mark so an older persisted begin packet cannot
      // resurrect Scene B after a newer Scene C transaction has already won.
      if (order < lastAuthoritativeTransitionOrderSeen) return;
      lastAuthoritativeTransitionOrderSeen = Math.max(lastAuthoritativeTransitionOrderSeen, order);
    }
    void beginLocalTransition({ ...message, trigger });
    return;
  }

  if (message.action === "alternative-pause-snapshot") {
    receiveAlternativePauseSnapshot(message);
    return;
  }

  if (message.action === "complete-activation") {
    earlyPauseSnapshots.delete(message.transactionId);
    void completeLocalActivation(message);
    return;
  }

  if (message.action === "cancel-transition") {
    earlyPauseSnapshots.delete(message.transactionId);
    void cancelLocalTransition(message.transactionId, true);
  }
}

function receiveAlternativePauseSnapshot(message) {
  if (!message?.transactionId) return;
  if (Number(message.transitionOrder) > 0
    && Number(message.transitionOrder) < lastAuthoritativeTransitionOrderSeen) return;
  const trigger = normalizeTrigger(message?.trigger);
  if (!shouldPlayForCurrentUser(trigger)) return;

  const state = pendingTransition;
  if (!state || state.transactionId !== message.transactionId) {
    const now = Date.now();
    for (const [id, queued] of earlyPauseSnapshots) {
      if ((now - Number(queued?.receivedAt || 0)) > 30000) earlyPauseSnapshots.delete(id);
    }
    earlyPauseSnapshots.set(message.transactionId, {
      pauseSnapshot: message.pauseSnapshot ?? null,
      receivedAt: now
    });
    const id = message.transactionId;
    setTimeout(() => {
      if (earlyPauseSnapshots.get(id)?.receivedAt === now) earlyPauseSnapshots.delete(id);
    }, 30000);
    return;
  }

  // A snapshot which arrives after IN has started is no longer useful and must
  // not create a new top-level layer over the revealed Scene.
  if (state.finishing || state.phase === "in") return;

  // The GM packet is authoritative even if a last-resort Player-local fallback
  // snapshot started compiling during HOLD. Invalidate that Promise and replace
  // any not-yet-revealed local layer with the transaction-scoped GM snapshot.
  state.pauseSnapshotGeneration = (state.pauseSnapshotGeneration ?? 0) + 1;
  state.pauseSnapshotPending = false;
  state.pauseSnapshotResolved = true;
  state.pauseSnapshotFailed = !message.pauseSnapshot;
  state.pauseSnapshot = message.pauseSnapshot ?? null;
  state.pauseSnapshotPromise = null;

  if (state.pauseLayer && !state.pauseLayerRevealStarted) {
    const api = getAlternativePauseApi();
    try { api?.hideTransitionComposition?.(); } catch (_) { try { state.pauseLayer.remove(); } catch (_) {} }
    state.pauseLayer = null;
    state.pauseReadyPromise = null;
    state.pauseInPromise = null;
  } else if (state.pauseLayer) {
    // Once the atomic loading-composition entrance has started, replacing it would
    // create a mid-animation visual jump. Keep that visible instance instead.
    return;
  }
  preparePauseIntegration(state);
}

function handleSettingSignal(value) {
  if (!value || typeof value !== "string") return;

  let message;
  try {
    message = JSON.parse(value);
  } catch (_err) {
    return;
  }

  if (!message || typeof message !== "object") return;

  // Do not replay stale persisted signals after a reconnect/reload.
  if (message.emittedAt && Math.abs(synchronizedNow() - Number(message.emittedAt)) > 30000) return;

  handleSocketMessage(message);
}


function primeStartupOverlay() {
  if (startupOverlayPrimed) return;
  startupOverlayPrimed = true;
  try {
    const overlay = getOverlay();
    // Startup is deliberately full-screen and above the Foundry UI. Its job is
    // to prevent partially initialized Canvas/UI/pause elements from flashing
    // before the first client-local Scene frame is ready.
    overlay.classList.add("gst-startup-cover");
    overlay.style.display = "block";
    overlay.style.opacity = "1";
  } catch (error) {
    console.warn(`${MODULE_ID} | Could not prime startup blackout`, error);
  }
}

async function initializeStartupTransition() {
  if (startupInitialized) return;
  startupInitialized = true;

  const overlay = getOverlay();
  const enabled = Boolean(game.settings.get(MODULE_ID, "enabled"));
  const selected = game.settings.get(MODULE_ID, "transitionType");
  if (!enabled || selected !== CUSTOM_FADE_BLACK) {
    overlay.classList.remove("gst-startup-cover");
    overlay.style.opacity = "0";
    overlay.style.display = "none";
    return;
  }

  // If an actual Scene transition already superseded startup, let it own the overlay.
  if (pendingTransition) {
    overlay.classList.remove("gst-startup-cover");
    return;
  }

  const targetSceneId = canvas?.scene?.id ?? game.scenes?.active?.id ?? game.user?.viewedScene ?? null;
  if (!targetSceneId) {
    overlay.classList.remove("gst-startup-cover");
    overlay.style.opacity = "0";
    overlay.style.display = "none";
    return;
  }

  // The Pause API is published synchronously at the start of its ready hook.
  // A real Scene transition can still start before this deferred task runs.
  if (pendingTransition) {
    overlay.classList.remove("gst-startup-cover");
    return;
  }

  const transactionId = `startup-${game.user?.id ?? "user"}-${Date.now()}`;
  const state = {
    transactionId,
    targetSceneId,
    trigger: "startup",
    outTransition: TRANSITION_NONE,
    fadeOutMs: 0,
    inTransition: game.settings.get(MODULE_ID, "inTransition") ?? TRANSITION_FADE,
    fadeInMs: Math.max(0, Number(game.settings.get(MODULE_ID, "fadeInDuration")) || 0) * 1000,
    hideUi: true,
    pauseTransfers: normalizePauseTransfers(getPauseTransfers()),
    pauseSnapshot: null,
    pauseSnapshotPending: false,
    pauseSnapshotResolved: false,
    pauseSnapshotFailed: false,
    pauseSnapshotPromise: null,
    pauseSnapshotGeneration: 0,
    pauseAnimations: getPauseCompositionAnimationSettings(),
    pauseLayer: null,
    pauseReadyPromise: null,
    pauseInPromise: null,
    pauseLayerRevealStarted: false,
    alternativePauseRuntimeSuspended: false,
    raisedRealPause: false,
    realPauseElement: null,
    realPauseRestore: null,
    realPauseAnimation: null,
    realPauseHandoff: false,
    phase: "hold",
    outPromise: Promise.resolve(),
    finishing: false,
    fallbackTimer: null,
    forceImmediateRequested: false,
    forceRevealPromise: null,
    forceRevealResolve: null,
    startup: true
  };
  initializeForceRevealGate(state);

  pendingTransition = state;
  setOverlayUiCoverage(overlay, true);
  overlay.classList.add("gst-startup-cover");
  overlay.style.display = "block";
  overlay.style.opacity = "1";

  preparePauseIntegration(state);
  if (state.pauseLayer && !state.pauseInPromise) state.pauseInPromise = revealPauseLayerWhenReady(state);

  state.fallbackTimer = setTimeout(() => {
    if (pendingTransition?.transactionId === transactionId) {
      console.warn(`${MODULE_ID} | Startup Scene did not become ready in time; revealing as a fallback.`);
      void finishLocalInTransition(transactionId, true);
    }
  }, 120000);

  // canvasReady can occur before our deferred ready task on a fast client. In
  // that case canvas.ready/recorded scene tells us the first complete frame is
  // already available and the normal IN phase may start immediately.
  const readySceneId = canvas?.ready ? (canvas?.scene?.id ?? targetSceneId) : startupCanvasReadySceneId;
  if (readySceneId === targetSceneId) void finishLocalInTransition(transactionId);
}


function initializeForceRevealGate(state) {
  if (!state || state.forceRevealPromise) return;
  state.forceRevealPromise = new Promise(resolve => {
    state.forceRevealResolve = resolve;
  });
}

function requestImmediateReveal(state) {
  if (!state) return;
  state.forceImmediateRequested = true;
  try { state.forceRevealResolve?.(); } catch (_) {}
}

async function waitForTransitionStep(state, promise) {
  if (!promise || state?.forceImmediateRequested) return;
  initializeForceRevealGate(state);
  await Promise.race([
    Promise.resolve(promise).catch(() => {}),
    state.forceRevealPromise
  ]);
}

function beginLocalTransition({
  transactionId,
  targetSceneId,
  trigger = TRIGGER_ACTIVATE,
  transitionOrder = 0,
  outTransition,
  fadeOutMs,
  inTransition,
  fadeInMs,
  pauseTransfers = null,
  pauseSnapshot = null,
  pauseSnapshotPending = false
}) {
  if (!transactionId || !targetSceneId) return Promise.resolve();
  trigger = normalizeTrigger(trigger);
  if (!shouldPlayForCurrentUser(trigger)) return Promise.resolve();

  // The same transition can arrive over both the module socket and the hidden
  // Setting. Treat it idempotently instead of restarting the animation.
  if (pendingTransition?.transactionId === transactionId) {
    return pendingTransition.outPromise ?? Promise.resolve();
  }

  // Distinct transactions for the same Scene must not share the old ID: the old
  // cancellation and the new completion would otherwise target different states.
  // Adopt a newer transaction in-place to preserve the current blackout frame.
  if (pendingTransition?.targetSceneId === targetSceneId && !pendingTransition.finishing) {
    const replacingFallback = isFallbackTransactionId(pendingTransition.transactionId)
      && !isFallbackTransactionId(transactionId);
    const newerOrder = Number(transitionOrder) > Number(pendingTransition.transitionOrder || 0);
    if (replacingFallback || (!isFallbackTransactionId(transactionId) && newerOrder)) {
      return adoptAuthoritativeTransition(pendingTransition, {
        transactionId, targetSceneId, trigger, transitionOrder, outTransition, fadeOutMs, inTransition, fadeInMs,
        pauseTransfers, pauseSnapshot, pauseSnapshotPending
      });
    }
    return pendingTransition.outPromise ?? Promise.resolve();
  }

  // Supersede any genuinely older transition on this client. Preserve the
  // *rendered* blackout level before cancelling its WAAPI animation. Otherwise
  // a rapid B -> C transition resets the overlay to transparent and visibly
  // flashes the old Scene before starting C's fade from zero again.
  const overlay = getOverlay();
  const carriedOutOpacity = pendingTransition
    ? readRenderedOpacity(overlay, Number.parseFloat(overlay.style.opacity) || 0)
    : 0;
  if (pendingTransition?.fallbackTimer) clearTimeout(pendingTransition.fallbackTimer);
  if (pendingTransition) cleanupPauseIntegration(pendingTransition);
  cancelOverlayAnimation();

  const earlySnapshot = earlyPauseSnapshots.get(transactionId) ?? null;
  if (earlySnapshot) earlyPauseSnapshots.delete(transactionId);

  const state = {
    transactionId,
    targetSceneId,
    trigger,
    transitionOrder: Math.max(0, Number(transitionOrder) || 0),
    outTransition: outTransition ?? TRANSITION_FADE,
    fadeOutMs: Math.max(0, Number(fadeOutMs) || 0),
    inTransition: inTransition ?? TRANSITION_FADE,
    fadeInMs: Math.max(0, Number(fadeInMs) || 0),
    hideUi: shouldHideUiForCurrentUser(),
    pauseTransfers: normalizePauseTransfers(pauseTransfers),
    pauseSnapshot: earlySnapshot?.pauseSnapshot ?? pauseSnapshot ?? null,
    pauseSnapshotPending: earlySnapshot ? false : Boolean(pauseSnapshotPending),
    pauseSnapshotResolved: Boolean(earlySnapshot || pauseSnapshot),
    pauseSnapshotFailed: Boolean(earlySnapshot && !earlySnapshot.pauseSnapshot),
    pauseSnapshotPromise: null,
    pauseSnapshotGeneration: 0,
    pauseAnimations: getPauseCompositionAnimationSettings(),
    pauseLayer: null,
    pauseReadyPromise: null,
    pauseInPromise: null,
    pauseLayerRevealStarted: false,
    alternativePauseRuntimeSuspended: false,
    raisedRealPause: false,
    realPauseElement: null,
    realPauseRestore: null,
    realPauseAnimation: null,
    realPauseHandoff: false,
    // A replacement transaction may begin while the previous blackout is
    // already partly (or fully) visible. Continue from that exact visual level.
    outStartOpacity: clamp01(carriedOutOpacity),
    phase: "out",
    outPromise: null,
    finishing: false,
    fallbackTimer: null,
    forceImmediateRequested: false,
    forceRevealPromise: null,
    forceRevealResolve: null
  };
  initializeForceRevealGate(state);

  pendingTransition = state;
  setOverlayUiCoverage(overlay, state.hideUi);
  overlay.style.display = "block";
  overlay.style.opacity = String(state.outStartOpacity);

  preparePauseIntegration(state);
  state.outPromise = runOutTransition(state);

  // Safety valve only. Under normal operation black remains for however long this
  // individual client takes to load, then its own canvasReady starts the IN phase.
  armTransitionSafetyTimer(state);

  return state.outPromise;
}

function isFallbackTransactionId(transactionId) {
  return String(transactionId ?? "").startsWith("fallback-");
}

function armTransitionSafetyTimer(state) {
  if (!state) return;
  if (state.fallbackTimer) clearTimeout(state.fallbackTimer);
  const transactionId = state.transactionId;
  state.fallbackTimer = setTimeout(() => {
    if (pendingTransition?.transactionId === transactionId) {
      console.warn(`${MODULE_ID} | Scene did not become ready in time; revealing as a fallback.`);
      void finishLocalInTransition(transactionId, true);
    }
  }, 120000);
}

function adoptAuthoritativeTransition(state, incoming) {
  if (!state || pendingTransition !== state) return Promise.resolve();
  const oldTransactionId = state.transactionId;
  const earlySnapshot = earlyPauseSnapshots.get(incoming.transactionId) ?? null;
  if (earlySnapshot) earlyPauseSnapshots.delete(incoming.transactionId);
  earlyPauseSnapshots.delete(oldTransactionId);

  // Invalidate any Player-local snapshot compilation started by the fallback.
  // Its Promise cannot be cancelled, so a generation token prevents it from
  // mutating this now-authoritative transaction when it eventually resolves.
  state.pauseSnapshotGeneration = (state.pauseSnapshotGeneration ?? 0) + 1;
  state.pauseSnapshotPromise = null;

  state.transactionId = incoming.transactionId;
  state.trigger = normalizeTrigger(incoming.trigger);
  state.transitionOrder = Math.max(0, Number(incoming.transitionOrder) || state.transitionOrder || 0);
  state.outTransition = incoming.outTransition ?? state.outTransition;
  state.fadeOutMs = Math.max(0, Number(incoming.fadeOutMs ?? state.fadeOutMs) || 0);
  state.inTransition = incoming.inTransition ?? state.inTransition;
  state.fadeInMs = Math.max(0, Number(incoming.fadeInMs ?? state.fadeInMs) || 0);
  state.pauseTransfers = normalizePauseTransfers(incoming.pauseTransfers ?? state.pauseTransfers);

  const authoritativeSnapshot = earlySnapshot?.pauseSnapshot ?? incoming.pauseSnapshot ?? null;
  if (authoritativeSnapshot) {
    state.pauseSnapshot = authoritativeSnapshot;
    state.pauseSnapshotPending = false;
    state.pauseSnapshotResolved = true;
    state.pauseSnapshotFailed = false;
  } else {
    state.pauseSnapshot = null;
    state.pauseSnapshotPending = Boolean(incoming.pauseSnapshotPending);
    state.pauseSnapshotResolved = Boolean(earlySnapshot);
    state.pauseSnapshotFailed = Boolean(earlySnapshot && !earlySnapshot.pauseSnapshot);
  }

  // A local fallback composition may already have been built from a client browse.
  // Remove it before adopting an authoritative snapshot so every client displays
  // the exact GM-resolved manifest/selection. The black overlay remains in place.
  if (state.pauseLayer) {
    const api = getAlternativePauseApi();
    try { api?.hideTransitionComposition?.(); } catch (_) { try { state.pauseLayer.remove(); } catch (_) {} }
    state.pauseLayer = null;
    state.pauseReadyPromise = null;
    state.pauseInPromise = null;
    state.pauseLayerRevealStarted = false;
  }

  armTransitionSafetyTimer(state);
  preparePauseIntegration(state);
  if (state.phase === "hold" && state.pauseLayer && !state.pauseInPromise) {
    state.pauseInPromise = revealPauseLayerWhenReady(state);
  }
  return state.outPromise ?? Promise.resolve();
}

async function runOutTransition(state) {
  const overlay = getOverlay();

  // The temporary loading composition is intentionally absent during the first
  // fade. A real active Pause is handed back to Alternative Pause so its own
  // configured exit animation runs while GST darkens the Scene. AP freezes its
  // internal playlist/media clocks for this handoff instead of consuming them
  // invisibly during scene loading.
  if (state.pauseLayer) state.pauseLayer.style.opacity = "0";

  const realPause = game.paused ? prepareRealPauseForCrossfade(state) : null;
  const useRuntimeHandoff = canUseAlternativePauseRuntimeHandoff(realPause, "exit");
  if (realPause) {
    cancelRealPauseAnimation(state);
    releaseRealPauseVisibility(realPause);
    realPause.style.opacity = "1";
  }

  const pauseExitPromise = useRuntimeHandoff
    ? playAlternativePauseRuntimeHandoffExit(state, realPause)
    : Promise.resolve(false);

  const outStartOpacity = clamp01(state.outStartOpacity ?? 0);
  const remainingOutMs = Math.max(0, Math.round(state.fadeOutMs * (1 - outStartOpacity)));

  if (state.outTransition === TRANSITION_NONE || remainingOutMs <= 0) {
    cancelOverlayAnimation();
    overlay.style.opacity = "1";
    if (useRuntimeHandoff) await pauseExitPromise;
    if (pendingTransition?.transactionId !== state.transactionId || state.forceImmediateRequested) return;
    if (realPause) forceHideRealPause(realPause);
  } else {
    const pairs = [
      { element: overlay, from: outStartOpacity, to: 1 },
      ...(!useRuntimeHandoff && realPause ? [{ element: realPause, from: 1, to: 0 }] : [])
    ];

    await Promise.all([animateOpacityPairs(pairs, remainingOutMs), pauseExitPromise]);
    if (pendingTransition?.transactionId !== state.transactionId || state.forceImmediateRequested) return;
    overlay.style.opacity = "1";
    if (realPause) forceHideRealPause(realPause);
  }

  // If AP did not provide its handoff API (or this is Foundry's native Pause),
  // acquire ordinary suspension only after the visible OUT phase has finished.
  if (game.paused && !useRuntimeHandoff) suspendAlternativePauseRuntime(state);

  state.phase = "hold";

  // If the GM packet was missed or compilation is still unusually slow, begin a
  // client-local snapshot now. The Scene transition itself never waits for it.
  if (state.pauseSnapshotPending && pendingTransition?.transactionId === state.transactionId) {
    state.pauseSnapshotPending = false;
    preparePauseIntegration(state);
  }

  if (state.pauseLayer && !state.pauseInPromise && pendingTransition?.transactionId === state.transactionId) {
    state.pauseInPromise = revealPauseLayerWhenReady(state);
  }
}

async function finishLocalInTransition(transactionId, forceImmediate = false) {
  const state = pendingTransition;
  if (!state || state.transactionId !== transactionId) return;

  // A safety reveal must also release an already-running finisher which may be
  // blocked on a media/image readiness Promise. Previously the 120s fallback
  // called this function while state.finishing was true and simply returned,
  // allowing the client to remain black forever.
  if (forceImmediate) requestImmediateReveal(state);
  if (state.finishing) return;
  state.finishing = true;

  try {
    await waitForTransitionStep(state, state.outPromise);
    // A fast local canvas can finish before the media list has even resolved.
    // Wait for the local snapshot first, then the entrance it creates.
    await waitForTransitionStep(state, state.pauseSnapshotPromise);
    await waitForTransitionStep(state, state.pauseInPromise);

    if (!pendingTransition || pendingTransition.transactionId !== transactionId) return;

    // Keep black across a pair of browser paints after canvasReady so the completed
    // Scene frame is already present behind the overlay before it is revealed.
    await nextAnimationFrame();
    await nextAnimationFrame();

    if (!pendingTransition || pendingTransition.transactionId !== transactionId) return;

    const overlay = getOverlay();
    const immediate = forceImmediate || state.forceImmediateRequested;
    const realPause = game.paused ? prepareRealPauseForCrossfade(state) : null;
    const useRuntimeHandoff = canUseAlternativePauseRuntimeHandoff(realPause, "entrance");

    state.phase = "in";
    overlay.style.display = "block";
    overlay.style.opacity = "1";
    if (realPause) {
      cancelRealPauseAnimation(state);
      releaseRealPauseVisibility(realPause);
      if (!useRuntimeHandoff) realPause.style.opacity = "0";
    }

    const pauseExitPromise = state.pauseLayer
      ? hidePauseLayerWithConfiguredAnimation(state, immediate)
      : Promise.resolve();
    const realPauseEntrancePromise = useRuntimeHandoff
      ? playAlternativePauseRuntimeHandoffEntrance(state, realPause, immediate)
      : Promise.resolve(false);
    const duration = immediate ? 0 : state.fadeInMs;
    let inWork;
    if (immediate || state.inTransition === TRANSITION_NONE || duration <= 0) {
      cancelOverlayAnimation();
      overlay.style.opacity = "0";
      if (realPause && !useRuntimeHandoff) realPause.style.opacity = "1";
      inWork = Promise.all([pauseExitPromise, realPauseEntrancePromise]);
    } else {
      // Scene reveal keeps GST's own Fade Through Black timing. The temporary AP
      // loading composition exits while the real paused composition, when present,
      // performs AP's own entrance lifecycle instead of a GST-only opacity copy.
      inWork = Promise.all([
        animateOpacityPairs([
          { element: overlay, from: 1, to: 0 },
          ...(!useRuntimeHandoff && realPause ? [{ element: realPause, from: 0, to: 1 }] : [])
        ], duration),
        pauseExitPromise,
        realPauseEntrancePromise
      ]);
    }
    await waitForTransitionStep(state, inWork);

    // The 120s safety valve must be able to reveal a client even if an animation
    // Promise itself is stuck/throttled. Once force is requested, make blackness
    // impossible regardless of what the abandoned async work eventually does.
    if (state.forceImmediateRequested) {
      cancelOverlayAnimation();
      overlay.style.opacity = "0";
      if (state.pauseLayer) state.pauseLayer.style.opacity = "0";
      if (realPause && !useRuntimeHandoff) realPause.style.opacity = "1";
      if (game.paused) resumeAlternativePauseRuntime(state);
    }

    if (!pendingTransition || pendingTransition.transactionId !== transactionId) return;

    if (state.fallbackTimer) clearTimeout(state.fallbackTimer);
    pendingTransition = null;
    cancelOverlayAnimation();
    overlay.style.opacity = "0";
    overlay.style.display = "none";
    overlay.classList.remove("gst-startup-cover");
    setOverlayUiCoverage(overlay, false);
    cleanupPauseIntegration(state);
  } finally {
    if (pendingTransition?.transactionId === transactionId) {
      pendingTransition.finishing = false;
    }
  }
}

/**
 * Complete a local activation transition after Foundry reports activation.
 * @param {{transactionId?: string, targetSceneId?: string, trigger?: string}} [options]
 */
async function completeLocalActivation(options = {}) {
  let { transactionId, targetSceneId, trigger = TRIGGER_ACTIVATE } = options;
  trigger = normalizeTrigger(trigger);
  if (trigger !== TRIGGER_ACTIVATE) return;
  if (!shouldPlayForCurrentUser(TRIGGER_ACTIVATE)) return;

  const state = pendingTransition;
  if (!state) return;
  if (state.transactionId !== transactionId) return;
  if (state.targetSceneId !== targetSceneId) return;

  // A client which was already viewing the activated Scene will not necessarily
  // receive a new canvasReady event. In that case activation completion is enough
  // to begin the IN transition. Clients which are changing Scenes remain black
  // until their own canvasReady fires.
  if (canvas?.scene?.id === targetSceneId && canvas?.ready) {
    await finishLocalInTransition(transactionId);
  }
}

async function cancelLocalTransition(transactionId, immediate = false) {
  const state = pendingTransition;
  if (!state || state.transactionId !== transactionId) return;

  if (state.fallbackTimer) clearTimeout(state.fallbackTimer);
  const overlay = getOverlay();

  if (immediate) {
    pendingTransition = null;
    cancelOverlayAnimation();
    overlay.style.opacity = "0";
    overlay.style.display = "none";
    overlay.classList.remove("gst-startup-cover");
    setOverlayUiCoverage(overlay, false);
    cleanupPauseIntegration(state);
    return;
  }

  await finishLocalInTransition(transactionId, true);
}

async function animateOpacityPairs(pairs, duration) {
  cancelOverlayAnimation();
  const validPairs = pairs.filter(pair => pair?.element);

  for (const { element, from } of validPairs) {
    element.style.opacity = String(from);
  }

  if (duration <= 0) {
    for (const { element, to } of validPairs) element.style.opacity = String(to);
    return;
  }

  const animations = validPairs.map(({ element, from, to }) => element.animate(
    [{ opacity: from }, { opacity: to }],
    {
      duration,
      easing: "ease-in-out",
      fill: "forwards"
    }
  ));

  overlayAnimations = animations;
  await Promise.allSettled(animations.map(animation => animation.finished));

  if (overlayAnimations === animations) {
    validPairs.forEach(({ element, to }) => { element.style.opacity = String(to); });
    for (const animation of animations) {
      try { animation.cancel(); } catch (_) {}
    }
    overlayAnimations = [];
  }
}

async function animatePauseLayerOpacity(element, from, to, duration) {
  if (!element) return;
  element.style.opacity = String(from);

  if (duration <= 0) {
    element.style.opacity = String(to);
    return;
  }

  const animation = element.animate(
    [{ opacity: from }, { opacity: to }],
    {
      duration,
      easing: "ease-in-out",
      fill: "forwards"
    }
  );

  try {
    await animation.finished;
  } catch (_err) {
    return;
  }

  if (element.isConnected) element.style.opacity = String(to);
  try { animation.cancel(); } catch (_) {}
}

function getRealPauseElement() {
  try {
    const layer = getAlternativePauseApi()?.getRuntimeCompositionLayer?.();
    if (layer?.isConnected) return layer;
  } catch (_) {}
  return document.getElementById("pause");
}

function forceHideRealPause(pause) {
  if (!pause) return;
  pause.classList.add("gst-pause-force-hidden");
  pause.style.opacity = "0";
  pause.style.visibility = "hidden";
}

function releaseRealPauseVisibility(pause) {
  if (!pause) return;
  pause.classList.remove("gst-pause-force-hidden");
  pause.style.visibility = "visible";
}

function clearRealPauseTransitionClasses(...elements) {
  const seen = new Set();
  for (const element of elements) {
    if (!element || seen.has(element)) continue;
    seen.add(element);
    element.classList.remove("gst-pause-above-transition", "gst-pause-force-hidden");
  }
}

function prepareRealPauseForCrossfade(state) {
  if (!state) return null;
  const pause = getRealPauseElement();
  if (!pause) return null;

  if (state.realPauseElement && state.realPauseElement !== pause) {
    restoreRealPause(state);
  }

  if (!state.realPauseElement) {
    state.realPauseElement = pause;
    state.realPauseRestore = {
      opacity: pause.style.opacity,
      visibility: pause.style.visibility
    };
  }

  pause.classList.add("gst-pause-above-transition");
  state.raisedRealPause = true;
  return pause;
}

function syncRealPauseForTransition(state, paused) {
  if (!state || pendingTransition?.transactionId !== state.transactionId || !state.pauseLayer) return;

  if (!paused) {
    const pause = state.realPauseElement ?? getRealPauseElement();
    if (pause) forceHideRealPause(pause);
    cancelRealPauseAnimation(state);
    return;
  }

  const pause = prepareRealPauseForCrossfade(state);
  if (!pause) return;
  cancelRealPauseAnimation(state);

  const overlay = getOverlay();
  const overlayOpacity = clamp01(Number.parseFloat(getComputedStyle(overlay).opacity));

  if (state.phase === "hold") {
    forceHideRealPause(pause);
    return;
  }

  releaseRealPauseVisibility(pause);

  if (state.phase === "out") {
    const from = Math.max(0, 1 - overlayOpacity);
    pause.style.opacity = String(from);
    const remaining = Math.max(0, Math.round(state.fadeOutMs * (1 - overlayOpacity)));
    startRealPauseAnimation(state, pause, from, 0, remaining);
    return;
  }

  if (state.phase === "in") {
    const from = Math.max(0, 1 - overlayOpacity);
    pause.style.opacity = String(from);
    const remaining = Math.max(0, Math.round(state.fadeInMs * overlayOpacity));
    startRealPauseAnimation(state, pause, from, 1, remaining);
  }
}

function startRealPauseAnimation(state, element, from, to, duration) {
  if (!state || !element) return;
  cancelRealPauseAnimation(state);
  element.style.opacity = String(from);

  if (duration <= 0) {
    element.style.opacity = String(to);
    return;
  }

  const animation = element.animate(
    [{ opacity: from }, { opacity: to }],
    { duration, easing: "ease-in-out", fill: "forwards" }
  );

  state.realPauseAnimation = animation;
  animation.finished.then(() => {
    if (state.realPauseAnimation !== animation) return;
    if (element.isConnected) element.style.opacity = String(to);
    state.realPauseAnimation = null;
    try { animation.cancel(); } catch (_) {}
  }).catch(() => {
    if (state.realPauseAnimation === animation) state.realPauseAnimation = null;
  });
}

function cancelRealPauseAnimation(state) {
  const animation = state?.realPauseAnimation;
  if (!animation) return;
  state.realPauseAnimation = null;
  try { animation.cancel(); } catch (_) {}
}

function restoreRealPause(state) {
  const pause = state?.realPauseElement;
  if (!pause) return;

  const restore = state.realPauseRestore;
  let currentAlternativePause = null;
  try { currentAlternativePause = getAlternativePauseApi()?.getRuntimeCompositionLayer?.() ?? null; } catch (_) {}

  // If the world is still paused, GST has just completed the handoff back to the
  // live Alternative Pause runtime. That runtime may have been captured while it
  // was still in its hidden preload state (for example when Pause was pressed
  // during GST). Restoring that transient hidden/zero-opacity state would leave a
  // fully built Pause invisible after the transition. The handoff's canonical
  // final state is therefore fully visible.
  if (game.paused && pause === currentAlternativePause && pause.isConnected) {
    pause.style.opacity = "1";
    pause.style.visibility = "visible";
  } else {
    pause.style.opacity = restore?.opacity ?? "";
    pause.style.visibility = restore?.visibility ?? "";
  }

  // Both classes are transaction-owned. Preserving either because it happened
  // to be present when a slow snapshot path reached this function can leak the
  // maximum z-index into ordinary Pause after the transition has ended.
  clearRealPauseTransitionClasses(pause, currentAlternativePause, getRealPauseElement());

  state.realPauseElement = null;
  state.realPauseRestore = null;
  state.realPauseAnimation = null;
  state.raisedRealPause = false;
}

function readRenderedOpacity(element, fallback = 0) {
  if (!element) return clamp01(Number(fallback) || 0);
  try {
    const rendered = Number.parseFloat(getComputedStyle(element).opacity);
    if (Number.isFinite(rendered)) return clamp01(rendered);
  } catch (_) {
    // Non-browser test surfaces may not provide getComputedStyle.
  }
  const inline = Number.parseFloat(element.style?.opacity);
  return clamp01(Number.isFinite(inline) ? inline : (Number(fallback) || 0));
}

function clamp01(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function cancelOverlayAnimation() {
  if (!overlayAnimations.length) return;
  for (const animation of overlayAnimations) {
    try {
      animation.cancel();
    } catch (_err) {
      // Ignore an already-finished animation.
    }
  }
  overlayAnimations = [];
}

function getOverlay() {
  let overlay = document.getElementById(OVERLAY_ID);
  if (overlay) return overlay;

  overlay = document.createElement("div");
  overlay.id = OVERLAY_ID;
  overlay.setAttribute("aria-hidden", "true");
  document.body.appendChild(overlay);
  return overlay;
}

function canUseAlternativePauseRuntimeHandoff(element, direction) {
  if (!element) return false;
  const api = getAlternativePauseApi();
  let runtime = null;
  try { runtime = api?.getRuntimeCompositionLayer?.() ?? null; } catch (_) {}
  if (!runtime || runtime !== element) return false;
  if (direction === "exit") return typeof api?.playRuntimeCompositionHandoffExit === "function";
  return typeof api?.playRuntimeCompositionHandoffEntrance === "function";
}

async function playAlternativePauseRuntimeHandoffExit(state, element) {
  if (!canUseAlternativePauseRuntimeHandoff(element, "exit")) return false;
  const api = getAlternativePauseApi();
  try {
    const pending = api.playRuntimeCompositionHandoffExit();
    // The AP handoff acquires suspension synchronously before its first await.
    // Record that ownership now so a Pause state change during the visible OUT
    // phase can release it instead of leaving the runtime latched.
    state.alternativePauseRuntimeSuspended = api?.isRuntimeActivitySuspended?.() === true;
    const handled = await pending;
    state.realPauseHandoff = Boolean(handled);
    state.alternativePauseRuntimeSuspended = api?.isRuntimeActivitySuspended?.() === true;
    return Boolean(handled);
  } catch (error) {
    console.warn(`${MODULE_ID} | Alternative Pause runtime exit handoff failed`, error);
    state.realPauseHandoff = false;
    return false;
  }
}

async function playAlternativePauseRuntimeHandoffEntrance(state, element, immediate = false) {
  if (!canUseAlternativePauseRuntimeHandoff(element, "entrance")) return false;
  const api = getAlternativePauseApi();
  try {
    const pending = api.playRuntimeCompositionHandoffEntrance(
      immediate ? { animation: "", duration: 0 } : {}
    );
    state.alternativePauseRuntimeSuspended = api?.isRuntimeActivitySuspended?.() === true;
    const handled = await pending;
    state.realPauseHandoff = false;
    state.alternativePauseRuntimeSuspended = api?.isRuntimeActivitySuspended?.() === true;
    return Boolean(handled);
  } catch (error) {
    console.warn(`${MODULE_ID} | Alternative Pause runtime entrance handoff failed`, error);
    return false;
  }
}

function getAlternativePauseApi() {
  const module = game.modules?.get(ALTERNATIVE_PAUSE_ID);
  if (!module?.active) return null;
  return module.api?.pause ?? null;
}


async function createAlternativePauseTransitionSnapshot(pauseTransfers) {
  const transfers = normalizePauseTransfers(pauseTransfers);
  if (!hasPauseTransfers(transfers)) return null;
  const api = getAlternativePauseApi();
  if (!api?.createCompositionSnapshot) return null;
  const channels = {
    background: transfers.background,
    backgroundImage: transfers.backgroundImage,
    mainMedia: transfers.mainMedia,
    textBackground: transfers.textBackground,
    text: transfers.text
  };
  try {
    // When Foundry is already paused, AP has an exact render plan for what is on
    // screen. Filtering that object is synchronous and avoids another folder scan.
    const active = api.getActiveCompositionSnapshot?.();
    const filtered = active && api.filterCompositionSnapshot?.(active, channels, {
      purpose: "gst",
      startDelayMs: 0
    });
    if (filtered) return filtered;

    return await api.createCompositionSnapshot({
      purpose: "gst",
      startDelayMs: 0,
      channels
    });
  } catch (error) {
    console.warn(`${MODULE_ID} | Could not compile Alternative Pause snapshot`, error);
    return null;
  }
}

function preparePauseIntegration(state) {
  if (!state || !hasPauseTransfers(state.pauseTransfers)) return;
  const api = getAlternativePauseApi();
  if (!api?.showTransitionComposition) return;

  const createLayer = snapshot => {
    if (pendingTransition?.transactionId !== state.transactionId) return null;
    if (state.pauseLayer?.isConnected) return state.pauseLayer;
    try {
      const createdLayer = api.showTransitionComposition({
        snapshot: snapshot ?? null,
        opacity: 0,
        zIndex: 2147483647,
        // Compatibility for Alternative Pause builds predating snapshots.
        includeBackground: state.pauseTransfers.background,
        includeText: state.pauseTransfers.text,
        includeTextBackground: state.pauseTransfers.textBackground,
        includeMedia: state.pauseTransfers.mainMedia,
        includeBackgroundImage: state.pauseTransfers.backgroundImage
      });
      if (createdLayer && typeof createdLayer.then === "function") {
        createdLayer.then(layer => adoptAsyncPauseLayer(state, layer)).catch(error => {
          console.warn(`${MODULE_ID} | Could not resolve Alternative Pause transition composition`, error);
        });
        return null;
      }
      state.pauseLayer = createdLayer ?? null;
      state.pauseReadyPromise = getPauseLayerReadyPromise(createdLayer);
      if (state.pauseLayer) {
        // Keep the real Pause elevated for the whole GST transaction. The loading
        // layer may resolve while OUT is still running; clearing this class here
        // would drop the real Pause behind the blackout mid-exit and visually
        // truncate AP's configured disappearance animation. HOLD hides it with
        // gst-pause-force-hidden, and transaction cleanup removes both classes.
        if (state.phase === "hold" && !state.pauseInPromise) {
          state.pauseInPromise = revealPauseLayerWhenReady(state);
        }
      }
      return state.pauseLayer;
    } catch (error) {
      console.warn(`${MODULE_ID} | Could not show Alternative Pause transition composition`, error);
      state.pauseLayer = null;
      return null;
    }
  };

  // Activation begins OUT before the GM snapshot is ready. Wait without blocking
  // the blackout; runOutTransition enables a local fallback at the hold edge if
  // the transaction-scoped packet was missed. Switch/startup compile locally.
  if (state.pauseSnapshot) {
    createLayer(state.pauseSnapshot);
  } else if (state.pauseSnapshotPending) {
    // Nothing to create yet.
  } else if (state.pauseSnapshotFailed) {
    createLayer(null);
  } else if (api.createCompositionSnapshot && !state.pauseSnapshotPromise) {
    const snapshotGeneration = (state.pauseSnapshotGeneration ?? 0) + 1;
    state.pauseSnapshotGeneration = snapshotGeneration;
    state.pauseSnapshotPromise = createAlternativePauseTransitionSnapshot(state.pauseTransfers)
      .then(snapshot => {
        if (pendingTransition?.transactionId !== state.transactionId) return null;
        if (state.pauseSnapshotGeneration !== snapshotGeneration) return null;
        if (state.pauseSnapshotResolved && state.pauseSnapshot) return state.pauseLayer;
        state.pauseSnapshotResolved = true;
        state.pauseSnapshotFailed = !snapshot;
        state.pauseSnapshot = snapshot;
        state.pauseSnapshotPromise = null;
        return createLayer(snapshot ?? null);
      })
      .catch(error => {
        console.warn(`${MODULE_ID} | Alternative Pause snapshot preparation failed`, error);
        if (pendingTransition?.transactionId !== state.transactionId) return null;
        if (state.pauseSnapshotGeneration !== snapshotGeneration) return null;
        state.pauseSnapshotResolved = true;
        state.pauseSnapshotFailed = true;
        state.pauseSnapshotPromise = null;
        return createLayer(null);
      });
  } else {
    createLayer(null);
  }

  // While an async snapshot is being prepared, keep a real active pause above
  // the blackout exactly as older GST builds did. Capture its original state
  // before applying GST's temporary classes so cleanup can never interpret its
  // own maximum z-index as a pre-existing state.
  if (!state.pauseLayer) {
    if (game.paused) prepareRealPauseForCrossfade(state);
  }
}

function adoptAsyncPauseLayer(state, layer) {
  if (!layer) return;
  if (pendingTransition?.transactionId !== state.transactionId) {
    // This Promise belongs to a superseded transition. Remove only the layer it
    // resolved with; calling the singleton hide API here could destroy a newer
    // transition composition.
    try { layer.remove(); } catch (_) {}
    return;
  }

  state.pauseLayer = layer;
  state.pauseReadyPromise = getPauseLayerReadyPromise(layer);
  // Do not clear gst-pause-above-transition here. An async layer can resolve
  // during OUT while the real Pause is still visibly performing its AP exit.
  // The class is transaction-owned and is removed by cleanupPauseIntegration.
  layer.style.opacity = "0";
  if (state.phase === "hold" && !state.pauseInPromise) {
    state.pauseInPromise = revealPauseLayerWhenReady(state);
  }
}

function getPauseLayerReadyPromise(layer) {
  const api = getAlternativePauseApi();
  try {
    const ready = api?.waitForTransitionCompositionReady?.();
    if (ready?.then) return ready;
  } catch (_) {}
  return layer?.apReady?.then ? layer.apReady : Promise.resolve(layer ?? null);
}

async function revealPauseLayerWhenReady(state) {
  if (!state?.pauseLayer) return;
  const layer = state.pauseLayer;
  try {
    if (await (state.pauseReadyPromise ?? getPauseLayerReadyPromise(layer)) === null) return;
  } catch (error) {
    console.warn(MODULE_ID, "Composition preparation failed", error);
    return;
  }
  if (pendingTransition !== state || state.pauseLayer !== layer || !layer.isConnected
      || state.forceImmediateRequested || state.phase !== "hold" || state.pauseLayerRevealStarted) return;

  // From this edge onward the loading composition is an atomic visible lifecycle.
  // Late authoritative data must not swap its DOM out from underneath the entrance.
  state.pauseLayerRevealStarted = true;
  const api = getAlternativePauseApi();
  const animation = state.pauseAnimations ?? getPauseCompositionAnimationSettings();
  if (api?.playTransitionCompositionEntrance) {
    try {
      await api.playTransitionCompositionEntrance({
        type: animation.pauseAnimation,
        duration: animation.pauseDuration
      });
      return;
    } catch (error) {
      console.warn(`${MODULE_ID} | Alternative Pause entrance animation failed; using opacity fallback`, error);
    }
  }
  await animatePauseLayerOpacity(state.pauseLayer, 0, 1, Math.max(0, Number(animation.pauseDuration) || 0) * 1000);
}

async function hidePauseLayerWithConfiguredAnimation(state, forceImmediate = false) {
  const layer = state?.pauseLayer;
  if (!layer) return;
  const animation = state.pauseAnimations ?? getPauseCompositionAnimationSettings();
  if (forceImmediate) {
    layer.style.opacity = "0";
    return;
  }

  const api = getAlternativePauseApi();
  if (api?.playTransitionCompositionExit) {
    try {
      await api.playTransitionCompositionExit({
        type: animation.unpauseAnimation,
        duration: animation.unpauseDuration
      });
      return;
    } catch (error) {
      console.warn(`${MODULE_ID} | Alternative Pause exit animation failed; using opacity fallback`, error);
    }
  }
  await animatePauseLayerOpacity(layer, 1, 0, Math.max(0, Number(animation.unpauseDuration) || 0) * 1000);
}

function getPauseCompositionAnimationSettings() {
  const sync = Boolean(game.settings.get(MODULE_ID, "syncAlternativePauseAnimations"));
  if (sync) {
    const api = getAlternativePauseApi();
    try {
      const values = api?.getCompositionAnimationSettings?.();
      if (values) {
        return {
          pauseAnimation: String(values.pauseAnimation ?? ""),
          pauseDuration: Math.max(0, Number(values.pauseDuration) || 0),
          unpauseAnimation: String(values.unpauseAnimation ?? ""),
          unpauseDuration: Math.max(0, Number(values.unpauseDuration) || 0)
        };
      }
    } catch (_) {}

    // Compatibility fallback for an Alternative Pause build which exposes its
    // config Setting but not the animation helper API yet.
    try {
      const general = game.settings.get(ALTERNATIVE_PAUSE_ID, "config")?.general ?? {};
      return {
        pauseAnimation: String(general.pauseAnimation ?? ""),
        pauseDuration: Math.max(0, Number(general.pauseDuration) || 0),
        unpauseAnimation: String(general.unpauseAnimation ?? ""),
        unpauseDuration: Math.max(0, Number(general.unpauseDuration) || 0)
      };
    } catch (_) {}
  }

  return {
    pauseAnimation: String(game.settings.get(MODULE_ID, "pauseCompositionAnimation") ?? ""),
    pauseDuration: Math.max(0, Number(game.settings.get(MODULE_ID, "pauseCompositionDuration")) || 0),
    unpauseAnimation: String(game.settings.get(MODULE_ID, "unpauseCompositionAnimation") ?? ""),
    unpauseDuration: Math.max(0, Number(game.settings.get(MODULE_ID, "unpauseCompositionDuration")) || 0)
  };
}

function suspendAlternativePauseRuntime(state) {
  if (!state || state.alternativePauseRuntimeSuspended) return;
  const api = getAlternativePauseApi();
  if (!api?.suspendRuntimeActivity) return;
  try {
    // GST resumes only a suspension which GST itself introduced. If another
    // caller already owns a suspension, leave it untouched.
    const alreadySuspended = api?.isRuntimeActivitySuspended?.() === true;
    if (alreadySuspended) return;
    api.suspendRuntimeActivity();
    state.alternativePauseRuntimeSuspended = api?.isRuntimeActivitySuspended?.() ?? true;
  } catch (error) {
    console.warn(`${MODULE_ID} | Could not suspend Alternative Pause runtime activity`, error);
  }
}

function resumeAlternativePauseRuntime(state) {
  if (!state?.alternativePauseRuntimeSuspended) return;
  const api = getAlternativePauseApi();
  try { api?.resumeRuntimeActivity?.(); }
  catch (error) { console.warn(`${MODULE_ID} | Could not resume Alternative Pause runtime activity`, error); }
  state.alternativePauseRuntimeSuspended = false;
}

function cleanupPauseIntegration(state) {
  if (!state) return;

  earlyPauseSnapshots.delete(state.transactionId);
  state.pauseSnapshotPromise = null;
  resumeAlternativePauseRuntime(state);

  if (state.pauseLayer) {
    const api = getAlternativePauseApi();
    try {
      api?.hideTransitionComposition?.();
    } catch (error) {
      console.warn(`${MODULE_ID} | Could not hide Alternative Pause transition composition`, error);
      try { state.pauseLayer.remove(); } catch (_) {}
    }
    state.pauseLayer = null;
  }

  if (state.realPauseElement) {
    restoreRealPause(state);
  } else {
    clearRealPauseTransitionClasses(getRealPauseElement());
    state.raisedRealPause = false;
  }

  // Defensive final sweep for a runtime element which was replaced while the
  // transition was pending. There is only one active GST transaction, so no
  // completed or superseded state may leave these classes on the live Pause.
  clearRealPauseTransitionClasses(getRealPauseElement());
}

function getPauseTransfers() {
  return {
    background: Boolean(game.settings.get(MODULE_ID, "transferBackground")),
    text: Boolean(game.settings.get(MODULE_ID, "transferText")),
    textBackground: Boolean(game.settings.get(MODULE_ID, "transferTextBackground")),
    mainMedia: Boolean(game.settings.get(MODULE_ID, "transferMainMedia")),
    backgroundImage: Boolean(game.settings.get(MODULE_ID, "transferBackgroundImage"))
  };
}

function normalizePauseTransfers(value) {
  return {
    background: Boolean(value?.background),
    text: Boolean(value?.text),
    textBackground: Boolean(value?.textBackground),
    mainMedia: Boolean(value?.mainMedia),
    backgroundImage: Boolean(value?.backgroundImage)
  };
}

function hasPauseTransfers(value) {
  const t = normalizePauseTransfers(value);
  return t.background || t.text || t.textBackground || t.mainMedia || t.backgroundImage;
}

function normalizeTrigger(trigger) {
  return trigger === TRIGGER_SWITCH ? TRIGGER_SWITCH : TRIGGER_ACTIVATE;
}

function getPlayMode(trigger) {
  const settingKey = normalizeTrigger(trigger) === TRIGGER_SWITCH
    ? "playOnSwitch"
    : "playOnActivate";

  try {
    return game.settings.get(MODULE_ID, settingKey);
  } catch (_err) {
    return settingKey === "playOnSwitch" ? PLAY_PLAYERS : PLAY_ALL;
  }
}

function shouldPlayForCurrentUser(trigger) {
  const mode = getPlayMode(trigger);
  if (mode === PLAY_NONE) return false;
  if (mode === PLAY_PLAYERS) return !game.user?.isGM;
  return true;
}

function shouldHideUiForCurrentUser() {
  let mode = HIDE_NONE;
  try {
    mode = game.settings.get(MODULE_ID, "hideUi");
  } catch (_err) {
    return false;
  }

  if (mode === HIDE_PLAYERS) return !game.user?.isGM;
  if (mode === HIDE_ALL || mode === HIDE_GM_LEGACY) return true;
  return false;
}

async function migrateLegacyHideUiSetting() {
  if (!game.user?.isGM) return;

  let mode;
  try {
    mode = game.settings.get(MODULE_ID, "hideUi");
  } catch (_err) {
    return;
  }

  if (mode !== HIDE_GM_LEGACY) return;

  try {
    await game.settings.set(MODULE_ID, "hideUi", HIDE_ALL);
  } catch (error) {
    console.warn(`${MODULE_ID} | Could not migrate legacy Hide UI value`, error);
  }
}

async function migrateLegacyPauseCompositionSetting() {
  if (!game.user?.isGM) return;
  try {
    if (game.settings.get(MODULE_ID, "transferSettingsMigration")) return;
    const legacyEnabled = Boolean(game.settings.get(MODULE_ID, "showPauseComposition"));
    if (legacyEnabled) {
      // v0.2.12 transferred Media + Text + Text Background + Background Image,
      // but deliberately omitted the solid Background layer.
      await game.settings.set(MODULE_ID, "transferBackground", false);
      await game.settings.set(MODULE_ID, "transferText", true);
      await game.settings.set(MODULE_ID, "transferTextBackground", true);
      await game.settings.set(MODULE_ID, "transferMainMedia", true);
      await game.settings.set(MODULE_ID, "transferBackgroundImage", true);
    }
    await game.settings.set(MODULE_ID, "transferSettingsMigration", true);
  } catch (error) {
    console.warn(`${MODULE_ID} | Could not migrate Alternative Pause transfer settings`, error);
  }
}

function setOverlayUiCoverage(overlay, hideUi) {
  if (!overlay) return;
  overlay.classList.toggle("gst-hide-ui", Boolean(hideUi));
}

function markRecentActivation(sceneId) {
  recentActivationSceneId = sceneId;
  recentActivationUntil = Date.now() + 10000;
}

function clearRecentActivation(sceneId = null) {
  if (sceneId && recentActivationSceneId !== sceneId) return;
  recentActivationSceneId = null;
  recentActivationUntil = 0;
}

function isRecentActivationTarget(sceneId) {
  if (!sceneId) return false;
  if (recentActivationSceneId !== sceneId) return false;
  if (Date.now() > recentActivationUntil) {
    recentActivationSceneId = null;
    recentActivationUntil = 0;
    return false;
  }
  return true;
}

function nextTransitionOrder() {
  const now = synchronizedNow();
  // Foundry serverTime may have millisecond granularity and two rapid clicks can
  // share one value. Preserve the server clock while making locally-issued orders
  // strictly monotonic for deterministic cross-transport stale rejection.
  lastIssuedTransitionOrder = Math.max(now, lastIssuedTransitionOrder + 0.001);
  return lastIssuedTransitionOrder;
}

function synchronizedNow() {
  try {
    const serverTime = Number(globalThis.game?.time?.serverTime);
    if (Number.isFinite(serverTime) && serverTime > 0) return serverTime;
  } catch (_) {}
  return Date.now();
}

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
}


function getGlobalTransitionSelectionForScene(scene, requestedTransitionType = undefined) {
  try {
    if (!game.settings.get(MODULE_ID, "enabled")) return null;
    const overwrite = Boolean(game.settings.get(MODULE_ID, "overwrite"));
    const sceneType = scene?.transition?.type ?? scene?._source?.transition?.type ?? null;
    const effectiveExistingType = requestedTransitionType ?? sceneType ?? null;
    if (!overwrite && effectiveExistingType) return null;

    const selected = String(game.settings.get(MODULE_ID, "transitionType") ?? "");
    if (selected === CUSTOM_FADE_BLACK) return { kind: "custom" };
    if (selected.startsWith("native:")) {
      const key = selected.slice("native:".length);
      if (CONFIG?.Canvas?.sceneTransitions?.[key]) return { kind: "native", key };
    }
    return null;
  } catch (_err) {
    return null;
  }
}

function withNativeViewTransition(options = {}, transitionKey) {
  const definition = CONFIG?.Canvas?.sceneTransitions?.[transitionKey];
  const existing = options?.transition ?? {};
  const transition = { ...existing, type: transitionKey };
  if (transition.duration == null && definition?.defaultDuration != null) {
    transition.duration = definition.defaultDuration;
  }
  return { ...options, transition };
}

function secondsToMs(value) {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds < 0) return 0;
  return Math.round(seconds * 1000);
}

function nextAnimationFrame() {
  return new Promise(resolve => requestAnimationFrame(() => resolve()));
}
