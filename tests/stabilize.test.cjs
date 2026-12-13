const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const path = require('node:path')
const test = require('node:test')
const {
  ENGINE, parseStabilizationFilters, pickStabilizationEngine, createFilterProbe, buildDetectArgs,
  buildTransformArgs, validateStabilizedMedia, validateStabilizeRequest, createStabilizationRunner,
} = require('../electron/stabilize.cjs')
const { createMediaPreparationService } = require('../electron/mediaPreparation')

const PROJECT = path.resolve('/project')
const CACHE = path.join(PROJECT, 'cache')
const INPUT = path.join(PROJECT, 'assets', 'shot.mp4')
const OUTPUT = path.join(CACHE, 'stabilized_0123456789abcdef.mp4')
const TRF = path.join(CACHE, 'stabilize_fedcba9876543210.trf')
const inputProbe = { success: true, hasVideo: true, hasAudio: true, hasAlpha: false, fps: 25, duration: 20, width: 1920, height: 1080 }
const FILTERS_FULL = ' ... deshake           V->V       Stabilize shaky video.\n'
  + ' ... vidstabdetect     V->V       Extract relative transformations.\n'
  + ' ... vidstabtransform  V->V       Transform the frames.\n'

async function until(predicate) {
  for (let index = 0; index < 200; index += 1) {
    if (predicate()) return
    await new Promise(setImmediate)
  }
  assert.fail('Expected asynchronous state was not reached.')
}

// ---------------------------------------------------------------------------
// Filter detection and command lines

test('detects vidstab, falls back to deshake, and reports no engine without either', () => {
  assert.deepEqual(parseStabilizationFilters(FILTERS_FULL), { vidstab: true, deshake: true })
  assert.equal(pickStabilizationEngine(parseStabilizationFilters(FILTERS_FULL)), ENGINE.VIDSTAB)
  const noVidstab = parseStabilizationFilters(' ... deshake           V->V       Stabilize shaky video.\n TS. unsharp  V->V x\n')
  assert.deepEqual(noVidstab, { vidstab: false, deshake: true })
  assert.equal(pickStabilizationEngine(noVidstab), ENGINE.DESHAKE)
  // vidstabdetect alone is not enough: both passes must exist.
  assert.equal(pickStabilizationEngine(parseStabilizationFilters(' ... vidstabdetect  V->V x\n')), null)
  assert.equal(pickStabilizationEngine(parseStabilizationFilters('')), null)
})

test('the filter probe runs ffmpeg -filters once per binary', async () => {
  const calls = []
  const spawn = (binary, args) => {
    calls.push([binary, args])
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    queueMicrotask(() => { child.stdout.emit('data', Buffer.from(FILTERS_FULL)); child.emit('close', 0) })
    return child
  }
  const probe = createFilterProbe({ spawn })
  assert.deepEqual(await probe('/ffmpeg'), { vidstab: true, deshake: true })
  assert.deepEqual(await probe('/ffmpeg'), { vidstab: true, deshake: true })
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0], ['/ffmpeg', ['-hide_banner', '-filters']])
})

test('pass 1 analyses only the used range into a relative .trf name', () => {
  const args = buildDetectArgs({ inputPath: INPUT, sourceStart: 4.25, sourceEnd: 9.5, trfName: 'a.trf', threads: 2 })
  assert.deepEqual(args.slice(args.indexOf('-ss'), args.indexOf('-i') + 2), ['-ss', '4.25', '-t', '5.25', '-i', INPUT])
  const vf = args[args.indexOf('-vf') + 1]
  assert.match(vf, /^vidstabdetect=/)
  assert.match(vf, /result=a\.trf$/)
  assert.ok(!vf.includes(PROJECT) && !vf.includes('\\'), 'filter must not embed absolute paths')
  assert.deepEqual(args.slice(-6), ['-f', 'null', '-progress', 'pipe:1', '-nostats', '-'])
  assert.ok(args.includes('-an'))
})

test('pass 2 writes a padded source-timeline file with aligned audio', () => {
  const args = buildTransformArgs({
    inputPath: INPUT, tempOutputPath: '/tmp/out.mp4', sourceStart: 4, sourceEnd: 9.5, trfName: 'a.trf',
    smoothing: 30, cropMode: 'fill', fps: 25, hasAudio: true,
  })
  // Picture input is seeked; audio input is not, so both start at source 0.
  assert.deepEqual(args.slice(args.indexOf('-ss'), args.indexOf('-ss') + 6), ['-ss', '4', '-t', '5.5', '-i', INPUT])
  const second = args.indexOf('-i', args.indexOf('-i') + 1)
  assert.deepEqual(args.slice(second - 2, second + 2), ['-t', '9.5', '-i', INPUT])
  const graph = args[args.indexOf('-filter_complex') + 1]
  assert.match(graph, /^\[0:v:0\]vidstabtransform=input=a\.trf:smoothing=30:optzoom=1:crop=keep/)
  assert.match(graph, /fps=25,format=yuv420p,tpad=start_duration=4:color=black\[v\]$/)
  assert.ok(args.includes('1:a:0'))
  assert.equal(args[args.lastIndexOf('-t') + 1], '9.5', 'output length is the source end')
  assert.equal(args.at(-1), '/tmp/out.mp4')
  assert.ok(args.includes('libx264'))

  const borders = buildTransformArgs({ inputPath: INPUT, tempOutputPath: '/o.mp4', sourceStart: 0, sourceEnd: 3,
    trfName: 'a.trf', smoothing: 999, cropMode: 'borders', fps: 30, hasAudio: false })
  const bordersGraph = borders[borders.indexOf('-filter_complex') + 1]
  assert.match(bordersGraph, /smoothing=60:optzoom=0:crop=black/)
  assert.ok(!bordersGraph.includes('tpad'), 'no padding when the range starts at 0')
  assert.ok(borders.includes('-an'))
})

test('deshake fallback is a single pass with the same padding contract', () => {
  const args = buildTransformArgs({ engine: ENGINE.DESHAKE, inputPath: INPUT, tempOutputPath: '/o.mp4',
    sourceStart: 2, sourceEnd: 5, cropMode: 'fill', fps: 24, hasAudio: false })
  const graph = args[args.indexOf('-filter_complex') + 1]
  assert.match(graph, /^\[0:v:0\]deshake=rx=32:ry=32:edge=mirror,fps=24,format=yuv420p,tpad=start_duration=2/)
  assert.ok(!graph.includes('vidstab'))
})

test('validation accepts rotation and rejects short or resized output', () => {
  const ok = { success: true, hasVideo: true, videoCodec: 'h264', duration: 9.5, width: 1920, height: 1080 }
  assert.equal(validateStabilizedMedia(inputProbe, ok, { sourceEnd: 9.5, fps: 25 }), null)
  assert.equal(validateStabilizedMedia(inputProbe, { ...ok, width: 1080, height: 1920 }, { sourceEnd: 9.5, fps: 25 }), null)
  assert.match(validateStabilizedMedia(inputProbe, { ...ok, duration: 6 }, { sourceEnd: 9.5, fps: 25 }), /ended early/)
  assert.match(validateStabilizedMedia(inputProbe, { ...ok, width: 1280, height: 720 }, { sourceEnd: 9.5, fps: 25 }), /resolution/)
})

// ---------------------------------------------------------------------------
// IPC contract

test('requests may only write key-named files in the project cache', () => {
  const base = { projectPath: PROJECT, inputPath: INPUT, outputPath: OUTPUT, trfPath: TRF, sourceStart: 1, sourceEnd: 4, smoothing: 20, cropMode: 'borders' }
  const ok = validateStabilizeRequest(base)
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.request.params, { sourceStart: 1, sourceEnd: 4, smoothing: 20, cropMode: 'borders' })
  assert.equal(path.dirname(ok.request.trfPath), path.dirname(ok.request.outputPath))
  for (const patch of [
    { outputPath: path.join(PROJECT, 'stabilized_0123456789abcdef.mp4') },
    { outputPath: path.join(CACHE, 'other.mp4') },
    { outputPath: path.join(CACHE, '..', 'assets', 'stabilized_0123456789abcdef.mp4') },
    { trfPath: path.join(PROJECT, 'assets', 'stabilize_fedcba9876543210.trf') },
    { inputPath: 'relative/shot.mp4' },
    { sourceEnd: 1.05 },
    { sourceStart: Number.NaN },
  ]) {
    assert.equal(validateStabilizeRequest({ ...base, ...patch }).ok, false, JSON.stringify(patch))
  }
  assert.equal(validateStabilizeRequest({ ...base, inputPath: OUTPUT }).ok, false, 'never overwrite the source')
})

// ---------------------------------------------------------------------------
// Runner inside the shared media preparation queue (fake FFmpeg)

function fixture(options = {}) {
  const calls = []
  const files = new Map(Object.entries(options.files || {}))
  const unlinked = []
  const renamed = []
  const fs = {
    mkdir: async () => {},
    stat: async (file) => {
      if (!files.has(file)) throw Object.assign(new Error('missing'), { code: 'ENOENT' })
      return { size: files.get(file).length || 1 }
    },
    unlink: async (file) => { unlinked.push(file); files.delete(file) },
    rename: async (from, to) => {
      assert.ok(files.has(from), `rename source ${from} exists`)
      renamed.push([path.basename(from), path.basename(to)])
      files.set(to, files.get(from)); files.delete(from)
    },
  }
  const spawn = (binary, args, spawnOptions = {}) => {
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.kills = []
    const call = { binary, args, cwd: spawnOptions.cwd, child, finish(code = 0) {
      if (call.closed) return
      call.closed = true
      child.emit('close', code)
    } }
    // Pass 1 writes the .trf named in the filter (relative to cwd); pass 2 the last arg.
    const vf = args[args.indexOf('-vf') + 1] || ''
    const trf = vf.match(/result=([^:]+)$/)?.[1]
    if (trf) files.set(path.join(spawnOptions.cwd, trf), 'trf')
    else files.set(args.at(-1), 'mp4')
    child.kill = (signal) => { child.kills.push(signal); queueMicrotask(() => call.finish(null)); return true }
    calls.push(call)
    queueMicrotask(() => {
      if (options.onSpawn) return options.onSpawn(call, calls.length)
      child.stdout.emit('data', Buffer.from('out_time_us=2000000\nprogress=continue\n'))
      call.finish(0)
    })
    return child
  }
  const statuses = []
  const service = createMediaPreparationService({
    ffmpegPath: '/bundled/ffmpeg', platform: 'linux', fs, spawn,
    probeVideoInfo: async (file) => {
      if (file === INPUT) return { ...inputProbe, ...options.input }
      if (!files.has(file)) return { success: false, error: 'missing' }
      return { success: true, hasVideo: true, videoCodec: 'h264', duration: options.outputDuration ?? 9.5, width: 1920, height: 1080 }
    },
    onStatus: (status) => statuses.push(status),
    runners: {
      stabilize: createStabilizationRunner({
        ffmpegPath: '/bundled/ffmpeg',
        detectFilters: async () => options.filters || { vidstab: true, deshake: true },
        randomId: () => 'rnd',
      }),
    },
  })
  const enqueue = (patch = {}) => service.enqueue({
    kind: 'stabilize', inputPath: INPUT, outputPath: OUTPUT, ownerId: 1, clipId: 'clip-1',
    params: { sourceStart: 4, sourceEnd: 9.5, smoothing: 15, cropMode: 'fill', trfPath: TRF }, ...patch,
  })
  return { service, calls, files, unlinked, renamed, statuses, enqueue }
}

test('two passes run in the cache folder, publish atomically and report progress per clip', async () => {
  const run = fixture()
  const result = await run.enqueue()
  assert.equal(result.success, true)
  assert.equal(result.engine, ENGINE.VIDSTAB)
  assert.equal(result.reusedAnalysis, false)
  assert.equal(result.sourceStart, 4)
  assert.equal(result.sourceEnd, 9.5)
  assert.equal(result.mediaDuration, 20)
  assert.equal(run.calls.length, 2)
  assert.ok(run.calls.every((call) => call.cwd === CACHE), 'both passes run with cwd = project cache')
  assert.match(run.calls[0].args.join(' '), /vidstabdetect/)
  assert.match(run.calls[1].args.join(' '), /vidstabtransform=input=stabilize_fedcba9876543210\.trf/)
  assert.deepEqual(run.renamed, [
    ['.stabilize_fedcba9876543210.trf.rnd.tmp.trf', 'stabilize_fedcba9876543210.trf'],
    ['.stabilized_0123456789abcdef.mp4.rnd.tmp.mp4', 'stabilized_0123456789abcdef.mp4'],
  ])
  assert.ok(run.files.has(OUTPUT) && run.files.has(TRF))
  const records = run.statuses.flatMap((status) => status.jobs).filter((job) => job.kind === 'stabilize')
  assert.ok(records.some((job) => job.clipId === 'clip-1' && job.phase === 'analyzing'))
  assert.ok(records.some((job) => job.phase === 'stabilizing' && job.progress >= 0.45))
  assert.equal(records.at(-1).status, 'ready')
})

test('a cached analysis skips pass 1 when only the smoothing changed', async () => {
  const run = fixture({ files: { [TRF]: 'trf' } })
  const result = await run.enqueue({ params: { sourceStart: 4, sourceEnd: 9.5, smoothing: 40, cropMode: 'fill', trfPath: TRF } })
  assert.equal(result.success, true)
  assert.equal(result.reusedAnalysis, true)
  assert.equal(run.calls.length, 1)
  assert.match(run.calls[0].args.join(' '), /smoothing=40/)
})

test('an existing stabilized file for the same key is reused without running FFmpeg', async () => {
  const run = fixture({ files: { [OUTPUT]: 'mp4', [TRF]: 'trf' } })
  const result = await run.enqueue()
  assert.equal(result.success, true)
  assert.equal(run.calls.length, 0)
})

test('falls back to deshake in one pass when vidstab is missing', async () => {
  const run = fixture({ filters: { vidstab: false, deshake: true } })
  const result = await run.enqueue()
  assert.equal(result.success, true)
  assert.equal(result.engine, ENGINE.DESHAKE)
  assert.equal(run.calls.length, 1)
  assert.match(run.calls[0].args.join(' '), /deshake=/)
  assert.ok(!run.files.has(TRF), 'no analysis file for deshake')
})

test('fails clearly when FFmpeg has no stabilization filters', async () => {
  const run = fixture({ filters: { vidstab: false, deshake: false } })
  const result = await run.enqueue()
  assert.equal(result.success, false)
  assert.match(result.error, /no stabilization filters/)
  assert.equal(run.calls.length, 0)
})

test('cancel kills pass 1 and removes the temporary analysis file', async () => {
  const run = fixture({ onSpawn: () => {} })
  const pending = run.enqueue()
  await until(() => run.calls.length === 1)
  const tempTrf = path.join(CACHE, '.stabilize_fedcba9876543210.trf.rnd.tmp.trf')
  assert.ok(run.files.has(tempTrf))
  assert.deepEqual(run.service.cancelOutput(1, OUTPUT), { success: true, cancelledCount: 1 })
  const result = await pending
  assert.equal(result.cancelled, true)
  assert.deepEqual(run.calls[0].child.kills, ['SIGKILL'])
  assert.ok(run.unlinked.includes(tempTrf))
  assert.ok(!run.files.has(TRF) && !run.files.has(OUTPUT), 'nothing is published after cancel')
  assert.equal(run.calls.length, 1, 'pass 2 never starts')
})

test('cancel during pass 2 removes the temporary output and keeps the finished analysis', async () => {
  const run = fixture({ onSpawn: (call, index) => { if (index === 1) call.finish(0) } })
  const pending = run.enqueue()
  await until(() => run.calls.length === 2)
  run.service.cancelOutput(1, OUTPUT)
  const result = await pending
  assert.equal(result.cancelled, true)
  assert.ok(run.unlinked.includes(path.join(CACHE, '.stabilized_0123456789abcdef.mp4.rnd.tmp.mp4')))
  assert.ok(run.files.has(TRF), 'analysis stays cached for the next attempt')
  assert.ok(!run.files.has(OUTPUT))
})

test('cancelOutput only touches the named job; other queued work keeps running', async () => {
  const run = fixture({ onSpawn: () => {} })
  const first = run.enqueue()
  const otherOutput = path.join(CACHE, 'stabilized_aaaaaaaaaaaaaaaa.mp4')
  const second = run.enqueue({ outputPath: otherOutput, clipId: 'clip-2' })
  await until(() => run.calls.length === 1)
  assert.equal(run.service.cancelOutput(1, otherOutput).cancelledCount, 1)
  assert.equal((await second).cancelled, true)
  assert.equal(run.calls[0].child.kills.length, 0, 'running job untouched')
  run.service.cancelOutput(1, OUTPUT)
  assert.equal((await first).cancelled, true)
})

test('transparent sources and too-short ranges are refused before FFmpeg runs', async () => {
  const alpha = fixture({ input: { hasAlpha: true } })
  assert.match((await alpha.enqueue()).error, /Transparent/)
  const short = fixture({ input: { duration: 4.05 } })
  assert.match((await short.enqueue()).error, /too short/)
  assert.equal(alpha.calls.length + short.calls.length, 0)
})

test('a conflicting request for the same output is rejected', async () => {
  const run = fixture({ onSpawn: () => {} })
  const first = run.enqueue()
  const conflict = await run.enqueue({ ownerId: 2, params: { sourceStart: 0, sourceEnd: 9.5, smoothing: 15, cropMode: 'fill', trfPath: TRF } })
  assert.equal(conflict.success, false)
  run.service.cancelOutput(1, OUTPUT)
  await first
})

// ---------------------------------------------------------------------------
// Cache key, paths and usability (renderer rules, utils/stabilization.mjs)

test('cache keys are deterministic, project-relative and share analysis across smoothing', async () => {
  const s = await import('../src/utils/stabilization.mjs')
  const base = { assetId: 'a1', sourceSignature: '100|5', sourceStart: 1, sourceEnd: 6, smoothing: 15, cropMode: 'fill' }
  const keys = s.buildStabilizationCacheKeys(base)
  assert.deepEqual(s.buildStabilizationCacheKeys(base), keys)
  assert.match(keys.outputPath, /^cache\/stabilized_[a-f0-9]{16}\.mp4$/)
  assert.match(keys.trfPath, /^cache\/stabilize_[a-f0-9]{16}\.trf$/)
  assert.ok(s.isSafeStabilizationCachePath(keys.outputPath))
  assert.ok(s.isSafeStabilizationCachePath(keys.trfPath, 'trf'))
  const smoother = s.buildStabilizationCacheKeys({ ...base, smoothing: 40 })
  assert.equal(smoother.analysisKey, keys.analysisKey)
  assert.notEqual(smoother.outputKey, keys.outputKey)
  assert.notEqual(s.buildStabilizationCacheKeys({ ...base, sourceSignature: '101|5' }).analysisKey, keys.analysisKey)
  assert.notEqual(s.buildStabilizationCacheKeys({ ...base, sourceStart: 2 }).analysisKey, keys.analysisKey)
  assert.notEqual(s.buildStabilizationCacheKeys({ ...base, cropMode: 'borders' }).outputKey, keys.outputKey)
  for (const unsafe of ['/abs/cache/stabilized_0123456789abcdef.mp4', 'cache/../stabilized_0123456789abcdef.mp4',
    'C:/cache/stabilized_0123456789abcdef.mp4', 'cache/proxy_x.mp4', 'cache/sub/stabilized_0123456789abcdef.mp4']) {
    assert.equal(s.isSafeStabilizationCachePath(unsafe), false, unsafe)
  }
  // The renderer key/path rules match the main-process IPC contract.
  assert.equal(validateStabilizeRequest({ projectPath: PROJECT, inputPath: INPUT,
    outputPath: path.join(PROJECT, keys.outputPath), trfPath: path.join(PROJECT, keys.trfPath),
    sourceStart: 1, sourceEnd: 6 }).ok, true)
})

test('usability follows settings, asset and the used source range, not the timeline speed', async () => {
  const s = await import('../src/utils/stabilization.mjs')
  const clip = {
    id: 'c', type: 'video', assetId: 'a1', trimStart: 4, trimEnd: 8, duration: 4, sourceDuration: 20, speed: 1,
    stabilization: { enabled: true, smoothing: 15, cropMode: 'fill' },
    stabilizedMedia: { version: s.STABILIZATION_VERSION, status: 'ready', url: 'file:///x.mp4',
      path: 'cache/stabilized_0123456789abcdef.mp4', assetId: 'a1', smoothing: 15, cropMode: 'fill',
      sourceStart: 3, sourceEnd: 9, mediaDuration: 20 },
  }
  assert.equal(s.getStabilizedPreviewUrl(clip, { handleSeconds: 1 }), 'file:///x.mp4')
  // Doubling the speed over the same source range keeps the file usable.
  assert.equal(s.getStabilizedPreviewUrl({ ...clip, speed: 2, duration: 2 }, { handleSeconds: 1 }), 'file:///x.mp4')
  assert.equal(s.getStabilizedPreviewUrl({ ...clip, stabilization: { ...clip.stabilization, enabled: false } }), null)
  assert.equal(s.getStabilizedPreviewUrl({ ...clip, stabilization: { ...clip.stabilization, smoothing: 30 } }), null)
  assert.equal(s.getStabilizedPreviewUrl({ ...clip, assetId: 'relinked-to-other' }), null)
  assert.equal(s.getStabilizedPreviewUrl({ ...clip, trimEnd: 12, duration: 8 }), null, 'trim beyond the analysed range')
  assert.equal(s.getStabilizedPreviewUrl({ ...clip, stabilizedMedia: { ...clip.stabilizedMedia, url: undefined } }), null)
  assert.equal(s.getStabilizationClipState({ ...clip, stabilizedMedia: { ...clip.stabilizedMedia, status: 'missing', url: undefined } }).state, 'missing')
  assert.equal(s.getStabilizationClipState({ ...clip, stabilizedMedia: { ...clip.stabilizedMedia, status: 'rendering', progress: 0.5 } }).state, 'working')
  assert.equal(s.getStabilizationClipState({ ...clip, trimEnd: 12, duration: 8 }).state, 'needs-build')
  assert.equal(s.getStabilizationClipState(clip, { handleSeconds: 1 }).state, 'ready')
  // The file is clamped to the real media length; a nominal source end beyond it still counts as covered.
  const nearEnd = { ...clip, trimStart: 17, trimEnd: 20, duration: 3, sourceDuration: 21,
    stabilizedMedia: { ...clip.stabilizedMedia, sourceStart: 16, sourceEnd: 20, mediaDuration: 20 } }
  assert.equal(s.getStabilizedPreviewUrl(nearEnd, { handleSeconds: 1 }), 'file:///x.mp4')
})
