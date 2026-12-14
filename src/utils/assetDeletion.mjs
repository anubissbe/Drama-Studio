/**
 * What deleting assets does to the timeline, in words a creator can act on.
 * Pure: the caller passes the live clips of the open timeline and the saved
 * timelines of the project.
 */

const MEDIA_CLIP_TYPES = new Set(['video', 'image', 'audio'])

/**
 * Count the clips that use any of `assetIds`. The open timeline is read from
 * `currentClips` (the saved copy in `timelines` may be stale); every other
 * timeline from the project.
 */
export function countAssetTimelineUsage(assetIds, { currentClips = [], timelines = [], currentTimelineId = null } = {}) {
  const ids = new Set((assetIds || []).filter(Boolean))
  const result = { clipCount: 0, timelineCount: 0 }
  if (ids.size === 0) return result

  const countClips = (clips) => (Array.isArray(clips) ? clips : [])
    .filter((clip) => clip?.assetId && ids.has(clip.assetId))
    .length

  const openCount = countClips(currentClips)
  if (openCount > 0) {
    result.clipCount += openCount
    result.timelineCount += 1
  }
  for (const timeline of Array.isArray(timelines) ? timelines : []) {
    if (!timeline || timeline.id === currentTimelineId) continue
    const count = countClips(timeline.clips)
    if (count > 0) {
      result.clipCount += count
      result.timelineCount += 1
    }
  }
  return result
}

const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`

/** Confirmation text for deleting `assets`, naming them and their timeline use. */
export function buildAssetDeletionMessage(assets, usage = {}) {
  const list = (Array.isArray(assets) ? assets : []).filter(Boolean)
  const names = list.map((asset) => asset.name || asset.id).filter(Boolean)
  let subject
  if (names.length === 1) subject = `"${names[0]}"`
  else if (names.length > 1 && names.length <= 3) subject = names.map((name) => `"${name}"`).join(', ')
  else subject = plural(Math.max(names.length, list.length), 'asset', 'assets')

  const clipCount = Math.max(0, Number(usage.clipCount) || 0)
  if (clipCount === 0) return `Remove ${subject} from the project?`

  const timelineCount = Math.max(1, Number(usage.timelineCount) || 1)
  const where = timelineCount === 1 ? 'the timeline' : `${timelineCount} timelines`
  const those = clipCount === 1 ? 'That clip stays on the timeline but shows as media offline' : 'Those clips stay on the timeline but show as media offline'
  return `Remove ${subject} from the project? ${names.length === 1 ? 'It is' : 'They are'} used by ${plural(clipCount, 'clip', 'clips')} on ${where}. ${those} until the media is imported again.`
}

/**
 * A timeline clip whose media asset is gone from the project (deleted, or
 * never loaded). Generated clips (text, shape, adjustment, compound, captions)
 * have no media asset and are never offline.
 */
export function isTimelineClipMediaOffline(clip, asset) {
  if (!clip || !MEDIA_CLIP_TYPES.has(clip.type)) return false
  if (!clip.assetId) return false
  return !asset
}

/**
 * The URL a preview may use for `clip` when it has nothing better than the
 * clip's own stored `url`. That copy was taken from the asset when the clip
 * was added and can be a session blob: URL that outlives the deleted asset,
 * so an offline clip gets none: the preview then agrees with the timeline's
 * Media offline tile instead of drawing the deleted media.
 */
export function getClipStoredMediaUrl(clip, asset) {
  if (!clip || isTimelineClipMediaOffline(clip, asset)) return null
  return clip.url || null
}
