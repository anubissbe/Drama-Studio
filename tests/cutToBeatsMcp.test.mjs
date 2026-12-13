import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { URL } from 'node:url'
import { analyzePacing, describeCutToBeatsPlan, pickCutToBeatsSelection, planCutToBeats } from '../src/utils/cutToBeats.mjs'
import { resolveTimelineTrack } from '../src/utils/tightenTrackGaps.mjs'

// Exercise the unchanged MCP handler body against a synthetic store.
const source = readFileSync(new URL('../src/services/mcpActions.js', import.meta.url), 'utf8')
const start = source.indexOf('function handleCutToBeats(payload = {}) {')
const end = source.indexOf('\nfunction handleSetTrackMixRole(', start)
assert.ok(start >= 0 && end > start)
const createHandler = Function('useTimelineStore', 'resolveTimelineTrack', 'summarizeTrack', 'normalizeStringList',
  'planCutToBeats', 'analyzePacing', 'describeCutToBeatsPlan', 'pickCutToBeatsSelection',
  source.slice(start, end) + '\nreturn handleCutToBeats')

const clip = (id, startTime, duration, patch = {}) => ({ id, name: id, trackId: 'v1', type: 'video', startTime, duration, trimStart: 0, trimEnd: duration, ...patch })
function fixture(statePatch = {}) {
  const applied = []
  const state = {
    timelineFps: 24,
    tracks: [{ id: 'v1', name: 'Video 1', type: 'video' }, { id: 'a1', name: 'Music', type: 'audio' }],
    clips: [clip('a', 0, 1.3), clip('b', 2, 2.2), { ...clip('song', 0, 10), trackId: 'a1', type: 'audio' }],
    transitions: [],
    markers: Array.from({ length: 9 }, (_, i) => ({ id: `m${i}`, time: i * 0.5, kind: 'beat' })),
    selectedClipIds: ['a', 'b', 'song'],
    cutToBeats: (options) => { applied.push(options); const { clips, tracks, ...rest } = planCutToBeats({ ...options, ...state, fps: 24 }); void clips; void tracks; return rest },
    ...statePatch,
  }
  const handler = createHandler({ getState: () => state }, resolveTimelineTrack, track => ({ id: track.id, name: track.name }),
    value => (Array.isArray(value) ? value.filter(Boolean).map(String) : []),
    planCutToBeats, analyzePacing, describeCutToBeatsPlan, pickCutToBeatsSelection)
  return { handler, applied, state }
}

test('cut_to_beats previews by default from the selection (the music clip is left out)', () => {
  const h = fixture()
  const result = h.handler({})
  assert.equal(result.previewOnly, true)
  assert.equal(h.applied.length, 0)
  assert.deepEqual(result.shots.map(shot => [shot.clipId, shot.startTime, shot.duration]), [['a', 0, 1], ['b', 1, 2]])
  assert.match(result.message, /^Would cut: 2 clips cut every beat on "Video 1"/)
  assert.match(result.pacingAfter, /Average shot 1\.5s/)
})

test('cut_to_beats applies through the store only with previewOnly false, by track name', () => {
  const h = fixture()
  const result = h.handler({ track: 'Video 1', everyNBeats: 2, previewOnly: false })
  assert.equal(result.success, true)
  assert.equal(result.undoable, true)
  assert.deepEqual(h.applied, [{ everyNBeats: 2, downbeatsOnly: false, beatsPerBar: 4, startSeconds: undefined, endSeconds: undefined, trackId: 'v1' }])
})

test('cut_to_beats reports refusals and unknown tracks without applying', () => {
  const h = fixture({ markers: [] })
  assert.equal(h.handler({ clipIds: ['a'] }).code, 'no-beats')
  const missing = fixture().handler({ track: 'Nope' })
  assert.equal(missing.success, false)
  const none = fixture({ selectedClipIds: [] }).handler({})
  assert.match(none.message, /select clips/)
})
