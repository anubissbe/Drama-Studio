import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'

const require = createRequire(import.meta.url)
const code = buildSync({ entryPoints: [fileURLToPath(new URL('../stores/timelineStore.js', import.meta.url))],
  bundle: true, write: false, format: 'cjs', platform: 'node', external: ['react', 'zustand', 'zustand/*'],
}).outputFiles[0].text
const module = { exports: {} }
Function('require', 'module', 'exports', 'localStorage', code)(require, module, module.exports,
  { getItem: () => null, setItem() {}, removeItem() {} })
const store = module.exports.useTimelineStore, initial = store.getState()

const part = (id, trackId, type, startTime, duration, trimStart, linkGroupId) => ({ id, trackId, type,
  assetId: 'talking', startTime, duration, trimStart, trimEnd: trimStart + duration, sourceDuration: 20,
  speed: 1, linkGroupId })
const reset = (clips) => store.setState({ ...initial, clips,
  tracks: [{ id: 'video-1', type: 'video' }, { id: 'audio-1', type: 'audio' }],
  transitions: [], selectedClipIds: [], timelineFps: 30, rippleEditMode: true,
  history: [], historyIndex: -1, historyLastChangedAt: 0 })

test('ripple delete refuses when linked followers would move by different amounts', () => {
  // E2E repro: both video halves had their head trimmed by 1.2 s, the audio halves did not.
  reset([
    part('v1', 'video-1', 'video', 1.2, 8.867, 1.2, 'link-a'),
    part('a1', 'audio-1', 'audio', 0, 10.067, 0, 'link-a'),
    part('v2', 'video-1', 'video', 11.267, 8.733, 11.267, 'link-b'),
    part('a2', 'audio-1', 'audio', 10.067, 9.933, 10.067, 'link-b'),
  ])
  const before = store.getState()
  const preview = before.previewRippleDeleteClipIds(['v1'])
  assert.equal(preview.ok, false)
  assert.match(preview.reason, /out of sync/)
  assert.equal(store.getState().rippleDeleteClipIds(['v1']), false)
  assert.equal(store.getState().clips, before.clips)
  assert.equal(store.getState().history.length, 0)
})

test('ripple delete still shifts linked followers when both tracks lose the same length', () => {
  reset([
    part('v1', 'video-1', 'video', 0, 10, 0, 'link-a'),
    part('a1', 'audio-1', 'audio', 0, 10, 0, 'link-a'),
    part('v2', 'video-1', 'video', 10, 5, 10, 'link-b'),
    part('a2', 'audio-1', 'audio', 10, 5, 10, 'link-b'),
  ])
  assert.equal(store.getState().previewRippleDeleteClipIds(['v1']).ok, true)
  assert.equal(store.getState().rippleDeleteClipIds(['v1']), true)
  const byId = Object.fromEntries(store.getState().clips.map(clip => [clip.id, clip]))
  assert.deepEqual(Object.keys(byId).sort(), ['a2', 'v2'])
  assert.equal(byId.v2.startTime, 0)
  assert.equal(byId.a2.startTime, 0)
})
