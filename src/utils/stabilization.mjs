// Pure rules for clip stabilization (ffmpeg vidstab two-pass, cached).
//
// The creative choice lives on the clip as `clip.stabilization`
// ({ enabled, smoothing, cropMode }) and is undoable. The prepared file is
// described by `clip.stabilizedMedia`, which is transient job state plus a
// project-relative cache descriptor and never creates an undo step.
//
// The stabilized intermediate is written on the SOURCE timeline: frames
// before the analysed range are black padding, so source time t in the
// stabilized file is source time t in the original. Preview and export can
// therefore swap the URL like a proxy without any time remapping, and speed
// changes, ramps and reverse keep working because the source is stabilized,
// not the timeline.
import { getRequiredOpticalFlowSourceRange } from './frameSampling.js'

export const STABILIZATION_CACHE_DIR = 'cache'
export const STABILIZATION_VERSION = 'vidstab_v1'
export const STABILIZATION_ENGINE = Object.freeze({ VIDSTAB: 'vidstab', DESHAKE: 'deshake' })
export const STABILIZATION_CROP_MODE = Object.freeze({ FILL: 'fill', BORDERS: 'borders' })
export const STABILIZATION_SMOOTHING = Object.freeze({ MIN: 2, MAX: 60, DEFAULT: 15 })
export const STABILIZATION_MIN_HANDLE_SECONDS = 1

const EPSILON = 1 / 1000

export const DEFAULT_STABILIZATION_SETTINGS = Object.freeze({
  enabled: false,
  smoothing: STABILIZATION_SMOOTHING.DEFAULT,
  cropMode: STABILIZATION_CROP_MODE.FILL,
})

export function normalizeStabilizationSmoothing(value) {
  const number = Math.round(Number(value))
  if (!Number.isFinite(number)) return STABILIZATION_SMOOTHING.DEFAULT
  return Math.max(STABILIZATION_SMOOTHING.MIN, Math.min(STABILIZATION_SMOOTHING.MAX, number))
}

export function normalizeStabilizationCropMode(value) {
  return value === STABILIZATION_CROP_MODE.BORDERS ? STABILIZATION_CROP_MODE.BORDERS : STABILIZATION_CROP_MODE.FILL
}

export function normalizeStabilizationSettings(value = {}) {
  const source = value && typeof value === 'object' ? value : {}
  return {
    enabled: source.enabled === true,
    smoothing: normalizeStabilizationSmoothing(source.smoothing),
    cropMode: normalizeStabilizationCropMode(source.cropMode),
  }
}

export function isStabilizationEnabled(clip) {
  return clip?.type === 'video' && clip?.stabilization?.enabled === true
}

/**
 * Source range the clip uses, plus handles. `handleSeconds` normally comes
 * from getRequiredOpticalFlowHandleSeconds so transition overlaps are covered.
 */
export function getStabilizationSourceRange(clip, { handleSeconds = STABILIZATION_MIN_HANDLE_SECONDS } = {}) {
  const handles = Math.max(0, Number(handleSeconds) || 0)
  const range = getRequiredOpticalFlowSourceRange(clip, { handleSeconds: handles })
  const sourceStart = Number(range.sourceStart.toFixed(3))
  const sourceEnd = Number(Math.max(range.sourceStart, range.sourceEnd).toFixed(3))
  return { sourceStart, sourceEnd, duration: Math.max(0, sourceEnd - sourceStart) }
}

// Two FNV-1a 32-bit passes (different offsets) give a 16-hex-character key:
// deterministic, dependency-free, and identical in renderer and tests.
function fnv1a(text, seed) {
  let hash = seed >>> 0
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

export function hashStabilizationKey(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return `${fnv1a(text, 0x811c9dc5)}${fnv1a(text, 0x050c5d1f)}`
}

/**
 * Cache identity. Analysis (.trf) depends on source + range only, so moving
 * the smoothing slider reuses pass 1. The stabilized file adds the settings.
 * Paths are project-relative so the project stays portable.
 */
export function buildStabilizationCacheKeys({ assetId, sourceSignature, sourceStart, sourceEnd, smoothing, cropMode }) {
  const analysisKey = hashStabilizationKey({
    v: STABILIZATION_VERSION,
    assetId: assetId || null,
    sourceSignature: sourceSignature || null,
    sourceStart: Number(Number(sourceStart).toFixed(3)),
    sourceEnd: Number(Number(sourceEnd).toFixed(3)),
  })
  const outputKey = hashStabilizationKey({
    analysisKey,
    smoothing: normalizeStabilizationSmoothing(smoothing),
    cropMode: normalizeStabilizationCropMode(cropMode),
  })
  return {
    analysisKey,
    outputKey,
    trfPath: `${STABILIZATION_CACHE_DIR}/stabilize_${analysisKey}.trf`,
    outputPath: `${STABILIZATION_CACHE_DIR}/stabilized_${outputKey}.mp4`,
  }
}

export function isSafeStabilizationCachePath(value, extension = 'mp4') {
  if (typeof value !== 'string' || !value.trim()) return false
  const normalized = value.replace(/\\/g, '/')
  if (normalized.startsWith('/') || /^[a-zA-Z]:\//.test(normalized)) return false
  const parts = normalized.split('/')
  const pattern = extension === 'trf' ? /^stabilize_[a-f0-9]{16}\.trf$/ : /^stabilized_[a-f0-9]{16}\.mp4$/
  return parts.length === 2 && parts[0] === STABILIZATION_CACHE_DIR && pattern.test(parts[1])
}

/** Does a prepared file match the clip's current settings, source and used range? */
export function getStabilizedMediaUsability(clip, { requireUrl = true, handleSeconds = 0 } = {}) {
  if (!isStabilizationEnabled(clip)) return { usable: false, reason: 'off' }
  const media = clip.stabilizedMedia
  if (!media || typeof media !== 'object') return { usable: false, reason: 'missing' }
  if (media.status !== 'ready') return { usable: false, reason: media.status || 'missing' }
  if (!isSafeStabilizationCachePath(media.path)) return { usable: false, reason: 'missing' }
  if (requireUrl && !media.url) return { usable: false, reason: 'missing' }
  if (media.version !== STABILIZATION_VERSION) return { usable: false, reason: 'settings' }
  if (media.assetId && clip.assetId && media.assetId !== clip.assetId) return { usable: false, reason: 'source' }
  const settings = normalizeStabilizationSettings(clip.stabilization)
  if (normalizeStabilizationSmoothing(media.smoothing) !== settings.smoothing
    || normalizeStabilizationCropMode(media.cropMode) !== settings.cropMode) {
    return { usable: false, reason: 'settings' }
  }
  const required = getStabilizationSourceRange(clip, { handleSeconds })
  const mediaStart = Number(media.sourceStart)
  const mediaEnd = Number(media.sourceEnd)
  if (!Number.isFinite(mediaStart) || !Number.isFinite(mediaEnd)) return { usable: false, reason: 'range' }
  // The analysed range is clamped to the real file length, which may be
  // shorter than the clip's nominal source duration.
  const mediaDuration = Number(media.mediaDuration)
  const requiredEnd = Number.isFinite(mediaDuration) && mediaDuration > 0
    ? Math.min(required.sourceEnd, mediaDuration)
    : required.sourceEnd
  if (mediaStart > required.sourceStart + EPSILON || mediaEnd + EPSILON < requiredEnd) {
    return { usable: false, reason: 'range' }
  }
  return { usable: true, reason: null, media }
}

/** Creator-facing state for the Inspector. */
export function getStabilizationClipState(clip, options = {}) {
  if (!isStabilizationEnabled(clip)) return { state: 'off' }
  const media = clip.stabilizedMedia || null
  if (media?.status === 'rendering' || media?.status === 'queued') {
    return { state: 'working', progress: Math.max(0, Math.min(1, Number(media.progress) || 0)) }
  }
  if (media?.status === 'hydrating') return { state: 'checking' }
  const usability = getStabilizedMediaUsability(clip, { requireUrl: true, ...options })
  if (usability.usable) return { state: 'ready', engine: media.engine || STABILIZATION_ENGINE.VIDSTAB }
  if (media?.status === 'failed') return { state: 'failed', error: media.error || 'Stabilization failed.' }
  if (media?.status === 'missing') return { state: 'missing' }
  return { state: 'needs-build', reason: usability.reason }
}

/** Preview/export URL for a stabilized clip, or null to use the normal tier chain. */
export function getStabilizedPreviewUrl(clip, options = {}) {
  const usability = getStabilizedMediaUsability(clip, { requireUrl: true, ...options })
  return usability.usable ? usability.media.url : null
}

/** Only the creative choice feeds render-bake freshness; off clips keep old signatures. */
export function getStabilizationSignature(clip) {
  if (!isStabilizationEnabled(clip)) return undefined
  const settings = normalizeStabilizationSettings(clip.stabilization)
  return `${settings.smoothing}|${settings.cropMode}`
}

/** Strip session-only fields before a clip is saved to the project file. */
export function sanitizeStabilizedMediaForProject(media) {
  if (!media || typeof media !== 'object' || !isSafeStabilizationCachePath(media.path)) return undefined
  // A file that is missing on this computer or out of date is still the
  // project's record: it is saved as-is and checked again when the project
  // opens (it may exist on the computer that made it).
  if (!['ready', 'missing', 'stale'].includes(media.status)) return undefined
  const descriptor = { ...media, status: 'ready' }
  for (const key of ['url', 'progress', 'error', 'jobId', 'phase']) delete descriptor[key]
  return descriptor
}

/** Undo history keeps only finished descriptors; job progress is never undone. */
export function sanitizeStabilizedMediaForHistory(media) {
  if (!media || typeof media !== 'object' || media.status !== 'ready') return undefined
  const descriptor = { ...media }
  for (const key of ['progress', 'error', 'jobId', 'phase']) delete descriptor[key]
  return descriptor
}
