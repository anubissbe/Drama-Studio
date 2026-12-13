import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { URL, fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import {
  applyShotSplit, applyShotSplitToClips, getShotClipBlocker, mapSourceCutsToClipTimes, planShotMarkers, planShotSplit,
} from './shotSplit.mjs'

const require = createRequire(import.meta.url)
const code = buildSync({ entryPoints: [fileURLToPath(new URL('../stores/timelineStore.js', import.meta.url))],
  bundle: true, write: false, format: 'cjs', platform: 'node', external: ['react', 'zustand', 'zustand/*'],
}).outputFiles[0].text
const module = { exports: {} }
Function('require', 'module', 'exports', 'localStorage', code)(require, module, module.exports,
  { getItem: () => null, setItem() {}, removeItem() {} })
const store = module.exports.useTimelineStore
const initial = store.getState()

const ASSET = { id: 'footage', name: 'Footage', type: 'video', duration: 60, url: 'file:///footage.mp4', settings: { fps: 24 } }
const getAsset = (id) => (id === ASSET.id ? ASSET : null)
const clip = (id, trackId, startTime, duration, patch = {}) => ({
  id, trackId, startTime, duration, type: trackId.startsWith('a') ? 'audio' : 'video', assetId: ASSET.id, name: id,
  trimStart: 0, trimEnd: duration, sourceDuration: 60, sourceTimeScale: 1, timelineFps: 24, sourceFps: 24, speed: 1,
  transform: {}, ...patch,
})
const reset = (clips) => store.setState({
  ...initial,
  tracks: [{ id: 'v1', type: 'video' }, { id: 'a1', type: 'audio' }],
  clips, transitions: [], markers: [], markerCounter: 1, clipCounter: 50,
  duration: 120, timelineFps: 24, rippleEditMode: false, selectedClipIds: [],
  history: [], historyIndex: -1, historyLastChangedAt: 0,
})
const ranges = (trackId) => store.getState().clips.filter((c) => c.trackId === trackId)
  .sort((a, b) => a.startTime - b.startTime)
  .map((c) => [+c.startTime.toFixed(4), +c.duration.toFixed(4), +c.trimStart.toFixed(4), +c.trimEnd.toFixed(4)])

beforeEach(() => reset([]))

test('maps source cuts into a trimmed clip, dropping cuts outside the trim and within a frame of an edge', () => {
  // Shows source 10..20 at timeline 5..15.
  const trimmed = clip('c', 'v1', 5, 10, { trimStart: 10, trimEnd: 20 })
  assert.deepEqual(mapSourceCutsToClipTimes(trimmed, [3, 10, 10.02, 12.5, 18, 19.99, 25], 24), [7.5, 13])
})

test('maps source cuts into a sped-up and an fps-conformed clip, snapped to frames', () => {
  // 2x speed: source 0..20 plays over timeline 0..10.
  const fast = clip('f', 'v1', 0, 10, { trimEnd: 20, speed: 2 })
  assert.deepEqual(mapSourceCutsToClipTimes(fast, [4, 9, 15.01], 24), [2, 4.5, 7.5])
  // 30 fps source on a 24 fps timeline without sourceTimeScale: scale 0.8.
  const conformed = clip('k', 'v1', 1, 10, { sourceTimeScale: undefined, sourceFps: 30, timelineFps: 24, trimEnd: 8 })
  assert.deepEqual(mapSourceCutsToClipTimes(conformed, [4], 24), [6])
  assert.deepEqual(mapSourceCutsToClipTimes(clip('s', 'v1', 0, 10), [1.01], 24), [1])
})

test('reversed, speed-ramped, locked and non-video clips are refused with a reason', () => {
  assert.match(getShotClipBlocker(clip('r', 'v1', 0, 5, { reverse: true }), {}), /reverse/)
  assert.match(getShotClipBlocker(clip('r', 'v1', 0, 5, { keyframes: { speed: [{ time: 0 }] } }), {}), /speed ramp/)
  assert.match(getShotClipBlocker(clip('r', 'v1', 0, 5), { locked: true }), /locked/)
  assert.match(getShotClipBlocker(clip('t', 'v1', 0, 5, { type: 'text' }), {}), /video/)
  assert.equal(getShotClipBlocker(clip('ok', 'v1', 0, 5), {}), null)
  reset([clip('r', 'v1', 0, 10, { reverse: true })])
  const plan = planShotSplit(store.getState(), 'r', [5])
  assert.equal(plan.ok, false)
})

test('splits a trimmed, sped clip and its linked sound at every shot in one undo step', () => {
  // Video and sound show source 10..30 at 2x over timeline 4..14.
  const patch = { trimStart: 10, trimEnd: 30, speed: 2, linkGroupId: 'pair' }
  reset([clip('pic', 'v1', 4, 10, patch), clip('snd', 'a1', 4, 10, patch)])
  const before = store.getState().clips
  const plan = planShotSplit(store.getState(), 'pic', [12, 20, 26])
  assert.deepEqual(plan.times, [5, 9, 12])
  assert.deepEqual(plan.memberIds, ['pic', 'snd'])

  const result = applyShotSplit(store, plan, getAsset)
  assert.equal(result.ok, true)
  assert.equal(store.getState().history.length, 1, 'one history checkpoint')
  const expected = [[4, 1, 10, 12], [5, 4, 12, 20], [9, 3, 20, 26], [12, 2, 26, 30]]
  assert.deepEqual(ranges('v1'), expected)
  assert.deepEqual(ranges('a1'), expected)
  for (const piece of store.getState().clips) assert.equal(piece.speed, 2)
  // Picture and sound pieces between the same cuts stay linked to each other only.
  const groups = (trackId) => store.getState().clips.filter((c) => c.trackId === trackId)
    .sort((a, b) => a.startTime - b.startTime).map((c) => c.linkGroupId)
  assert.deepEqual(groups('v1'), groups('a1'))
  assert.equal(new Set(groups('v1')).size, 4)
  assert.equal(groups('v1')[0], 'pair')

  store.getState().undo()
  assert.deepEqual(store.getState().clips.map((c) => [c.id, c.startTime, c.duration, c.trimStart, c.trimEnd]),
    before.map((c) => [c.id, c.startTime, c.duration, c.trimStart, c.trimEnd]))
})

test('splits several clips that use the media in one undo step and skips those it cannot cut', () => {
  reset([
    clip('one', 'v1', 0, 10),
    clip('two', 'v1', 20, 5, { trimStart: 3, trimEnd: 8 }),
    clip('back', 'v1', 30, 5, { reverse: true }),
  ])
  const outcome = applyShotSplitToClips(store, ['one', 'two', 'back'], [4, 6], getAsset)
  assert.equal(outcome.ok, true)
  assert.deepEqual(outcome.splitClipIds, ['one', 'two'])
  assert.deepEqual(outcome.skipped.map((s) => s.clipId), ['back'])
  assert.equal(store.getState().history.length, 1)
  assert.deepEqual(ranges('v1').map(([start, duration]) => [start, duration]),
    [[0, 4], [4, 2], [6, 4], [20, 1], [21, 2], [23, 2], [30, 5]])
  store.getState().undo()
  assert.equal(store.getState().clips.length, 3)
})

test('nothing inside the clip: no history entry and a reason', () => {
  reset([clip('one', 'v1', 0, 10)])
  const outcome = applyShotSplitToClips(store, ['one'], [12, 30], getAsset)
  assert.equal(outcome.ok, false)
  assert.match(outcome.reason, /No shot changes/)
  assert.equal(store.getState().history.length, 0)
})

test('marker plan lists each timeline cut once across clips', () => {
  reset([clip('one', 'v1', 0, 10), clip('dup', 'v1', 0, 10), clip('two', 'v1', 20, 10, { trimStart: 0, trimEnd: 10 })])
  const markers = planShotMarkers(store.getState(), ['one', 'dup', 'two'], [2.5, 5])
  assert.deepEqual(markers.map((m) => m.time), [2.5, 5, 22.5, 25])
  assert.ok(markers.every((m) => m.label === 'Shot'))
  store.getState().addMarkersBatch(markers)
  assert.equal(store.getState().markers.length, 4)
  assert.equal(store.getState().history.length, 1)
})
