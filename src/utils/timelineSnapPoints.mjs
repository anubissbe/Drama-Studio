import { isBeatMarker } from './cutToBeats.mjs'

// Pure snap-target helpers for the timeline (used by hooks/useSnapping.js).
// Clip edges, timeline markers and beat markers are all snap targets; the
// Snap toggle turns every one of them off.

export const SNAP_TYPES = Object.freeze({
  PLAYHEAD: 'playhead',
  CLIP_START: 'clip_start',
  CLIP_END: 'clip_end',
  GRID: 'grid',
  MARKER: 'marker',
  BEAT: 'beat',
})

const finite = value => typeof value === 'number' && Number.isFinite(value)

export function buildClipEdgeSnapPoints(clips = []) {
  const points = []
  for (const clip of Array.isArray(clips) ? clips : []) {
    if (!clip || !finite(clip.startTime) || !finite(clip.duration)) continue
    points.push({ time: clip.startTime, type: SNAP_TYPES.CLIP_START, clipId: clip.id, priority: 2 })
    points.push({ time: clip.startTime + clip.duration, type: SNAP_TYPES.CLIP_END, clipId: clip.id, priority: 2 })
  }
  return points
}

/** Markers snap like clip edges; beat markers are tagged so the UI can say "beat". */
export function buildMarkerSnapPoints(markers = []) {
  const points = []
  for (const marker of Array.isArray(markers) ? markers : []) {
    const time = Number(marker?.time)
    if (!finite(time) || time < 0) continue
    points.push({ time, type: isBeatMarker(marker) ? SNAP_TYPES.BEAT : SNAP_TYPES.MARKER, markerId: marker.id, priority: 2 })
  }
  return points
}

const toExcludedSet = (exclude) => {
  if (!exclude) return null
  if (exclude instanceof Set) return exclude.size ? exclude : null
  const ids = (Array.isArray(exclude) ? exclude : [exclude]).filter(Boolean)
  return ids.length ? new Set(ids) : null
}

/**
 * Nearest snap point within `threshold` seconds. Lower `priority` wins when two
 * points are about equally close. Returns { snapped, time, snapPoint?, distance? }.
 */
export function findNearestSnapPoint(points = [], time, { threshold = 0, enabled = true, excludeClipIds = null } = {}) {
  if (!enabled || !finite(time)) return { snapped: false, time }
  const excluded = toExcludedSet(excludeClipIds)
  let nearest = null
  let minDistance = Infinity
  for (const point of points) {
    if (!point || !finite(point.time)) continue
    if (excluded && point.clipId && excluded.has(point.clipId)) continue
    const distance = Math.abs(point.time - time)
    if (distance >= threshold || distance >= minDistance) continue
    if (nearest && Math.abs(distance - minDistance) < 0.01) {
      if (point.priority < nearest.priority) { nearest = point; minDistance = distance }
    } else {
      nearest = point
      minDistance = distance
    }
  }
  return nearest ? { snapped: true, time: nearest.time, snapPoint: nearest, distance: minDistance } : { snapped: false, time }
}
