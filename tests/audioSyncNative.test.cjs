const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { EventEmitter } = require('node:events')
const { spawnSync } = require('node:child_process')
const { normalizeAudioSyncRequest, audioSyncJobTimeoutMs, AUDIO_SYNC_LIMITS } = require('../electron/audioSyncCore.cjs')
const { buildAudioDecodeArgs } = require('../electron/audioAnalysisCore.cjs')
const { createAudioAnalysisService, registerAudioAnalysisHandlers } = require('../electron/audioAnalysisNative.cjs')

const local = (name) => ({ absolutePath: path.resolve(name) })
const validRequest = (overrides = {}) => ({
  reference: { source: local('camera.mp4'), startSeconds: 0, endSeconds: 30 },
  others: [{ source: local('recorder.wav'), startSeconds: 2, endSeconds: 20, minLagSeconds: -60, maxLagSeconds: 60 }],
  ...overrides,
})

test('sync requests resolve local files only and bound ranges, clip count and search window', () => {
  const job = normalizeAudioSyncRequest(validRequest())
  assert.deepEqual(job.reference.inputPaths, [path.resolve('camera.mp4')])
  assert.deepEqual(job.reference.options, { startSeconds: 0, endSeconds: 30 })
  assert.equal(job.others[0].minLagSeconds, -60)
  assert.equal(job.sampleRate, 8000)
  const bad = [
    null, [], {}, validRequest({ others: [] }), validRequest({ others: 'x' }),
    validRequest({ reference: { source: { url: 'https://example.invalid/a.wav' }, startSeconds: 0, endSeconds: 5 } }),
    validRequest({ others: [{ source: local('a.wav'), startSeconds: 0, endSeconds: 5, minLagSeconds: '1', maxLagSeconds: 5 }] }),
    validRequest({ others: [{ source: local('a.wav'), startSeconds: 0, endSeconds: 5, minLagSeconds: 5, maxLagSeconds: -5 }] }),
    validRequest({ others: [{ source: local('a.wav'), startSeconds: 0, endSeconds: 5, minLagSeconds: -1e9, maxLagSeconds: 5 }] }),
    validRequest({ others: [{ source: local('a.wav'), startSeconds: 0, endSeconds: 700, minLagSeconds: 0, maxLagSeconds: 5 }] }),
    validRequest({ others: Array.from({ length: AUDIO_SYNC_LIMITS.maxOthers + 1 }, () => validRequest().others[0]) }),
  ]
  for (const request of bad) assert.throws(() => normalizeAudioSyncRequest(request), /./, JSON.stringify(request))
  assert.ok(audioSyncJobTimeoutMs(1) < audioSyncJobTimeoutMs(4))
})

test('sync decode asks FFmpeg for 8 kHz mono (first channel)', () => {
  const args = buildAudioDecodeArgs('/a.wav', { startSeconds: 2, durationSeconds: 5, channels: 1, sampleRate: 8000 })
  assert.equal(args[args.indexOf('-ar') + 1], '8000')
  assert.equal(args[args.indexOf('-af') + 1], 'pan=mono|c0=c0')
})

function fakeWorkers() {
  const workers = []
  class FakeWorker extends EventEmitter {
    constructor(workerPath, options) { super(); this.workerPath = workerPath; this.options = options; workers.push(this) }
    postMessage() {}
    terminate() { return Promise.resolve(0) }
  }
  return { workers, FakeWorker }
}

test('the sync IPC handler shares the single analysis slot and rejects invalid requests without a worker', async () => {
  const { workers, FakeWorker } = fakeWorkers()
  const handlers = new Map()
  const service = registerAudioAnalysisHandlers({ ipcMain: { handle: (name, handler) => handlers.set(name, handler) }, app: new EventEmitter(),
    ffmpegPath: '/ffmpeg', ffprobePath: '/ffprobe', WorkerClass: FakeWorker })
  assert.ok(handlers.has('media:syncAudioBySound'))
  const sender = Object.assign(new EventEmitter(), { id: 3, isDestroyed: () => false })
  assert.equal((await handlers.get('media:syncAudioBySound')({ sender }, { others: [] })).success, false)
  assert.equal(workers.length, 0)
  const pending = handlers.get('media:syncAudioBySound')({ sender }, validRequest())
  assert.equal(workers.length, 1)
  assert.match(workers[0].workerPath, /audioSyncWorker\.cjs$/)
  assert.match(workers[0].options.workerData.dspPath, /audioSyncOffset\.mjs$/)
  assert.equal((await service.analyze({ source: local('x.wav') }, sender)).code, 'AUDIO_ANALYSIS_BUSY')
  // A result without the sync payload is a failure, not a silent success.
  workers[0].emit('message', { type: 'result', result: { success: true, analysis: {} } })
  assert.equal((await pending).success, false)
  const next = service.syncBySound(validRequest(), sender)
  workers[1].emit('message', { type: 'result', result: { success: true, sync: { results: [{ success: true, offsetSeconds: 1, confidence: 1 }] } } })
  assert.equal((await next).sync.results[0].offsetSeconds, 1)
})

function resolveBinary(name, environment) {
  if (process.env[environment]) return process.env[environment]
  try { const binary = require(name); return typeof binary === 'string' ? binary : binary?.path } catch { return null }
}
const ffmpegPath = resolveBinary('ffmpeg-static', 'DRAMA_STUDIO_TEST_FFMPEG_PATH')
const ffprobePath = resolveBinary('@derhuerst/ffprobe-static', 'DRAMA_STUDIO_TEST_FFPROBE_PATH')
const nativeAvailable = Boolean(ffmpegPath && ffprobePath && fs.existsSync(ffmpegPath) && fs.existsSync(ffprobePath))

// Speech-like noise bursts, deterministic, written as 16-bit PCM WAV.
function sceneWav(seconds, sampleRate = 48000, channels = 2) {
  let seed = 12345
  const random = () => { seed = (seed * 1103515245 + 12345) >>> 0; return seed / 4294967296 - 0.5 }
  const frames = Math.round(seconds * sampleRate)
  const wav = Buffer.alloc(44 + frames * channels * 2)
  wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(channels, 22)
  wav.writeUInt32LE(sampleRate, 24); wav.writeUInt32LE(sampleRate * channels * 2, 28)
  wav.writeUInt16LE(channels * 2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40)
  let frame = 0
  while (frame < frames) {
    const burst = Math.round((0.1 + (random() + 0.5) * 0.4) * sampleRate)
    const gap = Math.round((0.05 + (random() + 0.5) * 0.3) * sampleRate)
    const gain = 0.15 + (random() + 0.5) * 0.6
    for (let i = 0; i < burst + gap && frame < frames; i += 1, frame += 1) {
      const value = (i < burst ? random() * gain : 0) + random() * 0.01
      for (let channel = 0; channel < channels; channel += 1) wav.writeInt16LE(Math.round(Math.max(-1, Math.min(1, value)) * 32767), 44 + (frame * channels + channel) * 2)
    }
  }
  return wav
}

test('real FFmpeg decode lines up a recorder WAV with a camera clip cut 4.3 s later', { skip: !nativeAvailable, timeout: 60000 }, async () => {
  const temp = await fsp.mkdtemp(path.join(os.tmpdir(), 'drama-studio-audio-sync-test-'))
  const service = createAudioAnalysisService({ ffmpegPath, ffprobePath })
  try {
    const recorder = path.join(temp, 'recorder.wav')
    await fsp.writeFile(recorder, sceneWav(30))
    // The "camera" starts 4.3 s into the scene, is quieter, mono, 44.1 kHz and inverted.
    const camera = path.join(temp, 'camera.wav')
    const cut = spawnSync(ffmpegPath, ['-v', 'error', '-nostdin', '-ss', '4.3', '-t', '15', '-i', recorder,
      '-af', 'volume=-0.4', '-ac', '1', '-ar', '44100', camera], { timeout: 15000, windowsHide: true })
    assert.equal(cut.status, 0, cut.stderr?.toString())
    // A third, unrelated file must come back with low confidence.
    const unrelated = path.join(temp, 'unrelated.wav')
    const tone = spawnSync(ffmpegPath, ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'anoisesrc=d=10:c=pink:r=16000:a=0.3:s=99', unrelated],
      { timeout: 15000, windowsHide: true })
    assert.equal(tone.status, 0, tone.stderr?.toString())

    const result = await service.syncBySound({
      reference: { source: { path: 'recorder.wav', projectPath: temp }, startSeconds: 0, endSeconds: 30 },
      others: [
        { source: { absolutePath: camera }, startSeconds: 0, endSeconds: 15, minLagSeconds: -60, maxLagSeconds: 60 },
        { source: { absolutePath: unrelated }, startSeconds: 0, endSeconds: 10, minLagSeconds: -60, maxLagSeconds: 60 },
        { source: { absolutePath: path.join(temp, 'missing.wav') }, startSeconds: 0, endSeconds: 10, minLagSeconds: -60, maxLagSeconds: 60 },
      ],
    })
    assert.equal(result.success, true, result.error)
    const [match, noise, missing] = result.sync.results
    assert.equal(match.success, true, match.error)
    assert.ok(Math.abs(match.offsetSeconds - 4.3) < 0.01, String(match.offsetSeconds))
    assert.ok(match.confidence >= 0.5, JSON.stringify(match))
    assert.equal(noise.success, true, noise.error)
    assert.ok(noise.confidence < 0.5, JSON.stringify(noise))
    assert.equal(missing.success, false)
    assert.equal(missing.code, 'AUDIO_ANALYSIS_SOURCE_MISSING')
    assert.ok(JSON.stringify(result).length < 5000, 'only offsets cross IPC')
  } finally { service.cancelAll(); await fsp.rm(temp, { recursive: true, force: true }) }
})
