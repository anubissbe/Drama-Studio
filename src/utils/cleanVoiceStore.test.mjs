import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath, URL } from 'node:url'
import { buildSync } from 'esbuild'
import { buildAudioClipSplitState } from './audioClipSplit.js'

// The real timeline store (bundled in memory, like audioEqStore.test.mjs):
// Clean voice must swap and restore the audio source as one undo step and
// never touch the clip's asset or timing.
const require = createRequire(import.meta.url)
const compiled = buildSync({
  entryPoints: [fileURLToPath(new URL('../stores/timelineStore.js', import.meta.url))],
  bundle: true, write: false, format: 'cjs', platform: 'node',
  external: ['react', 'zustand', 'zustand/*'],
}).outputFiles[0].text
const module = { exports: {} }
const storage = { getItem: () => null, setItem() {}, removeItem() {} }
Function('require', 'module', 'exports', 'localStorage', compiled)(require, module, module.exports, storage)
const store = module.exports.useTimelineStore
const initialState = store.getState()

const PATH = `cache/clean_voice/${'d'.repeat(24)}.wav`
const STRONG_PATH = `cache/clean_voice/${'e'.repeat(24)}.wav`
const descriptor = patch => ({ version: 1, enabled: true, mode: 'local', preset: 'medium', path: PATH, key: 'd'.repeat(24), ...patch })
const audio = patch => ({
  id: 'audio', name: 'Dialogue', trackId: 'audio-1', type: 'audio', assetId: 'take',
  startTime: 1, duration: 8, trimStart: 2, trimEnd: 10, sourceDuration: 12, sourceTimeScale: 1, speed: 1,
  gainDb: -3, fadeIn: 0, fadeOut: 0, linkGroupId: 'link-1', ...patch,
})
const video = patch => ({ id: 'video', name: 'Take', trackId: 'video-1', type: 'video', assetId: 'take',
  startTime: 1, duration: 8, trimStart: 2, trimEnd: 10, sourceDuration: 12, linkGroupId: 'link-1', ...patch })
const tracks = () => [{ id: 'video-1', name: 'Video 1', type: 'video' }, { id: 'audio-1', name: 'Audio 1', type: 'audio' }]
const reset = (patch = {}) => store.setState({
  ...initialState, clips: [video(), audio()], tracks: tracks(), timelineFps: 24,
  selectedClipIds: ['audio'], history: [], historyIndex: -1, clipCounter: 2, ...patch,
})
const clip = id => store.getState().clips.find(item => item.id === id)

beforeEach(() => reset())

test('turning Clean voice on is one undo step and keeps the original asset and timing', () => {
  const before = clip('audio')
  const result = store.getState().setClipCleanVoice(['audio'], descriptor())
  assert.deepEqual(result, { ok: true, changed: true, count: 1 })
  assert.equal(store.getState().history.length, 1)
  const after = clip('audio')
  assert.deepEqual(after.cleanVoice, descriptor())
  for (const key of ['assetId', 'startTime', 'duration', 'trimStart', 'trimEnd', 'url']) assert.equal(after[key], before[key], key)
  assert.equal(store.getState().undo(), true)
  assert.equal(clip('audio').cleanVoice, undefined, 'undo restores the original source')
  assert.equal(store.getState().redo(), true)
  assert.deepEqual(clip('audio').cleanVoice, descriptor())
})

test('turning it off restores the original but keeps the cached file for a quick re-enable', () => {
  store.getState().setClipCleanVoice(['audio'], descriptor())
  const result = store.getState().setClipCleanVoice(['audio'], target => ({ ...target.cleanVoice, enabled: false }))
  assert.equal(result.changed, true)
  assert.deepEqual(clip('audio').cleanVoice, descriptor({ enabled: false }))
  assert.equal(store.getState().history.length, 2)
  store.getState().undo()
  assert.equal(clip('audio').cleanVoice.enabled, true)
  assert.equal(store.getState().setClipCleanVoice(['audio'], null).changed, true)
  assert.equal(Object.hasOwn(clip('audio'), 'cleanVoice'), false)
})

test('changing strength swaps to the new cache file in one step; same value is a no-op', () => {
  store.getState().setClipCleanVoice(['audio'], descriptor())
  const historyLength = store.getState().history.length
  assert.deepEqual(store.getState().setClipCleanVoice(['audio'], descriptor()), { ok: true, changed: false })
  assert.equal(store.getState().history.length, historyLength)
  store.getState().setClipCleanVoice(['audio'], descriptor({ preset: 'strong', path: STRONG_PATH }))
  assert.equal(clip('audio').cleanVoice.path, STRONG_PATH)
  store.getState().undo()
  assert.equal(clip('audio').cleanVoice.path, PATH)
})

test('several linked audio clips change together as a single undo step', () => {
  reset({ clips: [video(), audio(), audio({ id: 'audio-r', trackId: 'audio-2' })],
    tracks: [...tracks(), { id: 'audio-2', name: 'Audio 2', type: 'audio' }] })
  const result = store.getState().setClipCleanVoice(['audio', 'audio-r'], descriptor())
  assert.equal(result.count, 2)
  assert.equal(store.getState().history.length, 1)
  store.getState().undo()
  assert.equal(clip('audio').cleanVoice, undefined)
  assert.equal(clip('audio-r').cleanVoice, undefined)
})

test('refuses video-track clips, locked clips, unknown clips and unsafe paths without writing', () => {
  const refuse = (...args) => {
    const before = store.getState()
    const result = store.getState().setClipCleanVoice(...args)
    assert.equal(result.ok, false)
    assert.equal(typeof result.reason, 'string')
    assert.equal(store.getState(), before, 'no state write')
  }
  refuse(['video'], descriptor())
  refuse(['missing'], descriptor())
  refuse([], descriptor())
  refuse(['audio'], descriptor({ path: '../../etc/passwd' }))
  refuse(['audio', 'video'], descriptor())
  reset({ clips: [audio({ locked: true })] })
  refuse(['audio'], descriptor())
  reset({ tracks: [tracks()[0], { ...tracks()[1], locked: true }] })
  refuse(['audio'], descriptor())
})

test('splitting a cleaned clip keeps both halves on the cleaned copy', () => {
  const cleaned = audio({ cleanVoice: descriptor() })
  const split = buildAudioClipSplitState(cleaned, { id: 'take', type: 'video' }, { left: 3, right: 5 })
  assert.deepEqual(split.rightClipOptions.cleanVoice, descriptor())
  assert.equal(Object.hasOwn(buildAudioClipSplitState(audio(), { type: 'audio' }, { left: 3, right: 5 }).rightClipOptions, 'cleanVoice'), false)
})
