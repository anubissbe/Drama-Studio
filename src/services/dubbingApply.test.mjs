// applyDubbingToTimeline against the real timeline store (bundled with
// esbuild; ComfyUI, files and the other stores are stubbed): the dub track,
// the original dialogue and the captions version all land as ONE undo step.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const require = createRequire(import.meta.url)
const STUBBED = /^(\.\/comfyui|\.\/fileSystem|\.\/lipSync|\.\/workflowDependencies|\.\/comfyPromptGuard|\.\.\/config\/workflowRegistry|\.\.\/config\/shortFilmConfig|\.\.\/config\/musicVideoShotConfig|\.\.\/stores\/assetsStore|\.\.\/stores\/projectStore|\.\.\/stores\/comfySetupStore)$/
const STUBS = {
  './comfyui': 'export default {}; export const modifyElevenLabsTextToSpeechWorkflow = () => ({})',
  './fileSystem': 'export const importAsset = async () => ({}); export const isElectron = () => false',
  './lipSync': 'export const runLipSync = async () => ({})',
  './workflowDependencies': 'export const checkWorkflowDependencies = async () => ({})',
  './comfyPromptGuard': 'export const markPromptHandledByApp = () => {}',
  '../config/workflowRegistry': 'export const BUILTIN_WORKFLOW_PATHS = {}',
  '../config/shortFilmConfig': "export const ELEVENLABS_TTS_WORKFLOW_ID = 'elevenlabs-tts'",
  '../config/musicVideoShotConfig': "export const VOCAL_EXTRACT_WORKFLOW_ID = 'vocal-extract-melband'",
  '../stores/assetsStore': 'const assets = globalThis.__dubAssets; export default { getState: () => ({ getAssetById: (id) => assets.get(id) || null, folders: [], addFolder: (f) => ({ id: "f1", ...f }) }) }',
  '../stores/projectStore': 'export default { getState: () => ({ currentProjectHandle: null }) }',
  '../stores/comfySetupStore': 'export const ensureComfyFor = () => true',
}
globalThis.__dubAssets = new Map([
  ['take-0', { id: 'take-0', type: 'audio', name: 'Dub 1', url: 'blob:a', duration: 2 }],
  ['take-1', { id: 'take-1', type: 'audio', name: 'Dub 2', url: 'blob:b', duration: 3 }],
])
const code = (await build({
  stdin: {
    contents: "export { applyDubbingToTimeline } from './dubbing.js'; export { default as timelineStore } from '../stores/timelineStore.js'",
    resolveDir: fileURLToPath(new URL('.', import.meta.url)),
    loader: 'js',
  },
  bundle: true, write: false, format: 'cjs', platform: 'node', external: ['react', 'zustand', 'zustand/*'], logLevel: 'silent',
  plugins: [{ name: 'stubs', setup(build) {
    build.onResolve({ filter: STUBBED }, (args) => ({ path: args.path, namespace: 'stub' }))
    build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => ({ contents: STUBS[args.path], loader: 'js' }))
  } }],
})).outputFiles[0].text
const mod = { exports: {} }
Function('require', 'module', 'exports', 'localStorage', code)(require, mod, mod.exports, { getItem: () => null, setItem() {}, removeItem() {} })
const { applyDubbingToTimeline, timelineStore: store } = mod.exports

function setup(store) {
  const initial = store.getState()
  store.setState({
    ...initial,
    tracks: [
      { id: 'video-1', name: 'Video 1', type: 'video', visible: true },
      { id: 'video-2', name: 'Captions', type: 'video', role: 'captions', visible: true },
      { id: 'audio-1', name: 'Audio 1', type: 'audio' },
    ],
    clips: [
      { id: 'cam', type: 'video', trackId: 'video-1', assetId: 'v', startTime: 0, duration: 10, trimStart: 0, trimEnd: 10, sourceDuration: 10, speed: 1 },
      { id: 'cam-a', type: 'audio', trackId: 'audio-1', assetId: 'v', startTime: 0, duration: 10, trimStart: 0, trimEnd: 10, sourceDuration: 10, speed: 1, name: 'Cam audio' },
      { id: 'cap', type: 'captions', trackId: 'video-2', startTime: 0, duration: 10, trimStart: 0, captions: { cues: [{ start: 1, end: 3, text: 'Hello' }, { start: 4, end: 6, text: 'Bye' }] } },
    ],
    transitions: [], markers: [], timelineFps: 24, history: [], historyIndex: -1, isPlaying: false, compoundEditContext: null,
  })
}

const result = {
  status: 'ready',
  language: { code: 'es', label: 'Spanish' },
  background: 'mute',
  lipSyncs: [],
  instrumentalClips: [],
  trackPlan: {
    trackName: 'Dub (Spanish)',
    clips: [
      { lineIndex: 0, takeId: 'take-0', startTime: 1, duration: 2, trimStart: 0, trimEnd: 2, speed: 1, fadeOut: 0 },
      { lineIndex: 1, takeId: 'take-1', startTime: 4, duration: 2.4, trimStart: 0, trimEnd: 3, speed: 1.25, fadeOut: 0 },
    ],
  },
}

test('the dub lands as one undo step and undo restores the timeline exactly', () => {
  setup(store)
  const before = JSON.stringify({ clips: store.getState().clips, tracks: store.getState().tracks })
  const applied = applyDubbingToTimeline({
    result,
    captionsClipId: 'cap',
    translation: { key: 'es', label: 'Spanish', cues: [{ start: 1, end: 3, text: 'Hola' }, { start: 4, end: 6, text: 'Adiós' }], translatedFrom: 'original' },
    originalClipIds: ['cam-a'],
  })
  assert.equal(applied.ok, true, applied.reason)
  assert.equal(applied.clipCount, 2)
  const state = store.getState()
  const dubTrack = state.tracks.find((track) => track.id === applied.trackId)
  assert.equal(dubTrack.name, 'Dub (Spanish)')
  assert.equal(dubTrack.dubLanguage, 'es')
  const dubClips = state.clips.filter((clip) => clip.trackId === dubTrack.id)
  assert.deepEqual(dubClips.map((clip) => [clip.assetId, clip.startTime, clip.speed]), [['take-0', 1, 1], ['take-1', 4, 1.25]])
  const original = state.clips.find((clip) => clip.id === 'cam-a')
  assert.equal(original.enabled, false, 'original dialogue muted, not deleted')
  const captions = state.clips.find((clip) => clip.id === 'cap').captions
  assert.equal(captions.versions.es.cues[0].text, 'Hola')
  assert.equal(captions.cues[0].text, 'Hello', 'the shown captions stay the same')
  assert.equal(state.history.length, 1, 'one undo step')
  store.getState().undo()
  assert.equal(JSON.stringify({ clips: store.getState().clips, tracks: store.getState().tracks }), before)
})

test('nothing changes when the result cannot be applied', () => {
  setup(store)
  const before = store.getState().clips
  assert.equal(applyDubbingToTimeline({ result: { status: 'needs-comfy' } }).ok, false)
  store.setState({ isPlaying: true })
  assert.equal(applyDubbingToTimeline({ result }).ok, false)
  store.setState({ isPlaying: false })
  globalThis.__dubAssets.delete('take-1')
  assert.match(applyDubbingToTimeline({ result }).reason, /removed from the project/)
  assert.equal(store.getState().clips, before)
  assert.equal(store.getState().history.length, 0)
})

test('a failure half-way restores the timeline and leaves no undo or redo step behind', () => {
  setup(store)
  globalThis.__dubAssets.set('take-1', { id: 'take-1', type: 'audio', name: 'Dub 2', url: 'blob:b', duration: 3 })
  const before = JSON.stringify({ clips: store.getState().clips, tracks: store.getState().tracks })
  const realAddClip = store.getState().addClip
  store.setState({ addClip: () => { throw new Error('disk full') } })
  try {
    const applied = applyDubbingToTimeline({ result, captionsClipId: 'cap', originalClipIds: ['cam-a'] })
    assert.equal(applied.ok, false)
    assert.match(applied.reason, /disk full/)
  } finally {
    store.setState({ addClip: realAddClip })
  }
  assert.equal(JSON.stringify({ clips: store.getState().clips, tracks: store.getState().tracks }), before)
  assert.equal(store.getState().historyIndex, -1)
  assert.equal(store.getState().canRedo(), false, 'no redo into the half-applied dub')
})

test('after the dub is applied the timeline is asked to scroll the new Dub track into view', () => {
  setup(store)
  globalThis.__dubAssets.set('take-1', { id: 'take-1', type: 'audio', name: 'Dub 2', url: 'blob:b', duration: 3 })
  const revealed = []
  globalThis.window = new EventTarget()
  globalThis.window.addEventListener('drama-studio-reveal-timeline-track', (event) => revealed.push(event.detail.trackId))
  try {
    const applied = applyDubbingToTimeline({ result, captionsClipId: 'cap', originalClipIds: ['cam-a'] })
    assert.equal(applied.ok, true, applied.reason)
    assert.deepEqual(revealed, [applied.trackId])
  } finally {
    delete globalThis.window
  }
})
