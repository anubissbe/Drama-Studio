// Long Shot cost screen: one number format, no "No credits" headline for a
// Comfy Cloud run, and no rounding note when nothing visible was rounded.
import test from 'node:test'
import assert from 'node:assert/strict'
import { formatLongShotCost, longShotRoundingNote } from './longShotCostLabel.mjs'
import { buildLongShotPlan, estimateLongShotCost, splitLongShot } from './longShotPlan.mjs'
import { formatCreditCount } from './comfyCredits.js'

test('credits use the same decimal point as dollars, whatever the system locale', () => {
  // The Kling repro: 2 x 88.62 credits.
  assert.equal(formatCreditCount(177.24), '177.24')
  assert.equal(formatCreditCount(1234.5), '1,234.50')
  const cost = estimateLongShotCost({ segments: [{ generateSeconds: 5 }, { generateSeconds: 5 }], route: 'local', creditsPerRun: 88.62, referenceSeconds: 5 })
  assert.equal(formatLongShotCost(cost), '177.24 credits (~$0.84)')
})

test('a Comfy Cloud estimate never headlines as free', () => {
  const segments = [{ generateSeconds: 5 }, { generateSeconds: 5 }]
  const cloud = estimateLongShotCost({ segments, route: 'cloud' })
  assert.equal(cloud.total.max, 0)
  assert.equal(formatLongShotCost(cloud), 'Billed by your Comfy Cloud plan')
  assert.doesNotMatch(formatLongShotCost(cloud), /No credits/)
  const paidCloud = estimateLongShotCost({ segments, route: 'cloud', creditsPerRun: 10, perSecond: false })
  assert.match(formatLongShotCost(paidCloud), /^20 credits \(~\$0\.09[0-9]*\) \+ Comfy Cloud plan time$/)
  assert.equal(formatLongShotCost(estimateLongShotCost({ segments, route: 'local' })), 'No credits')
})

test('10 s from 5 s segments does not say it was rounded', () => {
  const split = splitLongShot({ totalSeconds: 10, segmentSeconds: 5, allowedDurations: [5], fps: 24 })
  assert.equal(split.segments.length, 2)
  assert.equal(split.roundedDown, true, 'a one-frame tail was dropped')
  assert.equal(longShotRoundingNote(10, split), '')
  // A visible cut still says so.
  assert.equal(longShotRoundingNote(10.4, { roundedDown: true, totalSeconds: 9.96 }), ' (rounded to whole segments)')
  assert.equal(longShotRoundingNote(10, { roundedDown: false, totalSeconds: 10 }), '')
})

test('the plan exposes the route on its cost for the label', () => {
  const plan = buildLongShotPlan({ workflowId: 'wan22-i2v', totalSeconds: 10, segmentSeconds: 5, durationPresets: [5], fps: 24, basePrompt: 'A slow walk', route: 'cloud' })
  assert.equal(plan.ok, true, plan.reason)
  assert.equal(plan.cost.route, 'cloud')
  assert.equal(formatLongShotCost(plan.cost), 'Billed by your Comfy Cloud plan')
})
