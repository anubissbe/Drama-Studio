const DEFAULT_FONT_FAMILY = 'Inter'

// Families the renderer bundles through @fontsource-variable (src/main.jsx).
// Those packages register the face as "<Name> Variable", not "<Name>", so a
// clip saved with fontFamily "Inter" would fall back to a serif face on any
// machine without Inter installed. Map the plain name to the bundled face.
const BUNDLED_FONT_ALIASES = Object.freeze({
  inter: 'Inter Variable',
  sora: 'Sora Variable',
  'jetbrains mono': 'JetBrains Mono Variable',
})

export function normalizeFontFamilyName(value, fallback = null) {
  if (typeof value !== 'string') return fallback
  let normalized = value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  const hasMatchingQuotes = (
    (normalized.startsWith('"') && normalized.endsWith('"'))
    || (normalized.startsWith("'") && normalized.endsWith("'"))
  )
  if (hasMatchingQuotes && normalized.length >= 2) {
    normalized = normalized.slice(1, -1).trim()
  }

  if (!normalized || normalized.length > 160) return fallback
  return normalized
}

/** The bundled web-font face that stands in for a family name, if any. */
export function getBundledFontAlias(value) {
  const family = normalizeFontFamilyName(value, null)
  if (!family) return null
  return BUNDLED_FONT_ALIASES[family.toLowerCase()] || null
}

function quoteFamily(family) {
  const escaped = family
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
  return `"${escaped}"`
}

/**
 * Serialize one font family as a quoted CSS string token. Families the app
 * bundles (Inter, Sora, JetBrains Mono) are followed by their bundled face so
 * text never drops to the platform's serif default.
 */
export function quoteCssFontFamily(value, fallback = DEFAULT_FONT_FAMILY) {
  const family = normalizeFontFamilyName(value, fallback) || DEFAULT_FONT_FAMILY
  const alias = getBundledFontAlias(family)
  return alias ? `${quoteFamily(family)}, ${quoteFamily(alias)}` : quoteFamily(family)
}

export { DEFAULT_FONT_FAMILY }
