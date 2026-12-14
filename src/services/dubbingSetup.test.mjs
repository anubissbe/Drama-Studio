// The real dubbing runners (services/dubbing.js, bundled with esbuild;
// ComfyUI, files and stores stubbed):
// - a Qwen3 TTS take that comes back silent (TTS-Audio-Suite's Shared Runtime
//   missing: ComfyUI still reports success) stops the dub with a clear error;
//   nothing is imported and there is no result to add to the timeline;
// - a setup error points to Workflow Setup and leaves no empty Dub folder.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const require = createRequire(import.meta.url)
const workflowJson = JSON.parse(readFileSync(new URL('../../public/workflows/audio_qwen3_tts_voice.json', import.meta.url), 'utf8'))

const STUBS = {
  './comfyui': `const s = () => globalThis.__dub; export default {
    queuePrompt: async () => { s().queued += 1; return 'p' + s().queued },
    getHistory: async (id) => ({ [id]: { status: { status_str: 'success', completed: true }, outputs: { 9: { audio: [{ filename: id + '.mp3', subfolder: 'audio', type: 'output' }] } } } }),
    getObjectInfo: async () => null,
    downloadVideo: async () => new Blob([new Uint8Array(8)], { type: 'audio/mpeg' }),
    uploadLocalFile: async () => ({ name: 'ref.wav' }),
  }; export const modifyElevenLabsTextToSpeechWorkflow = (w) => w`,
  './fileSystem': 'export const importAsset = async () => { globalThis.__dub.imported += 1; return { duration: 1.056, absolutePath: "x.mp3" } }; export const isElectron = () => true',
  './lipSync': 'export const runLipSync = async () => ({})',
  './workflowDependencies': 'export const checkWorkflowDependencies = async (id) => globalThis.__dub.deps(id)',
  './comfyPromptGuard': 'export const markPromptHandledByApp = () => {}',
  '../config/workflowRegistry': "export const BUILTIN_WORKFLOW_PATHS = { 'qwen3-tts': 'qwen3.json' }",
  '../config/shortFilmConfig': "export const ELEVENLABS_TTS_WORKFLOW_ID = 'elevenlabs-tts'",
  '../config/musicVideoShotConfig': "export const VOCAL_EXTRACT_WORKFLOW_ID = 'vocal-extract-melband'",
  '../stores/assetsStore': `export default { getState: () => ({
    folders: [], getAssetById: () => null,
    addFolder: (f) => { globalThis.__dub.folders += 1; return { id: 'dub-folder', ...f } },
    addAsset: (a) => { globalThis.__dub.assets += 1; return { id: 'take-' + globalThis.__dub.assets, ...a } },
  }) }`,
  '../stores/projectStore': "export default { getState: () => ({ currentProjectHandle: 'C:/project' }) }",
  '../stores/comfySetupStore': 'export const ensureComfyFor = () => true',
}
const STUBBED = new RegExp(`^(${Object.keys(STUBS).map((key) => key.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('|')})$`)
const code = (await build({
  stdin: { contents: "export { runDubbing } from './dubbing.js'", resolveDir: fileURLToPath(new URL('.', import.meta.url)), loader: 'js' },
  bundle: true, write: false, format: 'cjs', platform: 'node', external: ['react', 'zustand', 'zustand/*'], logLevel: 'silent',
  plugins: [{ name: 'stubs', setup(b) {
    b.onResolve({ filter: STUBBED }, (args) => ({ path: args.path, namespace: 'stub' }))
    b.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => ({ contents: STUBS[args.path], loader: 'js' }))
  } }],
})).outputFiles[0].text
const mod = { exports: {} }
Function('require', 'module', 'exports', 'localStorage', code)(require, mod, mod.exports, { getItem: () => null, setItem() {}, removeItem() {} })
const { runDubbing } = mod.exports

function setup({ peak = 0, missingNodes = [] } = {}) {
  globalThis.__dub = { queued: 0, imported: 0, assets: 0, folders: 0, deps: async () => ({ status: 'ready', missingNodes, missingModels: [] }) }
  globalThis.window = {
    electronAPI: { trimAudioSegment: async () => ({ success: true, outputPath: 'ref.wav' }) },
    AudioContext: class {
      async decodeAudioData() { const data = new Float32Array(25344).fill(peak); return { numberOfChannels: 1, getChannelData: () => data } }
      async close() {}
    },
  }
  globalThis.fetch = async () => ({ ok: true, json: async () => structuredClone(workflowJson) })
  return globalThis.__dub
}

const job = {
  lines: [{ start: 1, end: 3, slotEnd: 3.5, text: 'Hola' }, { start: 4, end: 6, slotEnd: 6.5, text: 'Adiós' }],
  speakers: [{ id: 'all', cueIndexes: [0, 1] }],
  voices: { all: { engine: 'qwen3', mode: 'preset', preset: 'Ryan' } },
  language: { code: 'es', label: 'Spanish' },
}

test('a silent Qwen3 TTS take stops the dub with the Shared Runtime hint, nothing is imported', async () => {
  const state = setup({ peak: 0.00002 }) // about -91 dBFS, what TTS-Audio-Suite writes on engine failure
  await assert.rejects(runDubbing(job), (error) => {
    assert.match(error.message, /Qwen3 TTS returned silence for line 1/)
    assert.match(error.message, /Shared Runtime/)
    return true
  })
  assert.equal(state.queued, 1, 'stops after the first silent line')
  assert.equal(state.imported, 0, 'the silent take is not imported')
  assert.equal(state.folders, 0, 'no empty Dub folder')
})

test('spoken takes are imported and the dub is ready to review', async () => {
  const state = setup({ peak: 0.4 })
  const result = await runDubbing(job)
  assert.equal(result.status, 'ready')
  assert.equal(result.takes.length, 2)
  assert.equal(state.imported, 2)
  assert.equal(state.folders, 1)
})

test('a setup error points to Workflow Setup and leaves no empty Dub folder', async () => {
  const state = setup({ missingNodes: [{ classType: 'Qwen3TTSEngineNode' }] })
  await assert.rejects(runDubbing(job), /Open Workflow Setup and use Install missing on Text to Speech \(Qwen3 TTS\)/)
  assert.equal(state.queued, 0)
  assert.equal(state.folders, 0)
})
