// AI sound effects (MMAudio foley): the bundled graph against node schemas
// transcribed from kijai/ComfyUI-MMAudio and ComfyUI core
// (tests/fixtures/comfyui-mmaudio-object-info.json), the real dependency
// checker and install catalog, registry / Generate / command wiring, the
// FFmpeg conform args, and a full mocked run of services/foley.js through the
// real timeline store (one undo step). Nothing here talks to a real ComfyUI.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { validatePrompt } from './fixtures/comfyPromptValidator.mjs'
import { FOLEY_WORKFLOW_ID, buildFoleyWorkflow, planFoley } from '../src/utils/foleyWorkflow.mjs'

const require = createRequire(import.meta.url)
const root = new URL('..', import.meta.url)
const readJson = (rel) => JSON.parse(fs.readFileSync(new URL(rel, root), 'utf8'))
const OBJECT_INFO = readJson('tests/fixtures/comfyui-mmaudio-object-info.json')
const FILE = 'video_to_audio_mmaudio.json'

test(`${FILE} validates against the MMAudio and ComfyUI core schemas`, () => {
  assert.deepEqual(validatePrompt(readJson(`public/workflows/${FILE}`), OBJECT_INFO), [])
})

test('the filled graph still validates and keeps its topology', () => {
  const template = readJson(`public/workflows/${FILE}`)
  const built = buildFoleyWorkflow(template, { videoName: 'drama_studio_foley_src.mp4', prompt: 'rain', seed: 9, durationSeconds: 4.2, filenamePrefix: 'audio/drama_studio_foley_x' })
  assert.deepEqual(validatePrompt(built, OBJECT_INFO), [])
  assert.deepEqual(Object.keys(built), Object.keys(template))
  // The output prefix keeps ComfyUI auto-import from importing it a second time.
  assert.match(built['6'].inputs.filename_prefix, /^audio\/drama_studio_/)
})

// ---------------------------------------------------------------------------
// The real checker, registries, commands, timeline store and foley service,
// bundled with stubs for ComfyUI, the file system and the asset/project stores.
const STUB_TARGETS = {
  'src/services/comfyui': 'comfyui',
  'src/services/fileSystem': 'fileSystem',
  'src/stores/assetsStore': 'assets',
  'src/stores/projectStore': 'project',
  'src/services/comfyPromptGuard': 'guard',
}
const STUBS = {
  comfyui: `const state = { objectInfo: {}, queued: [], uploads: [], history: null }
    export const comfyui = {
      getObjectInfo: async () => state.objectInfo,
      hasComfyOrgApiKey: async () => false,
      uploadLocalFile: async (filePath, name) => { state.uploads.push({ filePath, name }); return { name, subfolder: '' } },
      queuePrompt: async (wf) => { state.queued.push(wf); return 'prompt-' + state.queued.length },
      getHistory: async (id) => ({ [id]: state.history }),
      getMediaUrl: (filename, subfolder, type) => 'http://comfy.test/view?filename=' + filename + '&subfolder=' + subfolder + '&type=' + type,
    }
    export const __comfy = state; export default comfyui`,
  fileSystem: `export const importAsset = async (dir, file, category) => ({ name: file.name, path: 'assets/' + category + '/' + file.name, duration: 3.04 })
    export const isElectron = () => true`,
  assets: `const assets = new Map(); const folders = []
    const state = {
      folders,
      getAssetById: (id) => assets.get(id) || null,
      addAsset: (record) => { const asset = { id: 'asset-' + (assets.size + 1), ...record }; assets.set(asset.id, asset); return asset },
      addFolder: ({ name, parentId }) => { const folder = { id: 'folder-' + (folders.length + 1), name, parentId }; folders.push(folder); return folder },
    }
    const store = { getState: () => state }
    export const __assets = { assets, folders }; export const useAssetsStore = store; export default store`,
  project: `const s = { getState: () => ({ currentProjectHandle: 'C:/Projects/demo' }) }; export const useProjectStore = s; export default s`,
  guard: 'export const markPromptHandledByApp = () => {}',
}
async function bundle(entry) {
  const result = await build({
    entryPoints: [fileURLToPath(new URL(entry, root))], bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent',
    external: ['react', 'react-dom', 'zustand', 'zustand/*', 'lucide-react'],
    plugins: [{ name: 'stubs', setup(b) {
      b.onResolve({ filter: /^stub:(comfyui|assets)$/ }, (args) => ({ path: args.path.slice(5), namespace: 'stub' }))
      b.onResolve({ filter: /^\.\.?\// }, (args) => {
        const rel = path.relative(fileURLToPath(root), path.resolve(args.resolveDir, args.path)).replace(/\\/g, '/').replace(/\.(js|mjs|jsx)$/, '')
        return STUB_TARGETS[rel] ? { path: STUB_TARGETS[rel], namespace: 'stub' } : undefined
      })
      b.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => ({ contents: STUBS[args.path], loader: 'js' }))
    } }],
  })
  const mod = { exports: {} }
  const fastTimeout = (fn) => setTimeout(fn, 0)
  Function('require', 'module', 'exports', 'setTimeout', 'localStorage', result.outputFiles[0].text)(
    require, mod, mod.exports, fastTimeout, { getItem: () => null, setItem() {}, removeItem() {} })
  return mod.exports
}
const wiring = await bundle('tests/fixtures/foleyWiringEntry.mjs')
const realFetch = globalThis.fetch
globalThis.fetch = async (url) => {
  const match = String(url).match(/workflows\/(.+\.json)$/)
  if (match) {
    const body = fs.readFileSync(new URL(`public/workflows/${match[1]}`, root), 'utf8')
    return { ok: true, status: 200, json: async () => JSON.parse(body) }
  }
  if (String(url).startsWith('http://comfy.test/view')) {
    return { ok: true, status: 200, blob: async () => new Blob(['fLaC'], { type: 'audio/flac' }) }
  }
  return realFetch(url)
}

test('dependency checker: ready with MMAudio installed, and names what is missing', async () => {
  const ready = await wiring.checkWorkflowDependencies(FOLEY_WORKFLOW_ID, { objectInfo: OBJECT_INFO, comfyRootPath: '' })
  assert.equal(ready.hasPack, true)
  assert.equal(ready.status, 'ready', JSON.stringify(ready.missingNodes.concat(ready.missingModels)))
  const workflow = readJson(`public/workflows/${FILE}`)
  const classes = new Set(Object.values(workflow).map((node) => node.class_type))
  for (const node of ready.pack.requiredNodes) assert.ok(classes.has(node.classType), `${node.classType} is not in the graph`)
  for (const model of ready.pack.requiredModels) {
    assert.ok(Object.values(workflow).some((node) => node.class_type === model.classType && node.inputs[model.inputKey] === model.filename), model.filename)
    assert.equal(model.targetSubdir, 'mmaudio')
    const recipe = wiring.getModelInstallInfo(model)
    assert.ok(recipe.downloadUrl.startsWith('https://huggingface.co/Kijai/MMAudio_safetensors/resolve/main/'), model.filename)
    assert.ok(recipe.sizeBytes > 1e8 && /^[0-9a-f]{64}$/.test(recipe.sha256), model.filename)
  }
  for (const classType of ['MMAudioModelLoader', 'MMAudioFeatureUtilsLoader', 'MMAudioSampler']) {
    const info = wiring.getNodeInstallInfo(classType)
    assert.equal(info.kind, 'auto')
    assert.equal(info.repoUrl, 'https://github.com/kijai/ComfyUI-MMAudio')
  }

  const noPack = { ...OBJECT_INFO }
  delete noPack.MMAudioSampler
  const missing = await wiring.checkWorkflowDependencies(FOLEY_WORKFLOW_ID, { objectInfo: noPack, comfyRootPath: '' })
  assert.equal(missing.status, 'missing')
  assert.deepEqual(missing.missingNodes.map((node) => node.classType), ['MMAudioSampler'])

  const noModel = structuredClone(OBJECT_INFO)
  noModel.MMAudioModelLoader.input.required.mmaudio_model[0] = ['something_else.safetensors']
  const result = await wiring.checkWorkflowDependencies(FOLEY_WORKFLOW_ID, { objectInfo: noModel, comfyRootPath: '' })
  assert.ok(result.missingModels.some((model) => model.filename === 'mmaudio_large_44k_v2_fp16.safetensors'))
})

test('registry, Generate › Audio card, setup gallery and hardware wiring', () => {
  assert.ok(wiring.BUILTIN_WORKFLOWS.some((w) => w.id === FOLEY_WORKFLOW_ID && w.file === FILE && w.category === 'audio'))
  assert.match(wiring.BUILTIN_WORKFLOW_PATHS[FOLEY_WORKFLOW_ID], /workflows\/video_to_audio_mmaudio\.json$/)
  const card = wiring.GENERATE_WORKFLOW_CATALOG.find((item) => item.workflowId === FOLEY_WORKFLOW_ID)
  assert.ok(card)
  assert.equal(card.category, 'audio')
  assert.equal(card.route, 'local')
  assert.equal(card.outputType, 'audio')
  // It runs from the Timeline clip menu, not from Generate's form.
  assert.equal(card.runnable, false)
  assert.match(card.runsFrom, /Make sound effects \(AI\)/)
  assert.equal(wiring.getWorkflowHardwareInfo(FOLEY_WORKFLOW_ID)?.runtime, 'local')
  const meta = wiring.getWorkflowSetupGalleryMeta(FOLEY_WORKFLOW_ID)
  assert.equal(meta.runtime, 'local')
  assert.ok(meta.longDescription.includes('non-commercial'))
})

test('the clip AI menu and command palette offer it for real-time video clips only', () => {
  assert.ok(wiring.CLIP_AI_COMMAND_IDS.includes('clip.foley'))
  const opened = []
  const handlers = { openFoley: (id) => opened.push(id) }
  const command = (context) => wiring.buildTimelineCommands(handlers, context).find((item) => item.id === 'clip.foley')
  const video = { id: 'c1', type: 'video', trackId: 'v1', speed: 1 }
  const track = { id: 'v1', type: 'video' }
  const ready = command({ clip: video, track, clipType: 'video' })
  assert.equal(ready.available(), true)
  ready.run()
  assert.deepEqual(opened, ['c1'])
  assert.match(command({ clip: { ...video, speed: 2 }, track, clipType: 'video' }).available(), /normal speed/)
  assert.match(command({ clip: null, track: null, clipType: null }).available(), /Select a video clip/)
})

test('FFmpeg cut: lip-sync args are unchanged, foley conforms to 25 fps and 384 px', () => {
  const { buildVideoSegmentArgs, normalizeVideoConform } = require('../electron/lipSyncMedia.cjs')
  const plain = buildVideoSegmentArgs({ inputPath: 'in.mov', outputPath: 'out.mp4', startSeconds: 1, durationSeconds: 2 })
  assert.equal(plain.includes('-vf'), false)
  const conformed = buildVideoSegmentArgs({ inputPath: 'in.mov', outputPath: 'out.mp4', startSeconds: 1, durationSeconds: 2, fps: 25, maxHeight: 384 })
  assert.equal(conformed[conformed.indexOf('-vf') + 1], "fps=25,scale=-2:'min(384,trunc(ih/2)*2)',setsar=1")
  assert.ok(conformed.includes('-an'))
  assert.deepEqual(normalizeVideoConform({ fps: 'x', maxHeight: 10 }), { fps: null, maxHeight: null })
  assert.deepEqual(normalizeVideoConform({ fps: 25, maxHeight: 384.4 }), { fps: 25, maxHeight: 384 })
})

test('findAudioOutput picks the saved FLAC, not temp previews', () => {
  assert.equal(wiring.findAudioOutput({ outputs: { 6: { audio: [{ filename: 'a.flac', subfolder: 'audio', type: 'temp' }] } } }), null)
  assert.deepEqual(wiring.findAudioOutput({ outputs: { 6: { audio: [{ filename: 'a.flac', subfolder: 'audio', type: 'output' }] } } }),
    { filename: 'a.flac', subfolder: 'audio', type: 'output' })
})

test('a full mocked run cuts, uploads, queues, imports and places the audio as one undo step', async () => {
  const store = wiring.useTimelineStore
  const initial = store.getState()
  store.setState({
    ...initial,
    tracks: [{ id: 'video-1', name: 'Video 1', type: 'video' }, { id: 'audio-1', name: 'Audio 1', type: 'audio' }],
    clips: [{ id: 'shot', type: 'video', trackId: 'video-1', assetId: 'src', name: 'Shot', startTime: 12, duration: 3, trimStart: 1.5, trimEnd: 4.5, speed: 1, sourceTimeScale: 1 }],
    transitions: [], markers: [], selectedClipIds: [], timelineFps: 24, duration: 60,
    history: [], historyIndex: -1, historyLastChangedAt: 0,
  })
  const { assets } = wiring.__assets
  assets.set('src', { id: 'src', type: 'video', name: 'Shot.mp4', duration: 10, absolutePath: 'C:/Projects/demo/assets/video/Shot.mp4' })
  wiring.__comfy.objectInfo = OBJECT_INFO
  wiring.__comfy.history = { status: { status_str: 'success', completed: true }, outputs: { 6: { audio: [{ filename: 'drama_studio_foley_Shot_00001_.flac', subfolder: 'audio', type: 'output' }] } } }
  const cuts = []
  globalThis.window = { electronAPI: { trimVideoSegment: async (options) => { cuts.push(options); return { success: true, outputPath: 'C:/tmp/cut.mp4', duration: options.durationSeconds } } } }

  const plan = planFoley({ clips: store.getState().clips, tracks: store.getState().tracks, getAsset: (id) => assets.get(id), clipId: 'shot' })
  assert.equal(plan.ok, true)
  const statuses = []
  const outcome = await wiring.runFoley({ plan, prompt: '  footsteps   on gravel ', onStatus: (s) => statuses.push(s.status) })

  assert.deepEqual(cuts.map(({ startSeconds, durationSeconds, fps, maxHeight }) => ({ startSeconds, durationSeconds, fps, maxHeight })),
    [{ startSeconds: 1.5, durationSeconds: 3, fps: 25, maxHeight: 384 }])
  assert.equal(wiring.__comfy.uploads[0].filePath, 'C:/tmp/cut.mp4')
  const queued = wiring.__comfy.queued.at(-1)
  assert.equal(queued['1'].inputs.file, wiring.__comfy.uploads[0].name)
  assert.equal(queued['5'].inputs.prompt, 'footsteps on gravel')
  assert.equal(queued['5'].inputs.duration, 3)
  assert.ok(statuses.includes('done'))

  // Imported into Assets › Generated › Audio.
  const { folders } = wiring.__assets
  const audioFolder = folders.find((f) => f.id === outcome.asset.folderId)
  assert.equal(audioFolder?.name, 'Audio')
  assert.equal(folders.find((f) => f.id === audioFolder.parentId)?.name, 'Generated')
  assert.equal(outcome.asset.type, 'audio')

  // On a new audio track at the clip start, no longer than the clip range.
  const state = store.getState()
  const track = state.tracks.find((t) => t.id === outcome.placed.trackId)
  assert.equal(track.type, 'audio')
  assert.equal(track.name, 'AI sound effects')
  const placed = state.clips.find((c) => c.id === outcome.placed.clipId)
  assert.equal(placed.trackId, track.id)
  assert.equal(placed.startTime, 12)
  assert.equal(placed.duration, 3)

  // One undo removes both the clip and the new track.
  state.undo()
  const after = store.getState()
  assert.equal(after.tracks.some((t) => t.id === track.id), false)
  assert.equal(after.clips.some((c) => c.id === placed.id), false)
  assert.equal(after.clips.length, 1)
  store.setState(initial)
})

test('a run without MMAudio installed stops before cutting anything', async () => {
  const noPack = { ...OBJECT_INFO }
  delete noPack.MMAudioModelLoader
  wiring.__comfy.objectInfo = noPack
  const cuts = []
  globalThis.window = { electronAPI: { trimVideoSegment: async (o) => { cuts.push(o); return { success: true } } } }
  wiring.__assets.assets.set('src', { id: 'src', type: 'video', name: 'Shot.mp4', duration: 10, absolutePath: 'C:/x.mp4' })
  const plan = { ok: true, modelId: 'mmaudio', video: { assetId: 'src', startSeconds: 0, durationSeconds: 2, fps: 25, maxHeight: 384 }, timelineStartSeconds: 0, durationSeconds: 2 }
  await assert.rejects(wiring.runFoley({ plan }), /Workflow Setup/)
  assert.equal(cuts.length, 0)
})
