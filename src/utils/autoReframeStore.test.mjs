import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { buildReframeKeyframes, createReframeRecord, smoothSubjectTrack } from './reframePath.mjs'

const require = createRequire(import.meta.url)
const code = buildSync({ entryPoints: [fileURLToPath(new URL('../stores/timelineStore.js', import.meta.url))],
  bundle: true, write: false, format: 'cjs', platform: 'node', external: ['react', 'zustand', 'zustand/*'],
}).outputFiles[0].text
const module = { exports: {} }
Function('require', 'module', 'exports', 'localStorage', code)(require, module, module.exports,
  { getItem: () => null, setItem() {}, removeItem() {} })
const store = module.exports.useTimelineStore
const initial = store.getState()

const videoClip = {
  id: 'wide', trackId: 'v', type: 'video', assetId: 'asset', startTime: 0, duration: 4, trimStart: 0, trimEnd: 4,
  sourceDuration: 10, speed: 1, transform: { scaleX: 100, scaleY: 100, positionX: 0, positionY: 0, opacity: 100 },
  keyframes: { opacity: [{ time: 0, value: 100, easing: 'linear' }], positionX: [{ time: 1, value: 999, easing: 'linear' }] },
}

beforeEach(() => store.setState({ ...initial, tracks: [{ id: 'v', type: 'video' }], clips: [structuredClone(videoClip)],
  transitions: [], history: [], historyIndex: -1, timelineFps: 24 }))

const plan = () => {
  const track = smoothSubjectTrack(Array.from({ length: 17 }, (_, i) => ({ time: i * 0.25, x: 0.3 + i * 0.025, y: 0.5 })), { deadZone: 0, maxPanSpeed: 1 })
  const result = buildReframeKeyframes({ track, clipDuration: 4, sourceWidth: 1920, sourceHeight: 1080, frameWidth: 1080, frameHeight: 1920 })
  const reframe = createReframeRecord({ track, method: 'motion', sourceWidth: 1920, sourceHeight: 1080, range: [0, 4], keyframed: true })
  return { ...result, reframe }
}

test('applyAutoReframe is one undo step and keeps unrelated keyframes', () => {
  const result = plan()
  assert.equal(store.getState().applyAutoReframe('wide', result), true)
  const clip = store.getState().clips[0]
  assert.equal(clip.transform.scaleX, result.transform.scaleX)
  assert.ok(clip.transform.scaleX > 300)
  assert.equal(clip.transform.opacity, 100)
  assert.deepEqual(clip.keyframes.opacity, videoClip.keyframes.opacity)
  assert.ok(clip.keyframes.positionX.length >= 2)
  assert.ok(clip.keyframes.positionX.every((frame) => frame.value !== 999))
  assert.equal(clip.keyframes.positionY, undefined)
  assert.equal(clip.reframe.keyframed, true)

  store.getState().undo()
  const restored = store.getState().clips[0]
  assert.deepEqual(restored.transform, videoClip.transform)
  assert.deepEqual(restored.keyframes, videoClip.keyframes)
  assert.equal(restored.reframe, undefined)
})

test('saving only the subject path leaves the user position animation alone', () => {
  const { reframe } = plan()
  assert.equal(store.getState().applyAutoReframe('wide', { reframe: { ...reframe, keyframed: false } }), true)
  const clip = store.getState().clips[0]
  assert.deepEqual(clip.keyframes.positionX, videoClip.keyframes.positionX)
  assert.deepEqual(clip.transform, videoClip.transform)
  assert.equal(clip.reframe.keyframed, false)
})

test('non-video clips are refused without a history entry', () => {
  store.setState({ clips: [{ ...structuredClone(videoClip), type: 'image' }] })
  const before = store.getState().history.length
  assert.equal(store.getState().applyAutoReframe('wide', plan()), false)
  assert.equal(store.getState().history.length, before)
  assert.equal(store.getState().applyAutoReframe('missing', plan()), false)
})
