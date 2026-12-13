'use strict'

/**
 * FFmpeg helpers for timeline lip-sync (sync.so). The renderer plans which
 * source seconds a clip uses (src/utils/lipSyncPlan.mjs); these handlers cut
 * exactly that video range and build a dialogue track of the same length, so
 * the cloud job is billed only for the seconds the edit needs and the result
 * lines up frame for frame with the original source range.
 *
 * Dubbing reuses the same folder: media:mixDubWindow mixes the dub lines that
 * play during one shot into a single dialogue file for that shot's lip-sync.
 *
 * Outputs go to a temp folder; nothing in the project is modified here.
 */

const MAX_SEGMENT_SECONDS = 600 // sync.so rejects inputs longer than 10 minutes.

const seconds = (value) => {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? num : 0
}
const fmt = (value) => Math.max(0, Number(value) || 0).toFixed(6)

function sanitizeBaseName(value, fallback) {
  const cleaned = String(value || '')
    .replace(/\.[a-zA-Z0-9]{1,8}$/, '')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
  return cleaned || fallback
}

/**
 * Optional picture conform for model inputs (AI sound effects): a fixed frame
 * rate and a height cap keep the frame tensor ComfyUI builds small. Lip-sync
 * passes neither and keeps the source picture untouched.
 */
function normalizeVideoConform(options = {}) {
  const fps = Number(options.fps)
  const maxHeight = Math.round(Number(options.maxHeight))
  return {
    fps: Number.isFinite(fps) && fps >= 1 && fps <= 120 ? fps : null,
    maxHeight: Number.isFinite(maxHeight) && maxHeight >= 64 && maxHeight <= 4320 ? maxHeight : null,
  }
}

/** Video-only H.264 cut of [startSeconds, startSeconds + durationSeconds]. */
function buildVideoSegmentArgs({ inputPath, outputPath, startSeconds, durationSeconds, fps = null, maxHeight = null }) {
  const conform = normalizeVideoConform({ fps, maxHeight })
  const filters = []
  if (conform.fps) filters.push(`fps=${conform.fps}`)
  // Even width/height for yuv420p (odd source heights round down); never upscale.
  if (conform.maxHeight) filters.push(`scale=-2:'min(${conform.maxHeight},trunc(ih/2)*2)'`, 'setsar=1')
  return [
    '-y', '-v', 'error',
    '-ss', fmt(startSeconds),
    '-i', inputPath,
    '-t', fmt(durationSeconds),
    '-map', '0:v:0',
    '-an',
    ...(filters.length ? ['-vf', filters.join(',')] : []),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16',
    '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart',
    outputPath,
  ]
}

/**
 * Dialogue WAV of exactly totalSeconds: optional leading silence, then
 * durationSeconds of the source from startSeconds, then silence to the end.
 */
function buildPaddedAudioArgs({ inputPath, outputPath, startSeconds, durationSeconds, leadingSilenceSeconds = 0, totalSeconds }) {
  const delayMs = Math.round(Math.max(0, Number(leadingSilenceSeconds) || 0) * 1000)
  const filters = []
  if (delayMs > 0) filters.push(`adelay=delays=${delayMs}:all=1`)
  filters.push(`apad=whole_dur=${fmt(totalSeconds)}`)
  return [
    '-y', '-v', 'error',
    '-ss', fmt(startSeconds),
    '-t', fmt(durationSeconds),
    '-i', inputPath,
    '-vn',
    '-af', filters.join(','),
    '-t', fmt(totalSeconds),
    '-ar', '44100', '-ac', '2', '-c:a', 'pcm_s16le',
    outputPath,
  ]
}

const MAX_DUB_MIX_PARTS = 64

function buildAtempoChain(rate) {
  let remaining = Math.max(0.25, Math.min(4, Number(rate) || 1))
  const filters = []
  while (remaining > 2) { filters.push('atempo=2.0'); remaining /= 2 }
  while (remaining < 0.5) { filters.push('atempo=0.5'); remaining /= 0.5 }
  filters.push(`atempo=${remaining.toFixed(6)}`)
  return filters
}

/**
 * Dubbing: one dialogue WAV of exactly totalSeconds from several spoken
 * lines, each cut to its source range, sped up or slowed down (pitch kept)
 * and placed at its offset. A silent bed is amix input 0, as in the export
 * mixer, so FFmpeg's amix cannot truncate the mix at the first line's delay.
 * parts: [{ inputPath, sourceStart, sourceSeconds, tempo, offsetSeconds }]
 */
function buildDubMixArgs({ parts = [], totalSeconds, outputPath }) {
  const args = ['-y', '-v', 'error']
  const filters = []
  const labels = ['[bed]']
  parts.forEach((part, index) => {
    args.push('-vn', '-i', part.inputPath)
    const chain = [
      `atrim=start=${fmt(part.sourceStart)}:duration=${fmt(part.sourceSeconds)}`,
      'asetpts=PTS-STARTPTS',
      ...(Math.abs((Number(part.tempo) || 1) - 1) > 1e-6 ? buildAtempoChain(part.tempo) : []),
      'aformat=sample_rates=44100:channel_layouts=stereo',
    ]
    const delayMs = Math.round(Math.max(0, Number(part.offsetSeconds) || 0) * 1000)
    if (delayMs > 0) chain.push(`adelay=delays=${delayMs}:all=1`)
    filters.push(`[${index}:a]${chain.join(',')}[d${index}]`)
    labels.push(`[d${index}]`)
  })
  filters.push(`anullsrc=r=44100:cl=stereo:d=${fmt(totalSeconds)}[bed]`)
  const total = fmt(totalSeconds)
  filters.push(`${labels.join('')}amix=inputs=${labels.length}:duration=longest:dropout_transition=0:normalize=0,apad=whole_dur=${total},atrim=duration=${total},asetpts=PTS-STARTPTS[out]`)
  args.push('-filter_complex', filters.join(';'), '-map', '[out]', '-t', total, '-ar', '44100', '-ac', '2', '-c:a', 'pcm_s16le', outputPath)
  return args
}

function validateDubMixRequest(options = {}) {
  const total = seconds(options.totalSeconds)
  if (total <= 0.001 || total > MAX_SEGMENT_SECONDS) return { ok: false, error: 'Invalid dub length.' }
  const parts = Array.isArray(options.parts) ? options.parts : []
  if (!parts.length) return { ok: false, error: 'No dub lines to mix.' }
  if (parts.length > MAX_DUB_MIX_PARTS) return { ok: false, error: `At most ${MAX_DUB_MIX_PARTS} lines per lip-sync shot.` }
  const clean = []
  for (const part of parts) {
    const sourceSeconds = seconds(part?.sourceSeconds)
    const tempo = Number(part?.tempo) || 1
    const offset = Math.max(0, Number(part?.offsetSeconds) || 0)
    if (!part?.inputPath || typeof part.inputPath !== 'string') return { ok: false, error: 'A dub line has no file.' }
    if (sourceSeconds <= 0.001 || tempo < 0.25 || tempo > 4 || offset > total) return { ok: false, error: 'A dub line has invalid timing.' }
    clean.push({ inputPath: part.inputPath, sourceStart: Math.max(0, Number(part.sourceStart) || 0), sourceSeconds, tempo, offsetSeconds: offset })
  }
  return { ok: true, total, parts: clean }
}

function validateSegmentRequest(options = {}, { requireTotal = false } = {}) {
  const start = Math.max(0, Number(options.startSeconds) || 0)
  const duration = seconds(options.durationSeconds)
  if (duration <= 0.001) return { ok: false, error: 'Segment duration is zero.' }
  if (duration > MAX_SEGMENT_SECONDS) return { ok: false, error: 'Segments longer than 10 minutes are not supported.' }
  if (!requireTotal) return { ok: true, start, duration }
  const total = seconds(options.totalSeconds)
  const lead = Math.max(0, Number(options.leadingSilenceSeconds) || 0)
  if (total <= 0.001 || total > MAX_SEGMENT_SECONDS) return { ok: false, error: 'Invalid dialogue length.' }
  if (lead + duration > total + 0.05) return { ok: false, error: 'Dialogue does not fit inside the video segment.' }
  return { ok: true, start, duration, total, lead }
}

function runFfmpeg({ spawn, ffmpegPath, args, timeoutMs }) {
  return new Promise((resolve) => {
    const proc = spawn(ffmpegPath, args, { windowsHide: true })
    let stderr = ''
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; proc.kill('SIGKILL') }, timeoutMs)
    proc.stderr.on('data', (data) => { stderr += data.toString() })
    proc.on('error', (err) => { clearTimeout(timer); resolve({ ok: false, error: err.message }) })
    proc.on('close', (code) => {
      clearTimeout(timer)
      if (timedOut) resolve({ ok: false, error: `FFmpeg timed out after ${Math.round(timeoutMs / 1000)}s` })
      else if (code === 0) resolve({ ok: true })
      else resolve({ ok: false, error: stderr.trim() || `FFmpeg exited with code ${code}` })
    })
  })
}

function registerLipSyncMediaIpc(ipcMain, { getFfmpegPath, spawn, fs, path, tempRoot, resolveMediaInputPath }) {
  const prepare = async (options, fallbackName, ext) => {
    const ffmpegPath = getFfmpegPath()
    if (!ffmpegPath) return { error: 'FFmpeg binary not available.' }
    const inputPath = resolveMediaInputPath(String(options?.inputPath || ''))
    if (!inputPath) return { error: 'Missing media input path.' }
    try { await fs.stat(inputPath) } catch (err) { return { error: `Media file not found: ${err.message}` } }
    const dir = path.join(tempRoot(), 'drama-lipsync')
    await fs.mkdir(dir, { recursive: true })
    const base = sanitizeBaseName(options?.outputName, fallbackName)
    return { ffmpegPath, inputPath, outputPath: path.join(dir, `${base}_${Date.now()}.${ext}`) }
  }
  const timeoutOf = (options) => Math.max(30000, Math.min(600000, Math.round(Number(options?.timeoutMs) || 300000)))

  ipcMain.handle('media:trimVideoSegment', async (event, options = {}) => {
    const check = validateSegmentRequest(options)
    if (!check.ok) return { success: false, error: check.error }
    const ctx = await prepare(options, 'lipsync_video', 'mp4').catch((err) => ({ error: err.message }))
    if (ctx.error) return { success: false, error: ctx.error }
    const result = await runFfmpeg({ spawn, ffmpegPath: ctx.ffmpegPath, timeoutMs: timeoutOf(options),
      args: buildVideoSegmentArgs({ inputPath: ctx.inputPath, outputPath: ctx.outputPath, startSeconds: check.start, durationSeconds: check.duration,
        ...normalizeVideoConform(options) }) })
    if (!result.ok) {
      try { await fs.unlink(ctx.outputPath) } catch (_) { /* ignore */ }
      return { success: false, error: result.error }
    }
    return { success: true, outputPath: ctx.outputPath, duration: check.duration }
  })

  ipcMain.handle('media:mixDubWindow', async (event, options = {}) => {
    const check = validateDubMixRequest(options)
    if (!check.ok) return { success: false, error: check.error }
    const parts = []
    for (const part of check.parts) {
      const inputPath = resolveMediaInputPath(part.inputPath)
      if (!inputPath) return { success: false, error: 'Missing dub line path.' }
      try { await fs.stat(inputPath) } catch (err) { return { success: false, error: `Dub line not found: ${err.message}` } }
      parts.push({ ...part, inputPath })
    }
    const ctx = await prepare({ inputPath: parts[0].inputPath, outputName: options?.outputName }, 'dub_mix', 'wav').catch((err) => ({ error: err.message }))
    if (ctx.error) return { success: false, error: ctx.error }
    const result = await runFfmpeg({ spawn, ffmpegPath: ctx.ffmpegPath, timeoutMs: timeoutOf(options),
      args: buildDubMixArgs({ parts, totalSeconds: check.total, outputPath: ctx.outputPath }) })
    if (!result.ok) {
      try { await fs.unlink(ctx.outputPath) } catch (_) { /* ignore */ }
      return { success: false, error: result.error }
    }
    return { success: true, outputPath: ctx.outputPath, duration: check.total }
  })

  ipcMain.handle('media:padAudioSegment', async (event, options = {}) => {
    const check = validateSegmentRequest(options, { requireTotal: true })
    if (!check.ok) return { success: false, error: check.error }
    const ctx = await prepare(options, 'lipsync_dialogue', 'wav').catch((err) => ({ error: err.message }))
    if (ctx.error) return { success: false, error: ctx.error }
    const result = await runFfmpeg({ spawn, ffmpegPath: ctx.ffmpegPath, timeoutMs: timeoutOf(options),
      args: buildPaddedAudioArgs({ inputPath: ctx.inputPath, outputPath: ctx.outputPath, startSeconds: check.start,
        durationSeconds: check.duration, leadingSilenceSeconds: check.lead, totalSeconds: check.total }) })
    if (!result.ok) {
      try { await fs.unlink(ctx.outputPath) } catch (_) { /* ignore */ }
      return { success: false, error: result.error }
    }
    return { success: true, outputPath: ctx.outputPath, duration: check.total }
  })
}

module.exports = {
  MAX_SEGMENT_SECONDS,
  buildVideoSegmentArgs,
  buildPaddedAudioArgs,
  normalizeVideoConform,
  validateSegmentRequest,
  buildDubMixArgs,
  validateDubMixRequest,
  registerLipSyncMediaIpc,
}
