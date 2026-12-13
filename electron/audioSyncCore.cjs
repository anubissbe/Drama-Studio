// Request validation for "Sync by sound". The renderer sends source ranges and
// a lag search window; main resolves local files only (same rules as audio
// analysis) and never accepts more than a handful of bounded ranges.
const { AUDIO_ANALYSIS_LIMITS, analysisError, resolveAudioAnalysisSources, normalizeAudioAnalysisOptions } = require('./audioAnalysisCore.cjs')

const AUDIO_SYNC_LIMITS = Object.freeze({
  sampleRate: 8000,
  maxOthers: 8,
  maxLagSeconds: AUDIO_ANALYSIS_LIMITS.maxSeconds * 2,
  perSourceTimeoutMs: 60000,
  baseTimeoutMs: 60000,
})

function plainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
}

function normalizeSyncRange(entry, label) {
  if (!plainObject(entry)) throw analysisError('AUDIO_SYNC_INVALID_REQUEST', `Sync by sound needs a ${label} clip.`)
  const inputPaths = resolveAudioAnalysisSources(entry.source)
  const options = normalizeAudioAnalysisOptions({ startSeconds: entry.startSeconds, endSeconds: entry.endSeconds, includeLoudnessCurve: false })
  return { inputPaths, options: { startSeconds: options.startSeconds, endSeconds: options.endSeconds } }
}

function normalizeAudioSyncRequest(request) {
  if (!plainObject(request)) throw analysisError('AUDIO_SYNC_INVALID_REQUEST', 'Invalid sync request.')
  const others = request.others
  if (!Array.isArray(others) || others.length < 1) {
    throw analysisError('AUDIO_SYNC_INVALID_REQUEST', 'Select at least two clips with sound to sync.')
  }
  if (others.length > AUDIO_SYNC_LIMITS.maxOthers) {
    throw analysisError('AUDIO_SYNC_TOO_MANY', `Sync by sound handles up to ${AUDIO_SYNC_LIMITS.maxOthers + 1} clips at a time.`)
  }
  const reference = normalizeSyncRange(request.reference, 'reference')
  const normalizedOthers = others.map((entry) => {
    const range = normalizeSyncRange(entry, 'second')
    const lag = (name) => {
      const value = entry[name]
      if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > AUDIO_SYNC_LIMITS.maxLagSeconds) {
        throw analysisError('AUDIO_SYNC_INVALID_REQUEST', `Invalid sync ${name}.`)
      }
      return value
    }
    const minLagSeconds = lag('minLagSeconds')
    const maxLagSeconds = lag('maxLagSeconds')
    if (maxLagSeconds < minLagSeconds) throw analysisError('AUDIO_SYNC_INVALID_REQUEST', 'The sync search window is empty.')
    return { ...range, minLagSeconds, maxLagSeconds }
  })
  return { reference, others: normalizedOthers, sampleRate: AUDIO_SYNC_LIMITS.sampleRate }
}

function audioSyncJobTimeoutMs(otherCount) {
  return AUDIO_SYNC_LIMITS.baseTimeoutMs + AUDIO_SYNC_LIMITS.perSourceTimeoutMs * (1 + otherCount)
}

module.exports = { AUDIO_SYNC_LIMITS, normalizeAudioSyncRequest, audioSyncJobTimeoutMs }
