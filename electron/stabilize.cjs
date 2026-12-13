// Clip stabilization: FFmpeg vidstab in two passes, run as a media
// preparation job so it shares the bounded queue, progress and cancel.
//
// Pass 1 (vidstabdetect) analyses only the clip's used source range (with
// handles) into a .trf in the project cache. Pass 2 (vidstabtransform)
// writes a stabilized H.264 intermediate on the SOURCE timeline: frames
// before the analysed range are black padding, so source time t in the new
// file is source time t in the original and the renderer can swap URLs
// without remapping time. When the FFmpeg build has no vidstab, a one-pass
// deshake is used instead. The original media is never written.
const { spawn: nodeSpawn } = require('child_process')
const path = require('path')
const { randomUUID } = require('crypto')

const ENGINE = Object.freeze({ VIDSTAB: 'vidstab', DESHAKE: 'deshake' })
const CROP_MODE = Object.freeze({ FILL: 'fill', BORDERS: 'borders' })
const MAX_FILTER_OUTPUT = 512 * 1024
const ANALYSIS_SHARE = 0.45

const seconds = (value) => Number(Math.max(0, Number(value) || 0).toFixed(3)).toString()

function normalizeSmoothing(value) {
  const number = Math.round(Number(value))
  return Number.isFinite(number) ? Math.max(2, Math.min(60, number)) : 15
}

function normalizeCropMode(value) {
  return value === CROP_MODE.BORDERS ? CROP_MODE.BORDERS : CROP_MODE.FILL
}

/** Parse `ffmpeg -filters` output into the stabilization filters it offers. */
function parseStabilizationFilters(text) {
  const names = new Set()
  for (const line of String(text || '').split(/\r?\n/)) {
    const match = line.match(/^\s*[A-Z.|]{2,4}\s+([a-z0-9_]+)\s/)
    if (match) names.add(match[1])
  }
  return {
    vidstab: names.has('vidstabdetect') && names.has('vidstabtransform'),
    deshake: names.has('deshake'),
  }
}

function pickStabilizationEngine(filters) {
  if (filters?.vidstab) return ENGINE.VIDSTAB
  if (filters?.deshake) return ENGINE.DESHAKE
  return null
}

/** Runtime check of the FFmpeg build, cached per binary. */
function createFilterProbe({ spawn = nodeSpawn } = {}) {
  const cache = new Map()
  return function detectStabilizationFilters(ffmpegPath) {
    if (!cache.has(ffmpegPath)) {
      const pending = new Promise((resolve) => {
        let output = ''
        let child
        try {
          child = spawn(ffmpegPath, ['-hide_banner', '-filters'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
        } catch {
          resolve({ vidstab: false, deshake: false })
          return
        }
        const collect = (chunk) => { if (output.length < MAX_FILTER_OUTPUT) output += chunk.toString() }
        child.stdout?.on('data', collect)
        child.stderr?.on('data', collect)
        child.on('error', () => resolve({ vidstab: false, deshake: false }))
        child.on('close', () => resolve(parseStabilizationFilters(output)))
      })
      cache.set(ffmpegPath, pending)
      // A failed probe (e.g. a missing binary) may succeed after a reinstall.
      pending.then((result) => { if (!result.vidstab && !result.deshake) cache.delete(ffmpegPath) })
    }
    return cache.get(ffmpegPath)
  }
}

/** Pass 1: vidstabdetect over the used range. Runs with cwd = cache folder. */
function buildDetectArgs({ inputPath, sourceStart, sourceEnd, trfName, threads = 2 }) {
  const duration = Math.max(0, Number(sourceEnd) - Number(sourceStart))
  return ['-hide_banner', '-nostdin', '-y', '-threads', String(threads),
    '-ss', seconds(sourceStart), '-t', seconds(duration), '-i', inputPath,
    '-map', '0:v:0', '-an',
    '-vf', `vidstabdetect=shakiness=6:accuracy=15:stepsize=6:result=${trfName}`,
    '-f', 'null', '-progress', 'pipe:1', '-nostats', '-']
}

function buildStabilizeFilter({ engine, trfName, smoothing, cropMode, fps, sourceStart }) {
  const fill = normalizeCropMode(cropMode) === CROP_MODE.FILL
  const filters = []
  if (engine === ENGINE.VIDSTAB) {
    // Filter names are plain [a-z0-9_.-] relative names (cwd = cache), so the
    // filtergraph never has to escape Windows drive letters or backslashes.
    filters.push(`vidstabtransform=input=${trfName}:smoothing=${normalizeSmoothing(smoothing)}`
      + `:optzoom=${fill ? 1 : 0}:crop=${fill ? 'keep' : 'black'}:interpol=bicubic`)
    filters.push('unsharp=5:5:0.6:3:3:0.3')
  } else {
    filters.push(`deshake=rx=32:ry=32:edge=${fill ? 'mirror' : 'blank'}`)
  }
  const rate = Number(fps)
  if (Number.isFinite(rate) && rate > 0) filters.push(`fps=${rate}`)
  filters.push('format=yuv420p')
  if (Number(sourceStart) > 0) filters.push(`tpad=start_duration=${seconds(sourceStart)}:color=black`)
  return `[0:v:0]${filters.join(',')}[v]`
}

/** Pass 2 (or the deshake fallback): write the stabilized intermediate. */
function buildTransformArgs({
  engine = ENGINE.VIDSTAB, inputPath, tempOutputPath, sourceStart, sourceEnd, trfName,
  smoothing, cropMode, fps, hasAudio = false, threads = 2,
}) {
  const duration = Math.max(0, Number(sourceEnd) - Number(sourceStart))
  const args = ['-hide_banner', '-nostdin', '-y', '-threads', String(threads),
    '-ss', seconds(sourceStart), '-t', seconds(duration), '-i', inputPath]
  // Audio comes from an unseeked second read so it stays sample-aligned with
  // the original source timeline (the picture is padded to match).
  if (hasAudio) args.push('-t', seconds(sourceEnd), '-i', inputPath)
  args.push('-filter_complex', buildStabilizeFilter({ engine, trfName, smoothing, cropMode, fps, sourceStart }),
    '-map', '[v]')
  if (hasAudio) args.push('-map', '1:a:0', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2')
  else args.push('-an')
  args.push('-c:v', 'libx264', '-preset', 'fast', '-crf', '18', '-g', '6', '-keyint_min', '6', '-bf', '0',
    '-pix_fmt', 'yuv420p', '-t', seconds(sourceEnd), '-movflags', '+faststart',
    '-progress', 'pipe:1', '-nostats', tempOutputPath)
  return args
}

function validateStabilizedMedia(input, output, { sourceEnd, fps }) {
  if (!output?.success || !output.hasVideo) return output?.error || 'Stabilized media validation failed: no video stream.'
  if (output.videoCodec && output.videoCodec !== 'h264') return 'Stabilized media validation failed: expected H.264 video.'
  const expected = Number(sourceEnd)
  const actual = Number(output.duration)
  if (expected > 0 && actual > 0 && actual + Math.max(0.5, 2 / (Number(fps) || 24)) < expected) {
    return 'Stabilized media validation failed: output ended early.'
  }
  if (input?.width > 0 && input?.height > 0 && output.width > 0 && output.height > 0) {
    const unchanged = input.width === output.width && input.height === output.height
    const rotated = input.width === output.height && input.height === output.width
    if (!unchanged && !rotated) return 'Stabilized media validation failed: resolution changed.'
  }
  return null
}

function tempName(finalPath, randomId, extension) {
  return path.join(path.dirname(finalPath), `.${path.basename(finalPath)}.${randomId()}.tmp.${extension}`)
}

/**
 * Media preparation runner for kind 'stabilize'. `helpers` come from the
 * shared queue: encode (spawn + progress + cancel), update, assertNotCancelled,
 * probeVideoInfo, fs, threads.
 */
function createStabilizationRunner({
  ffmpegPath,
  detectFilters = createFilterProbe(),
  randomId = randomUUID,
} = {}) {
  return async function runStabilization(job, helpers) {
    const { encode, update, assertNotCancelled, probeVideoInfo, fs, threads = 2 } = helpers
    const params = job.params || {}
    const removeQuietly = async (file) => { if (file) { try { await fs.unlink(file) } catch { /* not created */ } } }
    let tempTrf = null
    let tempOutput = null
    try {
      if (!ffmpegPath) throw new Error('FFmpeg binary not available.')
      const input = await probeVideoInfo(job.inputPath)
      assertNotCancelled()
      if (!input?.success || !input.hasVideo) throw new Error(input?.error || 'Source contains no video stream.')
      if (input.hasAlpha) throw new Error('Transparent video cannot be stabilized yet.')
      const mediaDuration = Number(input.duration) > 0 ? Number(input.duration) : null
      const sourceStart = Math.max(0, Number(params.sourceStart) || 0)
      let sourceEnd = Number(params.sourceEnd)
      if (mediaDuration) sourceEnd = Math.min(sourceEnd, mediaDuration)
      if (!Number.isFinite(sourceEnd) || sourceEnd - sourceStart < 0.1) {
        throw new Error('This clip is too short to stabilize.')
      }
      const fps = Number(input.fps) > 0 ? Math.round(Math.min(120, Number(input.fps)) * 1000) / 1000 : null
      const smoothing = normalizeSmoothing(params.smoothing)
      const cropMode = normalizeCropMode(params.cropMode)
      const result = (engine, reusedAnalysis) => ({
        success: true, engine, reusedAnalysis, sourceStart, sourceEnd, mediaDuration, fps, smoothing, cropMode,
        encoder: 'libx264', hardware: false,
      })

      // A finished file for the same key is reused (another clip, an undo, or
      // an earlier session) after the same validation a fresh one gets.
      try {
        await fs.stat(job.outputPath)
        const existing = await probeVideoInfo(job.outputPath)
        assertNotCancelled()
        if (!validateStabilizedMedia(input, existing, { sourceEnd, fps })) {
          return result(params.engine === ENGINE.DESHAKE ? ENGINE.DESHAKE : ENGINE.VIDSTAB, true)
        }
      } catch (error) {
        if (error?.cancelled) throw error
      }

      const filters = await detectFilters(ffmpegPath)
      assertNotCancelled()
      const engine = pickStabilizationEngine(filters)
      if (!engine) throw new Error('This FFmpeg build has no stabilization filters (vidstab or deshake).')
      update({ encoder: 'libx264', hardware: false, progress: 0, phase: 'analyzing', engine })

      const cwd = path.dirname(job.outputPath)
      await fs.mkdir(cwd, { recursive: true })
      const duration = sourceEnd - sourceStart
      let reusedAnalysis = false
      let trfName = null
      if (engine === ENGINE.VIDSTAB) {
        const trfPath = params.trfPath
        if (typeof trfPath !== 'string' || path.dirname(trfPath) !== cwd) throw new Error('Invalid stabilization analysis path.')
        trfName = path.basename(trfPath)
        try {
          const stat = await fs.stat(trfPath)
          reusedAnalysis = Number(stat?.size) > 0
        } catch { reusedAnalysis = false }
        assertNotCancelled()
        if (!reusedAnalysis) {
          tempTrf = tempName(trfPath, randomId, 'trf')
          const detect = await encode(ffmpegPath, buildDetectArgs({
            inputPath: job.inputPath, sourceStart, sourceEnd, trfName: path.basename(tempTrf), threads,
          }), duration, { cwd, progressStart: 0, progressSpan: ANALYSIS_SHARE })
          assertNotCancelled()
          if (!detect.success) return { success: false, error: detect.error || 'Stabilization analysis failed.' }
          await fs.rename(tempTrf, trfPath)
          tempTrf = null
        }
      }

      assertNotCancelled()
      update({ phase: 'stabilizing', progress: engine === ENGINE.VIDSTAB ? ANALYSIS_SHARE : 0 })
      tempOutput = tempName(job.outputPath, randomId, 'mp4')
      const progressStart = engine === ENGINE.VIDSTAB ? ANALYSIS_SHARE : 0
      // Padding encodes almost instantly, so progress follows the analysed part.
      const transform = await encode(ffmpegPath, buildTransformArgs({
        engine, inputPath: job.inputPath, tempOutputPath: tempOutput, sourceStart, sourceEnd, trfName,
        smoothing, cropMode, fps, hasAudio: input.hasAudio === true, threads,
      }), sourceEnd, { cwd, progressStart, progressSpan: 1 - progressStart })
      assertNotCancelled()
      if (!transform.success) return { success: false, error: transform.error || 'Stabilization failed.' }
      const output = await probeVideoInfo(tempOutput)
      assertNotCancelled()
      const invalid = validateStabilizedMedia(input, output, { sourceEnd, fps })
      if (invalid) return { success: false, error: invalid }
      await fs.rename(tempOutput, job.outputPath)
      tempOutput = null
      return result(engine, reusedAnalysis)
    } finally {
      await removeQuietly(tempTrf)
      await removeQuietly(tempOutput)
    }
  }
}

/**
 * Narrow IPC contract: the renderer may only ask for a project-owned output
 * and analysis file in `<project>/cache` with the names it derives from the
 * cache key. Returns normalized absolute paths, or an error.
 */
function validateStabilizeRequest(options = {}, { platform = process.platform } = {}) {
  const input = options && typeof options === 'object' ? options : {}
  const resolve = (value) => (typeof value === 'string' && value.trim() ? path.resolve(value) : '')
  const projectPath = resolve(input.projectPath)
  const inputPath = resolve(input.inputPath)
  const outputPath = resolve(input.outputPath)
  const trfPath = resolve(input.trfPath)
  if (!projectPath || !inputPath || !path.isAbsolute(input.projectPath) || !path.isAbsolute(input.inputPath)) {
    return { ok: false, error: 'Stabilization requires absolute project and source paths.' }
  }
  const key = (value) => (platform === 'win32' ? value.toLowerCase() : value)
  const cacheRoot = path.resolve(projectPath, 'cache')
  if (!outputPath || key(path.dirname(outputPath)) !== key(cacheRoot) || !/^stabilized_[a-f0-9]{16}\.mp4$/.test(path.basename(outputPath))) {
    return { ok: false, error: 'Stabilized media must be a project-owned MP4 in the cache folder.' }
  }
  if (!trfPath || key(path.dirname(trfPath)) !== key(cacheRoot) || !/^stabilize_[a-f0-9]{16}\.trf$/.test(path.basename(trfPath))) {
    return { ok: false, error: 'Stabilization analysis must be a project-owned file in the cache folder.' }
  }
  if (key(inputPath) === key(outputPath) || key(inputPath) === key(trfPath)) {
    return { ok: false, error: 'Stabilization must not overwrite the original media.' }
  }
  const sourceStart = Number(input.sourceStart)
  const sourceEnd = Number(input.sourceEnd)
  if (!Number.isFinite(sourceStart) || !Number.isFinite(sourceEnd) || sourceStart < 0 || sourceEnd - sourceStart < 0.1) {
    return { ok: false, error: 'Invalid stabilization source range.' }
  }
  return {
    ok: true,
    request: {
      inputPath,
      outputPath,
      // Paths derived from the cache folder so dirname(trf) === dirname(output).
      trfPath: path.join(path.dirname(outputPath), path.basename(trfPath)),
      params: {
        sourceStart: Number(sourceStart.toFixed(3)),
        sourceEnd: Number(sourceEnd.toFixed(3)),
        smoothing: normalizeSmoothing(input.smoothing),
        cropMode: normalizeCropMode(input.cropMode),
      },
    },
  }
}

module.exports = {
  ENGINE,
  validateStabilizeRequest,
  CROP_MODE,
  parseStabilizationFilters,
  pickStabilizationEngine,
  createFilterProbe,
  buildDetectArgs,
  buildTransformArgs,
  buildStabilizeFilter,
  validateStabilizedMedia,
  createStabilizationRunner,
}
