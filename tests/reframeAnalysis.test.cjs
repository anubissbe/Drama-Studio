const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { EventEmitter } = require('node:events')
const { PassThrough } = require('node:stream')
const { spawnSync } = require('node:child_process')
const {
  buildReframeFrameArgs, buildReframeProbeArgs, createReframeAnalysisService, normalizeReframeRequestOptions,
  parseReframeProbe, planAnalysisGrid, registerReframeAnalysisHandlers, resolveDisplaySize,
} = require('../electron/reframeAnalysis.cjs')

test('options: bounded range, fewer frames per second for long clips', () => {
  assert.deepEqual(normalizeReframeRequestOptions({ startSeconds: 2, endSeconds: 12 }), { startSeconds: 2, durationSeconds: 10, fps: 4 })
  assert.equal(normalizeReframeRequestOptions({ startSeconds: 0, endSeconds: 400 }).fps, 2)
  assert.equal(normalizeReframeRequestOptions({ startSeconds: 0, endSeconds: 10, fps: 30 }).fps, 4)
  for (const options of [{ startSeconds: -1, endSeconds: 2 }, { startSeconds: 3, endSeconds: 3 }, { endSeconds: NaN }, null, []]) {
    assert.throws(() => normalizeReframeRequestOptions(options), { code: 'REFRAME_INVALID_OPTIONS' })
  }
  assert.throws(() => normalizeReframeRequestOptions({ startSeconds: 0, endSeconds: 601 }), { code: 'REFRAME_TOO_LONG' })
})

test('rotation metadata swaps the displayed size; grid keeps the aspect', () => {
  assert.deepEqual(resolveDisplaySize({ width: 1920, height: 1080, rotation: -90 }), { width: 1080, height: 1920, rotation: 270 })
  assert.deepEqual(resolveDisplaySize({ width: 1920, height: 1080, rotation: 180 }), { width: 1920, height: 1080, rotation: 180 })
  assert.deepEqual(parseReframeProbe(JSON.stringify({ streams: [{ width: 320, height: 180, side_data_list: [{ rotation: 90 }] }] })), { width: 180, height: 320, rotation: 90 })
  assert.deepEqual(parseReframeProbe(JSON.stringify({ streams: [{ width: 320, height: 180, tags: { rotate: '270' } }] })), { width: 180, height: 320, rotation: 270 })
  assert.equal(parseReframeProbe('not json'), null)
  assert.deepEqual(planAnalysisGrid({ width: 1920, height: 1080 }), { width: 128, height: 72 })
  assert.deepEqual(planAnalysisGrid({ width: 1080, height: 1920 }), { width: 72, height: 128 })
})

test('ffmpeg args: local file, video only, tiny gray raw frames to stdout', () => {
  const args = buildReframeFrameArgs('/media/a.mp4', { startSeconds: 1.5, durationSeconds: 3, fps: 4, gridWidth: 128, gridHeight: 72 })
  assert.ok(args.includes('-protocol_whitelist'))
  assert.equal(args[args.indexOf('-ss') + 1], '1.500000')
  assert.equal(args[args.indexOf('-vf') + 1], 'fps=4,scale=128:72:flags=area,format=gray')
  assert.equal(args.at(-1), 'pipe:1')
  assert.ok(args.includes('-an'))
  assert.equal(buildReframeProbeArgs('/media/a.mp4').at(-1), '/media/a.mp4')
  assert.ok(!buildReframeFrameArgs('/a.mp4', { startSeconds: 0, durationSeconds: 1, fps: 4, gridWidth: 8, gridHeight: 8 }).includes('-ss'))
})

function fakeSpawn(script) {
  const calls = []
  const spawnProcess = (binary, args) => {
    const child = new EventEmitter()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.pid = 1000 + calls.length
    child.kill = () => {}
    calls.push({ binary, args })
    const step = script[calls.length - 1]
    setImmediate(() => {
      if (step.stdout) child.stdout.write(step.stdout)
      child.emit('close', step.code ?? 0)
    })
    return child
  }
  return { spawnProcess, calls }
}

test('IPC handler: probe then decode, returns frames only (no file bytes), refuses remote sources', async () => {
  const probe = Buffer.from(JSON.stringify({ streams: [{ width: 64, height: 36 }] }))
  const frames = Buffer.alloc(128 * 72 * 3, 7)
  const { spawnProcess, calls } = fakeSpawn([{ stdout: probe }, { stdout: frames }])
  const ipcMain = { handlers: new Map(), handle(name, fn) { this.handlers.set(name, fn) } }
  registerReframeAnalysisHandlers({ ipcMain, app: new EventEmitter(), ffmpegPath: '/ffmpeg', ffprobePath: '/ffprobe', spawnProcess })
  const handler = ipcMain.handlers.get('media:analyzeReframe')
  assert.equal(typeof handler, 'function')
  const sender = new EventEmitter()
  const result = await handler({ sender }, { source: { absolutePath: path.resolve('clip.mp4') }, options: { startSeconds: 0, endSeconds: 1 } })
  assert.equal(result.success, true, result.error)
  assert.equal(result.frameCount, 3)
  assert.equal(result.width, 128)
  assert.equal(result.height, 72)
  assert.equal(result.data.length, 128 * 72 * 3)
  assert.equal(calls[0].binary, '/ffprobe')
  assert.equal(calls[1].binary, '/ffmpeg')

  const remote = await handler({ sender }, { source: { url: 'https://example.invalid/clip.mp4' }, options: { startSeconds: 0, endSeconds: 1 } })
  assert.equal(remote.success, false)
  assert.equal(calls.length, 2, 'nothing spawned for a remote URL')
})

test('missing FFmpeg fails clearly', async () => {
  const service = createReframeAnalysisService({ ffmpegPath: null, ffprobePath: null })
  const result = await service.analyze({ source: { absolutePath: path.resolve('clip.mp4') }, options: { endSeconds: 1 } })
  assert.equal(result.success, false)
  assert.match(result.error, /FFmpeg/)
})

function resolveBinary(name, environment) {
  if (process.env[environment]) return process.env[environment]
  try { const binary = require(name); return typeof binary === 'string' ? binary : binary?.path } catch { return null }
}
const ffmpegPath = resolveBinary('ffmpeg-static', 'DRAMA_STUDIO_TEST_FFMPEG_PATH')
const ffprobePath = resolveBinary('@derhuerst/ffprobe-static', 'DRAMA_STUDIO_TEST_FFPROBE_PATH')
const nativeAvailable = Boolean(ffmpegPath && ffprobePath && fs.existsSync(ffmpegPath) && fs.existsSync(ffprobePath))

test('real FFmpeg: a box moving left→right is followed, and rotated sources decode upright', { skip: !nativeAvailable, timeout: 60000 }, async () => {
  const temp = await fsp.mkdtemp(path.join(os.tmpdir(), 'drama-studio-reframe-test-'))
  const { analyzeLumaFrames, smoothSubjectTrack, sampleTrackAt } = await import('../src/utils/reframePath.mjs')
  const service = createReframeAnalysisService({ ffmpegPath, ffprobePath })
  try {
    const video = path.join(temp, 'moving.mp4')
    const make = spawnSync(ffmpegPath, ['-v', 'error', '-nostdin', '-f', 'lavfi',
      '-i', "color=c=black:s=320x180:r=25:d=4[bg];color=c=white:s=40x40:r=25:d=4[fg];[bg][fg]overlay=x='20+t*60':y=70",
      '-c:v', 'mpeg4', '-q:v', '3', video],
    { timeout: 20000, windowsHide: true })
    assert.equal(make.status, 0, make.stderr?.toString())
    const result = await service.analyze({ source: { absolutePath: video }, options: { startSeconds: 0, endSeconds: 4 } })
    assert.equal(result.success, true, result.error)
    assert.equal(result.displayWidth, 320)
    assert.equal(result.displayHeight, 180)
    assert.ok(result.frameCount >= 14 && result.frameCount <= 17, String(result.frameCount))
    const analysis = analyzeLumaFrames({ data: result.data, width: result.width, height: result.height, fps: result.fps, startTime: result.startSeconds })
    assert.deepEqual(analysis.cuts, [])
    const smoothed = smoothSubjectTrack(analysis.samples, { cuts: analysis.cuts, deadZone: 0.02, maxPanSpeed: 1 })
    const early = sampleTrackAt(smoothed, 0.75).x
    const late = sampleTrackAt(smoothed, 3.25).x
    assert.ok(late - early > 0.35, `followed ${early.toFixed(2)} → ${late.toFixed(2)}`)

    const rotated = path.join(temp, 'rotated.mp4')
    const rotate = spawnSync(ffmpegPath, ['-v', 'error', '-nostdin', '-display_rotation', '90', '-i', video, '-c', 'copy', rotated], { timeout: 20000, windowsHide: true })
    if (rotate.status === 0) {
      const upright = await service.analyze({ source: { absolutePath: rotated }, options: { startSeconds: 0, endSeconds: 1 } })
      assert.equal(upright.success, true, upright.error)
      assert.equal(upright.displayWidth, 180)
      assert.equal(upright.displayHeight, 320)
      assert.ok(upright.height > upright.width)
    }
  } finally {
    await fsp.rm(temp, { recursive: true, force: true })
  }
})
