import { isCompoundLocked, isCompoundCacheBusy } from './compoundDocument.mjs'
import { layerMovedClips } from './timelineLayers.mjs'

// Cut to beats: lay a run of clips end-to-end so every cut lands on a beat
// marker, and a read-only pacing summary (average shot vs beat interval).
//
// Planning is pure and read-only. Clips keep their order, only their tails are
// trimmed (stills may be held to the next beat), and a clip that would land on
// top of an unrelated clip goes to a free layer instead of overwriting it.
// Anything unsafe refuses the whole edit.

export const BEAT_MARKER_COLOR = '#38bdf8'
export const BEAT_MARKER_KIND = 'beat'
export const DEFAULT_LONG_SHOT_BEATS = 8

const finite = value => typeof value === 'number' && Number.isFinite(value)
const fail = (code, reason, extra = {}) => ({ ok: false, changed: false, code, reason, ...extra })
const linkId = clip => (typeof clip?.linkGroupId === 'string' && clip.linkGroupId.trim()) || null
const CUTTABLE_TYPES = new Set(['video', 'image', 'audio', 'text', 'shape', 'adjustment'])
const HOLDABLE_TYPES = new Set(['image', 'text', 'shape', 'adjustment'])
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`

/** Markers written by "Detect beats → markers" (tagged, or the legacy beat colour). */
export function isBeatMarker(marker) {
  if (!marker || !finite(Number(marker.time))) return false
  if (marker.kind === BEAT_MARKER_KIND) return true
  return String(marker.color || '').toLowerCase() === BEAT_MARKER_COLOR
}

/** Sorted, de-duplicated beat times (seconds) from the timeline's beat markers. */
export function getBeatTimes(markers = [], fps = 24) {
  const safeFps = finite(fps) && fps >= 1 ? fps : 24
  const frames = new Set()
  for (const marker of Array.isArray(markers) ? markers : []) {
    if (isBeatMarker(marker) && Number(marker.time) >= 0) frames.add(Math.round(Number(marker.time) * safeFps))
  }
  return [...frames].sort((a, b) => a - b).map(frame => frame / safeFps)
}

/** Median spacing between beats, or null when there are fewer than two. */
export function getBeatIntervalSeconds(beatTimes = []) {
  const times = (Array.isArray(beatTimes) ? beatTimes : []).filter(finite).sort((a, b) => a - b)
  const gaps = []
  for (let i = 1; i < times.length; i += 1) if (times[i] - times[i - 1] > 1e-6) gaps.push(times[i] - times[i - 1])
  if (!gaps.length) return null
  gaps.sort((a, b) => a - b)
  const mid = Math.floor(gaps.length / 2)
  return gaps.length % 2 ? gaps[mid] : (gaps[mid - 1] + gaps[mid]) / 2
}

const normalizeEvery = value => {
  const n = Math.round(Number(value))
  return Number.isFinite(n) && n >= 1 ? Math.min(n, 64) : 1
}
const normalizeBar = value => {
  const n = Math.round(Number(value))
  return Number.isFinite(n) && n >= 2 ? Math.min(n, 16) : 4
}

/**
 * The cut grid in frames. Downbeats are every `beatsPerBar`-th beat counted
 * from the first detected beat (beat detection has no bar phase of its own).
 * "Every N" counts from the first grid point at or after `anchorFrame`.
 * Only points strictly after the anchor are returned.
 */
export function buildBeatGridFrames(beatFrames = [], { anchorFrame = 0, everyNBeats = 1, downbeatsOnly = false, beatsPerBar = 4 } = {}) {
  const every = normalizeEvery(everyNBeats)
  const bar = normalizeBar(beatsPerBar)
  const beats = [...new Set(beatFrames.filter(finite))].sort((a, b) => a - b)
  const points = downbeatsOnly ? beats.filter((_, index) => index % bar === 0) : beats
  const first = points.findIndex(frame => frame >= anchorFrame)
  if (first < 0) return []
  const grid = []
  for (let i = first; i < points.length; i += every) if (points[i] > anchorFrame) grid.push(points[i])
  return grid
}

/** Resolve which clips take part: explicit ids, or a track (optionally a time range). */
function selectTargets({ clips, tracks, clipIds, trackId, startSeconds, endSeconds }) {
  const byId = new Map(clips.map(clip => [clip.id, clip]))
  if (Array.isArray(clipIds) && clipIds.length) {
    const picked = [...new Set(clipIds)].map(id => byId.get(id)).filter(Boolean)
    if (!picked.length) return fail('no-clips', 'None of the chosen clips are on the timeline.')
    // A selection usually includes linked sound; keep the clips of one track
    // and let their partners follow.
    const trackIds = [...new Set(picked.map(clip => clip.trackId))]
    const pickedIds = new Set(picked.map(clip => clip.id))
    const trackOrder = new Map(tracks.map((track, index) => [track.id, index]))
    const prefer = [...trackIds].sort((a, b) => {
      const typeRank = id => (tracks.find(track => track.id === id)?.type === 'video' ? 0 : 1)
      return typeRank(a) - typeRank(b) || (trackOrder.get(b) ?? -1) - (trackOrder.get(a) ?? -1)
    })
    for (const candidate of prefer) {
      const onTrack = picked.filter(clip => clip.trackId === candidate)
      const groups = new Set(onTrack.map(linkId).filter(Boolean))
      const rest = picked.filter(clip => clip.trackId !== candidate)
      if (rest.every(clip => linkId(clip) && groups.has(linkId(clip)))) {
        return { ok: true, trackId: candidate, targets: onTrack, pickedIds }
      }
    }
    return fail('multiple-tracks', 'Pick clips on one track (their linked sound may come along). Cut to beats lays one track at a time.')
  }
  const track = tracks.find(item => item?.id === trackId)
  if (!track) return fail('invalid-track', trackId ? `Track "${trackId}" was not found.` : 'Select clips or choose a track first.')
  const from = finite(Number(startSeconds)) ? Number(startSeconds) : -Infinity
  const to = finite(Number(endSeconds)) ? Number(endSeconds) : Infinity
  const targets = clips.filter(clip => clip.trackId === track.id && clip.startTime >= from - 1e-6 && clip.startTime < to - 1e-6)
  return { ok: true, trackId: track.id, targets, pickedIds: new Set(targets.map(clip => clip.id)) }
}

/**
 * Plan "cut to beats". Returns { ok, changed, clips, tracks, shots, ... } or a
 * refusal { ok: false, code, reason }. `beatTimes` (timeline seconds) overrides
 * the beat markers when given.
 */
export function planCutToBeats({
  clips, tracks, transitions = [], markers = [], beatTimes, fps = 24,
  clipIds, trackId, startSeconds, endSeconds,
  everyNBeats = 1, downbeatsOnly = false, beatsPerBar = 4,
} = {}) {
  if (!Array.isArray(clips) || !Array.isArray(tracks) || !Array.isArray(transitions) || !finite(fps) || fps < 1) {
    return fail('invalid-input', 'The timeline could not be read.')
  }
  const frame = time => Math.round(time * fps)
  const beats = Array.isArray(beatTimes)
    ? [...new Set(beatTimes.map(Number).filter(time => finite(time) && time >= 0).map(frame))].sort((a, b) => a - b)
    : getBeatTimes(markers, fps).map(frame)
  if (beats.length < 2) {
    return fail('no-beats', 'No beat markers yet. Right-click the music clip and choose "Detect beats → markers" first.')
  }

  const selection = selectTargets({ clips, tracks, clipIds, trackId, startSeconds, endSeconds })
  if (!selection.ok) return selection
  const track = tracks.find(item => item.id === selection.trackId)
  const targets = selection.targets
    .filter(clip => finite(clip.startTime) && finite(clip.duration) && clip.duration > 0)
    .sort((a, b) => a.startTime - b.startTime || String(a.id).localeCompare(String(b.id)))
  if (!targets.length) return fail('no-clips', `There are no clips to cut on "${track?.name || selection.trackId}".`)
  if (isCompoundLocked(track)) return fail('locked-track', `Unlock "${track.name || track.id}" first; nothing was changed.`)

  const trackById = new Map(tracks.map(item => [item.id, item]))
  const targetIds = new Set(targets.map(clip => clip.id))
  const partnersOf = new Map()
  for (const clip of targets) {
    if (!CUTTABLE_TYPES.has(clip.type)) return fail('unsupported-clip', `"${clip.name || clip.id}" (${clip.type || 'clip'}) cannot be cut to beats.`)
    if (clip.reverse) return fail('reversed-clip', `"${clip.name || clip.id}" plays reversed. Cut to beats only trims forward clips.`)
    if (clip.keyframes?.speed?.length) return fail('speed-ramp', `"${clip.name || clip.id}" has a speed ramp. Remove it first; nothing was changed.`)
    const group = linkId(clip)
    const partners = group ? clips.filter(other => other.id !== clip.id && !targetIds.has(other.id) && linkId(other) === group) : []
    for (const partner of partners) {
      if (frame(partner.startTime) !== frame(clip.startTime) || frame(partner.duration) !== frame(clip.duration)) {
        return fail('split-link', `"${clip.name || clip.id}" is linked to a clip with different timing. Unlink it first; nothing was changed.`)
      }
      if (partner.reverse || partner.keyframes?.speed?.length) {
        return fail('speed-ramp', `The clip linked to "${clip.name || clip.id}" is reversed or speed-ramped. Unlink it first.`)
      }
    }
    partnersOf.set(clip.id, partners)
  }
  const participants = targets.flatMap(clip => [clip, ...partnersOf.get(clip.id)])
  for (const clip of participants) {
    if (isCompoundLocked(clip) || isCompoundLocked(trackById.get(clip.trackId))) {
      return fail('locked-participant', `"${clip.name || clip.id}" or its track is locked. Unlock it first; nothing was changed.`)
    }
    if (isCompoundCacheBusy(clip)) return fail('busy-participant', 'Wait for clip render jobs to finish before cutting to beats.')
  }
  const participantIds = new Set(participants.map(clip => clip.id))
  for (const transition of transitions) {
    const refs = [transition?.clipId, transition?.clipAId, transition?.clipBId].filter(Boolean)
    if (refs.some(id => participantIds.has(id))) {
      return fail('has-transitions', 'Some of these clips have transitions. Remove them first, cut to beats, then add transitions back.')
    }
  }

  const anchor = frame(targets[0].startTime)
  const grid = buildBeatGridFrames(beats, { anchorFrame: anchor, everyNBeats, downbeatsOnly, beatsPerBar })
  if (!grid.length) return fail('no-beats-after', 'There are no beats after the first clip. Move the clips under the music or detect beats on it.')
  const intervalFrames = Math.round((getBeatIntervalSeconds(grid) ?? (grid[0] - anchor)) * 1e6) / 1e6

  const layout = new Map()
  const shots = []
  let cursor = anchor
  for (const clip of targets) {
    const start = cursor
    const length = Math.max(1, frame(clip.duration))
    const maxEnd = start + length
    const inside = grid.filter(point => point > start && point <= maxEnd)
    const next = grid.find(point => point > start)
    const canHold = [clip, ...partnersOf.get(clip.id)].every(item => HOLDABLE_TYPES.has(item.type))
    let end, status
    if (inside.length) { end = inside[inside.length - 1]; status = end < maxEnd ? 'trimmed' : 'on-beat' }
    else if (next == null) { end = maxEnd; status = 'past-beats' }
    else if (canHold) { end = next; status = 'held' }
    else { end = maxEnd; status = 'short' }
    layout.set(clip.id, { start, end })
    for (const partner of partnersOf.get(clip.id)) layout.set(partner.id, { start, end })
    shots.push({
      clipId: clip.id, name: clip.name || clip.id, status,
      startTime: start / fps, duration: (end - start) / fps,
      previousStartTime: clip.startTime, previousDuration: clip.duration,
      trimmedSeconds: Math.max(0, maxEnd - end) / fps,
      beats: intervalFrames > 0 ? Math.round(((end - start) / intervalFrames) * 100) / 100 : null,
    })
    // A clip too short for one interval keeps its length; the next clip waits
    // for the next beat so its cut is still on the music.
    cursor = status === 'short' ? (grid.find(point => point >= end) ?? end) : end
  }

  let changed = false
  const nextClips = clips.map(clip => {
    const placement = layout.get(clip.id)
    if (!placement) return clip
    const startTime = placement.start / fps
    const duration = (placement.end - placement.start) / fps
    if (frame(clip.startTime) === placement.start && frame(clip.duration) === placement.end - placement.start) return clip
    changed = true
    const next = { ...clip, startTime, duration }
    const trimStart = Number(clip.trimStart) || 0
    if (clip.trimEnd != null && finite(Number(clip.trimEnd)) && clip.duration > 0) {
      const scale = (Number(clip.trimEnd) - trimStart) / clip.duration
      if (finite(scale) && scale > 0) next.trimEnd = trimStart + duration * scale
    }
    return next
  })

  const counts = shots.reduce((all, shot) => ({ ...all, [shot.status]: (all[shot.status] || 0) + 1 }), {})
  const summary = {
    track: { id: track.id, name: track.name, type: track.type },
    beatIntervalSeconds: intervalFrames / fps,
    gridCount: grid.length,
    everyNBeats: normalizeEvery(everyNBeats),
    downbeatsOnly: Boolean(downbeatsOnly),
    beatsPerBar: normalizeBar(beatsPerBar),
    shots,
    counts,
    trimmedSeconds: shots.reduce((sum, shot) => sum + Math.round(shot.trimmedSeconds * fps), 0) / fps,
  }
  if (!changed) return { ok: true, changed: false, ...summary, relocated: [], reason: 'These clips already cut on the beat.' }

  const movedClipIds = [...layout.keys()].filter(id => nextClips.find(clip => clip.id === id) !== clips.find(clip => clip.id === id))
  const layered = layerMovedClips({ tracks, clips: nextClips, movedClipIds })
  if (layered.unresolvedIds.length) {
    return fail('collision', 'Some clips would land on top of others and no free layer was found. Nothing was changed.')
  }
  return {
    ok: true,
    changed: true,
    clips: layered.clips,
    tracks: layered.tracks,
    createdTracks: layered.createdTracks,
    relocated: layered.relocated,
    movedClipIds,
    ...summary,
  }
}

/**
 * Pacing hints for one picture track: average shot length vs the beat
 * interval, and the shots that run long (more than `longShotBeats` beats, or
 * more than `longShotSeconds` when there are no beat markers).
 */
export function analyzePacing({
  clips = [], tracks = [], markers = [], beatTimes, fps = 24, trackId,
  longShotBeats = DEFAULT_LONG_SHOT_BEATS, longShotSeconds = 6,
} = {}) {
  const safeFps = finite(fps) && fps >= 1 ? fps : 24
  const pictureTracks = tracks.filter(track => track?.type === 'video' && track.role !== 'captions')
  const track = trackId
    ? tracks.find(item => item?.id === trackId)
    : [...pictureTracks].reverse().find(item => clips.some(clip => clip.trackId === item.id && clip.type !== 'captions'))
  const beats = Array.isArray(beatTimes) ? beatTimes.filter(finite).sort((a, b) => a - b) : getBeatTimes(markers, safeFps)
  const beatIntervalSeconds = getBeatIntervalSeconds(beats)
  const shotsOnTrack = track
    ? clips.filter(clip => clip?.trackId === track.id && clip.type !== 'captions' && finite(clip.duration) && clip.duration > 0)
      .sort((a, b) => a.startTime - b.startTime)
    : []
  const total = shotsOnTrack.reduce((sum, clip) => sum + clip.duration, 0)
  const averageShotSeconds = shotsOnTrack.length ? total / shotsOnTrack.length : null
  const limit = beatIntervalSeconds ? beatIntervalSeconds * Math.max(1, Number(longShotBeats) || DEFAULT_LONG_SHOT_BEATS) : Math.max(0.5, Number(longShotSeconds) || 6)
  const longShots = shotsOnTrack
    .filter(clip => clip.duration > limit + 1e-6)
    .map(clip => ({
      clipId: clip.id, name: clip.name || clip.id, startTime: clip.startTime, duration: clip.duration,
      beats: beatIntervalSeconds ? Math.round((clip.duration / beatIntervalSeconds) * 10) / 10 : null,
    }))
  const averageShotBeats = beatIntervalSeconds && averageShotSeconds ? averageShotSeconds / beatIntervalSeconds : null
  let hint
  if (!track || !shotsOnTrack.length) hint = 'Add shots to a video track to see pacing.'
  else if (!beatIntervalSeconds) hint = `Average shot ${averageShotSeconds.toFixed(1)}s. Detect beats on the music to compare with the beat.`
  else {
    hint = `Average shot ${averageShotSeconds.toFixed(1)}s ≈ ${averageShotBeats.toFixed(1)} beats (beat every ${beatIntervalSeconds.toFixed(2)}s).`
    if (longShots.length) hint += ` ${plural(longShots.length, 'shot')} run${longShots.length === 1 ? 's' : ''} longer than ${Math.round(limit / beatIntervalSeconds)} beats.`
  }
  return {
    track: track ? { id: track.id, name: track.name, type: track.type } : null,
    shotCount: shotsOnTrack.length,
    averageShotSeconds,
    beatIntervalSeconds,
    bpm: beatIntervalSeconds ? Math.round(60 / beatIntervalSeconds) : null,
    averageShotBeats,
    longShotLimitSeconds: limit,
    longShots,
    hint,
  }
}

/** One-line description of a cut-to-beats plan, for previews and notices. */
export function describeCutToBeatsPlan(plan) {
  if (!plan?.ok) return plan?.reason || 'Cut to beats is not available.'
  if (!plan.changed) return plan.reason
  const counts = plan.counts || {}
  const grid = plan.downbeatsOnly
    ? `every ${plan.everyNBeats === 1 ? 'bar' : `${plan.everyNBeats} bars`}`
    : `every ${plan.everyNBeats === 1 ? 'beat' : `${plan.everyNBeats} beats`}`
  const parts = [`${plural(plan.shots.length, 'clip')} cut ${grid} on "${plan.track.name || plan.track.id}"`]
  if (plan.trimmedSeconds > 0) parts.push(`${plan.trimmedSeconds.toFixed(2)}s trimmed from tails`)
  if (counts.held) parts.push(`${plural(counts.held, 'still')} held to the next beat`)
  if (counts.short) parts.push(`${plural(counts.short, 'clip')} shorter than the beat (a small gap follows)`)
  if (counts['past-beats']) parts.push(`${plural(counts['past-beats'], 'clip')} past the last beat kept as is`)
  if (plan.relocated?.length) parts.push(`${plural(plan.relocated.length, 'clip')} moved to a free layer instead of covering other clips`)
  return `${parts.join('; ')}.`
}

/**
 * The clips "Cut to beats" should use from a timeline selection: when the
 * selection mixes picture with music, drop the unlinked audio (it is the beat
 * source, not a shot). Linked sound stays so it follows its picture.
 */
export function pickCutToBeatsSelection(clips = [], selectedIds = []) {
  const wanted = new Set(Array.isArray(selectedIds) ? selectedIds : [])
  const selected = (Array.isArray(clips) ? clips : []).filter(clip => clip && wanted.has(clip.id))
  const picture = selected.filter(clip => clip.type !== 'audio' && clip.type !== 'captions')
  if (!picture.length) return selected.filter(clip => clip.type !== 'captions').map(clip => clip.id)
  const groups = new Set(picture.map(linkId).filter(Boolean))
  return selected
    .filter(clip => clip.type !== 'captions' && (clip.type !== 'audio' || (linkId(clip) && groups.has(linkId(clip)))))
    .map(clip => clip.id)
}
