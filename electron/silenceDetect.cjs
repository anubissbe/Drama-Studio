'use strict'

// Silence detection for "Remove fillers and silences": runs the bundled
// FFmpeg's silencedetect filter over one clip's source range and returns the
// silent spans (seconds relative to the range start). Local files only, one
// job at a time, bounded by a timeout; only the small span list crosses IPC.

const fs = require('fs/promises')
const { spawn } = require('child_process')
const { resolveAudioAnalysisSources } = require('./audioAnalysisCore.cjs')

const SILENCE_DETECT_LIMITS = Object.freeze({
  maxSeconds: 3 * 60 * 60,
  timeoutMs: 180000,
  maxStderrBytes: 4 * 1024 * 1024,
  maxSpans: 5000,
})

function failure(code, error) { return { success: false, code, error } }

function requestError(code, message) { return Object.assign(new Error(message), { code }) }

function normalizeSilenceDetectOptions(options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw requestError('SILENCE_DETECT_INVALID_OPTIONS', 'Invalid silence detection options.')
  }
  const number = (name, fallback, min, max) => {
    const value = options[name] === undefined ? fallback : options[name]
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
      throw requestError('SILENCE_DETECT_INVALID_OPTIONS', `Silence detection ${name} must be between ${min} and ${max}.`)
    }
    return value
  }
  const startSeconds = number('startSeconds', 0, 0, Number.MAX_SAFE_INTEGER)
  const durationSeconds = options.durationSeconds === undefined ? undefined
    : number('durationSeconds', undefined, 0.01, SILENCE_DETECT_LIMITS.maxSeconds)
  return {
    startSeconds,
    durationSeconds,
    thresholdDb: number('thresholdDb', -40, -90, -5),
    minSilenceSeconds: number('minSilenceSeconds', 0.6, 0.05, 30),
  }
}

/** FFmpeg arguments; the input path is a separate argv entry, never a shell string. */
function buildSilenceDetectArgs(inputPath, options) {
  const args = ['-hide_banner', '-nostats', '-nostdin']
  if (options.startSeconds > 0) args.push('-ss', options.startSeconds.toFixed(3))
  if (options.durationSeconds !== undefined) args.push('-t', options.durationSeconds.toFixed(3))
  args.push('-i', inputPath, '-vn', '-sn', '-dn', '-map', '0:a:0?',
    '-af', `silencedetect=noise=${options.thresholdDb.toFixed(1)}dB:d=${options.minSilenceSeconds.toFixed(3)}`,
    '-f', 'null', '-')
  return args
}

/**
 * Parse silencedetect lines from FFmpeg stderr:
 *   [silencedetect @ 0x..] silence_start: 1.234
 *   [silencedetect @ 0x..] silence_end: 2.5 | silence_duration: 1.266
 * A trailing start without an end (silence to the end of the range) closes
 * at `rangeDuration` when known. Returns [{ start, end, duration }].
 */
function parseSilenceDetectOutput(stderr, { rangeDuration } = {}) {
  const spans = []
  let open = null
  const pattern = /silence_(start|end):\s*(-?\d+(?:\.\d+)?(?:e[-+]?\d+)?)/gi
  let match
  while ((match = pattern.exec(String(stderr || ''))) !== null) {
    const value = Number(match[2])
    if (!Number.isFinite(value)) continue
    if (match[1].toLowerCase() === 'start') {
      open = Math.max(0, value)
    } else if (open !== null) {
      if (value > open) spans.push({ start: open, end: value })
      open = null
    }
    if (spans.length >= SILENCE_DETECT_LIMITS.maxSpans) break
  }
  if (open !== null && Number.isFinite(rangeDuration) && rangeDuration > open) spans.push({ start: open, end: rangeDuration })
  return spans.map((span) => ({
    start: Math.round(span.start * 1000) / 1000,
    end: Math.round(span.end * 1000) / 1000,
    duration: Math.round((span.end - span.start) * 1000) / 1000,
  }))
}

async function firstExistingPath(candidates, access = fs.access) {
  for (const candidate of candidates) {
    try { await access(candidate); return candidate } catch { /* try the next fallback */ }
  }
  return null
}

function createSilenceDetectService({
  ffmpegPath,
  spawnImpl = spawn,
  access = fs.access,
  timeoutMs = SILENCE_DETECT_LIMITS.timeoutMs,
} = {}) {
  let active = null

  async function detect(request = {}, owner) {
    if (active) return failure('SILENCE_DETECT_BUSY', 'Silence detection is already running. Wait for it to finish and try again.')
    if (!ffmpegPath) return failure('SILENCE_DETECT_UNAVAILABLE', 'FFmpeg is not available in this build.')
    let options
    let candidates
    try {
      candidates = resolveAudioAnalysisSources(request?.source)
      options = normalizeSilenceDetectOptions(request?.options)
    } catch (error) {
      return failure(error.code || 'SILENCE_DETECT_INVALID_REQUEST', error.message)
    }
    const job = { child: null, cancelled: null }
    active = job
    try {
      const inputPath = await firstExistingPath(candidates, access)
      if (!inputPath) return failure('SILENCE_DETECT_MISSING_MEDIA', 'The media file for this clip could not be found. Relink it and try again.')
      if (owner?.isDestroyed?.()) return failure('SILENCE_DETECT_CANCELLED', 'The window has closed.')
      return await new Promise((resolve) => {
        let stderr = ''
        let settled = false
        const done = (result) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          owner?.removeListener?.('destroyed', ownerClosed)
          resolve(result)
        }
        const kill = () => { try { job.child?.kill('SIGKILL') } catch { /* already exited */ } }
        const ownerClosed = () => { job.cancelled = true; kill(); done(failure('SILENCE_DETECT_CANCELLED', 'The window has closed.')) }
        owner?.once?.('destroyed', ownerClosed)
        const timer = setTimeout(() => { kill(); done(failure('SILENCE_DETECT_TIMEOUT', 'Silence detection timed out. Try a shorter clip.')) }, timeoutMs)
        try {
          job.child = spawnImpl(ffmpegPath, buildSilenceDetectArgs(inputPath, options), { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
        } catch (error) {
          done(failure('SILENCE_DETECT_FAILED', `Could not start FFmpeg: ${error.message}`))
          return
        }
        job.child.stderr?.on('data', (chunk) => {
          if (stderr.length < SILENCE_DETECT_LIMITS.maxStderrBytes) stderr += chunk.toString('utf8')
        })
        job.child.once('error', (error) => done(failure('SILENCE_DETECT_FAILED', `FFmpeg failed: ${error.message}`)))
        job.child.once('close', (code) => {
          if (/does not contain any stream|matches no streams/i.test(stderr)) {
            done(failure('SILENCE_DETECT_NO_AUDIO', 'This clip has no sound to check for silences.'))
            return
          }
          if (code !== 0) {
            const tail = stderr.split(/\r?\n/).filter(Boolean).slice(-2).join(' ').slice(0, 300)
            done(failure('SILENCE_DETECT_FAILED', `FFmpeg could not read this clip's audio${tail ? `: ${tail}` : '.'}`))
            return
          }
          done({
            success: true,
            silences: parseSilenceDetectOutput(stderr, { rangeDuration: options.durationSeconds }),
            options: { thresholdDb: options.thresholdDb, minSilenceSeconds: options.minSilenceSeconds },
          })
        })
      })
    } finally {
      if (active === job) active = null
    }
  }

  return {
    detect,
    cancelAll() { try { active?.child?.kill('SIGKILL') } catch { /* already exited */ } },
  }
}

function registerSilenceDetectHandlers({ ipcMain, app, ...options }) {
  const service = createSilenceDetectService(options)
  // ipcMain.handle is wrapped by ipcSenderGuard.cjs: only Drama Studio's own page can call it.
  ipcMain.handle('media:detectSilence', (event, request) => service.detect(request, event.sender))
  app?.on?.('before-quit', () => service.cancelAll())
  return service
}

module.exports = {
  SILENCE_DETECT_LIMITS,
  normalizeSilenceDetectOptions,
  buildSilenceDetectArgs,
  parseSilenceDetectOutput,
  createSilenceDetectService,
  registerSilenceDetectHandlers,
}
