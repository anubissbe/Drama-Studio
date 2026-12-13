import test from 'node:test'
import assert from 'node:assert/strict'
import { CLIP_AI_COMMAND_IDS, buildTimelineCommands } from './timelineCommands.js'

const handlers = (eligibility, opened = []) => ({
  getAutoReframeEligibility: () => eligibility,
  openAutoReframe: (clipId) => opened.push(clipId),
})
const command = (context, eligibility = { ok: true }, opened) => buildTimelineCommands(handlers(eligibility, opened), context)
  .find((item) => item.id === 'clip.auto-reframe')

test('Auto-reframe sits in the clip AI tools and the palette for video clips', () => {
  assert.ok(CLIP_AI_COMMAND_IDS.includes('clip.auto-reframe'))
  const opened = []
  const clip = { id: 'v1', type: 'video', assetId: 'a' }
  const entry = command({ clip, clipType: 'video', selectionCount: 1 }, { ok: true, aspectDiffers: true }, opened)
  assert.equal(entry.group, 'AI')
  assert.deepEqual(entry.clipTypes, ['video'])
  assert.equal(entry.available(), true)
  entry.run()
  assert.deepEqual(opened, ['v1'])
})

test('Auto-reframe explains why it cannot run', () => {
  assert.match(command({ clip: null, clipType: null })?.available(), /video clip/)
  assert.match(command({ clip: { id: 'i', type: 'image' }, clipType: 'image' }).available(), /video clip/)
  const rotated = command({ clip: { id: 'v', type: 'video' }, clipType: 'video' }, { ok: false, reason: 'Set the clip rotation back to 0° first.' })
  assert.equal(rotated.available(), 'Set the clip rotation back to 0° first.')
})
