const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { EventEmitter } = require('node:events')
const { PassThrough } = require('node:stream')
const { spawn: realSpawn, spawnSync } = require('node:child_process')

const {
  CLEAN_VOICE_PATH_PATTERN,
  buildCleanVoiceArgs,
  buildCleanVoiceCacheKey,
  buildCleanVoiceFilterGraph,
  buildCleanVoiceRelativePath,
  createAudioCleanService,
  isSafeCleanVoicePath,
  normalizeCleanVoicePreset,
  parseFfmpegDurationSeconds,
  parseProgressSeconds,
  registerAudioCleanIpc,
  resolveCleanVoiceClipInput,
  resolveCleanVoicePath,
} = require('../electron/audioClean.cjs')

const createHash = (algorithm) => crypto.createHash(algorithm)

async function makeProject() {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'ds-clean-voice-'))
  const projectPath = path.join(root, 'My Project')
  await fsp.mkdir(path.join(projectPath, 'assets'), { recursive: true })
  const inputPath = path.join(projectPath, 'assets', 'dialogue.wav')
  await fsp.writeFile(inputPath, Buffer.alloc(2048, 1))
  return { root, projectPath, inputPath, cleanup: () => fsp.rm(root, { recursive: true, force: true }) }
}

/** Fake FFmpeg: writes the output file named by the last arg and reports progress. */
function fakeSpawnFactory({ exitCode = 0, hang = false, calls = [] } = {}) {
  return (binary, args) => {
    const proc = new EventEmitter()
    proc.stdout = new PassThrough()
    proc.stderr = new PassThrough()
    proc.killed = false
    proc.kill = () => {
      proc.killed = true
      setImmediate(() => proc.emit('close', null))
      return true
    }
    calls.push({ binary, args })
    const outputPath = args[args.length - 1]
    setImmediate(() => {
      proc.stderr.write('Input #0, wav\n  Duration: 00:00:10.00, bitrate: 1536 kb/s\n')
      proc.stdout.write('out_time_us=2500000\nprogress=continue\n')
      proc.stdout.write('out_time_us=5000000\nprogress=continue\n')
      if (hang) return
      fs.writeFileSync(outputPath, Buffer.alloc(4096, 2))
      proc.stdout.write('out_time_us=10000000\nprogress=end\n')
      setImmediate(() => proc.emit('close', exitCode))
    })
    return proc
  }
}

test('each preset builds a speech filter graph that never boosts or normalises loudness', () => {
  const graphs = ['light', 'medium', 'strong'].map(buildCleanVoiceFilterGraph)
  for (const graph of graphs) {
    assert.match(graph, /^highpass=f=\d+:poles=2,afftdn=nr=\d+:nf=-\d+:tn=1,agate=.*,alimiter=limit=0\.95:level=0:latency=1$/)
    assert.doesNotMatch(graph, /loudnorm|dynaudnorm|speechnorm|volume=/)
  }
  assert.match(graphs[0], /highpass=f=80\b/)
  assert.match(graphs[0], /afftdn=nr=10:/)
  assert.match(graphs[1], /afftdn=nr=18:/)
  assert.match(graphs[2], /highpass=f=100\b/)
  assert.match(graphs[2], /afftdn=nr=28:/)
  assert.equal(new Set(graphs).size, 3, 'presets differ')
  assert.equal(buildCleanVoiceFilterGraph('nonsense'), graphs[1], 'unknown presets fall back to Medium')
  assert.equal(normalizeCleanVoicePreset('STRONG'), 'strong')
  assert.equal(normalizeCleanVoicePreset(undefined), 'medium')
})

test('FFmpeg args render the first audio stream to a 48 kHz WAV with machine-readable progress', () => {
  const args = buildCleanVoiceArgs({ inputPath: 'C:\\in put\\clip.mp4', outputPath: 'C:\\out\\x.wav.partial', preset: 'light' })
  assert.deepEqual(args.slice(args.indexOf('-i'), args.indexOf('-i') + 2), ['-i', 'C:\\in put\\clip.mp4'])
  assert.deepEqual(args.slice(args.indexOf('-map'), args.indexOf('-map') + 2), ['-map', '0:a:0'])
  assert.equal(args[args.indexOf('-af') + 1], buildCleanVoiceFilterGraph('light'))
  assert.equal(args[args.indexOf('-c:a') + 1], 'pcm_s16le')
  assert.equal(args[args.indexOf('-f') + 1], 'wav')
  assert.equal(args[args.indexOf('-ar') + 1], '48000')
  assert.equal(args[args.indexOf('-progress') + 1], 'pipe:1')
  assert.ok(args.includes('-vn'))
  assert.equal(args.at(-1), 'C:\\out\\x.wav.partial')
  assert.ok(!args.includes('-ss') && !args.includes('-t'), 'whole file, so clip trims keep their source timing')
})

test('cache key is stable per source fingerprint and settings', () => {
  const base = { createHash, sourceId: 'assets\\dialogue.wav', size: 2048, mtimeMs: 1700000000123.4, preset: 'medium', mode: 'local' }
  const key = buildCleanVoiceCacheKey(base)
  assert.match(key, /^[a-f0-9]{24}$/)
  assert.equal(buildCleanVoiceCacheKey({ ...base, sourceId: 'assets/dialogue.wav' }), key, 'separator-independent')
  assert.equal(buildCleanVoiceCacheKey({ ...base, preset: 'bogus' }), key, 'invalid preset normalises to Medium')
  for (const patch of [{ preset: 'light' }, { preset: 'strong' }, { mode: 'studio' }, { size: 2049 },
    { mtimeMs: 1700000009999 }, { sourceId: 'assets/other.wav' }]) {
    assert.notEqual(buildCleanVoiceCacheKey({ ...base, ...patch }), key, JSON.stringify(patch))
  }
  assert.equal(buildCleanVoiceCacheKey({ ...base, mode: 'studio', preset: 'light' }),
    buildCleanVoiceCacheKey({ ...base, mode: 'studio', preset: 'strong' }), 'studio ignores the local strength')
})

test('outputs are project-relative cache files that cannot escape the project', () => {
  const key = 'a'.repeat(24)
  assert.equal(buildCleanVoiceRelativePath(key), `cache/clean_voice/${key}.wav`)
  assert.equal(buildCleanVoiceRelativePath(key, 'studio'), `cache/clean_voice/${key}.mp3`)
  assert.ok(isSafeCleanVoicePath(`cache/clean_voice/${key}.wav`))
  for (const bad of [null, '', `cache/clean_voice/../${key}.wav`, `/cache/clean_voice/${key}.wav`,
    `cache\\clean_voice\\${key}.wav`, `cache/clean_voice/${key}.exe`, `cache/clean_voice/ABC${key}.wav`,
    `cache/proxies/${key}.wav`, `C:/cache/clean_voice/${key}.wav`]) {
    assert.equal(isSafeCleanVoicePath(bad), false, String(bad))
  }
  const projectPath = path.resolve(os.tmpdir(), 'Project A')
  assert.equal(resolveCleanVoicePath(projectPath, `cache/clean_voice/${key}.wav`, path),
    path.join(projectPath, 'cache', 'clean_voice', `${key}.wav`))
  assert.equal(resolveCleanVoicePath('relative/project', `cache/clean_voice/${key}.wav`, path), null)
  assert.equal(resolveCleanVoicePath(projectPath, `cache/clean_voice/../../${key}.wav`, path), null)
})

test('renderer and main agree on the safe cache path pattern', async () => {
  const renderer = await import('../src/utils/cleanVoice.mjs')
  assert.equal(renderer.CLEAN_VOICE_PATH_PATTERN.source, CLEAN_VOICE_PATH_PATTERN.source)
})

test('the mixer swaps to the cleaned copy only when it is on and on disk', () => {
  const projectPath = path.resolve(os.tmpdir(), 'Project B')
  const rel = `cache/clean_voice/${'b'.repeat(24)}.wav`
  const abs = path.join(projectPath, 'cache', 'clean_voice', `${'b'.repeat(24)}.wav`)
  const existsSync = (candidate) => candidate === abs
  const resolve = (cleanVoice, overrides = {}) => resolveCleanVoiceClipInput({ clip: { id: 'c', cleanVoice }, projectPath, path, existsSync, ...overrides })
  assert.equal(resolve({ enabled: true, path: rel }), abs)
  assert.equal(resolve({ enabled: false, path: rel }), null, 'off restores the original')
  assert.equal(resolve(undefined), null)
  assert.equal(resolve({ enabled: true, path: '../secret.wav' }), null)
  assert.equal(resolve({ enabled: true, path: rel }, { existsSync: () => false }), null, 'missing cache falls back to the original')
  assert.equal(resolve({ enabled: true, path: rel }, { existsSync: () => { throw new Error('EPERM') } }), null)
})

test('progress parsing reads FFmpeg -progress output and the input duration', () => {
  assert.equal(parseFfmpegDurationSeconds('  Duration: 01:02:03.50, start: 0'), 3723.5)
  assert.equal(parseFfmpegDurationSeconds('Duration: N/A'), null)
  assert.equal(parseProgressSeconds('out_time_us=2500000'), 2.5)
  assert.equal(parseProgressSeconds('out_time_ms=1000000'), 1)
  assert.equal(parseProgressSeconds('progress=continue'), null)
})

test('render writes the cached copy atomically, reports progress, and reuses it next time', async (t) => {
  const project = await makeProject()
  t.after(project.cleanup)
  const calls = []
  const service = createAudioCleanService({ getFfmpegPath: () => 'ffmpeg-bin', spawn: fakeSpawnFactory({ calls }), fs: fsp, path, createHash })
  const progress = []
  const result = await service.render({ jobId: 'job-1', projectPath: project.projectPath, inputPath: project.inputPath, preset: 'strong' },
    { onProgress: value => progress.push(value) })
  assert.equal(result.success, true, result.error)
  assert.equal(result.cached, false)
  assert.equal(result.preset, 'strong')
  assert.match(result.relativePath, /^cache\/clean_voice\/[a-f0-9]{24}\.wav$/)
  assert.ok(!('outputPath' in result) || typeof result.outputPath === 'string')
  const outputPath = path.join(project.projectPath, ...result.relativePath.split('/'))
  assert.equal(fs.statSync(outputPath).size, 4096)
  assert.deepEqual(fs.readdirSync(path.dirname(outputPath)), [path.basename(outputPath)], 'no partial file left behind')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].binary, 'ffmpeg-bin')
  assert.equal(calls[0].args[calls[0].args.indexOf('-af') + 1], buildCleanVoiceFilterGraph('strong'))
  assert.deepEqual(progress, [0, 25, 50, 99, 100])

  const again = await service.render({ jobId: 'job-2', projectPath: project.projectPath, inputPath: project.inputPath, preset: 'strong' })
  assert.equal(again.cached, true)
  assert.equal(again.relativePath, result.relativePath)
  assert.equal(calls.length, 1, 'cache hit does not run FFmpeg')

  const other = await service.render({ jobId: 'job-3', projectPath: project.projectPath, inputPath: project.inputPath, preset: 'light' })
  assert.notEqual(other.relativePath, result.relativePath, 'another strength is another cache entry')
  assert.equal(calls.length, 2)
})

test('render refuses unsaved projects, offline sources, bad job ids and the studio mode', async (t) => {
  const project = await makeProject()
  t.after(project.cleanup)
  const service = createAudioCleanService({ getFfmpegPath: () => 'ffmpeg', spawn: fakeSpawnFactory(), fs: fsp, path, createHash })
  const ok = { jobId: 'j', projectPath: project.projectPath, inputPath: project.inputPath }
  assert.match((await service.render({ ...ok, projectPath: '' })).error, /Save the project/)
  assert.match((await service.render({ ...ok, projectPath: 'relative' })).error, /Save the project/)
  assert.match((await service.render({ ...ok, inputPath: path.join(project.root, 'gone.wav') })).error, /offline/)
  assert.match((await service.render({ ...ok, jobId: '../x' })).error, /identifier/)
  assert.match((await service.render({ ...ok, mode: 'studio' })).error, /local/)
  const noFfmpeg = createAudioCleanService({ getFfmpegPath: () => null, spawn: fakeSpawnFactory(), fs: fsp, path, createHash })
  assert.match((await noFfmpeg.render(ok)).error, /FFmpeg/)
})

test('a failed render removes its partial output and reports the FFmpeg error', async (t) => {
  const project = await makeProject()
  t.after(project.cleanup)
  const service = createAudioCleanService({ getFfmpegPath: () => 'ffmpeg', spawn: fakeSpawnFactory({ exitCode: 1 }), fs: fsp, path, createHash })
  const result = await service.render({ jobId: 'fail', projectPath: project.projectPath, inputPath: project.inputPath })
  assert.equal(result.success, false)
  assert.match(result.error, /Duration|exited/)
  assert.deepEqual(fs.readdirSync(path.join(project.projectPath, 'cache', 'clean_voice')), [])
})

test('cancel stops FFmpeg and leaves no cache entry', async (t) => {
  const project = await makeProject()
  t.after(project.cleanup)
  const service = createAudioCleanService({ getFfmpegPath: () => 'ffmpeg', spawn: fakeSpawnFactory({ hang: true }), fs: fsp, path, createHash })
  const pending = service.render({ jobId: 'cancel-me', projectPath: project.projectPath, inputPath: project.inputPath },
    { onProgress: (value) => { if (value === 50) service.cancel('cancel-me') } })
  const result = await pending
  assert.equal(result.success, false)
  assert.equal(result.cancelled, true)
  assert.deepEqual(service.cancel('cancel-me'), { success: true, cancelled: false }, 'finished jobs are gone')
  const prepared = await service.prepare({ projectPath: project.projectPath, inputPath: project.inputPath })
  assert.equal(prepared.cached, false)
})

test('IPC contract: prepare, render with per-window progress, and owner-checked cancel', async (t) => {
  const project = await makeProject()
  t.after(project.cleanup)
  const handlers = new Map()
  const ipcMain = { handle: (channel, handler) => handlers.set(channel, handler) }
  registerAudioCleanIpc(ipcMain, { getFfmpegPath: () => 'ffmpeg', spawn: fakeSpawnFactory(), fs: fsp, path, createHash })
  assert.deepEqual([...handlers.keys()].sort(), ['audioClean:cancel', 'audioClean:prepare', 'audioClean:render'])

  const makeSender = (id) => {
    const sender = new EventEmitter()
    sender.id = id
    sender.sent = []
    sender.isDestroyed = () => false
    sender.send = (channel, payload) => sender.sent.push({ channel, payload })
    return sender
  }
  const sender = makeSender(7)
  const options = { jobId: 'ipc-1', projectPath: project.projectPath, inputPath: project.inputPath, preset: 'light' }
  const prepared = await handlers.get('audioClean:prepare')({ sender }, options)
  assert.equal(prepared.success, true)
  assert.equal(prepared.cached, false)
  assert.equal(prepared.outputPath, path.join(project.projectPath, ...prepared.relativePath.split('/')))
  assert.equal('inputPath' in prepared, false, 'prepare echoes only what the renderer needs')

  const rendered = await handlers.get('audioClean:render')({ sender }, options)
  assert.equal(rendered.success, true)
  assert.equal(rendered.relativePath, prepared.relativePath)
  assert.ok(sender.sent.length >= 2)
  assert.ok(sender.sent.every(entry => entry.channel === 'audioClean:progress' && entry.payload.jobId === 'ipc-1'))
  assert.equal(sender.sent.at(-1).payload.progress, 100)
  assert.equal(sender.listenerCount('destroyed'), 0, 'destroyed listener removed after the job')

  const hangingHandlers = new Map()
  registerAudioCleanIpc({ handle: (channel, handler) => hangingHandlers.set(channel, handler) },
    { getFfmpegPath: () => 'ffmpeg', spawn: fakeSpawnFactory({ hang: true }), fs: fsp, path, createHash })
  const owner = makeSender(1)
  const stranger = makeSender(2)
  const running = hangingHandlers.get('audioClean:render')({ sender: owner }, { ...options, jobId: 'ipc-2', preset: 'strong' })
  await new Promise(resolve => setTimeout(resolve, 20))
  const refused = await hangingHandlers.get('audioClean:cancel')({ sender: stranger }, 'ipc-2')
  assert.equal(refused.success, false)
  assert.deepEqual(await hangingHandlers.get('audioClean:cancel')({ sender: owner }, 'ipc-2'), { success: true, cancelled: true })
  assert.equal((await running).cancelled, true)
})

const ffmpegPath = (() => { try { return require('ffmpeg-static') } catch (_) { return null } })()

test('real FFmpeg: every preset keeps the clip length so source timing still lines up', { skip: !ffmpegPath || !fs.existsSync(ffmpegPath) }, async (t) => {
  const project = await makeProject()
  t.after(project.cleanup)
  const source = path.join(project.projectPath, 'assets', 'noisy.wav')
  const made = spawnSync(ffmpegPath, ['-hide_banner', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=220:d=2:sample_rate=48000',
    '-f', 'lavfi', '-i', 'anoisesrc=d=2:a=0.05:r=48000', '-filter_complex', 'amix=inputs=2:duration=first', '-c:a', 'pcm_s16le', source])
  assert.equal(made.status, 0, String(made.stderr))
  const service = createAudioCleanService({ getFfmpegPath: () => ffmpegPath, spawn: realSpawn, fs: fsp, path, createHash })
  for (const preset of ['light', 'medium', 'strong']) {
    const result = await service.render({ jobId: `real-${preset}`, projectPath: project.projectPath, inputPath: source, preset })
    assert.equal(result.success, true, result.error)
    const outputPath = path.join(project.projectPath, ...result.relativePath.split('/'))
    const bytes = fs.statSync(outputPath).size - 44
    const seconds = bytes / (48000 * 2) // mono 16-bit
    assert.ok(Math.abs(seconds - 2) < 0.01, `${preset}: ${seconds}s`)
  }
})
