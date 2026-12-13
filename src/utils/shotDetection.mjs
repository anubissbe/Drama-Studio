// Shot detection: turn the cached scdet score list into cut times.
//
// FFmpeg returns every frame change scoring at least SHOT_COLLECT_THRESHOLD
// (0-100 scale). The creator's sensitivity slider only changes the threshold
// applied here, so moving it never decodes the file again.

export const SHOT_COLLECT_THRESHOLD = 4
export const SHOT_MAX_THRESHOLD = 40
export const DEFAULT_SHOT_SENSITIVITY = 70
export const DEFAULT_MIN_SHOT_SECONDS = 0.5

const clamp = (value, min, max) => Math.min(max, Math.max(min, value))

/** Sensitivity 0..100 (higher finds more cuts) to an scdet score threshold. */
export function sensitivityToThreshold(sensitivity = DEFAULT_SHOT_SENSITIVITY) {
  const value = Number(sensitivity)
  const s = clamp(Number.isFinite(value) ? value : DEFAULT_SHOT_SENSITIVITY, 0, 100) / 100
  const threshold = SHOT_MAX_THRESHOLD - (SHOT_MAX_THRESHOLD - SHOT_COLLECT_THRESHOLD) * s
  return Math.round(threshold * 100) / 100
}

function normalizeScores(scores) {
  if (!Array.isArray(scores)) return []
  return scores
    .map((entry) => ({ time: Number(entry?.time), score: Number(entry?.score) }))
    .filter((entry) => Number.isFinite(entry.time) && entry.time >= 0 && Number.isFinite(entry.score))
    .sort((a, b) => a.time - b.time)
}

/**
 * Cut times (source seconds, ascending) for a threshold. Cuts closer than
 * minShotSeconds to the previous cut, the start or the end are merged: the
 * stronger change wins, so a flash or a fast pan does not make a run of
 * one-frame shots.
 */
export function pickShotCuts(scores, {
  threshold = sensitivityToThreshold(),
  minShotSeconds = DEFAULT_MIN_SHOT_SECONDS,
  duration = null,
} = {}) {
  const limit = Number.isFinite(Number(threshold)) ? Number(threshold) : sensitivityToThreshold()
  const minGap = Math.max(0, Number(minShotSeconds) || 0)
  const total = Number(duration)
  const hasDuration = Number.isFinite(total) && total > 0
  const kept = []
  for (const entry of normalizeScores(scores)) {
    if (entry.score < limit) continue
    if (entry.time < Math.max(minGap, 1e-6)) continue
    if (hasDuration && entry.time > total - minGap) continue
    const last = kept[kept.length - 1]
    if (last && entry.time - last.time < minGap) {
      const beforeLast = kept[kept.length - 2]
      const fitsAfterPrevious = !beforeLast || entry.time - beforeLast.time >= minGap
      if (entry.score > last.score && fitsAfterPrevious) kept[kept.length - 1] = entry
      continue
    }
    kept.push(entry)
  }
  return kept
}

/** Shot ranges [start, end) in source seconds from cut times. */
export function buildShotRanges(cuts, duration) {
  const total = Number(duration)
  const times = (Array.isArray(cuts) ? cuts : []).map((cut) => Number(cut?.time ?? cut)).filter(Number.isFinite)
  const edges = [0, ...times, ...(Number.isFinite(total) && total > 0 ? [total] : [])]
  const ranges = []
  for (let index = 0; index < edges.length - 1; index += 1) {
    if (edges[index + 1] > edges[index]) ranges.push({ start: edges[index], end: edges[index + 1] })
  }
  return ranges
}
