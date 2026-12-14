// Shared, pure helpers for the frame-based interchange exporters (CMX3600 EDL
// and OpenTimelineIO). They turn a Drama Studio timeline into frame-accurate
// per-track item lists at the timeline rate, and collect a warning list for
// everything those formats cannot carry (compound clips, text, shapes, ...).
import { applySoloAsMute } from '../utils/audioTrackAudibility.js'
import { applyVideoSoloAsHidden } from '../utils/videoTrackVisibility.js'

export const DEFAULT_FPS = 24
export const MEDIA_CLIP_TYPES = new Set(['video', 'audio', 'image'])

const GENERATED_CLIP_LABELS = {
  text: 'text/title',
  shape: 'shape',
  adjustment: 'adjustment',
  captions: 'caption',
  solid: 'solid color',
}

export function safeNumber(value, fallback = 0) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

/**
 * Resolve a timeline rate. NTSC rates keep their exact 1001-based value so
 * frame counts do not drift; `nominal` is the integer counting base used by
 * timecode. Drop-frame is only meaningful for 29.97 and 59.94.
 */
export function resolveRate(value) {
  const fps = Math.max(1, safeNumber(value, DEFAULT_FPS))
  const ntsc = [[24, 23.976], [30, 29.97], [60, 59.94]].find(([nominal, approx]) => (
    Math.abs(fps - approx) < 0.01 || Math.abs(fps - (nominal * 1000) / 1001) < 0.001
  ))
  if (ntsc) {
    const nominal = ntsc[0]
    return { fps: (nominal * 1000) / 1001, nominal, ntsc: true, dropFrameCapable: nominal !== 24 }
  }
  const nominal = Math.max(1, Math.round(fps))
  return { fps: nominal, nominal, ntsc: false, dropFrameCapable: false }
}

export function secondsToFrames(seconds, rate) {
  return Math.max(0, Math.round(Math.max(0, safeNumber(seconds, 0)) * rate.fps))
}

function dropFramesPerMinute(rate) {
  return rate.nominal === 60 ? 4 : 2
}

const pad2 = (value) => String(value).padStart(2, '0')

/** Format a frame count as SMPTE timecode (`;` before frames when drop-frame). */
export function framesToTimecode(frames, rate, { dropFrame = false } = {}) {
  let total = Math.max(0, Math.round(safeNumber(frames, 0)))
  const base = rate.nominal
  const useDrop = dropFrame && rate.dropFrameCapable
  if (useDrop) {
    const drop = dropFramesPerMinute(rate)
    const framesPer10Minutes = base * 600 - drop * 9
    const framesPerMinute = base * 60 - drop
    const tens = Math.floor(total / framesPer10Minutes)
    const remainder = total % framesPer10Minutes
    total += drop * 9 * tens
    if (remainder > drop) total += drop * Math.floor((remainder - drop) / framesPerMinute)
  }
  const ff = total % base
  const totalSeconds = Math.floor(total / base)
  const ss = totalSeconds % 60
  const mm = Math.floor(totalSeconds / 60) % 60
  const hh = Math.floor(totalSeconds / 3600) % 24
  return `${pad2(hh)}:${pad2(mm)}:${pad2(ss)}${useDrop ? ';' : ':'}${pad2(ff)}`
}

/** Parse `HH:MM:SS:FF` (or `;FF`) back to a frame count at the given rate. */
export function timecodeToFrames(timecode, rate, { dropFrame = false } = {}) {
  const match = String(timecode || '').trim().match(/^(\d{1,2})[:;.](\d{2})[:;.](\d{2})[:;.](\d{2})$/)
  if (!match) return 0
  const [hh, mm, ss, ff] = match.slice(1).map(Number)
  const base = rate.nominal
  let frames = ((hh * 3600) + (mm * 60) + ss) * base + ff
  if (dropFrame && rate.dropFrameCapable) {
    const totalMinutes = hh * 60 + mm
    frames -= dropFramesPerMinute(rate) * (totalMinutes - Math.floor(totalMinutes / 10))
  }
  return frames
}

/** Source seconds consumed per timeline second (speed and source/timeline fps). */
export function getClipTimeScale(clip) {
  const sourceTimeScale = safeNumber(clip?.sourceTimeScale, 0)
  const fpsScale = clip?.timelineFps && clip?.sourceFps
    ? safeNumber(clip.timelineFps, 1) / safeNumber(clip.sourceFps, 1)
    : 1
  const speed = safeNumber(clip?.speed, 1)
  return Math.max(0.0001, (sourceTimeScale > 0 ? sourceTimeScale : fpsScale) * (speed > 0 ? speed : 1))
}

export function isCompoundClip(clip) {
  return clip?.type === 'compound' || Boolean(clip?.compound) || Boolean(clip?.compoundParentId)
}

export function getFileName(filePath) {
  return String(filePath || '').replace(/\\/g, '/').split('/').filter(Boolean).pop() || ''
}

export function isAbsolutePath(value) {
  const normalized = String(value || '').replace(/\\/g, '/')
  return /^[a-zA-Z]:\//.test(normalized) || normalized.startsWith('/') || normalized.startsWith('//')
}

function getTransitionContributions(transition) {
  const stored = transition?.contributions
  if (stored && Number.isFinite(Number(stored.clipA)) && Number.isFinite(Number(stored.clipB))) {
    return { clipA: Math.max(0, Number(stored.clipA)), clipB: Math.max(0, Number(stored.clipB)) }
  }
  const duration = Math.max(0, safeNumber(transition?.duration, 0))
  const split = transition?.split || transition?.settings?.split
  if (split && Number.isFinite(Number(split.clipA)) && Number.isFinite(Number(split.clipB))) {
    const a = Math.max(0, Number(split.clipA))
    const b = Math.max(0, Number(split.clipB))
    if (a + b > 0) return { clipA: duration * (a / (a + b)), clipB: duration * (b / (a + b)) }
  }
  const alignment = transition?.settings?.alignment || 'center'
  if (alignment === 'start') return { clipA: duration, clipB: 0 }
  if (alignment === 'end') return { clipA: 0, clipB: duration }
  return { clipA: duration / 2, clipB: duration / 2 }
}

// Labels for effect ids whose camel-case spelling does not read well. Others
// are spelled out from the id (`glslChromaKey` -> "Chroma Key").
const EFFECT_LABELS = {
  vhsDamage: 'VHS / Analog Damage',
  glslVhsLook: 'VHS Look',
}

export function describeEffectType(type) {
  const id = String(type || '').trim()
  if (!id) return 'Effect'
  if (EFFECT_LABELS[id]) return EFFECT_LABELS[id]
  const words = id.replace(/^glsl(?=[A-Z])/, '')
    .replace(/[-_]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .trim()
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : 'Effect'
}

/** Labels of the enabled clip effects (Chroma Key, Blur, ...) in stack order, de-duplicated. */
export function getClipEffectLabels(clip) {
  const effects = Array.isArray(clip?.effects) ? clip.effects : []
  const labels = []
  for (const effect of effects) {
    if (!effect || effect.enabled === false) continue
    const label = describeEffectType(effect.type)
    if (!labels.includes(label)) labels.push(label)
  }
  return labels
}

function describeClip(clip) {
  return `"${String(clip?.name || clip?.id || 'Untitled').trim() || 'Untitled'}"`
}

/**
 * "Clip effects are not carried over…" for the given interchange items (the
 * ones a format actually writes), or '' when none of them has an effect.
 */
export function describeClipEffectsWarning(items = []) {
  const effectNotes = []
  for (const item of items) {
    if (!item || item.skipped) continue
    const labels = getClipEffectLabels(item.clip)
    if (labels.length > 0) effectNotes.push(`${describeClip(item.clip)}: ${labels.join(', ')}`)
  }
  if (effectNotes.length === 0) return ''
  const shown = effectNotes.slice(0, 3).join('; ') + (effectNotes.length > 3 ? `; and ${effectNotes.length - 3} more` : '')
  const count = effectNotes.length
  return `Clip effects are not carried over on ${count} clip${count === 1 ? '' : 's'} (${shown}); the other editor shows ${count === 1 ? 'it' : 'them'} without the effect, so a keyed clip shows its full background.`
}

/**
 * Normalize a Drama Studio timeline for frame-based interchange.
 *
 * Returns tracks ordered bottom-to-top for video (V1 first) and A1-first for
 * audio. Each track lists its media items sorted by start frame, with the
 * between/edge transitions attached to the items they touch. Clips the
 * formats cannot carry are left out and reported in `warnings`; with
 * `keepUnsupported` they are still returned as `skipped` entries so OTIO can
 * hold their place with a gap.
 */
export function collectInterchangeTimeline({ timeline = {}, assets = [], rate, reportEffects = true }) {
  const warnings = []
  const clips = Array.isArray(timeline.clips) ? timeline.clips : []
  const rawTracks = Array.isArray(timeline.tracks) ? timeline.tracks : []
  const tracks = applyVideoSoloAsHidden(applySoloAsMute(rawTracks))
  const assetsById = new Map((Array.isArray(assets) ? assets : []).map((asset) => [asset?.id, asset]))
  const tracksById = new Map(tracks.map((track) => [track?.id, track]))

  const skippedByKind = new Map()
  const noteSkipped = (kind, clip) => {
    if (!skippedByKind.has(kind)) skippedByKind.set(kind, [])
    skippedByKind.get(kind).push(clip)
  }

  const itemsByTrack = new Map()
  const itemsByClipId = new Map()
  for (const clip of clips) {
    if (!clip) continue
    const track = tracksById.get(clip.trackId)
    if (!track) {
      warnings.push(`Clip ${describeClip(clip)} is not on a track and was left out.`)
      continue
    }
    const duration = safeNumber(clip.duration, 0)
    if (duration <= 0) continue
    const startFrame = secondsToFrames(clip.startTime, rate)
    const endFrame = Math.max(startFrame + 1, secondsToFrames(safeNumber(clip.startTime, 0) + duration, rate))
    if (!itemsByTrack.has(track.id)) itemsByTrack.set(track.id, [])

    let skipReason = ''
    if (isCompoundClip(clip)) {
      skipReason = 'compound'
    } else if (!MEDIA_CLIP_TYPES.has(clip.type)) {
      skipReason = clip.type || 'unknown'
    } else {
      const asset = assetsById.get(clip.assetId)
      if (!asset || !(asset.absolutePath || asset.path)) skipReason = 'missing-media'
    }
    if (skipReason) {
      noteSkipped(skipReason, clip)
      itemsByTrack.get(track.id).push({ clip, track, startFrame, endFrame, skipped: skipReason })
      continue
    }

    const asset = assetsById.get(clip.assetId)
    const scale = getClipTimeScale(clip)
    const item = {
      clip,
      asset,
      track,
      startFrame,
      endFrame,
      sourceInFrame: clip.type === 'image' ? 0 : secondsToFrames(safeNumber(clip.trimStart, 0), rate),
      scale,
      reverse: Boolean(clip.reverse),
      enabled: clip.enabled !== false,
      incoming: null,
      outgoing: null,
      fadeIn: null,
      fadeOut: null,
    }
    itemsByTrack.get(track.id).push(item)
    itemsByClipId.set(clip.id, item)
  }

  for (const [kind, list] of skippedByKind) {
    const names = list.slice(0, 3).map(describeClip).join(', ') + (list.length > 3 ? `, and ${list.length - 3} more` : '')
    const count = list.length
    const plural = count === 1 ? '' : 's'
    if (kind === 'compound') {
      warnings.push(`${count} compound clip${plural} (${names}) left out; export a rendered video for ${count === 1 ? 'it' : 'them'} instead.`)
    } else if (kind === 'missing-media') {
      warnings.push(`${count} clip${plural} without a media file left out (${names}).`)
    } else {
      const label = GENERATED_CLIP_LABELS[kind] || kind
      warnings.push(`${count} ${label} clip${plural} left out (${names}); they have no source media to reference.`)
    }
  }

  // Overlapping media on one track cannot be expressed: keep the earlier clip.
  for (const [trackId, list] of itemsByTrack) {
    list.sort((a, b) => a.startFrame - b.startFrame || String(a.clip.id).localeCompare(String(b.clip.id)))
    const kept = []
    for (const item of list) {
      const previous = kept[kept.length - 1]
      if (previous && item.startFrame < previous.endFrame) {
        if (!item.skipped) {
          warnings.push(`Clip ${describeClip(item.clip)} overlaps ${describeClip(previous.clip)} on track "${previous.track.name || trackId}" and was left out.`)
          itemsByClipId.delete(item.clip.id)
        }
        continue
      }
      kept.push(item)
    }
    itemsByTrack.set(trackId, kept)
  }

  // Clip effects (keying, blurs, looks, ...) have no portable form in EDL or
  // OTIO. Say so per clip: a keyed shot would otherwise arrive as a full
  // green-screen plate with no hint why. A format that leaves whole tracks
  // out (EDL) passes `reportEffects: false` and reports only the clips it
  // actually writes, via describeClipEffectsWarning.
  if (reportEffects) {
    const effectWarning = describeClipEffectsWarning([...itemsByTrack.values()].flat())
    if (effectWarning) warnings.push(effectWarning)
  }

  const transitionTypes = new Set()
  for (const transition of Array.isArray(timeline.transitions) ? timeline.transitions : []) {
    if (!transition) continue
    const type = String(transition.type || 'dissolve')
    if (transition.kind === 'edge') {
      const item = itemsByClipId.get(transition.clipId)
      if (!item) continue
      const frames = Math.max(1, Math.min(secondsToFrames(transition.duration, rate), item.endFrame - item.startFrame))
      const edge = { id: transition.id, type, frames }
      if (transition.edge === 'out') item.fadeOut = edge
      else item.fadeIn = edge
      transitionTypes.add(type)
      continue
    }
    const itemA = itemsByClipId.get(transition.clipAId)
    const itemB = itemsByClipId.get(transition.clipBId)
    if (!itemA || !itemB) continue
    if (itemA.track.id !== itemB.track.id || itemA.endFrame !== itemB.startFrame) {
      warnings.push(`Transition between ${describeClip(itemA.clip)} and ${describeClip(itemB.clip)} was exported as a cut because the clips do not meet.`)
      continue
    }
    const contributions = getTransitionContributions(transition)
    const inFrames = Math.min(secondsToFrames(contributions.clipA, rate), itemA.endFrame - itemA.startFrame - 1)
    const outFrames = Math.min(secondsToFrames(contributions.clipB, rate), itemB.endFrame - itemB.startFrame - 1)
    if (inFrames + outFrames <= 0) continue
    const link = { id: transition.id, type, inFrames: Math.max(0, inFrames), outFrames: Math.max(0, outFrames), from: itemA, to: itemB }
    itemA.outgoing = link
    itemB.incoming = link
    transitionTypes.add(type)
  }

  const orderTracks = (type) => {
    const list = tracks.filter((track) => track?.type === type)
    return type === 'video' ? list.slice().reverse() : list
  }
  const buildEntries = (type) => orderTracks(type).map((track, index) => ({
    track,
    label: `${type === 'video' ? 'V' : 'A'}${index + 1}`,
    enabled: type === 'video'
      ? track.visible !== false
      : track.muted !== true && track.visible !== false,
    items: itemsByTrack.get(track.id) || [],
  }))

  return {
    videoTracks: buildEntries('video'),
    audioTracks: buildEntries('audio'),
    transitionTypes,
    warnings,
  }
}
