import { MODULE_ID, DEFAULT_CONFIG } from "./defaults.js";
import { AlternativePauseConfig } from "./config-app.js";

export function registerSettings() {
  game.settings.register(MODULE_ID, "config", {
    scope: "world",
    config: false,
    type: Object,
    default: DEFAULT_CONFIG,
    onChange: () => {
      if (game?.ready) Hooks.callAll("alternativePauseConfigChanged");
    }
  });

  game.settings.registerMenu(MODULE_ID, "pauseConfigure", {
    name: "Pause",
    hint: "Configure the screens&pause Pause composition.",
    label: "Configure Pause",
    icon: "fa-solid fa-pause",
    restricted: true,
    type: AlternativePauseConfig
  });
}

export function getConfig() {
  const stored = game.settings.get(MODULE_ID, "config") ?? {};
  const config = foundry.utils.mergeObject(foundry.utils.deepClone(DEFAULT_CONFIG), stored, {
    inplace: false,
    recursive: true,
    overwrite: true
  });
  // Builds through 0.2.11 stored General X/Y as pixels inside the scaled
  // composition. Mark those values until the GM performs the one-time migration.
  if (stored?.general && !Object.prototype.hasOwnProperty.call(stored.general, "positionUnit")) {
    config.general.positionUnit = "legacyPx";
  }
  // Curve Bridge was replaced by Text Background 2 in 0.2.21. If an existing
  // world has Curve Bridge settings but no Text Background 2 settings yet,
  // carry over the closest equivalent element values for a non-destructive upgrade.
  if (!Object.prototype.hasOwnProperty.call(stored?.textBackground ?? {}, "background2") &&
      stored?.textBackground?.curveBridge) {
    const legacy = stored.textBackground.curveBridge;
    config.textBackground.background2.enabled = Boolean(legacy.enabled);
    config.textBackground.background2.height = Number.isFinite(Number(legacy.height)) ? Number(legacy.height) : config.textBackground.background2.height;
    config.textBackground.background2.width = Number.isFinite(Number(legacy.width)) ? Math.max(-1, Math.min(1, Number(legacy.width))) : config.textBackground.background2.width;
    config.textBackground.background2.opacity = Number.isFinite(Number(legacy.opacity)) ? Number(legacy.opacity) : config.textBackground.opacity;
    config.textBackground.background2.color = legacy.color || config.textBackground.color;
  }
  // v0.2.21 stored Text Background 2 mask width as absolute pixels. From
  // v0.2.22 it is a coefficient relative to the resolved element width. Reset
  // legacy pixel values to the neutral 0 coefficient so upgrades do not create
  // an unexpectedly oversized mask.
  const storedBg2MaskWidth = Number(stored?.textBackground?.background2?.mask?.width);
  if (Number.isFinite(storedBg2MaskWidth) && (storedBg2MaskWidth < -1 || storedBg2MaskWidth > 1)) {
    config.textBackground.background2.mask.width = 0;
  }

  // Pause Label builds 0.3.5-0.3.6 exposed Edge Fade as a 0..50 viewport
  // stop position. From 0.3.7 the UI is normalized to 0..100%, where 100%
  // means the fade reaches the label centre (50% of viewport width). Convert
  // unsaved legacy values in memory so existing worlds keep the same look.
  if (stored?.pauseLabel?.gradient && !Object.prototype.hasOwnProperty.call(stored.pauseLabel.gradient, "edgeFadeScale")) {
    const legacy = Number(stored.pauseLabel.gradient.edgeFade);
    if (Number.isFinite(legacy)) config.pauseLabel.gradient.edgeFade = Math.max(0, Math.min(100, legacy * 2));
    config.pauseLabel.gradient.edgeFadeScale = "halfWidth";
  }
  if (stored?.pauseLabel?.border && !Object.prototype.hasOwnProperty.call(stored.pauseLabel.border, "edgeFadeScale")) {
    const legacy = Number(stored.pauseLabel.border.edgeFade);
    if (Number.isFinite(legacy)) config.pauseLabel.border.edgeFade = Math.max(0, Math.min(100, legacy * 2));
    config.pauseLabel.border.edgeFadeScale = "halfWidth";
  }

  // The pre-rebuild module stored the strip dynamics as individual world
  // settings. The v2 renderer originally dropped that feature even though the
  // values can still exist in Foundry's world storage. Import them in memory
  // when the nested v2 setting has never been saved so an upgraded world keeps
  // the user's pulse/glow timing without reviving the legacy renderer.
  if (!Object.prototype.hasOwnProperty.call(stored?.background ?? {}, "animation")) {
    const legacyType = String(readLegacyWorldValue("animationType") ?? "").trim();
    const legacyColor = String(readLegacyWorldValue("animationColor") ?? "").trim();
    const legacyOffset = Number(readLegacyWorldValue("animationOffset"));
    if (["none", "pulse", "rainbow", "breath", "glow", "shine"].includes(legacyType)) {
      config.background.animation.type = legacyType;
    }
    if (/^#[0-9a-f]{6}$/i.test(legacyColor)) config.background.animation.color = legacyColor;
    if (Number.isFinite(legacyOffset)) config.background.animation.offset = Math.max(0, Math.min(1, legacyOffset));
  }
  return config;
}

export async function migrateGeneralPositionToViewport() {
  if (!game.user?.isGM) return false;
  const stored = game.settings.get(MODULE_ID, "config") ?? {};
  if (!stored?.general) return false;

  const next = foundry.utils.deepClone(stored);
  const oldX = Number(next.general.centerX) || 0;
  const oldY = Number(next.general.centerY) || 0;

  // Recover the viewport position from the known-good pre-rebuild settings when
  // the rebuild still has its untouched 0/0 General anchor. The old module used
  // horizontalPos/verticalPos as viewport percentages with 50 = screen centre.
  // Unregistered settings remain in Foundry's world setting storage, so read the
  // stored documents directly instead of re-registering legacy settings.
  if (oldX === 0 && oldY === 0 && next.general.positionUnit !== "viewportImported") {
    const horizontal = readLegacyWorldSetting("horizontalPos");
    const vertical = readLegacyWorldSetting("verticalPos");
    if (Number.isFinite(horizontal) || Number.isFinite(vertical)) {
      const hx = Number.isFinite(horizontal) ? horizontal : 50;
      const vy = Number.isFinite(vertical) ? vertical : 50;
      if (hx !== 50 || vy !== 50) {
        next.general.centerX = hx - 50;
        next.general.centerY = vy - 50;
        next.general.positionUnit = "viewportImported";
        await game.settings.set(MODULE_ID, "config", next);
        return true;
      }
    }
  }

  // Builds through 0.2.11 stored General X/Y as pixels inside the scaled
  // composition. Convert those once to viewport offsets if they have not yet
  // been migrated by 0.2.12.
  if (Object.prototype.hasOwnProperty.call(stored.general, "positionUnit")) return false;

  const width = Math.max(1, Number(globalThis.innerWidth) || document.documentElement.clientWidth || 1);
  const height = Math.max(1, Number(globalThis.innerHeight) || document.documentElement.clientHeight || 1);
  const uiScale = getLegacyUiScale();

  next.general.centerX = (oldX * uiScale / width) * 100;
  next.general.centerY = (oldY * uiScale / height) * 100;
  next.general.positionUnit = "viewport";
  await game.settings.set(MODULE_ID, "config", next);
  return true;
}

function readLegacyWorldValue(key) {
  try {
    const storage = game.settings.storage?.get("world");
    const entry = storage?.get?.(`${MODULE_ID}.${key}`);
    let value = entry?.value ?? entry?._source?.value ?? entry?.data?.value;
    if (typeof value === "string") {
      try { value = JSON.parse(value); } catch (_) {}
    }
    return value;
  } catch (_) {
    return undefined;
  }
}

function readLegacyWorldSetting(key) {
  const value = Number(readLegacyWorldValue(key));
  return Number.isFinite(value) ? value : NaN;
}

function getLegacyUiScale() {
  const candidates = [];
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

export async function setConfig(config) {
  return game.settings.set(MODULE_ID, "config", config);
}
