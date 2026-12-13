'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')
const { EventEmitter } = require('events')
const { pathToFileURL } = require('url')
const {
  SHOT_DETECTION_LIMITS,
  buildShotDetectionArgs,
  createShotDetectionService,
  createShotLogParser,
  parseProgressSeconds,
  parseShotDetectionLog,
  registerShotDetectionHandlers,
} = require('../electron/shotDetect.cjs')

const loadPicker = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'utils', 'shotDetection.mjs')).href)

const SCDET_LOG = [
  "Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'shots.mp4':",
  '  Duration: 00:00:06.00, start: 0.000000, bitrate: 17 kb/s',
  '  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p, 320x240, 24 fps',
  '[scdet @ 000001e89518e080] lavfi.scd.score: 27.476, lavfi.scd.time: 2',
  '[scdet @ 000001e89518e080] lavfi.scd.score: 5.120, lavfi.scd.time: 3.5',
  '[scdet @ 000001e89518e080] lavfi.scd.score: 34.516, lavfi.scd.time: 4',
].join('\r\n')

const SHOWINFO_LOG = [
  '  Duration: 00:01:02.50, start: 0.000000, bitrate: 900 kb/s',
  '[Parsed_showinfo_1 @ 0x7f8] n:   0 pts:  49152 pts_time:2       duration:   512 fmt:yuv420p',
  '[Parsed_showinfo_1 @ 0x7f8] n:   1 pts: 122880 pts_time:5.0     duration:   512 fmt:yuv420p',
].join('\n')

const METADATA_LOG = [
  'frame:47   pts:48128   pts_time:1.958333',
  'lavfi.scene_score=0.874000',
  'frame:95   pts:97280   pts_time:3.958333',
  'lavfi.scene_score=0.120000',
].join('\n')

test('parses scdet stderr: duration and every score on the 0-100 scale', () => {
  const parsed = parseShotDetectionLog(SCDET_LOG)
  assert.equal(parsed.duration, 6)
  assert.deepEqual(parsed.scores, [
    { time: 2, score: 27.476 }, { time: 3.5, score: 5.12 }, { time: 4, score: 34.516 },
  ])
  assert.equal(parsed.truncated, false)
})

test('parses showinfo frames (no score = certain cut) and metadata=print scene scores', () => {
  const info = parseShotDetectionLog(SHOWINFO_LOG)
  assert.equal(info.duration, 62.5)
  assert.deepEqual(info.scores, [{ time: 2, score: 100 }, { time: 5, score: 100 }])
  const meta = parseShotDetectionLog(METADATA_LOG)
  assert.deepEqual(meta.scores, [{ time: 1.958, score: 87.4 }, { time: 3.958, score: 12 }])
})

test('the incremental parser handles lines split across chunks and caps the score list', () => {
  const parser = createShotLogParser({ maxScores: 2 })
  const text = SCDET_LOG
  for (let index = 0; index < text.length; index += 7) parser.feed(text.slice(index, index + 7))
  const parsed = parser.finish()
  assert.equal(parsed.duration, 6)
  assert.equal(parsed.scores.length, 2)
  assert.equal(parsed.truncated, true)
})

test('progress lines and FFmpeg arguments', () => {
  assert.equal(parseProgressSeconds('out_time_us=5958333'), 5.958333)
  assert.equal(parseProgressSeconds('out_time=00:01:02.500000'), 62.5)
  assert.equal(parseProgressSeconds('progress=continue'), null)
  const args = buildShotDetectionArgs('C:\\media\\a b.mp4')
  assert.equal(args[args.indexOf('-i') + 1], 'C:\\media\\a b.mp4')
  assert.match(args[args.indexOf('-vf') + 1], new RegExp(`scdet=threshold=${SHOT_DETECTION_LIMITS.collectThreshold}$`))
  assert.ok(args.includes('-an') && args.includes('-nostdin'))
})

test('threshold handling: sensitivity maps monotonically and filters scores', async () => {
  const { pickShotCuts, sensitivityToThreshold, SHOT_COLLECT_THRESHOLD } = await loadPicker()
  assert.equal(SHOT_COLLECT_THRESHOLD, SHOT_DETECTION_LIMITS.collectThreshold)
  assert.equal(sensitivityToThreshold(100), SHOT_COLLECT_THRESHOLD)
  assert.ok(sensitivityToThreshold(0) > sensitivityToThreshold(50))
  assert.ok(sensitivityToThreshold(50) > sensitivityToThreshold(90))
  assert.equal(sensitivityToThreshold('nope'), sensitivityToThreshold())
  const { scores, duration } = parseShotDetectionLog(SCDET_LOG)
  assert.deepEqual(pickShotCuts(scores, { threshold: 10, duration, minShotSeconds: 0.5 }).map((cut) => cut.time), [2, 4])
  assert.deepEqual(pickShotCuts(scores, { threshold: 5, duration, minShotSeconds: 0.5 }).map((cut) => cut.time), [2, 3.5, 4])
  assert.deepEqual(pickShotCuts(scores, { threshold: 30, duration, minShotSeconds: 0.5 }).map((cut) => cut.time), [4])
})

test('minimum shot length merges close cuts, keeping the stronger change, and trims the edges', async () => {
  const { pickShotCuts, buildShotRanges } = await loadPicker()
  const scores = [
    { time: 0.1, score: 90 }, // too close to the start
    { time: 2, score: 20 },
    { time: 2.2, score: 60 }, // stronger, replaces 2
    { time: 2.4, score: 30 }, // weaker, dropped
    { time: 5, score: 40 },
    { time: 9.9, score: 80 }, // too close to the end
  ]
  const cuts = pickShotCuts(scores, { threshold: 10, minShotSeconds: 1, duration: 10 })
  assert.deepEqual(cuts.map((cut) => cut.time), [2.2, 5])
  assert.deepEqual(buildShotRanges(cuts, 10), [{ start: 0, end: 2.2 }, { start: 2.2, end: 5 }, { start: 5, end: 10 }])
  assert.deepEqual(pickShotCuts(scores, { threshold: 10, minShotSeconds: 0, duration: 10 }).length, 6)
})

function fakeChild() {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.killed = false
  child.kill = () => { child.killed = true; setImmediate(() => child.emit('close', null)) }
  return child
}

function fakeOwner(id = 7) {
  const owner = new EventEmitter()
  owner.id = id
  owner.isDestroyed = () => false
  owner.sent = []
  owner.send = (channel, payload) => owner.sent.push([channel, payload])
  return owner
}

const stat = async () => ({ isFile: () => true, size: 1234, mtimeMs: 99 })
const source = { path: 'media/shots.mp4', projectPath: process.platform === 'win32' ? 'C:\\proj' : '/proj' }

test('service runs FFmpeg once, reports progress, and caches the result per file', async () => {
  const spawned = []
  const service = createShotDetectionService({
    ffmpegPath: 'ffmpeg', stat,
    spawn: (bin, args) => {
      const child = fakeChild()
      spawned.push({ bin, args })
      setImmediate(() => {
        child.stderr.emit('data', Buffer.from(SCDET_LOG))
        child.stdout.emit('data', Buffer.from('out_time_us=3000000\nprogress=continue\n'))
        child.emit('close', 0)
      })
      return child
    },
  })
  const progress = []
  const owner = fakeOwner()
  const first = await service.detect({ source, jobId: 'job-1' }, owner, { onProgress: (event) => progress.push(event) })
  assert.equal(first.success, true)
  assert.equal(first.cached, false)
  assert.equal(first.duration, 6)
  assert.equal(first.scores.length, 3)
  assert.deepEqual(progress[0], { jobId: 'job-1', progress: 0.5 })
  assert.deepEqual(progress.at(-1), { jobId: 'job-1', progress: 1 })
  assert.equal(spawned.length, 1)
  assert.equal(spawned[0].args[spawned[0].args.indexOf('-i') + 1], path[process.platform === 'win32' ? 'win32' : 'posix'].resolve(source.projectPath, 'media/shots.mp4'))

  const second = await service.detect({ source, jobId: 'job-2' }, owner)
  assert.equal(second.cached, true)
  assert.deepEqual(second.scores, first.scores)
  assert.equal(spawned.length, 1)
})

test('service: cancel by the owning window, busy guard, failures and bad sources', async () => {
  let child
  const service = createShotDetectionService({ ffmpegPath: 'ffmpeg', stat, spawn: () => { child = fakeChild(); return child } })
  const owner = fakeOwner(1)
  const running = service.detect({ source, jobId: 'a' }, owner)
  await new Promise((resolve) => setImmediate(resolve))
  const busy = await service.detect({ source: { ...source, path: 'media/other.mp4' }, jobId: 'b' }, owner)
  assert.equal(busy.code, 'SHOT_DETECTION_BUSY')
  assert.equal(service.cancel('a', 999), false, 'another window cannot cancel the job')
  assert.equal(service.cancel('a', 1), true)
  const cancelled = await running
  assert.equal(cancelled.code, 'SHOT_DETECTION_CANCELLED')
  assert.equal(child.killed, true)

  const closing = service.detect({ source, jobId: 'c' }, owner)
  await new Promise((resolve) => setImmediate(resolve))
  owner.emit('destroyed')
  assert.equal((await closing).code, 'SHOT_DETECTION_CANCELLED')

  const failing = createShotDetectionService({ ffmpegPath: 'ffmpeg', stat, spawn: () => {
    const c = fakeChild()
    setImmediate(() => { c.stderr.emit('data', 'Stream map \'0:v:0\' matches no streams.\n'); c.emit('close', 1) })
    return c
  } })
  assert.equal((await failing.detect({ source }, owner)).code, 'SHOT_DETECTION_NO_VIDEO')

  assert.equal((await service.detect({ source: { url: 'https://example.com/a.mp4' } }, owner)).code, 'SHOT_DETECTION_INVALID_SOURCE')
  const missing = createShotDetectionService({ ffmpegPath: 'ffmpeg', stat: async () => { throw new Error('ENOENT') }, spawn: () => fakeChild() })
  assert.equal((await missing.detect({ source }, owner)).code, 'SHOT_DETECTION_MISSING_FILE')
  assert.equal((await createShotDetectionService({}).detect({ source }, owner)).code, 'SHOT_DETECTION_UNAVAILABLE')
})

test('IPC handlers send progress only to the asking window', async () => {
  const handlers = new Map()
  const ipcMain = { handle: (channel, fn) => handlers.set(channel, fn) }
  registerShotDetectionHandlers({
    ipcMain, ffmpegPath: 'ffmpeg', stat,
    spawn: () => {
      const c = fakeChild()
      setImmediate(() => {
        c.stderr.emit('data', SCDET_LOG)
        c.emit('close', 0)
      })
      return c
    },
  })
  assert.deepEqual([...handlers.keys()].sort(), ['media:cancelShotDetection', 'media:detectShots'])
  const sender = fakeOwner(3)
  const result = await handlers.get('media:detectShots')({ sender }, { source, jobId: 'x' })
  assert.equal(result.success, true)
  assert.deepEqual(sender.sent.at(-1), ['media:detectShotsProgress', { jobId: 'x', progress: 1 }])
  assert.equal(await handlers.get('media:cancelShotDetection')({ sender }, 'x'), false)
})
