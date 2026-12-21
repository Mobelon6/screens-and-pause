import { DEFAULT_CONFIG } from "./defaults.js";
import { getConfig, setConfig } from "./settings.js";
import { getLocalFonts, getOnlineFonts, loadOnlineFont } from "./fonts.js";

const { HandlebarsApplicationMixin, ApplicationV2, DialogV2 } = foundry.applications.api;

export class AlternativePauseConfig extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "alternative-pause-config",
    tag: "form",
    position: { width: 880, height: 780 },
    window: {
      title: "screens&pause — Pause",
      icon: "fa-solid fa-pause",
      resizable: true,
      contentClasses: ["alternative-pause-config"]
    },
    form: {
      closeOnSubmit: false,
      submitOnChange: false,
      handler: AlternativePauseConfig.#onSubmit
    }
  };

  static PARTS = {
    form: { template: "./modules/screens-and-pause/templates/pause/config.html" }
  };

  async _prepareContext() {
    const config = getConfig();
    return {
      config,
      localFonts: getLocalFonts(),
      onlineFonts: getOnlineFonts(),
      choices: {
        pauseLabelAnimation: { none: "None", pulse: "Pulse", rainbow: "Rainbow", breath: "Breath", glow: "Glow" },
        backgroundAnimation: { none: "None", pulse: "Pulse", rainbow: "Rainbow", breath: "Breath", glow: "Glow", shine: "Shine" },
        transition: { none: "None", centerFade: "Center Fade" },
        selection: { order: "Order", random: "Random" },
        textSelection: { ordered: "Order", random: "Random", perceivedRandom: "Perceived Random" },
        mediaAnimation: { none: "None", rotation: "Rotation" },
        align: { left: "Left", center: "Center", right: "Right" },
        capitalization: { regular: "Regular", firstLetters: "First Letters", allCaps: "ALL CAPS", smallCaps: "Small Caps" },
        textEffect: { none: "None", shadow: "Shadow", outline: "Outline" },
        widthMode: { auto: "Auto", manual: "Manual" },
        pauseAnimation: { "": "", fade: "Fade", bounce: "Bounce", leftFade: "Left Fade" },
        unpauseAnimation: { "": "", fade: "Fade", leftFade: "Left Fade" }
      }
    };
  }

  _onRender(context, options) {
    super._onRender(context, options);
    const root = this.element;
    this.#wireTabs(root);
    this.#wirePairs(root);
    this.#wireColors(root);
    this.#wireConditions(root);
    this.#wireSources(root);
    this.#wireFilePaths(root);
    this.#wireFonts(root);
    this.#wirePreview(root);
    this.#wireActions(root);
    this.#updateConditions(root);
    this.#updatePreview(root);
  }

  static async #onSubmit(_event, _form, formData) {
    const expanded = foundry.utils.expandObject(formData.object);
    const config = coerceConfig(expanded, DEFAULT_CONFIG);
    await setConfig(config);
    ui.notifications?.info("screens&pause: настройки паузы сохранены.");
  }

  #wireTabs(root) {
    const buttons = root.querySelectorAll("[data-tab-target]");
    for (const button of buttons) button.addEventListener("click", () => {
      const tab = button.dataset.tabTarget;
      root.querySelectorAll("[data-tab-target]").forEach(b => b.classList.toggle("active", b === button));
      root.querySelectorAll("[data-tab-panel]").forEach(p => p.classList.toggle("active", p.dataset.tabPanel === tab));
    });
  }

  #wirePairs(root) {
    for (const range of root.querySelectorAll("input[type=range][data-pair]")) {
      const field = root.querySelector(`[name="${CSS.escape(range.dataset.pair)}"]`);
      if (!field) continue;
      range.value = field.value;
      const fromRange = () => {
        field.value = range.value;
        field.dispatchEvent(new Event("input", { bubbles: true }));
      };
      const fromField = () => { range.value = field.value; };
      range.addEventListener("input", fromRange);
      field.addEventListener("input", fromField);
    }
  }

  #wireColors(root) {
    for (const palette of root.querySelectorAll("input[type=color][data-color-pair]")) {
      const field = root.querySelector(`[name="${CSS.escape(palette.dataset.colorPair)}"]`);
      if (!field) continue;
      if (/^#[0-9a-f]{6}$/i.test(field.value)) palette.value = field.value;
      palette.addEventListener("input", () => {
        field.value = palette.value;
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
      field.addEventListener("input", () => {
        if (/^#[0-9a-f]{6}$/i.test(field.value)) palette.value = field.value;
      });
    }
  }

  #wireConditions(root) {
    root.addEventListener("input", () => this.#updateConditions(root));
    root.addEventListener("change", () => this.#updateConditions(root));
  }

  #updateConditions(root) {
    for (const el of root.querySelectorAll("[data-show-field]")) {
      const field = root.querySelector(`[name="${CSS.escape(el.dataset.showField)}"]`);
      const expected = String(el.dataset.showValue ?? "true");
      let value = field?.type === "checkbox" ? String(Boolean(field.checked)) : String(field?.value ?? "");
      const values = expected.split("|");
      el.hidden = !values.includes(value);
    }
    const bgSource = root.querySelector('[name="backgroundImage.source"]')?.value ?? "";
    const mediaSource = root.querySelector('[name="media.source"]')?.value ?? "";
    root.querySelectorAll('[data-folder-only="backgroundImage"]').forEach(el => el.hidden = !/\/\*\s*$/.test(bgSource));
    root.querySelectorAll('[data-folder-only="media"]').forEach(el => el.hidden = !/\/\*\s*$/.test(mediaSource));
  }

  #wireSources(root) {
    for (const button of root.querySelectorAll("[data-source-picker]")) {
      button.addEventListener("click", () => void this.#chooseSource(root, button.dataset.sourcePicker, button.dataset.sourceKind || "media"));
    }
  }

  #wireFilePaths(root) {
    for (const button of root.querySelectorAll("[data-file-picker]")) {
      button.addEventListener("click", () => void this.#chooseFilePath(root, button.dataset.filePicker, button.dataset.fileKind || "any"));
    }
  }

  async #chooseFilePath(root, fieldName, kind) {
    const input = root.querySelector(`[name="${CSS.escape(fieldName)}"]`);
    if (!input) return;
    const FilePicker = foundry.applications.apps.FilePicker;
    const picker = new FilePicker({
      type: kind,
      current: String(input.value || ""),
      callback: path => {
        input.value = path;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    await picker.render(true);
  }

  async #chooseSource(root, prefix, kind) {
    const mode = await DialogV2.wait({
      window: { title: "Choose Source" },
      content: "<p>Select a file or a folder. Folder sources are saved with <code>/*</code>.</p>",
      buttons: [
        { action: "file", icon: "fa-solid fa-file", label: "File" },
        { action: "folder", icon: "fa-solid fa-folder", label: "Folder" },
        { action: "cancel", icon: "fa-solid fa-xmark", label: "Cancel" }
      ],
      rejectClose: false
    });
    if (!mode || mode === "cancel") return;

    const input = root.querySelector(`[name="${CSS.escape(prefix + ".source")}"]`);
    const storageInput = root.querySelector(`[name="${CSS.escape(prefix + ".sourceStorage")}"]`);
    const bucketInput = root.querySelector(`[name="${CSS.escape(prefix + ".sourceBucket")}"]`);
    if (!input) return;
    const FilePicker = foundry.applications.apps.FilePicker;
    let picker;
    picker = new FilePicker({
      type: mode === "folder" ? "folder" : (kind === "image" ? "image" : "imagevideo"),
      current: String(input.value || "").replace(/\/\*\s*$/, ""),
      callback: path => {
        input.value = mode === "folder" ? `${String(path).replace(/\/$/, "")}/*` : path;
        if (storageInput) storageInput.value = picker?.activeSource || "data";
        if (bucketInput) bucketInput.value = picker?.source?.bucket || "";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        this.#updateConditions(root);
      }
    });
    await picker.render(true);
  }

  #wireFonts(root) {
    const picker = root.querySelector(".ap-font-picker");
    if (!picker) return;
    const button = picker.querySelector(".ap-font-current");
    const menu = picker.querySelector(".ap-font-menu");
    const search = picker.querySelector(".ap-font-search");
    const familyInput = root.querySelector('[name="text.font.family"]');
    const sourceInput = root.querySelector('[name="text.font.source"]');

    this._fontObserver?.disconnect?.();
    this._fontObserver = null;
    const loadVisibleOnlineFonts = () => {
      const options = Array.from(menu.querySelectorAll('.ap-font-option[data-font-source="online"]'));
      if ("IntersectionObserver" in globalThis) {
        this._fontObserver ??= new IntersectionObserver(entries => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            if (entry.target instanceof HTMLElement) loadOnlineFont(entry.target.dataset.fontFamily);
            this._fontObserver?.unobserve(entry.target);
          }
        }, { root: menu, rootMargin: "80px 0px" });
        for (const option of options) this._fontObserver.observe(option);
      } else {
        // Compatibility fallback: the online list is intentionally small.
        for (const option of options) loadOnlineFont(option.dataset.fontFamily);
      }
    };

    button?.addEventListener("click", () => {
      menu.hidden = !menu.hidden;
      if (!menu.hidden) {
        loadVisibleOnlineFonts();
        setTimeout(() => search?.focus(), 0);
      } else {
        this._fontObserver?.disconnect?.();
        this._fontObserver = null;
      }
    });
    search?.addEventListener("input", () => {
      const q = search.value.trim().toLocaleLowerCase();
      for (const option of menu.querySelectorAll(".ap-font-option")) option.hidden = q && !option.dataset.fontFamily.toLocaleLowerCase().includes(q);
    });
    for (const option of menu.querySelectorAll(".ap-font-option")) option.addEventListener("click", () => {
      const family = option.dataset.fontFamily;
      const source = option.dataset.fontSource;
      if (source === "online") loadOnlineFont(family);
      familyInput.value = family;
      sourceInput.value = source;
      button.querySelector("span").textContent = family;
      button.style.fontFamily = `"${family}", serif`;
      menu.hidden = true;
      familyInput.dispatchEvent(new Event("input", { bubbles: true }));
      this.#updatePreview(root);
    });
    root.addEventListener("pointerdown", event => {
      if (!picker.contains(event.target)) {
        menu.hidden = true;
        this._fontObserver?.disconnect?.();
        this._fontObserver = null;
      }
    });
  }

  #wirePreview(root) {
    root.addEventListener("input", () => this.#updatePreview(root));
    root.addEventListener("change", () => this.#updatePreview(root));
  }

  #updatePreview(root) {
    const preview = root.querySelector(".ap-label-preview");
    if (!preview) return;
    const brush = preview.querySelector(".ap-label-preview-brush");
    const leftAnchor = preview.querySelector(".ap-preview-anchor-left");
    const rightAnchor = preview.querySelector(".ap-preview-anchor-right");
    const anchors = Math.max(0, Math.min(1, Number(root.querySelector('[name="textBackground.auto.anchors"]')?.value ?? 0.35)));
    const color = root.querySelector('[name="textBackground.color"]')?.value || "#ffffff";

    // This is a calibration view of the sprite itself, not a preview of a
    // particular phrase. 0 puts the guides at the outer edges; 1 meets them
    // at the centre. The same normalized value drives runtime auto-fit.
    if (brush) brush.style.color = color;
    const inset = anchors * 50;
    if (leftAnchor) leftAnchor.style.left = `${inset}%`;
    if (rightAnchor) rightAnchor.style.right = `${inset}%`;
  }

  #wireActions(root) {
    root.querySelector('[data-config-action="apply"]')?.addEventListener("click", () => void this.submit());
    root.querySelector('[data-config-action="save-close"]')?.addEventListener("click", async () => {
      await this.submit();
      await this.close();
    });
  }
}

function coerceConfig(raw, template) {
  if (Array.isArray(template)) return Array.isArray(raw) ? raw : template;
  if (template && typeof template === "object") {
    const out = {};
    for (const [key, value] of Object.entries(template)) out[key] = coerceConfig(raw?.[key], value);
    return out;
  }
  if (typeof template === "number") {
    const n = Number(raw);
    return Number.isFinite(n) ? n : template;
  }
  if (typeof template === "boolean") return coerceBoolean(raw);
  return raw == null ? template : String(raw);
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
