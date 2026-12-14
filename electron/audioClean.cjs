'use strict'

/**
 * One-click voice clean-up ("Clean voice") for dialogue clips.
 *
 * Renders a cleaned copy of a clip's source audio with the bundled FFmpeg:
 * high-pass for rumble, FFT denoise for steady background noise, a gentle
 * downward expander to shorten room tails (light de-reverb) and a
 * non-boosting limiter so the result never clips. No loudness normalisation:
 * the user's clip gain, fades, envelope and EQ keep working the same way on
 * the cleaned copy.
 *
 * The copy is a whole-file render of the source (not the trimmed range), so
 * a clip's trimStart/speed mapping is unchanged when its audio swaps to it.
 * Outputs live in the project at cache/clean_voice/<key>.wav where key is a
 * hash of the source fingerprint (path inside the project, size, mtime) and
 * the settings, so the same source + preset is rendered once and reused.
 *
 * ComfyUI-free on purpose: editing and export must not need ComfyUI. The
 * optional "Studio" mode (Mel-Band RoFormer vocal extraction) runs in the
 * renderer behind ensureComfyFor and only borrows prepare() for its cache
 * path.
 */

const CLEAN_VOICE_VERSION = 1
const CLEAN_VOICE_CACHE_DIR = 'cache/clean_voice'
const CLEAN_VOICE_MODES = Object.freeze(['local', 'studio'])
const CLEAN_VOICE_PATH_PATTERN = /^cache\/clean_voice\/[a-f0-9]{16,64}\.(wav|mp3)$/

// Tuned for speech: afftdn nr is the reduction in dB, nf the assumed noise
// floor; agate (downward expander) only dips the quiet room tail between
// words. Limiter level=0 disables alimiter's auto make-up gain.
const CLEAN_VOICE_PRESETS = Object.freeze({
  light: Object.freeze({ highpassHz: 80, noiseReductionDb: 10, noiseFloorDb: -50, gateThreshold: 0.006, gateRatio: 1.5, gateRelease: 250 }),
  medium: Object.freeze({ highpassHz: 80, noiseReductionDb: 18, noiseFloorDb: -45, gateThreshold: 0.012, gateRatio: 2, gateRelease: 200 }),
  strong: Object.freeze({ highpassHz: 100, noiseReductionDb: 28, noiseFloorDb: -40, gateThreshold: 0.02, gateRatio: 3, gateRelease: 150 }),
})

const DEFAULT_PRESET = 'medium'
const MAX_RENDER_MS = 30 * 60 * 1000

function normalizeCleanVoicePreset(value) {
  const key = String(value || '').trim().toLowerCase()
  return Object.prototype.hasOwnProperty.call(CLEAN_VOICE_PRESETS, key) ? key : DEFAULT_PRESET
}

function normalizeCleanVoiceMode(value) {
  return CLEAN_VOICE_MODES.includes(value) ? value : 'local'
}

function buildCleanVoiceFilterGraph(presetName) {
  const preset = CLEAN_VOICE_PRESETS[normalizeCleanVoicePreset(presetName)]
  return [
    `highpass=f=${preset.highpassHz}:poles=2`,
    `afftdn=nr=${preset.noiseReductionDb}:nf=${preset.noiseFloorDb}:tn=1`,
    `agate=threshold=${preset.gateThreshold}:ratio=${preset.gateRatio}:attack=5:release=${preset.gateRelease}:range=0.25`,
    'alimiter=limit=0.95:level=0:latency=1',
  ].join(',')
}

/** Whole-file render of the first audio stream to 48 kHz 16-bit WAV. */
function buildCleanVoiceArgs({ inputPath, outputPath, preset }) {
  return [
    '-y', '-hide_banner', '-nostdin',
    '-i', inputPath,
    '-map', '0:a:0',
    '-vn', '-sn', '-dn',
    '-af', buildCleanVoiceFilterGraph(preset),
    '-ar', '48000',
    '-c:a', 'pcm_s16le',
    '-f', 'wav',
    '-progress', 'pipe:1',
    '-nostats',
    outputPath,
  ]
}

/** Stable fingerprint of a source file + the settings that shape the render. */
function buildCleanVoiceCacheKey({ createHash, sourceId, size, mtimeMs, preset, mode }) {
  const payload = JSON.stringify({
    v: CLEAN_VOICE_VERSION,
    source: String(sourceId || '').replace(/\\/g, '/'),
    size: Number(size) || 0,
    mtime: Math.round(Number(mtimeMs) || 0),
    preset: normalizeCleanVoiceMode(mode) === 'studio' ? 'studio' : normalizeCleanVoicePreset(preset),
    mode: normalizeCleanVoiceMode(mode),
  })
  return createHash('sha256').update(payload).digest('hex').slice(0, 24)
}

function buildCleanVoiceRelativePath(key, mode = 'local') {
  const ext = normalizeCleanVoiceMode(mode) === 'studio' ? 'mp3' : 'wav'
  return `${CLEAN_VOICE_CACHE_DIR}/${key}.${ext}`
}

function isSafeCleanVoicePath(relativePath) {
  return typeof relativePath === 'string' && CLEAN_VOICE_PATH_PATTERN.test(relativePath)
}

/** Absolute path of a validated cache entry, or null. Never escapes the project. */
function resolveCleanVoicePath(projectPath, relativePath, path) {
  if (!projectPath || typeof projectPath !== 'string' || !path.isAbsolute(projectPath)) return null
  if (!isSafeCleanVoicePath(relativePath)) return null
  const root = path.resolve(projectPath, CLEAN_VOICE_CACHE_DIR)
  const absolute = path.resolve(projectPath, ...relativePath.split('/'))
  if (path.dirname(absolute) !== root) return null
  return absolute
}

/**
 * Mixer hook: the file a clip's audio should be read from when Clean voice
 * is on and its cached copy exists. Returns null to keep the original.
 */
function resolveCleanVoiceClipInput({ clip, projectPath, path, existsSync }) {
  const cleanVoice = clip?.cleanVoice
  if (!cleanVoice || cleanVoice.enabled !== true) return null
  const absolute = resolveCleanVoicePath(projectPath, cleanVoice.path, path)
  if (!absolute) return null
  try {
    return existsSync(absolute) ? absolute : null
  } catch (_) {
    return null
  }
}

function parseFfmpegDurationSeconds(text) {
  const match = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(String(text || ''))
  if (!match) return null
  const seconds = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null
}

/** -progress emits out_time_us (out_time_ms is also microseconds in FFmpeg). */
function parseProgressSeconds(line) {
  const match = /^out_time_(?:us|ms)=(\d+)/.exec(String(line || '').trim())
  if (!match) return null
  const seconds = Number(match[1]) / 1e6
  return Number.isFinite(seconds) ? seconds : null
}

function sanitizeJobId(value) {
  const jobId = typeof value === 'string' ? value.trim() : ''
  return /^[a-zA-Z0-9._-]{1,120}$/.test(jobId) ? jobId : ''
}

function createAudioCleanService({ getFfmpegPath, spawn, fs, path, createHash, resolveMediaInputPath = (value) => value }) {
  const jobs = new Map() // jobId -> { proc, cancelled, outputKey }
  const activeOutputs = new Set()

  async function prepare(options = {}) {
    const projectPath = typeof options.projectPath === 'string' ? options.projectPath : ''
    if (!projectPath || !path.isAbsolute(projectPath)) {
      return { success: false, error: 'Save the project before cleaning a voice.' }
    }
    try {
      const projectStat = await fs.stat(projectPath)
      if (!projectStat.isDirectory()) return { success: false, error: 'The project folder could not be found.' }
    } catch (_) {
      return { success: false, error: 'The project folder could not be found.' }
    }
    const inputPath = resolveMediaInputPath(String(options.inputPath || ''))
    if (!inputPath || !path.isAbsolute(inputPath)) return { success: false, error: 'This clip has no local source file.' }
    let sourceStat
    try {
      sourceStat = await fs.stat(inputPath)
      if (!sourceStat.isFile()) throw new Error('not a file')
    } catch (_) {
      return { success: false, error: 'The source media is offline. Relink it before cleaning the voice.' }
    }
    const mode = normalizeCleanVoiceMode(options.mode)
    const preset = normalizeCleanVoicePreset(options.preset)
    const relativeToProject = path.relative(projectPath, inputPath)
    const sourceId = relativeToProject && !relativeToProject.startsWith('..') && !path.isAbsolute(relativeToProject)
      ? relativeToProject
      : inputPath
    const key = buildCleanVoiceCacheKey({ createHash, sourceId, size: sourceStat.size, mtimeMs: sourceStat.mtimeMs, preset, mode })
    const relativePath = buildCleanVoiceRelativePath(key, mode)
    const outputPath = resolveCleanVoicePath(projectPath, relativePath, path)
    let cached = false
    try {
      const outStat = await fs.stat(outputPath)
      cached = outStat.isFile() && outStat.size > 44
    } catch (_) { /* not rendered yet */ }
    return { success: true, key, relativePath, outputPath, inputPath, preset, mode, cached }
  }

  function runRender({ ffmpegPath, inputPath, partialPath, preset, durationHint, job, onProgress }) {
    return new Promise((resolve) => {
      let proc
      try {
        proc = spawn(ffmpegPath, buildCleanVoiceArgs({ inputPath, outputPath: partialPath, preset }), { windowsHide: true })
      } catch (err) {
        resolve({ ok: false, error: err?.message || String(err) })
        return
      }
      job.proc = proc
      let stderr = ''
      let stdoutBuffer = ''
      let duration = Number(durationHint) > 0 ? Number(durationHint) : null
      let lastPercent = -1
      const timer = setTimeout(() => { job.timedOut = true; try { proc.kill('SIGKILL') } catch (_) { /* gone */ } }, MAX_RENDER_MS)
      proc.stderr?.on('data', (data) => {
        stderr = (stderr + data.toString()).slice(-16000)
        if (!duration) duration = parseFfmpegDurationSeconds(stderr)
      })
      proc.stdout?.on('data', (data) => {
        stdoutBuffer += data.toString()
        const lines = stdoutBuffer.split(/\r?\n/)
        stdoutBuffer = lines.pop() || ''
        for (const line of lines) {
          const seconds = parseProgressSeconds(line)
          if (seconds == null || !duration) continue
          const percent = Math.max(0, Math.min(99, Math.floor((seconds / duration) * 100)))
          if (percent !== lastPercent) {
            lastPercent = percent
            onProgress?.(percent)
          }
        }
      })
      proc.on('error', (err) => { clearTimeout(timer); resolve({ ok: false, error: err?.message || String(err) }) })
      proc.on('close', (code) => {
        clearTimeout(timer)
        if (job.cancelled) resolve({ ok: false, cancelled: true, error: 'Clean voice cancelled.' })
        else if (job.timedOut) resolve({ ok: false, error: 'Clean voice took too long and was stopped.' })
        else if (code === 0) resolve({ ok: true })
        else {
          const lastLines = stderr.trim().split(/\r?\n/).slice(-3).join(' ')
          resolve({ ok: false, error: lastLines || `FFmpeg exited with code ${code}` })
        }
      })
    })
  }

  async function render(options = {}, { onProgress } = {}) {
    const jobId = sanitizeJobId(options.jobId)
    if (!jobId) return { success: false, error: 'Invalid clean voice job identifier.' }
    if (jobs.has(jobId)) return { success: false, error: 'This clean voice job is already running.' }
    if (normalizeCleanVoiceMode(options.mode) !== 'local') {
      return { success: false, error: 'Only the local clean voice mode renders here.' }
    }
    const ffmpegPath = getFfmpegPath()
    if (!ffmpegPath) return { success: false, error: 'FFmpeg is not available.' }
    const prepared = await prepare(options)
    if (!prepared.success) return prepared
    const { outputPath, relativePath, key, preset, inputPath } = prepared
    const describe = (extra) => ({ success: true, key, relativePath, preset, mode: 'local', ...extra })
    if (prepared.cached) return describe({ cached: true })
    if (activeOutputs.has(outputPath)) return { success: false, error: 'This voice is already being cleaned.' }

    const job = { proc: null, cancelled: false, timedOut: false }
    jobs.set(jobId, job)
    activeOutputs.add(outputPath)
    const partialPath = `${outputPath}.${jobId}.partial`
    try {
      await fs.mkdir(path.dirname(outputPath), { recursive: true })
      onProgress?.(0)
      const result = await runRender({ ffmpegPath, inputPath, partialPath, preset, durationHint: options.durationSeconds, job, onProgress })
      if (!result.ok) {
        await fs.unlink(partialPath).catch(() => {})
        return { success: false, cancelled: Boolean(result.cancelled), error: result.error }
      }
      await fs.rename(partialPath, outputPath)
      onProgress?.(100)
      return describe({ cached: false })
    } catch (err) {
      await fs.unlink(partialPath).catch(() => {})
      return { success: false, error: err?.message || String(err) }
    } finally {
      jobs.delete(jobId)
      activeOutputs.delete(outputPath)
    }
  }

  function cancel(jobIdValue) {
    const job = jobs.get(sanitizeJobId(jobIdValue))
    if (!job) return { success: true, cancelled: false }
    job.cancelled = true
    try { job.proc?.kill('SIGKILL') } catch (_) { /* already exited */ }
    return { success: true, cancelled: true }
  }

  return { prepare, render, cancel, _jobs: jobs }
}

function registerAudioCleanIpc(ipcMain, deps) {
  const service = createAudioCleanService(deps)
  const owners = new Map() // jobId -> sender id
  ipcMain.handle('audioClean:prepare', async (event, options = {}) => {
    const result = await service.prepare(options)
    if (!result.success) return result
    // The renderer never needs our absolute paths back except the output, which it already owns.
    const { key, relativePath, outputPath, preset, mode, cached } = result
    return { success: true, key, relativePath, outputPath, preset, mode, cached }
  })
  ipcMain.handle('audioClean:render', async (event, options = {}) => {
    const jobId = sanitizeJobId(options?.jobId)
    const sender = event.sender
    if (jobId) owners.set(jobId, sender.id)
    const abortForDestroyedSender = () => service.cancel(jobId)
    sender.once?.('destroyed', abortForDestroyedSender)
    try {
      return await service.render(options, {
        onProgress: (progress) => {
          if (sender.isDestroyed?.()) return
          sender.send('audioClean:progress', { jobId, progress })
        },
      })
    } finally {
      owners.delete(jobId)
      if (!sender.isDestroyed?.()) sender.removeListener?.('destroyed', abortForDestroyedSender)
    }
  })
  ipcMain.handle('audioClean:cancel', async (event, jobId) => {
    const owner = owners.get(sanitizeJobId(jobId))
    if (owner != null && owner !== event.sender.id) return { success: false, error: 'This job belongs to another window.' }
    return service.cancel(jobId)
  })
  return service
}

module.exports = {
  CLEAN_VOICE_VERSION,
  CLEAN_VOICE_CACHE_DIR,
  CLEAN_VOICE_PRESETS,
  CLEAN_VOICE_PATH_PATTERN,
  normalizeCleanVoicePreset,
  normalizeCleanVoiceMode,
  buildCleanVoiceFilterGraph,
  buildCleanVoiceArgs,
  buildCleanVoiceCacheKey,
  buildCleanVoiceRelativePath,
  isSafeCleanVoicePath,
  resolveCleanVoicePath,
  resolveCleanVoiceClipInput,
  parseFfmpegDurationSeconds,
  parseProgressSeconds,
  createAudioCleanService,
  registerAudioCleanIpc,
}
