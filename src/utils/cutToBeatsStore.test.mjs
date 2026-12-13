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
const clip = (id, trackId, startTime, duration, patch = {}) => ({ id, name: id, trackId, startTime, duration,
  type: trackId.startsWith('a') ? 'audio' : 'video', assetId: id, trimStart: 0, trimEnd: duration,
  sourceDuration: 100, sourceTimeScale: 1, timelineFps: 24, sourceFps: 24, speed: 1, ...patch })

test('cutToBeats is one atomic, undoable step that reads the beat markers', () => {
  store.setState({ ...initial,
    tracks: [{ id: 'v', name: 'Video 1', type: 'video' }, { id: 'a1', name: 'Music', type: 'audio' }],
    clips: [clip('v1', 'v', 0, 1.3), clip('v2', 'v', 2, 2.2), clip('song', 'a1', 0, 10)],
    markers: [],
    transitions: [], timelineFps: 24, history: [], historyIndex: -1, duration: 60 })
  store.getState().addMarkersBatch([0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4].map(time => ({ time, color: '#38bdf8', kind: 'beat' })))
  assert.equal(store.getState().markers[0].kind, 'beat', 'addMarkersBatch keeps the beat tag')
  const before = store.getState().clips.map(c => [c.id, c.startTime, c.duration])
  const states = [], off = store.subscribe(state => states.push(state))
  const result = store.getState().cutToBeats({ clipIds: ['v1', 'v2'] })
  off()
  assert.equal(result.ok, true, result.reason)
  assert.equal(result.changed, true)
  assert.equal('clips' in result, false)
  assert.equal(states.length, 1, 'one atomic publish')
  assert.deepEqual(store.getState().clips.map(c => [c.id, c.startTime, c.duration]), [['v1', 0, 1], ['v2', 1, 2], ['song', 0, 10]])
  store.getState().undo()
  assert.deepEqual(store.getState().clips.map(c => [c.id, c.startTime, c.duration]), before)
  assert.equal(store.getState().markers.length, 9, 'undo keeps the beat markers')
})

test('cutToBeats refuses without beat markers and changes nothing', () => {
  store.setState({ ...initial, tracks: [{ id: 'v', name: 'Video 1', type: 'video' }],
    clips: [clip('v1', 'v', 0, 1.3)], markers: [{ id: 'marker-1', time: 1, label: '', color: '#f5c451' }],
    transitions: [], timelineFps: 24, history: [], historyIndex: -1 })
  const result = store.getState().cutToBeats({ clipIds: ['v1'] })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'no-beats')
  assert.equal(store.getState().history.length, 0)
})
