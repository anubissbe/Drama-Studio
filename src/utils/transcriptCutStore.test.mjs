import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { URL, fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'

const require = createRequire(import.meta.url)
const code = buildSync({ entryPoints: [fileURLToPath(new URL('../stores/timelineStore.js', import.meta.url))],
  bundle: true, write: false, format: 'cjs', platform: 'node', external: ['react', 'zustand', 'zustand/*'],
}).outputFiles[0].text
const module = { exports: {} }
Function('require', 'module', 'exports', 'localStorage', code)(require, module, module.exports,
  { getItem: () => null, setItem() {}, removeItem() {} })
const store = module.exports.useTimelineStore, initial = store.getState()
const clip = (id, trackId, startTime, duration, patch = {}) => ({ id, trackId, startTime, duration,
  type: trackId.startsWith('a') ? 'audio' : 'video', assetId: id, trimStart: 0, trimEnd: duration,
  sourceDuration: 100, sourceTimeScale: 1, timelineFps: 24, sourceFps: 24, speed: 1, ...patch })

test('cutClipRanges cuts a linked pair in one atomic, undoable step', () => {
  store.setState({ ...initial,
    tracks: [{ id: 'v', name: 'Video 1', type: 'video' }, { id: 'a1', name: 'Audio 1', type: 'audio' },
      { id: 'cap', name: 'Captions', type: 'video', role: 'captions' }],
    clips: [clip('clip-1', 'v', 0, 6, { linkGroupId: 'p1' }), clip('clip-2', 'a1', 0, 6, { linkGroupId: 'p1' }),
      clip('clip-3', 'v', 6, 2),
      { id: 'clip-4', trackId: 'cap', type: 'captions', startTime: 0, duration: 8, trimStart: 0, trimEnd: 8,
        captions: { cues: [{ id: 'c', start: 4, end: 5, text: 'later' }] } }],
    transitions: [], timelineFps: 24, clipCounter: 5, history: [], historyIndex: -1 })
  const before = JSON.stringify(store.getState().clips)
  const states = [], off = store.subscribe(state => states.push(state))
  const result = store.getState().cutClipRanges({ clipId: 'clip-2', ranges: [{ start: 1, end: 2 }, { start: 3, end: 3.5 }] })
  off()
  assert.equal(result.ok, true, result.reason)
  assert.equal(result.changed, true)
  assert.equal('clips' in result, false)
  assert.equal(states.length, 1, 'one atomic publish')
  const after = store.getState()
  assert.deepEqual(after.clips.filter(c => c.trackId === 'a1').map(c => [c.startTime, c.duration, c.trimStart]), [[0, 1, 0], [1, 1, 2], [2, 2.5, 3.5]])
  assert.deepEqual(after.clips.filter(c => c.trackId === 'v').map(c => [c.id, c.startTime]),
    [['clip-1', 0], ['clip-5', 1], ['clip-6', 2], ['clip-3', 4.5]])
  assert.deepEqual(after.clips.find(c => c.id === 'clip-4').captions.cues.map(c => [c.start, c.end]), [[2.5, 3.5]])
  assert.ok(after.clipCounter >= 9)
  assert.equal(after.history.length, 1)
  store.getState().undo()
  assert.equal(JSON.stringify(store.getState().clips), before)
})

test('cutClipRanges refuses without touching history', () => {
  store.setState({ ...initial, tracks: [{ id: 'a1', name: 'Audio 1', type: 'audio', locked: true }],
    clips: [clip('clip-1', 'a1', 0, 4)], transitions: [], timelineFps: 24, history: [], historyIndex: -1 })
  const result = store.getState().cutClipRanges({ clipId: 'clip-1', ranges: [{ start: 1, end: 2 }] })
  assert.equal(result.ok, false)
  assert.equal(store.getState().history.length, 0)
  assert.equal(store.getState().clips[0].duration, 4)
})
