// Drops that land on something drawn over the track lanes.
//
// The playhead is an overlay above the lanes with an 8 px grab strip. At
// 0 s it sits on the first pixels of every lane, so a file dropped at the
// very start of a track hit the playhead, not the lane: the drop fell through
// to the editor-wide handler, which only imports into the bin (a new copy on
// every try) and placed no clip. Overlays forward drag events to the lane
// under the pointer instead.

/**
 * The track id of the first unlocked track lane in `elements` (topmost
 * first, as document.elementsFromPoint returns them), or null.
 * Lanes carry data-track-lane="true" and data-track-id. Locked lanes are
 * pointer-events: none, so elementsFromPoint never lists them.
 */
export function findTrackLaneIdInElements(elements) {
  for (const element of Array.isArray(elements) ? elements : []) {
    const data = element?.dataset
    if (data?.trackLane === 'true' && data.trackId) return data.trackId
  }
  return null
}

/** The track lane under a drag/drop event's pointer, or null. */
export function findTrackLaneIdAtPointer(event, doc = globalThis.document) {
  if (!event || typeof doc?.elementsFromPoint !== 'function') return null
  const x = Number(event.clientX)
  const y = Number(event.clientY)
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  return findTrackLaneIdInElements(doc.elementsFromPoint(x, y))
}
