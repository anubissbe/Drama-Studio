// OpenTimelineIO (.otio JSON) export: every video and audio track, media clips
// with external references, gaps, transitions, speed (LinearTimeWarp) and
// timeline markers. Clips without source media (text, shapes, compound clips)
// keep their place as a gap and are listed in `warnings`.
import {
  collectInterchangeTimeline,
  getFileName,
  isAbsolutePath,
  resolveRate,
  safeNumber,
  secondsToFrames,
} from './interchangeTimeline.js'

const OTIO_RATE_PRECISION = 1e6

function roundRate(fps) {
  return Math.round(fps * OTIO_RATE_PRECISION) / OTIO_RATE_PRECISION
}

function rationalTime(value, rate) {
  return { OTIO_SCHEMA: 'RationalTime.1', rate: roundRate(rate.fps), value }
}

function timeRange(startFrames, durationFrames, rate) {
  return {
    OTIO_SCHEMA: 'TimeRange.1',
    duration: rationalTime(durationFrames, rate),
    start_time: rationalTime(startFrames, rate),
  }
}

/** `file://` URL for an absolute Windows, UNC or POSIX path. */
export function filePathToFileUrl(filePath) {
  const normalized = String(filePath || '').trim().replace(/\\/g, '/')
  if (!normalized) return ''
  const encode = (value) => encodeURI(value).replace(/#/g, '%23').replace(/\?/g, '%3F')
  if (/^[a-zA-Z]:\//.test(normalized)) return `file:///${encode(normalized)}`
  if (normalized.startsWith('//')) return `file:${encode(normalized)}`
  return `file://${encode(normalized.startsWith('/') ? normalized : `/${normalized}`)}`
}

function relativeUrl(path) {
  return encodeURI(String(path || '').replace(/\\/g, '/').replace(/^\.\//, '')).replace(/#/g, '%23').replace(/\?/g, '%3F')
}

function mediaTargetUrl(asset, mediaPathMode) {
  const projectPath = asset?.path && !isAbsolutePath(asset.path) ? asset.path : ''
  if (mediaPathMode === 'relative' && projectPath) return relativeUrl(projectPath)
  if (asset?.absolutePath) return filePathToFileUrl(asset.absolutePath)
  if (asset?.path && isAbsolutePath(asset.path)) return filePathToFileUrl(asset.path)
  return relativeUrl(projectPath)
}

const MARKER_COLORS = [
  ['RED', 0], ['ORANGE', 30], ['YELLOW', 55], ['GREEN', 120], ['CYAN', 180],
  ['BLUE', 225], ['PURPLE', 270], ['MAGENTA', 300], ['PINK', 330], ['RED', 360],
]

/** Map a CSS hex color to the nearest OTIO MarkerColor name. */
export function toOtioMarkerColor(color) {
  const match = String(color || '').trim().match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i)
  if (!match) return 'RED'
  const hex = match[1].length === 3 ? match[1].split('').map((c) => c + c).join('') : match[1]
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  if (max - min < 0.12) return max > 0.7 ? 'WHITE' : 'BLACK'
  let hue
  if (max === r) hue = ((g - b) / (max - min)) * 60
  else if (max === g) hue = ((b - r) / (max - min) + 2) * 60
  else hue = ((r - g) / (max - min) + 4) * 60
  if (hue < 0) hue += 360
  let best = MARKER_COLORS[0]
  for (const candidate of MARKER_COLORS) {
    if (Math.abs(candidate[1] - hue) < Math.abs(best[1] - hue)) best = candidate
  }
  return best[0]
}

function otioTransitionType(type) {
  return /dissolve|fade|dip|blur/.test(String(type)) ? 'SMPTE_Dissolve' : 'Custom_Transition'
}

function gap(durationFrames, rate) {
  return {
    OTIO_SCHEMA: 'Gap.1',
    metadata: {},
    name: '',
    source_range: timeRange(0, durationFrames, rate),
    effects: [],
    markers: [],
    enabled: true,
  }
}

function transitionObject(name, type, inFrames, outFrames, rate, extra = {}) {
  return {
    OTIO_SCHEMA: 'Transition.1',
    metadata: { drama_studio: { type, ...extra } },
    name,
    in_offset: rationalTime(inFrames, rate),
    out_offset: rationalTime(outFrames, rate),
    transition_type: otioTransitionType(type),
  }
}

function clipObject(item, rate, mediaPathMode) {
  const { clip, asset } = item
  const durationFrames = item.endFrame - item.startFrame
  const fileName = getFileName(asset.absolutePath || asset.path)
  const effects = []
  if (Math.abs(item.scale - 1) > 0.0001 || item.reverse) {
    effects.push({
      OTIO_SCHEMA: 'LinearTimeWarp.1',
      metadata: {},
      name: 'Speed',
      effect_name: 'LinearTimeWarp',
      time_scalar: Math.round(item.scale * (item.reverse ? -1 : 1) * 1e6) / 1e6,
    })
  }
  const mediaDuration = safeNumber(clip.sourceDuration ?? asset.duration ?? asset.settings?.duration, 0)
  return {
    OTIO_SCHEMA: 'Clip.2',
    metadata: {
      drama_studio: {
        clipId: clip.id,
        assetId: asset.id,
        trackId: item.track.id,
        type: clip.type,
        ...(asset.path && !isAbsolutePath(asset.path) ? { projectRelativePath: String(asset.path).replace(/\\/g, '/') } : {}),
      },
    },
    name: String(clip.name || asset.name || fileName || 'Clip'),
    source_range: timeRange(item.sourceInFrame, durationFrames, rate),
    effects,
    markers: [],
    enabled: item.enabled,
    media_references: {
      DEFAULT_MEDIA: {
        OTIO_SCHEMA: 'ExternalReference.1',
        metadata: {},
        name: fileName || String(asset.name || ''),
        available_range: clip.type !== 'image' && mediaDuration > 0
          ? timeRange(0, secondsToFrames(mediaDuration, rate), rate)
          : null,
        available_image_bounds: null,
        target_url: mediaTargetUrl(asset, mediaPathMode),
      },
    },
    active_media_reference_key: 'DEFAULT_MEDIA',
  }
}

function buildTrack(entry, kind, rate, mediaPathMode) {
  const children = []
  let cursor = 0
  // An OTIO transition blends its two neighbours. Edge fades go from/to black,
  // so they sit next to a gap; a zero-length gap is added when the faded clip
  // touches another clip or the track edge, otherwise readers would treat the
  // fade as a dissolve between two clips.
  let needsGapAfterFade = false
  for (const item of entry.items) {
    if (item.startFrame > cursor) children.push(gap(item.startFrame - cursor, rate))
    else if (needsGapAfterFade) children.push(gap(0, rate))
    needsGapAfterFade = false
    const durationFrames = item.endFrame - item.startFrame
    if (item.skipped) {
      const placeholder = gap(durationFrames, rate)
      placeholder.name = String(item.clip.name || item.clip.type || '')
      placeholder.metadata = { drama_studio: { clipId: item.clip.id, type: item.clip.type, skipped: item.skipped } }
      children.push(placeholder)
    } else {
      if (item.incoming && item.incoming.from.endFrame === item.startFrame && children.length > 0) {
        const link = item.incoming
        children.push(transitionObject('Transition', link.type, link.inFrames, link.outFrames, rate, { id: link.id }))
      } else if (item.fadeIn) {
        if (children[children.length - 1]?.OTIO_SCHEMA !== 'Gap.1') children.push(gap(0, rate))
        children.push(transitionObject('Fade In', item.fadeIn.type, 0, item.fadeIn.frames, rate, { id: item.fadeIn.id, edge: 'in' }))
      }
      children.push(clipObject(item, rate, mediaPathMode))
      if (item.fadeOut && !item.outgoing) {
        children.push(transitionObject('Fade Out', item.fadeOut.type, item.fadeOut.frames, 0, rate, { id: item.fadeOut.id, edge: 'out' }))
        needsGapAfterFade = true
      }
    }
    cursor = item.endFrame
  }
  if (needsGapAfterFade) children.push(gap(0, rate))
  return {
    OTIO_SCHEMA: 'Track.1',
    metadata: { drama_studio: { trackId: entry.track.id, label: entry.label } },
    name: String(entry.track.name || entry.label),
    source_range: null,
    effects: [],
    markers: [],
    enabled: entry.enabled,
    children,
    kind,
  }
}

/**
 * Build an OpenTimelineIO timeline.
 *
 * @param {object} options
 * @param {'absolute'|'relative'} [options.mediaPathMode] absolute file:// URLs
 *   (default) or project-relative URLs for media inside the project folder.
 * @returns {{ otio: string, timeline: object, warnings: string[], clipCount: number, trackCount: number }}
 */
export function buildOtio({
  projectName = 'Drama Studio Project',
  timelineName = 'Timeline',
  timelineSettings = {},
  timeline = {},
  assets = [],
  markers = timeline.markers || [],
  mediaPathMode = 'absolute',
} = {}) {
  const rate = resolveRate(timelineSettings.fps || timeline.timelineFps)
  const collected = collectInterchangeTimeline({ timeline, assets, rate })
  const warnings = [...collected.warnings]

  const tracks = [
    ...collected.videoTracks.map((entry) => buildTrack(entry, 'Video', rate, mediaPathMode)),
    ...collected.audioTracks.map((entry) => buildTrack(entry, 'Audio', rate, mediaPathMode)),
  ]
  const clipCount = tracks.reduce((count, track) => count + track.children.filter((child) => child.OTIO_SCHEMA === 'Clip.2').length, 0)
  const customTransitions = [...collected.transitionTypes].filter((type) => otioTransitionType(type) === 'Custom_Transition')
  if (customTransitions.length > 0) {
    warnings.push(`${customTransitions.sort().join(', ')} ${customTransitions.length === 1 ? 'is' : 'are'} written as a custom OTIO transition; most editors show it as a dissolve.`)
  }

  const otioMarkers = (Array.isArray(markers) ? markers : [])
    .filter((marker) => marker && Number.isFinite(Number(marker.time)))
    .map((marker) => ({
      OTIO_SCHEMA: 'Marker.2',
      metadata: { drama_studio: { markerId: marker.id } },
      name: String(marker.label || marker.name || ''),
      color: toOtioMarkerColor(marker.color),
      marked_range: timeRange(
        secondsToFrames(marker.time, rate),
        Math.max(0, secondsToFrames(marker.duration, rate)),
        rate,
      ),
      comment: String(marker.note || marker.comment || ''),
    }))

  const width = Math.max(1, Math.round(safeNumber(timelineSettings.width, 1920)))
  const height = Math.max(1, Math.round(safeNumber(timelineSettings.height, 1080)))
  const document = {
    OTIO_SCHEMA: 'Timeline.1',
    metadata: {
      drama_studio: {
        projectName: String(projectName || ''),
        width,
        height,
        fps: roundRate(rate.fps),
        mediaPathMode,
      },
    },
    name: String(timelineName || 'Timeline'),
    global_start_time: rationalTime(0, rate),
    tracks: {
      OTIO_SCHEMA: 'Stack.1',
      metadata: {},
      name: 'tracks',
      source_range: null,
      effects: [],
      markers: otioMarkers,
      enabled: true,
      children: tracks,
    },
  }

  return {
    otio: `${JSON.stringify(document, null, 2)}\n`,
    timeline: document,
    warnings,
    clipCount,
    trackCount: tracks.length,
  }
}

export default buildOtio
