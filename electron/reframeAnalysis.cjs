'use strict'

/**
 * Auto-reframe, ComfyUI-free path: decode a clip's source range into tiny
 * grayscale frames (a few per second) so the renderer can estimate where the
 * subject is (src/utils/reframePath.mjs → analyzeLumaFrames).
 *
 * Local files only (same resolver as native audio analysis). FFmpeg applies
 * rotation metadata while decoding, so frames are upright; the probe reports
 * the displayed size so the renderer can correct a sideways asset record.
 * Output is bounded: at most 10 minutes, ≤ 4 frames/s, ≤ 128 px per side.
 */

const { analysisError, createAnalysisProcessState, resolveAudioAnalysisSources, runBoundedProcess } = require('./audioAnalysisCore.cjs')

const REFRAME_ANALYSIS_LIMITS = Object.freeze({
  maxSeconds: 600,
  maxSide: 128,
  maxFps: 4,
  probeTimeoutMs: 15000,
  decodeTimeoutMs: 120000,
  maxProbeBytes: 64 * 1024,
})

function failure(code, error) { return { success: false, code, error } }

function normalizeReframeRequestOptions(options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw analysisError('REFRAME_INVALID_OPTIONS', 'Invalid auto-reframe options.')
  }
  const start = Number(options.startSeconds ?? 0)
  const end = Number(options.endSeconds)
  if (!Number.isFinite(start) || start < 0) throw analysisError('REFRAME_INVALID_OPTIONS', 'Auto-reframe start must be zero or more.')
  if (!Number.isFinite(end) || end <= start) throw analysisError('REFRAME_INVALID_OPTIONS', 'Auto-reframe range must end after it starts.')
  if (end - start > REFRAME_ANALYSIS_LIMITS.maxSeconds) {
    throw analysisError('REFRAME_TOO_LONG', 'Auto-reframe works on up to 10 minutes of a clip. Split the clip and try again.')
  }
  const duration = end - start
  // Long ranges get fewer frames per second to keep the job quick.
  const requestedFps = Number(options.fps)
  const fps = Math.min(REFRAME_ANALYSIS_LIMITS.maxFps, Number.isFinite(requestedFps) && requestedFps > 0
    ? requestedFps
    : (duration > 300 ? 2 : REFRAME_ANALYSIS_LIMITS.maxFps))
  return { startSeconds: start, durationSeconds: duration, fps }
}

/** Displayed size of a video stream: swap width/height for 90°/270° rotation. */
function resolveDisplaySize({ width, height, rotation = 0 }) {
  const w = Math.max(0, Math.round(Number(width) || 0))
  const h = Math.max(0, Math.round(Number(height) || 0))
  const turn = ((Math.round(Number(rotation) || 0) % 360) + 360) % 360
  return turn === 90 || turn === 270 ? { width: h, height: w, rotation: turn } : { width: w, height: h, rotation: turn }
}

/** Read width/height/rotation from ffprobe JSON (tag or display-matrix side data). */
function parseReframeProbe(text) {
  let json
  try { json = JSON.parse(String(text || '')) } catch { return null }
  const stream = Array.isArray(json?.streams) ? json.streams[0] : null
  if (!stream) return null
  let rotation = Number(stream.tags?.rotate)
  if (!Number.isFinite(rotation)) {
    const side = (stream.side_data_list || []).find((entry) => Number.isFinite(Number(entry?.rotation)))
    rotation = side ? Number(side.rotation) : 0
  }
  return resolveDisplaySize({ width: stream.width, height: stream.height, rotation })
}

/** Small analysis grid with the displayed aspect, even sides, longest side maxSide. */
function planAnalysisGrid({ width, height }, maxSide = REFRAME_ANALYSIS_LIMITS.maxSide) {
  const w = Number(width) || 16
  const h = Number(height) || 9
  const scale = maxSide / Math.max(w, h)
  const even = (value) => Math.max(8, Math.round((value * scale) / 2) * 2)
  return { width: even(w), height: even(h) }
}

function buildReframeProbeArgs(inputPath) {
  return ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height:stream_tags=rotate:stream_side_data=rotation', '-of', 'json', '-i', inputPath]
}

function buildReframeFrameArgs(inputPath, { startSeconds, durationSeconds, fps, gridWidth, gridHeight }) {
  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-threads', '2', '-protocol_whitelist', 'file,pipe']
  if (startSeconds > 0) args.push('-ss', Number(startSeconds).toFixed(6))
  args.push('-i', inputPath, '-t', Number(durationSeconds).toFixed(6), '-map', '0:v:0', '-an', '-sn', '-dn',
    '-vf', `fps=${fps},scale=${gridWidth}:${gridHeight}:flags=area,format=gray`,
    '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1')
  return args
}

const userMessage = (error) => {
  const code = String(error?.code || '')
  if (code.endsWith('_CANCELLED')) return 'Auto-reframe analysis was cancelled.'
  if (code.endsWith('_TIMEOUT')) return 'Auto-reframe analysis timed out. Try a shorter clip.'
  if (code.endsWith('_NATIVE_UNAVAILABLE')) return 'FFmpeg is not available, so the clip could not be analyzed.'
  if (code.endsWith('_INVALID_SOURCE')) return 'Auto-reframe needs the clip’s video as a local file in this project.'
  if (code.startsWith('REFRAME_')) return error.message
  return 'Could not read the video frames of this clip.'
}

function createReframeAnalysisService({ ffmpegPath, ffprobePath, spawnProcess } = {}) {
  let active = null

  async function analyze(request = {}, owner) {
    if (active) return failure('REFRAME_BUSY', 'Auto-reframe is already analyzing a clip. Wait for it to finish.')
    if (!ffmpegPath || !ffprobePath) return failure('REFRAME_NATIVE_UNAVAILABLE', 'FFmpeg is not available, so the clip could not be analyzed.')
    let inputPaths
    let options
    try {
      inputPaths = resolveAudioAnalysisSources(request?.source)
      options = normalizeReframeRequestOptions(request?.options)
    } catch (error) {
      return failure(error.code || 'REFRAME_INVALID_REQUEST', userMessage(error))
    }
    const state = createAnalysisProcessState()
    active = state
    const cancel = () => state.cancel()
    owner?.once?.('destroyed', cancel)
    try {
      let lastError = null
      for (const inputPath of inputPaths) {
        try {
          const probeChunks = []
          await runBoundedProcess(ffprobePath, buildReframeProbeArgs(inputPath), {
            state, timeoutMs: REFRAME_ANALYSIS_LIMITS.probeTimeoutMs, maxBytes: REFRAME_ANALYSIS_LIMITS.maxProbeBytes,
            onData: (chunk) => probeChunks.push(chunk), spawnProcess,
          })
          const display = parseReframeProbe(Buffer.concat(probeChunks).toString('utf8'))
          if (!display?.width || !display?.height) throw analysisError('REFRAME_NO_VIDEO', 'This clip has no video picture to analyze.')
          const grid = planAnalysisGrid(display)
          const frameBytes = grid.width * grid.height
          const maxFrames = Math.ceil(options.durationSeconds * options.fps) + 4
          const chunks = []
          await runBoundedProcess(ffmpegPath, buildReframeFrameArgs(inputPath, {
            ...options, gridWidth: grid.width, gridHeight: grid.height,
          }), {
            state, timeoutMs: REFRAME_ANALYSIS_LIMITS.decodeTimeoutMs, maxBytes: maxFrames * frameBytes,
            onData: (chunk) => chunks.push(chunk), spawnProcess,
          })
          const raw = Buffer.concat(chunks)
          const frameCount = Math.floor(raw.length / frameBytes)
          if (frameCount < 1) throw analysisError('REFRAME_NO_FRAMES', 'No video frames were found in this part of the clip.')
          return {
            success: true,
            width: grid.width,
            height: grid.height,
            fps: options.fps,
            startSeconds: options.startSeconds,
            frameCount,
            displayWidth: display.width,
            displayHeight: display.height,
            rotation: display.rotation,
            data: new Uint8Array(raw.buffer, raw.byteOffset, frameCount * frameBytes),
          }
        } catch (error) {
          if (state.cancelled) throw error
          lastError = error
        }
      }
      throw lastError || analysisError('REFRAME_INVALID_SOURCE', 'No readable local video file was found.')
    } catch (error) {
      return failure(error.code || 'REFRAME_FAILED', userMessage(error))
    } finally {
      owner?.removeListener?.('destroyed', cancel)
      if (active === state) active = null
    }
  }

  return { analyze, cancelAll() { active?.cancel() } }
}

function registerReframeAnalysisHandlers({ ipcMain, app, ...options }) {
  const service = createReframeAnalysisService(options)
  ipcMain.handle('media:analyzeReframe', (event, request) => service.analyze(request, event.sender))
  app?.on?.('before-quit', () => service.cancelAll())
  return service
}

module.exports = {
  REFRAME_ANALYSIS_LIMITS,
  buildReframeFrameArgs,
  buildReframeProbeArgs,
  createReframeAnalysisService,
  normalizeReframeRequestOptions,
  parseReframeProbe,
  planAnalysisGrid,
  registerReframeAnalysisHandlers,
  resolveDisplaySize,
}
