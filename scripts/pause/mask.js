const CACHE = new Map();
const MAX_CACHE_ENTRIES = 96;
const MAX_DIMENSION = 2048;
const MAX_PIXELS = 1_250_000;
const MAX_SUPERSAMPLE = 2;
const MIN_RASTER_SCALE = 0.01;

export function applyElementMask(element, mask) {
  if (!element) return;
  const width = Math.max(1, finitePositive(mask?.width, 1));
  const height = Math.max(1, finitePositive(mask?.height, 1));
  const x = finiteNumber(mask?.x, 0);
  const y = finiteNumber(mask?.y, 0);
  const url = createMaskDataUrl({ ...mask, width, height });
  for (const prefix of ["mask", "webkitMask"]) {
    element.style[`${prefix}Image`] = `url("${url}")`;
    element.style[`${prefix}Repeat`] = "no-repeat";
    element.style[`${prefix}Size`] = `${width}px ${height}px`;
    element.style[`${prefix}Position`] = `calc(50% + ${x}px) calc(50% + ${y}px)`;
  }
}

export function createMaskDataUrl(mask = {}) {
  const logicalWidth = Math.max(1, finitePositive(mask.width, 1));
  const logicalHeight = Math.max(1, finitePositive(mask.height, 1));
  const smoothing = clamp(finiteNumber(mask.cornerSmoothing, 0), 0, 1);
  const depth = clamp(finiteNumber(mask.gradientDepth, 0), 0, 1);
  const strength = clamp(finiteNumber(mask.gradientStrength, 0.5), 0, 1);

  // Rasterize at the best useful resolution while enforcing hard memory limits.
  // The CSS mask is still displayed at the requested logical size, so very large
  // masks degrade only in raster detail instead of allocating enormous canvases.
  const idealScale = Math.min(
    MAX_SUPERSAMPLE,
    MAX_DIMENSION / Math.max(logicalWidth, logicalHeight),
    Math.sqrt(MAX_PIXELS / Math.max(1, logicalWidth * logicalHeight))
  );
  const scale = clamp(idealScale, MIN_RASTER_SCALE, MAX_SUPERSAMPLE);
  let width = Math.max(2, Math.round(logicalWidth * scale));
  let height = Math.max(2, Math.round(logicalHeight * scale));

  // Rounding and the minimum raster scale above must never defeat the caps.
  const dimensionScale = Math.min(1, MAX_DIMENSION / Math.max(width, height));
  const pixelScale = Math.min(1, Math.sqrt(MAX_PIXELS / Math.max(1, width * height)));
  const finalScale = Math.min(dimensionScale, pixelScale);
  if (finalScale < 1) {
    width = Math.max(2, Math.floor(width * finalScale));
    height = Math.max(2, Math.floor(height * finalScale));
  }

  const key = `${width}x${height}|${smoothing.toFixed(3)}|${depth.toFixed(3)}|${strength.toFixed(3)}`;
  const cached = CACHE.get(key);
  if (cached) {
    // Refresh insertion order for a tiny LRU cache.
    CACHE.delete(key);
    CACHE.set(key, cached);
    return cached;
  }

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: false });
  if (!ctx) return "";
  const image = ctx.createImageData(width, height);
  const data = image.data;

  // n -> infinity is a rectangle, n=2 is an ellipse. The nonlinear mapping
  // keeps most of the slider useful while still reaching a visually square
  // shape near zero.
  const exponent = smoothing <= 0.0001 ? 192 : 2 + 72 * Math.pow(1 - smoothing, 1.8);
  // Strength changes only the shape of the feather, never its start/end.
  const contrast = Math.pow(2, (strength - 0.5) * 2);

  for (let py = 0; py < height; py++) {
    const ny = Math.abs(((py + 0.5) / height) * 2 - 1);
    for (let px = 0; px < width; px++) {
      const nx = Math.abs(((px + 0.5) / width) * 2 - 1);
      const radius = smoothing <= 0.0001
        ? Math.max(nx, ny)
        : Math.pow(Math.pow(nx, exponent) + Math.pow(ny, exponent), 1 / exponent);

      let alpha = 0;
      if (radius <= 1) {
        if (depth <= 0.0001) alpha = 1;
        else {
          const t = clamp((1 - radius) / depth, 0, 1);
          alpha = smootherstep(symmetricWarp(t, contrast));
        }
      }

      const i = (py * width + px) * 4;
      data[i] = 255;
      data[i + 1] = 255;
      data[i + 2] = 255;
      data[i + 3] = Math.round(alpha * 255);
    }
  }

  ctx.putImageData(image, 0, 0);
  const url = canvas.toDataURL("image/png");
  CACHE.set(key, url);
  while (CACHE.size > MAX_CACHE_ENTRIES) CACHE.delete(CACHE.keys().next().value);
  return url;
}

function symmetricWarp(t, power) {
  if (t <= 0 || t >= 1 || Math.abs(power - 1) < 1e-6) return t;
  const a = Math.pow(t, power);
  const b = Math.pow(1 - t, power);
  return a / Math.max(Number.EPSILON, a + b);
}

function smootherstep(t) {
  t = clamp(t, 0, 1);
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function finiteNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function finitePositive(value, fallback = 1) {
  const n = finiteNumber(value, fallback);
  return n > 0 ? n : fallback;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, Number.isFinite(value) ? value : min));
}
