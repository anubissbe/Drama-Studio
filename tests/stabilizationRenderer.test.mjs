import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { getStabilizedPreviewUrl, getStabilizationClipState } from '../src/utils/stabilization.mjs'
import { buildExportReadinessPlan } from '../src/utils/exportReadiness.mjs'

// Bundle the real stabilization service with the real timeline store (undo,
// history, project serialization). Only the Electron bridge, the assets and
// project stores, and fileSystem URL helpers are replaced.
const require = createRequire(import.meta.url)
const compiled = await build({
  stdin: {
    contents: "export * from './stabilization.js'; export { default as useTimelineStore } from '../stores/timelineStore'; "
      + "export { getClipBakeSignature } from '../utils/clipBakeSignature'",
    resolveDir: fileURLToPath(new URL('../src/services/', import.meta.url)),
    sourcefile: 'stabilization-renderer-fixture.js',
  },
  bundle: true, write: false, format: 'cjs', platform: 'node',
  external: ['react', 'zustand', 'zustand/*'],
  plugins: [{
    name: 'renderer-boundaries',
    setup(builder) {
      builder.onResolve({ filter: /^(\.\/fileSystem|\.\.\/stores\/(assetsStore|projectStore))$/ },
        args => ({ path: args.path, namespace: 'fixture-boundary' }))
      builder.onLoad({ filter: /.*/, namespace: 'fixture-boundary' }, args => ({
        contents: args.path === './fileSystem'
          ? 'export const isElectron = () => true; export const getProjectFileUrl = async (dir, rel) => `file://${dir}/${rel}`'
          : args.path.endsWith('/assetsStore')
            ? 'export default __testAssetsStore'
            : 'export default __testProjectStore',
        loader: 'js',
      }))
    },
  }],
})
const code = compiled.outputFiles[0].text

const flush = async () => { for (let index = 0; index < 6; index += 1) await new Promise(setImmediate) }
const deferred = () => {
  let resolve
  const promise = new Promise((done) => { resolve = done })
  return { promise, resolve }
}

function harness() {
  let assets = [{ id: 'shot', name: 'Shaky shot', type: 'video', path: 'assets/shot.mp4', url: 'file:///project/assets/shot.mp4' }]
  const assetListeners = new Set()
  const assetsStore = {
    getState: () => ({ assets, getAssetById: (id) => assets.find((asset) => asset.id === id) || null }),
    subscribe: (listener) => { assetListeners.add(listener); return () => assetListeners.delete(listener) },
  }
  const project = { currentProjectHandle: '/project' }
  const projectStore = { getState: () => project, subscribe: () => () => {} }
  const files = new Map([['/project/assets/shot.mp4', '1000|1']])
  const statusListeners = new Set()
  const jobs = []
  const cancels = []
  const api = {
    isElectron: true,
    pathJoin: async (...parts) => path.posix.join(...parts),
    exists: async (file) => files.has(file),
    getFileInfo: async (file) => {
      const signature = files.get(file)
      if (!signature) return { success: false }
      const [size, mtimeMs] = signature.split('|').map(Number)
      return { success: true, info: { size, mtimeMs } }
    },
    runStabilization: (request) => { const job = { request, ...deferred() }; jobs.push(job); return job.promise },
    cancelStabilization: async (request) => {
      cancels.push(request)
      jobs.find((job) => job.request.outputPath === request.outputPath)?.resolve({ success: false, cancelled: true })
      return { success: true, cancelledCount: 1 }
    },
    getFileUrlDirect: async (file) => `file://${file}`,
    onMediaPreparationStatus: (callback) => { statusListeners.add(callback); return () => statusListeners.delete(callback) },
  }
  const module = { exports: {} }
  const storage = { getItem: () => null, setItem() {}, removeItem() {} }
  Function('require', 'module', 'exports', 'window', 'localStorage', '__testAssetsStore', '__testProjectStore', code)(
    require, module, module.exports, { electronAPI: api, addEventListener() {}, removeEventListener() {} },
    storage, assetsStore, projectStore)
  const service = module.exports
  const store = service.useTimelineStore
  store.setState({
    clips: [{ id: 'clip', name: 'Walk', type: 'video', trackId: 'v1', assetId: 'shot', startTime: 0, duration: 4,
      trimStart: 3, trimEnd: 7, sourceDuration: 12, sourceFps: 24, timelineFps: 24, speed: 1, sourceTimeScale: 1 }],
    tracks: [{ id: 'v1', name: 'Video 1', type: 'video' }],
    transitions: [], markers: [], history: [], historyIndex: -1, timelineFps: 24,
  })
  return {
    service, store, api, jobs, cancels, files,
    clip: () => store.getState().clips.find((clip) => clip.id === 'clip'),
    emitStatus: (snapshot) => statusListeners.forEach((listener) => listener(snapshot)),
    relink: (patch) => { assets = assets.map((asset) => ({ ...asset, ...patch })); assetListeners.forEach((listener) => listener(assetsStore.getState())) },
  }
}

const finish = (job, patch = {}) => job.resolve({ success: true, engine: 'vidstab', sourceStart: job.request.sourceStart,
  sourceEnd: job.request.sourceEnd, mediaDuration: 12, ...patch })

test('Stabilize is one undo step; preview and export switch to the stabilized file and back', async () => {
  const h = harness()
  const running = h.service.stabilizeClip('clip')
  await flush()
  assert.equal(h.jobs.length, 1)
  const { request } = h.jobs[0]
  assert.equal(request.inputPath, '/project/assets/shot.mp4')
  assert.match(request.outputPath, /^\/project\/cache\/stabilized_[a-f0-9]{16}\.mp4$/)
  assert.match(request.trfPath, /^\/project\/cache\/stabilize_[a-f0-9]{16}\.trf$/)
  assert.equal(request.sourceStart, 2, 'one second handle before the used range')
  assert.equal(request.sourceEnd, 8)
  assert.equal(request.clipId, 'clip')
  assert.equal(getStabilizationClipState(h.clip()).state, 'working')
  assert.equal(getStabilizedPreviewUrl(h.clip()), null, 'the original plays while the job runs')

  h.emitStatus({ jobs: [{ kind: 'stabilize', clipId: 'clip', status: 'encoding', progress: 0.5, phase: 'stabilizing' }] })
  assert.equal(h.clip().stabilizedMedia.progress, 0.5)
  assert.equal(h.clip().stabilizedMedia.phase, 'stabilizing')

  finish(h.jobs[0])
  await running
  const media = h.clip().stabilizedMedia
  assert.equal(media.status, 'ready')
  assert.match(media.path, /^cache\/stabilized_[a-f0-9]{16}\.mp4$/, 'project-relative')
  assert.equal(media.url, `file:///project/${media.path}`)
  assert.equal(getStabilizedPreviewUrl(h.clip()), media.url, 'preview uses the stabilized file')
  const readiness = buildExportReadinessPlan({ clips: [h.clip()], tracks: [{ id: 'v1', type: 'video' }],
    assets: [{ id: 'shot', type: 'video', name: 'Shaky shot', path: 'assets/shot.mp4' }],
    projectHandle: '/project', rangeStart: 0, rangeEnd: 4, includeAudio: false, format: 'mp4' })
  assert.ok(readiness.files.some((file) => file.kind === 'stabilize' && file.location.path === media.path),
    'export checks the stabilized file')
  assert.ok(!readiness.warnings.some((warning) => warning.code === 'stabilize-unready'))
  h.files.set(`/project/${media.path}`, '5|5')
  const exportSources = await h.service.resolveStabilizedExportSources([h.clip()], { projectHandle: '/project' })
  assert.deepEqual(exportSources.get('clip'), { url: `file:///project/${media.path}`, path: `/project/${media.path}` },
    'export decodes the stabilized file')
  h.files.delete(`/project/${media.path}`)
  assert.equal((await h.service.resolveStabilizedExportSources([h.clip()], { projectHandle: '/project' })).size, 0,
    'a missing file exports the original instead of failing')

  assert.equal(h.store.getState().history.length, 1, 'turning Stabilize on is a single undo step')
  h.store.getState().undo()
  assert.equal(h.clip().stabilization?.enabled ?? false, false)
  assert.equal(getStabilizedPreviewUrl(h.clip()), null, 'undo restores the original')
  h.store.getState().redo()
  assert.equal(getStabilizedPreviewUrl(h.clip()), media.url, 'redo reuses the finished file without a new job')
  assert.equal(h.jobs.length, 1)

  await h.service.turnOffStabilization('clip')
  assert.equal(getStabilizedPreviewUrl(h.clip()), null, 'toggle off restores the original')
  h.store.getState().undo()
  assert.equal(getStabilizedPreviewUrl(h.clip()), media.url)
})

test('speed changes keep the stabilized source; trimming past the handles asks to run again', async () => {
  const h = harness()
  const running = h.service.stabilizeClip('clip')
  await flush()
  finish(h.jobs[0])
  await running
  const url = h.clip().stabilizedMedia.url
  h.store.setState({ clips: [{ ...h.clip(), speed: 2, duration: 2 }] })
  assert.equal(getStabilizedPreviewUrl(h.clip()), url, 'source is stabilized, not the timeline')
  h.store.setState({ clips: [{ ...h.clip(), speed: 1, duration: 8, trimEnd: 11 }] })
  assert.equal(getStabilizedPreviewUrl(h.clip()), null)
  assert.equal(getStabilizationClipState(h.clip()).state, 'needs-build')
})

test('cancel returns the clip to the original footage', async () => {
  const h = harness()
  const running = h.service.stabilizeClip('clip').catch((error) => error)
  await flush()
  assert.equal(await h.service.cancelStabilization('clip'), true)
  assert.equal(h.cancels.length, 1)
  assert.equal(h.cancels[0].outputPath, h.jobs[0].request.outputPath)
  assert.match((await running).message, /cancelled/)
  assert.equal(h.clip().stabilizedMedia, undefined)
  assert.equal(h.clip().stabilization.enabled, true, 'the choice stays; Inspector offers to run again')
  assert.equal(getStabilizationClipState(h.clip()).state, 'needs-build')
})

test('saved projects keep a portable descriptor; a missing cache on another PC prompts a re-run', async () => {
  const h = harness()
  const running = h.service.stabilizeClip('clip')
  await flush()
  finish(h.jobs[0])
  await running
  const saved = JSON.parse(JSON.stringify(h.store.getState().getProjectData()))
  const savedClip = saved.clips.find((clip) => clip.id === 'clip')
  assert.equal(savedClip.stabilizedMedia.url, undefined, 'session URL is not saved')
  assert.match(savedClip.stabilizedMedia.path, /^cache\//)
  assert.deepEqual(savedClip.stabilization, { enabled: true, smoothing: 15, cropMode: 'fill' })

  // "Another PC": same project, no cache file.
  h.store.getState().loadFromProject(saved, [], 24)
  await h.service.hydrateStabilizedMedia('/project')
  assert.equal(getStabilizationClipState(h.clip()).state, 'missing')
  assert.equal(getStabilizedPreviewUrl(h.clip()), null)
  const plan = buildExportReadinessPlan({ clips: [h.clip()], tracks: [{ id: 'v1', type: 'video' }],
    assets: [{ id: 'shot', type: 'video', name: 'Shaky shot', path: 'assets/shot.mp4' }],
    projectHandle: '/project', rangeStart: 0, rangeEnd: 4, includeAudio: false, format: 'mp4' })
  assert.ok(plan.warnings.some((warning) => warning.code === 'stabilize-unready'))

  // Same machine with the cache present: reconnects without work.
  h.files.set(`/project/${savedClip.stabilizedMedia.path}`, '5|5')
  h.store.getState().loadFromProject(saved, [], 24)
  await h.service.hydrateStabilizedMedia('/project')
  assert.equal(getStabilizationClipState(h.clip()).state, 'ready')
  assert.equal(h.jobs.length, 1)
})

test('relinking the source to a different file stops using the old stabilized frames', async () => {
  const h = harness()
  const running = h.service.stabilizeClip('clip')
  await flush()
  finish(h.jobs[0])
  await running
  await h.service.hydrateStabilizedMedia('/project') // starts the relink watcher
  h.files.set('/project/assets/other.mp4', '2000|9')
  h.relink({ path: 'assets/other.mp4' })
  await flush()
  assert.equal(h.clip().stabilizedMedia.status, 'stale')
  assert.equal(getStabilizedPreviewUrl(h.clip()), null)
  assert.match(h.clip().stabilizedMedia.error, /different file/)
})

test('a settings change is one undo step and re-runs for the new smoothing', async () => {
  const h = harness()
  const first = h.service.stabilizeClip('clip')
  await flush()
  finish(h.jobs[0])
  await first
  const before = h.store.getState().history.length
  const second = h.service.updateStabilizationSettings('clip', { smoothing: 40 })
  await flush()
  assert.equal(h.store.getState().history.length, before + 1)
  assert.equal(h.jobs.length, 2)
  assert.equal(h.jobs[1].request.smoothing, 40)
  assert.equal(h.jobs[1].request.trfPath, h.jobs[0].request.trfPath, 'analysis is shared')
  assert.notEqual(h.jobs[1].request.outputPath, h.jobs[0].request.outputPath)
  finish(h.jobs[1])
  await second
  assert.equal(h.clip().stabilizedMedia.smoothing, 40)
})

test('render-bake signatures only change while Stabilize is on', () => {
  const { getClipBakeSignature } = harness().service
  const clip = { id: 'c', type: 'video', assetId: 'a', duration: 2 }
  assert.equal(getClipBakeSignature({ ...clip }), getClipBakeSignature({ ...clip, stabilization: { enabled: false, smoothing: 30 } }))
  assert.notEqual(getClipBakeSignature({ ...clip }), getClipBakeSignature({ ...clip, stabilization: { enabled: true } }))
})

test('undoing Stabilize while it runs never leaves the clip stuck in "working"', async () => {
  const h = harness()
  const running = h.service.stabilizeClip('clip')
  await flush()
  h.store.getState().undo()
  assert.equal(h.clip().stabilization?.enabled ?? false, false)
  finish(h.jobs[0])
  await running
  assert.equal(h.clip().stabilizedMedia.status, 'ready', 'the finished file is recorded for a redo')
  assert.equal(getStabilizedPreviewUrl(h.clip()), null, 'still off: the original plays')
  h.store.getState().redo()
  assert.equal(getStabilizationClipState(h.clip()).state, 'ready', 'redo uses the file instead of showing endless progress')
  assert.equal(h.jobs.length, 1)
})

test('a stabilized file missing on this computer stays in the saved project', async () => {
  const h = harness()
  const running = h.service.stabilizeClip('clip')
  await flush()
  finish(h.jobs[0])
  await running
  const saved = JSON.parse(JSON.stringify(h.store.getState().getProjectData()))
  h.store.getState().loadFromProject(saved, [], 24)
  await h.service.hydrateStabilizedMedia('/project')
  assert.equal(getStabilizationClipState(h.clip()).state, 'missing')
  const resaved = JSON.parse(JSON.stringify(h.store.getState().getProjectData()))
  const descriptor = resaved.clips.find((clip) => clip.id === 'clip').stabilizedMedia
  assert.match(descriptor?.path || '', /^cache\/stabilized_/, 'saving here does not drop the record')
  h.files.set(`/project/${descriptor.path}`, '5|5')
  h.store.getState().loadFromProject(resaved, [], 24)
  await h.service.hydrateStabilizedMedia('/project')
  assert.equal(getStabilizationClipState(h.clip()).state, 'ready', 'the computer with the cache reconnects it')
})
