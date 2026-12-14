export const COMFY_CREDITS_PER_USD = 211

export function formatCreditCount(value) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return '—'
  // en-US like formatUsdValue, so credits and dollars on one screen share a
  // decimal separator whatever the system locale is.
  return numeric.toLocaleString('en-US', {
    minimumFractionDigits: numeric % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })
}

/**
 * The account balance in the title-bar credits chip: always two decimals
 * ("7,395.96"), and en-US like formatCreditCount, so the chip and a cost
 * total on the same screen never use different decimal separators.
 */
export function formatCreditBalance(value) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return '-'
  return numeric.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
}

export function formatCreditsPerSecond(value) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric) || numeric < 0) return 'Unknown'
  return `${formatCreditCount(numeric)} credits / sec`
}

export function createExactCreditsEstimate(value) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric) || numeric < 0) return null
  return {
    min: numeric,
    max: numeric,
  }
}

export function normalizeCreditsEstimate(estimate) {
  if (estimate == null) return null
  if (typeof estimate === 'number') return createExactCreditsEstimate(estimate)
  if (typeof estimate !== 'object') return null

  const min = Number(estimate.min)
  const max = Number(estimate.max)
  if (!Number.isFinite(min) || !Number.isFinite(max)) return null

  return {
    min,
    max,
  }
}

export function formatCreditsRange(estimatedCredits, multiplier = 1) {
  const normalized = normalizeCreditsEstimate(estimatedCredits)
  if (!normalized) return 'Unknown'

  const scale = Math.max(0, Number(multiplier) || 0)
  const scaledMin = normalized.min * scale
  const scaledMax = normalized.max * scale

  if (Math.abs(scaledMax - scaledMin) < 1e-9) {
    return `${formatCreditCount(scaledMin)} credits`
  }
  return `${formatCreditCount(scaledMin)}-${formatCreditCount(scaledMax)} credits`
}

export function formatUsdValue(value) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return 'Unknown'
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 3,
  }).format(numeric)
}

export function formatUsdRangeFromCredits(estimatedCredits, multiplier = 1) {
  const normalized = normalizeCreditsEstimate(estimatedCredits)
  if (!normalized) return 'Unknown'

  const scale = Math.max(0, Number(multiplier) || 0)
  const usdMin = (normalized.min * scale) / COMFY_CREDITS_PER_USD
  const usdMax = (normalized.max * scale) / COMFY_CREDITS_PER_USD

  if (Math.abs(usdMax - usdMin) < 1e-9) {
    return `~${formatUsdValue(usdMin)}`
  }
  return `~${formatUsdValue(usdMin)}-${formatUsdValue(usdMax)}`
}

export function extractCreditCountFromText(text = '') {
  const normalized = String(text || '')
  if (!normalized) return null

  const priceMatch = normalized.match(/price:\s*([0-9][0-9,]*(?:\.\d+)?)\s*credits?/i)
  const fallbackMatch = normalized.match(/([0-9][0-9,]*(?:\.\d+)?)\s*credits?/i)
  const rawValue = priceMatch?.[1] || fallbackMatch?.[1] || ''
  if (!rawValue) return null

  const parsed = Number(rawValue.replace(/,/g, ''))
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
}

// Balance fields returned by https://api.comfy.org/customers/balance. Despite
// the "micros" name the value is in US cents (ComfyUI's own frontend and
// electron/main.js extractComfyCloudCreditBalance treat it that way).
// In order of preference: the effective balance already subtracts pending
// charges, which is what ComfyUI's own Credits panel shows.
const COMFY_ORG_BALANCE_CENT_KEYS = [
  'effectivebalancemicros',
  'effectivebalancecents',
  'amountmicros',
  'amountcents',
  'balancemicros',
  'cloudcreditbalancecents',
]

/**
 * Credits from a Comfy.org /customers/balance payload, or null when it has no
 * balance field. Converts cents to credits at COMFY_CREDITS_PER_USD.
 */
export function creditsFromComfyOrgBalancePayload(payload) {
  if (!payload || typeof payload !== 'object') return null
  const byKey = new Map()
  for (const [rawKey, rawValue] of Object.entries(payload)) {
    byKey.set(String(rawKey || '').trim().toLowerCase().replace(/[\s_-]/g, ''), rawValue)
  }
  for (const key of COMFY_ORG_BALANCE_CENT_KEYS) {
    const rawValue = byKey.get(key)
    if (rawValue === undefined || rawValue === null || rawValue === '') continue
    const cents = typeof rawValue === 'number' ? rawValue : Number(String(rawValue).trim())
    if (Number.isFinite(cents)) return (cents / 100) * COMFY_CREDITS_PER_USD
  }
  return null
}
