/**
 * Chroma key (green / blue screen) math shared by the GLSL effect shader in
 * glslEffects.js and the node tests.
 *
 * The key works in the CbCr plane of BT.601 YCbCr: a pixel whose chroma is
 * close to the key color's chroma becomes transparent, a soft band beyond
 * the tolerance fades it in, and a wider band desaturates leftover green/blue
 * "spill" on edges and hair. Brightness is ignored, so shadows on the screen
 * key out together with the lit parts.
 *
 * `computeChromaKeyPixel` is the CPU reference for the per-pixel shader math
 * (`applyChromaKey` in glslEffects.js). Keep the two in step.
 */

export const CHROMA_KEY_EFFECT_ID = 'glslChromaKey'

export const CHROMA_KEY_PRESET_COLORS = Object.freeze({
  green: Object.freeze({ keyRed: 0, keyGreen: 255, keyBlue: 0 }),
  blue: Object.freeze({ keyRed: 0, keyGreen: 0, keyBlue: 255 }),
})

export const CHROMA_KEY_DEFAULTS = Object.freeze({
  ...CHROMA_KEY_PRESET_COLORS.green,
  similarity: 40,
  softness: 8,
  spill: 10,
  showMatte: 0,
})

/** Setting keys that together form the key color (0-255 each). */
export const CHROMA_KEY_COLOR_KEYS = Object.freeze(['keyRed', 'keyGreen', 'keyBlue'])

const clamp = (value, min, max, fallback) => {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.max(min, Math.min(max, parsed))
}

const clamp01 = (value) => Math.max(0, Math.min(1, value))

/** BT.601 chroma of an RGB color with 0..1 channels. Cb/Cr are in -0.5..0.5. */
export function rgbToCbCr(r, g, b) {
  return {
    cb: -0.168736 * r - 0.331264 * g + 0.5 * b,
    cr: 0.5 * r - 0.418688 * g - 0.081312 * b,
  }
}

export function luminance(r, g, b) {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** `#rgb` / `#rrggbb` (with or without `#`) to `{ keyRed, keyGreen, keyBlue }`, or null. */
export function hexToChromaKeyColor(hex) {
  const raw = String(hex || '').trim().replace(/^#/, '')
  const full = /^[0-9a-f]{3}$/i.test(raw)
    ? raw.split('').map((digit) => digit + digit).join('')
    : raw
  if (!/^[0-9a-f]{6}$/i.test(full)) return null
  return {
    keyRed: parseInt(full.slice(0, 2), 16),
    keyGreen: parseInt(full.slice(2, 4), 16),
    keyBlue: parseInt(full.slice(4, 6), 16),
  }
}

export function chromaKeyColorToHex(settings = {}) {
  return `#${CHROMA_KEY_COLOR_KEYS.map((key) => {
    const value = Math.round(clamp(settings[key], 0, 255, CHROMA_KEY_DEFAULTS[key]))
    return value.toString(16).padStart(2, '0')
  }).join('')}`
}

/**
 * Accept a `keyColor` hex (agents, presets typed by hand) or a named preset
 * (`green` / `blue`) and expand it into the numeric color settings. Other
 * keys pass through untouched; explicit keyRed/keyGreen/keyBlue win.
 */
export function expandChromaKeyColorInput(settings = {}) {
  if (!settings || typeof settings !== 'object') return settings
  if (!Object.prototype.hasOwnProperty.call(settings, 'keyColor')) return settings
  const { keyColor, ...rest } = settings
  const named = CHROMA_KEY_PRESET_COLORS[String(keyColor || '').trim().toLowerCase()]
  const color = named || hexToChromaKeyColor(keyColor)
  if (!color) {
    throw new Error(`keyColor must be "green", "blue" or a hex color like "#00ff00" (got "${keyColor}").`)
  }
  return { ...color, ...rest }
}

/**
 * Convert chroma key effect settings into shader uniform values. The keys
 * map one-to-one onto `u_<key>` uniforms in the GLSL effect shader.
 */
export function getChromaKeyUniforms(settings = {}) {
  const r = clamp(settings.keyRed, 0, 255, CHROMA_KEY_DEFAULTS.keyRed) / 255
  const g = clamp(settings.keyGreen, 0, 255, CHROMA_KEY_DEFAULTS.keyGreen) / 255
  const b = clamp(settings.keyBlue, 0, 255, CHROMA_KEY_DEFAULTS.keyBlue) / 255
  const { cb, cr } = rgbToCbCr(r, g, b)
  return {
    chromaKeyEnabled: 1,
    chromaKeyCb: cb,
    chromaKeyCr: cr,
    chromaKeySimilarity: clamp(settings.similarity, 0, 100, CHROMA_KEY_DEFAULTS.similarity) / 100,
    chromaKeySoftness: clamp(settings.softness, 0, 100, CHROMA_KEY_DEFAULTS.softness) / 100,
    chromaKeySpill: clamp(settings.spill, 0, 100, CHROMA_KEY_DEFAULTS.spill) / 100,
    chromaKeyShowMatte: Number(settings.showMatte) >= 0.5 ? 1 : 0,
  }
}

/** Uniform values that leave every pixel untouched. */
export const CHROMA_KEY_DISABLED_UNIFORMS = Object.freeze({
  ...getChromaKeyUniforms(CHROMA_KEY_DEFAULTS),
  chromaKeyEnabled: 0,
})

// Guard used by the shader too: a zero-width band means a hard edge.
const MIN_BAND = 0.0001

/**
 * CPU reference of the shader's per-pixel key for a flat area (the shader
 * additionally averages the chroma distance over a small cross of
 * neighbours to calm sensor noise). Channels are 0..1, unpremultiplied.
 * Returns the keyed color plus `mask` (1 = keep, 0 = keyed out).
 */
export function computeChromaKeyPixel(rgba, uniforms) {
  const [r, g, b, a = 1] = rgba
  if (!uniforms || uniforms.chromaKeyEnabled < 0.5) return { r, g, b, a, mask: 1 }
  const { cb, cr } = rgbToCbCr(r, g, b)
  const distance = Math.hypot(cb - uniforms.chromaKeyCb, cr - uniforms.chromaKeyCr)
  const baseMask = distance - uniforms.chromaKeySimilarity
  const mask = clamp01(baseMask / Math.max(uniforms.chromaKeySoftness, MIN_BAND)) ** 1.5
  const spillKeep = clamp01(baseMask / Math.max(uniforms.chromaKeySpill, MIN_BAND)) ** 1.5
  const desat = luminance(r, g, b)
  const mix = (from, to) => from + (to - from) * spillKeep
  if (uniforms.chromaKeyShowMatte >= 0.5) return { r: mask, g: mask, b: mask, a, mask }
  return { r: mix(desat, r), g: mix(desat, g), b: mix(desat, b), a: a * mask, mask }
}
