// Labels for the Long Shot setup and cost screens. Numbers use one format
// (en-US, like the rest of the credit and dollar amounts in Generate), and a
// Comfy Cloud run never headlines as free: its GPU time is billed by the plan.
import { formatCreditCount, formatUsdValue } from './comfyCredits.js'

export function formatLongShotSeconds(value) {
  const seconds = Number(value) || 0
  if (seconds < 60) return `${Math.round(seconds * 10) / 10} s`
  const minutes = Math.floor(seconds / 60)
  const rest = Math.round(seconds - minutes * 60)
  return rest ? `${minutes} min ${rest} s` : `${minutes} min`
}

const range = (min, max, format) => (Math.abs(max - min) < 1e-9 ? format(min) : `${format(min)}–${format(max)}`)

/** The headline total for estimateLongShotCost's result. */
export function formatLongShotCost(cost) {
  if (!cost?.total) return 'Not known up front'
  const { min, max } = cost.total
  if (max === 0) {
    return cost.route === 'cloud' ? 'Billed by your Comfy Cloud plan' : 'No credits'
  }
  const credits = range(min, max, formatCreditCount)
  const usd = cost.usd ? range(cost.usd.min, cost.usd.max, formatUsdValue) : ''
  const cloudPlan = cost.route === 'cloud' ? ' + Comfy Cloud plan time' : ''
  return `${credits} credits${usd ? ` (~${usd})` : ''}${cloudPlan}`
}

/**
 * " (rounded to whole segments)" only when the timeline length the creator
 * sees differs from the length they asked for. Chained segments share a frame,
 * so a dropped one-frame tail is not worth a note.
 */
export function longShotRoundingNote(requestedSeconds, plan) {
  if (!plan?.roundedDown) return ''
  return formatLongShotSeconds(requestedSeconds) === formatLongShotSeconds(plan.totalSeconds)
    ? ''
    : ' (rounded to whole segments)'
}
