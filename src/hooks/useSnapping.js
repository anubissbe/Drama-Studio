import { useMemo, useCallback } from 'react'
import useTimelineStore from '../stores/timelineStore'
import { SNAP_TYPES, buildClipEdgeSnapPoints, buildMarkerSnapPoints, findNearestSnapPoint } from '../utils/timelineSnapPoints.mjs'

export { SNAP_TYPES }

/**
 * Hook for timeline snapping functionality
 * Provides snap point calculation and snapping logic for clips and playhead
 */
export function useSnapping() {
  const clips = useTimelineStore((state) => state.clips)
  // The playhead is deliberately NOT subscribed here. During playback it
  // changes every frame, and a reactive subscription made Timeline (the
  // hook's only consumer) re-render per frame — measured at ~3ms/frame, the
  // main reason 60fps timelines played at ~50. Snapping only runs during a
  // drag or trim, so the functions below read the live playhead at call
  // time instead, which is also more current than a render-time value.
  const snappingEnabled = useTimelineStore((state) => state.snappingEnabled)
  const snappingThreshold = useTimelineStore((state) => state.snappingThreshold)
  const zoom = useTimelineStore((state) => state.zoom)
  
  // Pixels per second based on zoom
  const pixelsPerSecond = zoom / 5
  
  // Convert threshold from pixels to time
  const thresholdInSeconds = snappingThreshold / pixelsPerSecond

  const markers = useTimelineStore((state) => state.markers)
  const clipEdgeSnapPoints = useMemo(() => buildClipEdgeSnapPoints(clips), [clips])
  // Timeline and beat markers are snap targets too (trim, move, drop).
  const markerSnapPoints = useMemo(() => buildMarkerSnapPoints(markers), [markers])

  // Live playhead read for snap targets — see the note above about why this
  // is not a reactive subscription.
  const getPlayheadSnapPoint = useCallback(() => ({
    time: useTimelineStore.getState().playheadPosition || 0,
    type: SNAP_TYPES.PLAYHEAD,
    priority: 1,
  }), [])

  const getAllSnapPoints = useCallback(() => (
    [getPlayheadSnapPoint(), ...clipEdgeSnapPoints, ...markerSnapPoints]
  ), [clipEdgeSnapPoints, markerSnapPoints, getPlayheadSnapPoint])

  const getExcludedClipIdSet = useCallback((excludeClipIds = null) => {
    if (!excludeClipIds) return null
    if (excludeClipIds instanceof Set) return excludeClipIds.size > 0 ? excludeClipIds : null
    const normalizedIds = Array.isArray(excludeClipIds)
      ? excludeClipIds.filter(Boolean)
      : [excludeClipIds].filter(Boolean)
    return normalizedIds.length > 0 ? new Set(normalizedIds) : null
  }, [])

  /**
   * Get all snap points on the timeline
   * Returns array of { time, type, clipId? }
   */
  const getSnapPoints = useCallback((excludeClipIds = null) => {
    const allSnapPoints = getAllSnapPoints()
    const excludedClipIds = getExcludedClipIdSet(excludeClipIds)
    if (!excludedClipIds) return allSnapPoints
    return allSnapPoints.filter((point) => !point.clipId || !excludedClipIds.has(point.clipId))
  }, [getAllSnapPoints, getExcludedClipIdSet])

  /**
   * Find the nearest snap point to a given time
   * Returns { snapped: boolean, time: number, snapPoint?: object, distance?: number }
   */
  const findNearestSnap = useCallback((time, excludeClipIds = null, customThreshold = null) => (
    findNearestSnapPoint(getAllSnapPoints(), time, {
      enabled: snappingEnabled,
      threshold: customThreshold ?? thresholdInSeconds,
      excludeClipIds: getExcludedClipIdSet(excludeClipIds),
    })
  ), [snappingEnabled, thresholdInSeconds, getAllSnapPoints, getExcludedClipIdSet])

  /**
   * Snap a clip's position (checks both start and end edges)
   * Returns { snapped: boolean, startTime: number, snapInfo?: { edge, snapPoint } }
   */
  const snapClipPosition = useCallback((excludeClipIds, proposedStartTime, clipDuration) => {
    if (!snappingEnabled) {
      return { snapped: false, startTime: proposedStartTime }
    }
    
    const proposedEndTime = proposedStartTime + clipDuration
    
    // Check start edge
    const startSnap = findNearestSnap(proposedStartTime, excludeClipIds)
    
    // Check end edge
    const endSnap = findNearestSnap(proposedEndTime, excludeClipIds)
    
    // Prefer the closer snap, or start edge if equal
    if (startSnap.snapped && endSnap.snapped) {
      if (startSnap.distance <= endSnap.distance) {
        return {
          snapped: true,
          startTime: startSnap.time,
          snapInfo: { edge: 'start', snapPoint: startSnap.snapPoint }
        }
      } else {
        return {
          snapped: true,
          startTime: endSnap.time - clipDuration,
          snapInfo: { edge: 'end', snapPoint: endSnap.snapPoint }
        }
      }
    } else if (startSnap.snapped) {
      return {
        snapped: true,
        startTime: startSnap.time,
        snapInfo: { edge: 'start', snapPoint: startSnap.snapPoint }
      }
    } else if (endSnap.snapped) {
      return {
        snapped: true,
        startTime: endSnap.time - clipDuration,
        snapInfo: { edge: 'end', snapPoint: endSnap.snapPoint }
      }
    }
    
    return { snapped: false, startTime: proposedStartTime }
  }, [snappingEnabled, findNearestSnap])

  /**
   * Snap a trim operation
   * Returns { snapped: boolean, time: number, snapPoint?: object }
   */
  const snapTrim = useCallback((time, clipId) => {
    return findNearestSnap(time, clipId)
  }, [findNearestSnap])

  /**
   * Get all visible snap lines for rendering
   * Returns array of { time, type, active } for drawing vertical guides
   */
  const getVisibleSnapLines = useCallback((activeSnapTime = null) => {
    if (!snappingEnabled) return []

    const lines = []

    // Always show playhead (it's always a potential snap target)
    const playheadPosition = useTimelineStore.getState().playheadPosition || 0
    lines.push({
      time: playheadPosition,
      type: SNAP_TYPES.PLAYHEAD,
      active: activeSnapTime !== null && Math.abs(activeSnapTime - playheadPosition) < 0.01
    })
    
    // Show clip edges when they're being snapped to
    if (activeSnapTime !== null) {
      clips.forEach(clip => {
        if (Math.abs(activeSnapTime - clip.startTime) < 0.01) {
          lines.push({
            time: clip.startTime,
            type: SNAP_TYPES.CLIP_START,
            clipId: clip.id,
            active: true
          })
        }
        if (Math.abs(activeSnapTime - (clip.startTime + clip.duration)) < 0.01) {
          lines.push({
            time: clip.startTime + clip.duration,
            type: SNAP_TYPES.CLIP_END,
            clipId: clip.id,
            active: true
          })
        }
      })
      markerSnapPoints.forEach((point) => {
        if (Math.abs(activeSnapTime - point.time) < 0.01) lines.push({ ...point, active: true })
      })
    }
    
    return lines
  }, [snappingEnabled, clips, markerSnapPoints])

  return {
    snappingEnabled,
    findNearestSnap,
    snapClipPosition,
    snapTrim,
    getSnapPoints,
    getVisibleSnapLines,
    thresholdInSeconds,
    pixelsPerSecond
  }
}

export default useSnapping
