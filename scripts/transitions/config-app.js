const MODULE_ID = "screens-and-pause";
const CUSTOM_FADE_BLACK = "custom:fade-through-black";
const PLAY_ALL = "all";
const PLAY_PLAYERS = "players";
const PLAY_NONE = "none";
const HIDE_PLAYERS = "players";
const HIDE_ALL = "all";
const HIDE_NONE = "none";
const TRANSITION_NONE = "none";
const TRANSITION_FADE = "fade";

const { HandlebarsApplicationMixin, ApplicationV2 } = foundry.applications.api;

export class GlobalSceneTransitionsConfig extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "global-scene-transitions-config",
    tag: "form",
    position: { width: 720, height: 610 },
    window: {
      title: "screens&pause — Scene Transitions",
      icon: "fa-solid fa-film",
      resizable: true,
      contentClasses: ["global-scene-transitions-config"]
    },
    form: {
      closeOnSubmit: false,
      submitOnChange: false,
      handler: GlobalSceneTransitionsConfig.#onSubmit
    }
  };

  static PARTS = {
    form: { template: "./modules/screens-and-pause/templates/transitions/config.html" }
  };

  async _prepareContext() {
    return {
      settings: readSettings(),
      choices: {
        transitionType: buildTransitionChoices(),
        fade: {
          [TRANSITION_NONE]: "None",
          [TRANSITION_FADE]: "Fade"
        },
        playback: {
          [PLAY_ALL]: "All",
          [PLAY_PLAYERS]: "Players Only",
          [PLAY_NONE]: "None"
        },
        hideUi: {
          [HIDE_PLAYERS]: "Players",
          [HIDE_ALL]: "All",
          [HIDE_NONE]: "None"
        },
        pauseAnimation: { "": "", fade: "Fade", bounce: "Bounce", leftFade: "Left Fade" },
        unpauseAnimation: { "": "", fade: "Fade", leftFade: "Left Fade" }
      },
      customFadeType: CUSTOM_FADE_BLACK
    };
  }

  _onRender(context, options) {
    super._onRender(context, options);
    const root = this.element;
    this.#wireTabs(root);
    this.#wireConditions(root);
    this.#wireActions(root);
    this.#updateConditions(root);
  }

  static async #onSubmit(_event, _form, formData) {
    const data = formData.object ?? {};
    const updates = {
      enabled: coerceBoolean(data.enabled),
      overwrite: coerceBoolean(data.overwrite),
      transitionType: String(data.transitionType ?? CUSTOM_FADE_BLACK),
      outTransition: String(data.outTransition ?? TRANSITION_FADE),
      fadeOutDuration: finiteNumber(data.fadeOutDuration, 1),
      inTransition: String(data.inTransition ?? TRANSITION_FADE),
      fadeInDuration: finiteNumber(data.fadeInDuration, 1),
      playOnSwitch: String(data.playOnSwitch ?? PLAY_PLAYERS),
      playOnActivate: String(data.playOnActivate ?? PLAY_ALL),
      hideUi: String(data.hideUi ?? HIDE_NONE),
      transferBackground: coerceBoolean(data.transferBackground),
      transferText: coerceBoolean(data.transferText),
      transferTextBackground: coerceBoolean(data.transferTextBackground),
      transferMainMedia: coerceBoolean(data.transferMainMedia),
      transferBackgroundImage: coerceBoolean(data.transferBackgroundImage),
      syncAlternativePauseAnimations: coerceBoolean(data.syncAlternativePauseAnimations),
      pauseCompositionAnimation: String(data.pauseCompositionAnimation ?? "bounce"),
      pauseCompositionDuration: finiteNumber(data.pauseCompositionDuration, 0.7),
      unpauseCompositionAnimation: String(data.unpauseCompositionAnimation ?? "fade"),
      unpauseCompositionDuration: finiteNumber(data.unpauseCompositionDuration, 0.4)
    };

    for (const [key, value] of Object.entries(updates)) {
      if (game.settings.get(MODULE_ID, key) !== value) await game.settings.set(MODULE_ID, key, value);
    }
    ui.notifications?.info("screens&pause: настройки переходов сохранены.");
  }

  #wireTabs(root) {
    for (const button of root.querySelectorAll("[data-tab-target]")) {
      button.addEventListener("click", () => {
        const tab = button.dataset.tabTarget;
        root.querySelectorAll("[data-tab-target]").forEach(b => b.classList.toggle("active", b === button));
        root.querySelectorAll("[data-tab-panel]").forEach(panel => panel.classList.toggle("active", panel.dataset.tabPanel === tab));
      });
    }
  }

  #wireConditions(root) {
    root.addEventListener("input", () => this.#updateConditions(root));
    root.addEventListener("change", () => this.#updateConditions(root));
  }

  #updateConditions(root) {
    const transition = root.querySelector('[name="transitionType"]')?.value;
    root.querySelectorAll("[data-custom-fade-only]").forEach(el => {
      el.hidden = transition !== CUSTOM_FADE_BLACK;
    });
    const syncAnimations = Boolean(root.querySelector('[name="syncAlternativePauseAnimations"]')?.checked);
    root.querySelectorAll("[data-ap-animation-local]").forEach(el => {
      el.hidden = syncAnimations;
    });
  }

  #wireActions(root) {
    root.querySelector('[data-config-action="apply"]')?.addEventListener("click", () => void this.submit());
    root.querySelector('[data-config-action="save-close"]')?.addEventListener("click", async () => {
      await this.submit();
      await this.close();
    });
  }
}

function readSettings() {
  const keys = [
    "enabled", "overwrite", "transitionType", "outTransition", "fadeOutDuration",
    "inTransition", "fadeInDuration", "playOnSwitch", "playOnActivate", "hideUi",
    "transferBackground", "transferText", "transferTextBackground", "transferMainMedia",
    "transferBackgroundImage", "syncAlternativePauseAnimations",
    "pauseCompositionAnimation", "pauseCompositionDuration",
    "unpauseCompositionAnimation", "unpauseCompositionDuration"
  ];
  return Object.fromEntries(keys.map(key => [key, game.settings.get(MODULE_ID, key)]));
}

function buildTransitionChoices() {
  const choices = { [CUSTOM_FADE_BLACK]: "Fade Through Black" };
  const transitions = CONFIG?.Canvas?.sceneTransitions ?? {};
  for (const [key, definition] of Object.entries(transitions)) {
    let label = definition?.label ?? definition?.id ?? key;
    try { label = game.i18n.localize(label); } catch (_err) {}
    choices[`native:${key}`] = label;
  }
  return choices;
}

function finiteNumber(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function coerceBoolean(value) {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (["", "0", "false", "off", "no"].includes(normalized)) return false;
    if (["1", "true", "on", "yes"].includes(normalized)) return true;
  }
  return Boolean(value);
}
