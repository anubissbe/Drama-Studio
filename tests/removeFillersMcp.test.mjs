import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { URL } from 'node:url'
import { planRangeCuts } from '../src/utils/transcriptCut.mjs'

// Exercise the unchanged MCP handler body with synthetic stores and a
// controlled finder, without booting the app or FFmpeg.
const source = readFileSync(new URL('../src/services/mcpActions.js', import.meta.url), 'utf8')
const start = source.indexOf('async function handleRemoveFillers(payload = {}) {')
const end = source.indexOf('\nasync function handleAutoDuckMusic(', start)
assert.ok(start >= 0 && end > start)
const createHandler = Function('useTimelineStore', 'findFillerRanges', 'planRangeCuts', source.slice(start, end) + '\nreturn handleRemoveFillers')

function fixture({ clipPatch = {}, ranges } = {}) {
  const clip = { id: 'clip-1', name: 'Take 1', trackId: 'a1', type: 'audio', assetId: 'x', startTime: 0, duration: 10, trimStart: 0, trimEnd: 10, ...clipPatch }
  const state = { clips: [clip], tracks: [{ id: 'a1', name: 'Audio 1', type: 'audio' }], transitions: [], timelineFps: 24, selectedClipIds: ['clip-1'] }
  const finderCalls = [], cutCalls = []
  const found = ranges || [
    { id: 'r1', start: 1, end: 1.5, duration: 0.5, kind: 'filler', text: 'um' },
    { id: 'r2', start: 4, end: 5, duration: 1, kind: 'silence' },
  ]
  const store = { getState: () => ({ ...state, cutClipRanges: (args) => {
    cutCalls.push(args)
    const summary = planRangeCuts({ ...state, ...args, fps: 24 })
    delete summary.clips
    delete summary.transitions
    return summary
  } }) }
  const handler = createHandler(store, async (clipId, options) => {
    finderCalls.push([clipId, options])
    return { ok: true, clip: { id: clip.id, name: clip.name }, ranges: found, notes: [] }
  }, planRangeCuts)
  return { handler, finderCalls, cutCalls }
}

test('remove_fillers previews by default and passes the detection options through', async () => {
  const h = fixture()
  const result = await h.handler({ language: 'ja', silenceSource: 'words', minSilenceSeconds: 1, fillerWords: ['えー'] })
  assert.equal(result.previewOnly, true)
  assert.equal(result.rangeCount, 2)
  assert.equal(result.removedSeconds, 1.5)
  assert.match(result.message, /Would cut 2 parts \(1\.50s\)/)
  assert.equal(h.cutCalls.length, 0, 'preview changes nothing')
  assert.equal(h.finderCalls[0][0], 'clip-1', 'defaults to the selected clip')
  assert.deepEqual([h.finderCalls[0][1].language, h.finderCalls[0][1].silenceSource, h.finderCalls[0][1].fillers], ['ja', 'words', ['えー']])
})

test('remove_fillers applies only the chosen range ids in one store call', async () => {
  const h = fixture()
  const result = await h.handler({ clipId: 'clip-1', rangeIds: ['r2'], previewOnly: false })
  assert.equal(result.success, true)
  assert.equal(result.undoable, true)
  assert.equal(h.cutCalls.length, 1)
  assert.deepEqual(h.cutCalls[0].ranges.map(range => range.id), ['r2'])
  assert.equal(result.removedSeconds, 1)
})

test('remove_fillers reports refusals and empty results without cutting', async () => {
  const locked = fixture({ clipPatch: { locked: true } })
  const refused = await locked.handler({ clipId: 'clip-1', previewOnly: false })
  assert.equal(refused.success, false)
  assert.equal(refused.code, 'locked')
  assert.equal(locked.cutCalls.length, 0)
  const empty = await fixture({ ranges: [] }).handler({ clipId: 'clip-1' })
  assert.equal(empty.changed, false)
})
