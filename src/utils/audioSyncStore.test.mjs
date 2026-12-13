import test, { beforeEach } from 'node:test'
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
const reset = () => store.setState({ ...initial,
  tracks: [{ id: 'v', type: 'video' }, { id: 'a1', type: 'audio' }, { id: 'a2', type: 'audio' }],
  clips: [clip('camera', 'v', 2, 10, { linkGroupId: 'cam' }), clip('camera-audio', 'a1', 2, 10, { linkGroupId: 'cam' }),
    clip('recorder', 'a2', 0, 20)],
  transitions: [], markers: [], selectedClipIds: [], duration: 60, timelineFps: 24, rippleEditMode: false,
  history: [], historyIndex: -1, historyLastChangedAt: 0 })
const byId = () => Object.fromEntries(store.getState().clips.map((entry) => [entry.id, entry]))
beforeEach(reset)

test('applyAudioSync moves, mutes camera audio and links in a single undo step', () => {
  const states = []
  const off = store.subscribe((state) => states.push(state))
  const changed = store.getState().applyAudioSync({
    moves: [{ id: 'camera', startTime: 3.5 }, { id: 'camera-audio', startTime: 3.5 }],
    disableClipIds: ['camera-audio'], linkClipIds: ['camera', 'camera-audio', 'recorder'],
  })
  off()
  assert.equal(changed, true)
  const clips = byId()
  assert.equal(clips.camera.startTime, 3.5)
  assert.equal(clips['camera-audio'].startTime, 3.5)
  assert.equal(clips['camera-audio'].enabled, false)
  assert.equal(clips.camera.enabled, undefined)
  assert.ok(clips.camera.linkGroupId.startsWith('link-sync-'))
  assert.equal(clips.recorder.linkGroupId, clips.camera.linkGroupId)
  assert.equal(store.getState().history.length, 1)
  store.getState().undo()
  const restored = byId()
  assert.equal(restored.camera.startTime, 2)
  assert.equal(restored['camera-audio'].enabled, undefined)
  assert.equal(restored.recorder.linkGroupId, undefined)
  assert.ok(states.length >= 1)
})

test('applyAudioSync snaps to frames and does nothing (no history) when nothing would change', () => {
  assert.equal(store.getState().applyAudioSync({ moves: [{ id: 'camera', startTime: 2 }], disableClipIds: ['missing'] }), false)
  assert.equal(store.getState().applyAudioSync({}), false)
  assert.equal(store.getState().history.length, 0)
  assert.equal(store.getState().applyAudioSync({ moves: [{ id: 'recorder', startTime: 1.01 }] }), true)
  assert.equal(byId().recorder.startTime, 1)
})

test('a second "link synced clips" gets its own link group instead of merging into the first', () => {
  store.setState({ clips: [...store.getState().clips, clip('cam2', 'v', 30, 5), clip('rec2', 'a2', 30, 5)] })
  assert.equal(store.getState().applyAudioSync({ linkClipIds: ['camera', 'camera-audio', 'recorder'] }), true)
  assert.equal(store.getState().applyAudioSync({ linkClipIds: ['cam2', 'rec2'] }), true)
  const clips = byId()
  assert.equal(clips.cam2.linkGroupId, clips.rec2.linkGroupId)
  assert.notEqual(clips.cam2.linkGroupId, clips.recorder.linkGroupId)
  assert.equal(clips.camera.linkGroupId, clips.recorder.linkGroupId)
})
