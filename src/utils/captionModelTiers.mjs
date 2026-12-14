// Local caption (whisper) model tiers shown in the Captions dialog. One
// source for the picker, its default and the "Recommended" tag, so the
// option marked Recommended is always the one a first-time user starts on.

export const DEFAULT_CAPTION_MODEL_ID = 'base'

export const CAPTION_MODEL_TIERS = Object.freeze([
  Object.freeze({ id: 'base', label: 'Fast', size: '142 MB', tag: 'Recommended' }),
  Object.freeze({ id: 'small', label: 'Accurate', size: '466 MB', tag: '' }),
  Object.freeze({ id: 'large-v3-turbo', label: 'Best', size: '1.6 GB', tag: 'Most accurate' }),
])

export const CAPTION_MODEL_TIER_IDS = Object.freeze(CAPTION_MODEL_TIERS.map((tier) => tier.id))

export function normalizeCaptionModelId(value) {
  return CAPTION_MODEL_TIER_IDS.includes(value) ? value : DEFAULT_CAPTION_MODEL_ID
}

/** Text of one picker option, e.g. "Fast (142 MB) ✓ · Recommended". */
export function captionModelOptionLabel(tier, { installed = false } = {}) {
  return `${tier.label} (${tier.size})${installed ? ' ✓' : ''}${tier.tag ? ` · ${tier.tag}` : ''}`
}
