'use strict'

/**
 * Shot detection for imported footage (main process).
 *
 * FFmpeg's scdet filter scores every frame change from 0 to 100. One pass
 * collects every change above a low floor, so the renderer can move the
 * sensitivity slider without decoding the file again; the score list is
 * cached per file (path + size + modified time). Only local files are read,
 * one job runs at a time, and a job can be cancelled or dies with its window.
 */

const fs = require('fs/promises')
const { spawn: spawnProcess } = require('child_process')
const { resolveAudioAnalysisSources } = require('./audioAnalysisCore.cjs')

const SHOT_DETECTION_LIMITS = Object.freeze({
  // Lowest scdet score kept. The slider never asks for less than this.
  collectThreshold: 4,
  maxScores: 20000,
  maxLineBytes: 4096,
  jobTimeoutMs: 45 * 60 * 1000,
  cacheEntries: 24,
  analysisWidth: 320,
})

function failure(code, error) { return { success: false, code, error } }

function parseClockSeconds(value) {
  const match = /^(\d+):(\d{2}):(\d{2}(?:\.\d+)?)$/.exec(String(value || '').trim())
  if (!match) return null
  const seconds = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])
  return Number.isFinite(seconds) ? seconds : null
}

/**
 * Incremental stderr reader. Understands three FFmpeg outputs:
 *   scdet:          "[scdet @ 0x..] lavfi.scd.score: 27.476, lavfi.scd.time: 2"
 *   metadata=print: "frame:48 pts:49152 pts_time:2" then "lavfi.scene_score=0.87"
 *   showinfo:       "[Parsed_showinfo_1 @ 0x..] n: 0 pts: 49152 pts_time:2 ..."
 * plus the input "Duration: 00:01:02.50" header. Scores end up on scdet's
 * 0-100 scale; a showinfo frame without a score counts as a certain cut.
 */
function createShotLogParser({ maxScores = SHOT_DETECTION_LIMITS.maxScores, maxLineBytes = SHOT_DETECTION_LIMITS.maxLineBytes } = {}) {
  const scores = []
  let duration = null
  let partial = ''
  let pendingFrameTime = null
  let truncated = false

  const pushScore = (time, score) => {
    if (!Number.isFinite(time) || time < 0 || !Number.isFinite(score)) return
    if (scores.length >= maxScores) { truncated = true; return }
    scores.push({ time: Math.round(time * 1000) / 1000, score: Math.round(Math.max(0, Math.min(100, score)) * 1000) / 1000 })
  }
  const flushPendingFrame = () => {
    if (pendingFrameTime !== null) pushScore(pendingFrameTime, 100)
    pendingFrameTime = null
  }

  const readLine = (rawLine) => {
    const line = rawLine.length > maxLineBytes ? rawLine.slice(0, maxLineBytes) : rawLine
    if (duration === null) {
      const durationMatch = /\bDuration:\s*(\d+:\d{2}:\d{2}(?:\.\d+)?)/.exec(line)
      if (durationMatch) { duration = parseClockSeconds(durationMatch[1]); return }
    }
    const scdet = /lavfi\.scd\.score:\s*([\d.]+),\s*lavfi\.scd\.time:\s*([\d.]+)/.exec(line)
    if (scdet) { pushScore(Number(scdet[2]), Number(scdet[1])); return }
    const sceneScore = /lavfi\.scene_score=([\d.]+)/.exec(line)
    if (sceneScore) {
      if (pendingFrameTime !== null) pushScore(pendingFrameTime, Number(sceneScore[1]) * 100)
      pendingFrameTime = null
      return
    }
    const frameTime = /\bpts_time:\s*([\d.]+)/.exec(line)
    if (frameTime) {
      flushPendingFrame()
      pendingFrameTime = Number(frameTime[1])
    }
  }

  return {
    feed(chunk) {
      partial += String(chunk)
      const lines = partial.split(/\r\n|\r|\n/)
      partial = lines.pop() || ''
      if (partial.length > maxLineBytes * 4) partial = partial.slice(-maxLineBytes)
      for (const line of lines) readLine(line)
    },
    finish() {
      if (partial) readLine(partial)
      partial = ''
      flushPendingFrame()
      const ordered = scores.slice().sort((a, b) => a.time - b.time)
      return { scores: ordered, duration, truncated }
    },
    get duration() { return duration },
  }
}

function parseShotDetectionLog(text, options) {
  const parser = createShotLogParser(options)
  parser.feed(text)
  return parser.finish()
}

/** "-progress pipe:1" lines: out_time_us=5958333 / out_time=00:00:05.95. */
function parseProgressSeconds(line) {
  const micro = /^out_time_(?:us|ms)=(\d+)/.exec(line)
  if (micro) return Number(micro[1]) / 1e6
  const clock = /^out_time=(\S+)/.exec(line)
  return clock ? parseClockSeconds(clock[1]) : null
}

function buildShotDetectionArgs(inputPath, { threshold = SHOT_DETECTION_LIMITS.collectThreshold, width = SHOT_DETECTION_LIMITS.analysisWidth } = {}) {
  return [
    '-hide_banner', '-nostats', '-nostdin',
    '-i', inputPath,
    '-map', '0:v:0', '-an', '-sn', '-dn',
    // A small picture is plenty to see a cut and keeps 4K footage fast.
    '-vf', `scale=${width}:-2:flags=fast_bilinear,scdet=threshold=${threshold}`,
    '-progress', 'pipe:1',
    '-f', 'null', '-',
  ]
}

function createShotDetectionService({
  ffmpegPath,
  spawn = spawnProcess,
  stat = fs.stat,
  jobTimeoutMs = SHOT_DETECTION_LIMITS.jobTimeoutMs,
  cacheEntries = SHOT_DETECTION_LIMITS.cacheEntries,
  platform = process.platform,
} = {}) {
  let active = null
  const cache = new Map()

  const remember = (key, value) => {
    cache.delete(key)
    cache.set(key, value)
    while (cache.size > cacheEntries) cache.delete(cache.keys().next().value)
  }

  async function resolveInput(source) {
    let candidates
    try {
      candidates = resolveAudioAnalysisSources(source, { platform })
    } catch {
      throw Object.assign(new Error('Shot detection needs a local video file from this project.'), { code: 'SHOT_DETECTION_INVALID_SOURCE' })
    }
    for (const candidate of candidates) {
      try {
        const info = await stat(candidate)
        if (info?.isFile?.()) return { inputPath: candidate, cacheKey: `${candidate}|${info.size}|${Math.round(Number(info.mtimeMs) || 0)}` }
      } catch { /* Try the next location. */ }
    }
    throw Object.assign(new Error('The video file for this media could not be found. Relink it and try again.'), { code: 'SHOT_DETECTION_MISSING_FILE' })
  }

  async function detect(request = {}, owner, { onProgress = () => {} } = {}) {
    if (!ffmpegPath) return failure('SHOT_DETECTION_UNAVAILABLE', 'FFmpeg is not available, so shots cannot be detected.')
    const jobId = typeof request?.jobId === 'string' && request.jobId.length <= 128 ? request.jobId : null
    let input
    try {
      input = await resolveInput(request?.source)
    } catch (error) {
      return failure(error.code || 'SHOT_DETECTION_INVALID_SOURCE', error.message)
    }
    if (cache.has(input.cacheKey)) {
      const cached = cache.get(input.cacheKey)
      remember(input.cacheKey, cached)
      return { success: true, cached: true, ...cached }
    }
    if (active) return failure('SHOT_DETECTION_BUSY', 'Shot detection is already running. Wait for it to finish or cancel it.')
    if (owner?.isDestroyed?.()) return failure('SHOT_DETECTION_CANCELLED', 'The window closed before shot detection started.')

    return new Promise((resolve) => {
      const parser = createShotLogParser()
      const job = { jobId, ownerId: owner?.id, child: null, cancelled: null, done: false, timer: null }
      active = job
      let progressPartial = ''
      let lastProgressAt = 0

      const finish = (result) => {
        if (job.done) return
        job.done = true
        clearTimeout(job.timer)
        owner?.removeListener?.('destroyed', ownerClosed)
        owner?.removeListener?.('render-process-gone', ownerClosed)
        if (active === job) active = null
        resolve(job.cancelled || result)
      }
      job.cancel = (result = failure('SHOT_DETECTION_CANCELLED', 'Shot detection was cancelled.')) => {
        if (job.done || job.cancelled) return
        job.cancelled = result
        try { job.child?.kill('SIGKILL') } catch { /* Already exited. */ }
        // A child that never spawned has no close event to wait for.
        if (!job.child) finish(result)
      }
      const ownerClosed = () => job.cancel()
      owner?.once?.('destroyed', ownerClosed)
      owner?.once?.('render-process-gone', ownerClosed)
      job.timer = setTimeout(() => job.cancel(failure('SHOT_DETECTION_TIMEOUT', 'Shot detection took too long and was stopped.')), jobTimeoutMs)

      try {
        job.child = spawn(ffmpegPath, buildShotDetectionArgs(input.inputPath), { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
      } catch (error) {
        finish(failure('SHOT_DETECTION_FAILED', `Could not start FFmpeg: ${error.message}`))
        return
      }
      let stderrTail = ''
      job.child.stderr?.on('data', (chunk) => {
        const text = String(chunk)
        parser.feed(text)
        stderrTail = (stderrTail + text).slice(-2000)
      })
      job.child.stdout?.on('data', (chunk) => {
        progressPartial += String(chunk)
        const lines = progressPartial.split(/\r?\n/)
        progressPartial = (lines.pop() || '').slice(-512)
        for (const line of lines) {
          const seconds = parseProgressSeconds(line)
          const total = parser.duration
          if (seconds === null || !total || total <= 0) continue
          const now = Date.now()
          if (now - lastProgressAt < 200) continue
          lastProgressAt = now
          try { onProgress({ jobId, progress: Math.max(0, Math.min(1, seconds / total)) }) } catch { /* Window gone. */ }
        }
      })
      job.child.once('error', (error) => finish(failure('SHOT_DETECTION_FAILED', `FFmpeg could not run: ${error.message}`)))
      job.child.once('close', (code) => {
        if (job.cancelled) { finish(job.cancelled); return }
        const parsed = parser.finish()
        if (code !== 0) {
          const noVideo = /matches no streams|does not contain any stream|Output file .* does not contain/i.test(stderrTail)
          finish(noVideo
            ? failure('SHOT_DETECTION_NO_VIDEO', 'This file has no video picture to look for shots in.')
            : failure('SHOT_DETECTION_FAILED', 'FFmpeg could not read this video for shot detection.'))
          return
        }
        const value = {
          scores: parsed.scores,
          duration: Number.isFinite(parsed.duration) ? parsed.duration : null,
          truncated: parsed.truncated,
          collectThreshold: SHOT_DETECTION_LIMITS.collectThreshold,
        }
        remember(input.cacheKey, value)
        try { onProgress({ jobId, progress: 1 }) } catch { /* Window gone. */ }
        finish({ success: true, cached: false, ...value })
      })
    })
  }

  return {
    detect,
    cancel(jobId, ownerId) {
      if (!active || active.ownerId !== ownerId) return false
      if (jobId && active.jobId !== jobId) return false
      active.cancel()
      return true
    },
    cancelAll() { active?.cancel() },
    get cacheSize() { return cache.size },
  }
}

function registerShotDetectionHandlers({ ipcMain, app, ffmpegPath, ...options }) {
  const service = createShotDetectionService({ ffmpegPath, ...options })
  ipcMain.handle('media:detectShots', (event, request) => {
    const sender = event.sender
    return service.detect(request, sender, {
      onProgress: (progress) => { if (!sender.isDestroyed?.()) sender.send('media:detectShotsProgress', progress) },
    })
  })
  ipcMain.handle('media:cancelShotDetection', (event, jobId) => service.cancel(typeof jobId === 'string' ? jobId : null, event.sender?.id))
  app?.on('before-quit', () => service.cancelAll())
  return service
}

module.exports = {
  SHOT_DETECTION_LIMITS,
  buildShotDetectionArgs,
  createShotDetectionService,
  createShotLogParser,
  parseProgressSeconds,
  parseShotDetectionLog,
  registerShotDetectionHandlers,
}
