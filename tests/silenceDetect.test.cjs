const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { EventEmitter } = require('node:events')
const { PassThrough } = require('node:stream')
const {
  buildSilenceDetectArgs, normalizeSilenceDetectOptions, parseSilenceDetectOutput,
  createSilenceDetectService, registerSilenceDetectHandlers,
} = require('../electron/silenceDetect.cjs')

const STDERR = [
  "Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'take.mp4':",
  '  Duration: 00:00:12.00, start: 0.000000, bitrate: 1200 kb/s',
  '[silencedetect @ 0x7f8] silence_start: 0',
  '[silencedetect @ 0x7f8] silence_end: 0.84 | silence_duration: 0.84',
  '[silencedetect @ 000001d2] silence_start: 3.2051',
  '[silencedetect @ 000001d2] silence_end: 4.5 | silence_duration: 1.2949',
  'size=N/A time=00:00:11.00 bitrate=N/A speed= 200x',
  '[silencedetect @ 0x7f8] silence_start: 10.25',
  'video:0kB audio:1kB subtitle:0kB other streams:0kB global headers:0kB muxing overhead: unknown',
].join('\r\n')

test('parses silencedetect stderr, closing a trailing silence at the range end', () => {
  assert.deepEqual(parseSilenceDetectOutput(STDERR, { rangeDuration: 11 }), [
    { start: 0, end: 0.84, duration: 0.84 },
    { start: 3.205, end: 4.5, duration: 1.295 },
    { start: 10.25, end: 11, duration: 0.75 },
  ])
  assert.equal(parseSilenceDetectOutput(STDERR).length, 2, 'an open silence without a known end is dropped')
  assert.deepEqual(parseSilenceDetectOutput('silence_end: 2 | silence_duration: 1'), [], 'end without start is ignored')
  assert.deepEqual(parseSilenceDetectOutput(''), [])
})

test('validates options and builds argv without a shell', () => {
  const options = normalizeSilenceDetectOptions({ startSeconds: 5, durationSeconds: 11, thresholdDb: -35, minSilenceSeconds: 0.5 })
  const args = buildSilenceDetectArgs('C:\\Media\\a; rm -rf.mp4', options)
  assert.deepEqual(args.slice(args.indexOf('-ss'), args.indexOf('-ss') + 4), ['-ss', '5.000', '-t', '11.000'])
  assert.equal(args[args.indexOf('-i') + 1], 'C:\\Media\\a; rm -rf.mp4')
  assert.equal(args[args.indexOf('-af') + 1], 'silencedetect=noise=-35.0dB:d=0.500')
  assert.throws(() => normalizeSilenceDetectOptions({ thresholdDb: 3 }), /thresholdDb/)
  assert.throws(() => normalizeSilenceDetectOptions({ minSilenceSeconds: '1' }), /minSilenceSeconds/)
  assert.throws(() => normalizeSilenceDetectOptions([]), /Invalid/)
})

function fakeSpawn({ stderr = STDERR, code = 0 } = {}) {
  const calls = []
  const spawnImpl = (command, args, options) => {
    calls.push({ command, args, options })
    const child = new EventEmitter()
    child.stderr = new PassThrough()
    child.kill = () => { child.killed = true }
    setImmediate(() => { child.stderr.write(stderr); child.stderr.end(); setImmediate(() => child.emit('close', code)) })
    return child
  }
  return { spawnImpl, calls }
}

test('service runs ffmpeg on a resolved local file and returns spans', async () => {
  const { spawnImpl, calls } = fakeSpawn()
  const service = createSilenceDetectService({ ffmpegPath: '/bin/ffmpeg', spawnImpl, access: async () => {} })
  const result = await service.detect({ source: { absolutePath: path.resolve('take.mp4') }, options: { startSeconds: 0, durationSeconds: 11 } })
  assert.equal(result.success, true)
  assert.equal(result.silences.length, 3)
  assert.equal(calls[0].command, '/bin/ffmpeg')
  assert.equal(calls[0].options.windowsHide, true)
  assert.equal(calls[0].args[calls[0].args.indexOf('-i') + 1], path.resolve('take.mp4'))
})

test('service refuses remote sources, missing files, silent media and overlapping jobs', async () => {
  const { spawnImpl } = fakeSpawn()
  const service = createSilenceDetectService({ ffmpegPath: '/bin/ffmpeg', spawnImpl, access: async () => {} })
  assert.equal((await service.detect({ source: { url: 'https://example.com/a.mp4' } })).success, false)
  const missing = createSilenceDetectService({ ffmpegPath: '/bin/ffmpeg', spawnImpl, access: async () => { throw new Error('ENOENT') } })
  assert.equal((await missing.detect({ source: { absolutePath: path.resolve('gone.mp4') } })).code, 'SILENCE_DETECT_MISSING_MEDIA')
  const silent = createSilenceDetectService({ ffmpegPath: '/bin/ffmpeg', access: async () => {},
    spawnImpl: fakeSpawn({ stderr: 'Output file #0 does not contain any stream', code: 1 }).spawnImpl })
  assert.equal((await silent.detect({ source: { absolutePath: path.resolve('a.mp4') } })).code, 'SILENCE_DETECT_NO_AUDIO')
  const failing = createSilenceDetectService({ ffmpegPath: '/bin/ffmpeg', access: async () => {},
    spawnImpl: fakeSpawn({ stderr: 'Invalid data found when processing input', code: 1 }).spawnImpl })
  assert.match((await failing.detect({ source: { absolutePath: path.resolve('a.mp4') } })).error, /Invalid data/)
  const first = service.detect({ source: { absolutePath: path.resolve('a.mp4') } })
  const second = await service.detect({ source: { absolutePath: path.resolve('a.mp4') } })
  assert.equal(second.code, 'SILENCE_DETECT_BUSY')
  assert.equal((await first).success, true)
})

test('registers one invoke channel; main wires it after the sender guard and preload exposes it', () => {
  const handlers = new Map()
  registerSilenceDetectHandlers({ ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) }, ffmpegPath: '/bin/ffmpeg' })
  assert.deepEqual([...handlers.keys()], ['media:detectSilence'])
  const main = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8')
  const guardAt = main.indexOf('installIpcSenderGuard(ipcMain')
  const registerAt = main.indexOf('registerSilenceDetectHandlers({ ipcMain')
  assert.ok(guardAt > 0 && registerAt > guardAt, 'the handler is registered after the IPC sender guard is installed')
  const preload = fs.readFileSync(path.join(__dirname, '..', 'electron', 'preload.js'), 'utf8')
  assert.match(preload, /detectSilence: \(request\) => ipcRenderer\.invoke\('media:detectSilence', request\)/)
})
