// Timeline side of "Sync by sound". Pure functions:
//   planAudioSync()       selection -> reference + per-clip source ranges and
//                         lag search windows to send to the native worker.
//   buildAudioSyncRows()  worker results -> per-clip proposed moves.
//   buildAudioSyncApply() accepted rows -> start times, clips to mute, link.
// A "unit" is a clip together with the clips linked to it (a camera clip and
// its own audio), so a unit always moves as one piece.

export const AUDIO_SYNC_SEARCH_SECONDS = 60
export const AUDIO_SYNC_MIN_CONFIDENCE = 0.5
export const AUDIO_SYNC_MAX_RANGE_SECONDS = 600
export const AUDIO_SYNC_MAX_CLIPS = 9
const MIN_RANGE_SECONDS = 1

const linkKey = (clip) => (typeof clip?.linkGroupId === 'string' && clip.linkGroupId.trim()) ? `link:${clip.linkGroupId.trim()}` : `clip:${clip?.id}`

function clipTimeScale(clip) {
  const base = Number(clip.sourceTimeScale) > 0
    ? Number(clip.sourceTimeScale)
    : (clip.timelineFps && clip.sourceFps ? clip.timelineFps / clip.sourceFps : 1)
  const speed = Number(clip.speed) > 0 ? Number(clip.speed) : 1
  return base * speed
}

/** Why this clip cannot provide sound for syncing, or '' when it can. */
export function audioSyncClipProblem(clip, asset) {
  if (!clip || (clip.type !== 'audio' && clip.type !== 'video')) return 'not an audio or video clip'
  if (!asset) return 'its media is missing'
  if (asset.type === 'video' && asset.hasAudio === false) return 'it has no sound'
  if (clip.reverse) return 'it plays in reverse'
  if (clip.keyframes?.speed?.length) return 'it has a speed ramp'
  if (Math.abs(clipTimeScale(clip) - 1) > 1e-3) return 'its speed is changed'
  if (!Number.isFinite(clip.startTime) || !Number.isFinite(clip.duration) || clip.duration <= 0) return 'its timing is invalid'
  if (!Number.isFinite(Number(clip.trimStart ?? 0)) || Number(clip.trimStart ?? 0) < 0) return 'its trim is invalid'
  return ''
}

function sourceOf(asset, projectPath) {
  return {
    url: asset.url || '', absolutePath: asset.absolutePath || '', path: asset.path || '',
    projectPath: typeof projectPath === 'string' ? projectPath : '',
  }
}

/** Group the selection (plus linked clips) into units and pick a sound clip for each. */
export function collectAudioSyncUnits(clips = [], selectedClipIds = [], getAsset = () => null) {
  const selected = new Set(selectedClipIds)
  const selectedKeys = new Set(clips.filter((clip) => selected.has(clip.id)).map(linkKey))
  const groups = new Map()
  for (const clip of clips) {
    const key = linkKey(clip)
    if (!selectedKeys.has(key)) continue
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(clip)
  }
  const units = []
  const skipped = []
  for (const [key, members] of groups) {
    const hasVideo = members.some((clip) => clip.type === 'video')
    // Prefer the unit's own audio clip (it is what you hear), then the video.
    const candidates = [...members.filter((clip) => clip.type === 'audio'), ...members.filter((clip) => clip.type === 'video')]
    let soundClip = null
    let problem = 'no audio or video clip'
    for (const clip of candidates) {
      const reason = audioSyncClipProblem(clip, clip.assetId ? getAsset(clip.assetId) : null)
      if (!reason) { soundClip = clip; break }
      problem = reason
    }
    const name = (members.find((clip) => clip.type === 'video') || members[0])?.name || 'Clip'
    if (!soundClip) { skipped.push({ key, name, reason: problem }); continue }
    if (members.some((clip) => clip.type === 'compound')) { skipped.push({ key, name, reason: 'compound clips cannot be synced' }); continue }
    units.push({
      key, name, hasVideo, soundClip, asset: getAsset(soundClip.assetId),
      clipIds: members.map((clip) => clip.id),
      audioClipIds: members.filter((clip) => clip.type === 'audio').map((clip) => clip.id),
      startTime: soundClip.startTime, duration: soundClip.duration,
    })
  }
  return { units, skipped }
}

/** Reference = the longest unit with picture (ties: earliest); else the longest audio. */
export function pickAudioSyncReference(units) {
  return [...units].sort((a, b) => (Number(b.hasVideo) - Number(a.hasVideo))
    || (b.duration - a.duration) || (a.startTime - b.startTime))[0] || null
}

function rangeFor(unit, fromTime, toTime) {
  const clip = unit.soundClip
  const start = Math.max(fromTime, clip.startTime)
  const end = Math.min(toTime, clip.startTime + clip.duration, start + AUDIO_SYNC_MAX_RANGE_SECONDS)
  if (!(end - start >= MIN_RANGE_SECONDS)) return null
  const trimStart = Number(clip.trimStart) || 0
  return {
    timelineStart: start,
    startSeconds: trimStart + (start - clip.startTime),
    endSeconds: trimStart + (end - clip.startTime),
  }
}

/**
 * Build the native request. Throws a plain-language Error when the selection
 * cannot be synced at all.
 */
export function planAudioSync({ clips, selectedClipIds, getAsset, projectPath, searchSeconds = AUDIO_SYNC_SEARCH_SECONDS }) {
  const { units, skipped } = collectAudioSyncUnits(clips, selectedClipIds, getAsset)
  if (units.length < 2) {
    const why = skipped.length ? ` (${skipped.map((entry) => `${entry.name}: ${entry.reason}`).join('; ')})` : ''
    throw new Error(`Select at least two clips with sound to sync${why}.`)
  }
  if (units.length > AUDIO_SYNC_MAX_CLIPS) throw new Error(`Sync up to ${AUDIO_SYNC_MAX_CLIPS} clips at a time.`)
  const reference = pickAudioSyncReference(units)
  const others = units.filter((unit) => unit !== reference)
  const refClip = reference.soundClip
  const refEnd = refClip.startTime + refClip.duration

  // Reference audio: only the part any other clip could slide over.
  const reach = others.reduce((span, unit) => ({
    from: Math.min(span.from, unit.startTime - searchSeconds),
    to: Math.max(span.to, unit.startTime + unit.duration + searchSeconds),
  }), { from: Infinity, to: -Infinity })
  const referenceRange = rangeFor(reference, reach.from, reach.to)
  if (!referenceRange) throw new Error(`The other clips are more than ${searchSeconds} seconds away from "${reference.name}". Drag them roughly into place first.`)

  const planned = []
  for (const unit of others) {
    const range = rangeFor(unit, refClip.startTime - searchSeconds, refEnd + searchSeconds)
    if (!range) { skipped.push({ key: unit.key, name: unit.name, reason: `more than ${searchSeconds} seconds away from the reference` }); continue }
    // Lag = where this clip's analysed audio starts inside the reference's
    // analysed audio. Its current position is lag0; search around it.
    const lag0 = range.timelineStart - referenceRange.timelineStart
    planned.push({ unit, range, lag0 })
  }
  if (!planned.length) throw new Error(`No clip is within ${searchSeconds} seconds of "${reference.name}". Drag them roughly into place first.`)

  return {
    reference, referenceRange, others: planned, skipped, searchSeconds,
    request: {
      reference: { source: sourceOf(reference.asset, projectPath), startSeconds: referenceRange.startSeconds, endSeconds: referenceRange.endSeconds },
      others: planned.map(({ unit, range, lag0 }) => ({
        source: sourceOf(unit.asset, projectPath), startSeconds: range.startSeconds, endSeconds: range.endSeconds,
        minLagSeconds: lag0 - searchSeconds, maxLagSeconds: lag0 + searchSeconds,
      })),
    },
  }
}

/** Turn worker results into rows the dialog shows: how far each clip moves and how sure we are. */
export function buildAudioSyncRows(plan, results = [], { minConfidence = AUDIO_SYNC_MIN_CONFIDENCE } = {}) {
  return plan.others.map(({ unit, lag0 }, index) => {
    const result = results[index]
    const base = { key: unit.key, name: unit.name, clipIds: unit.clipIds, hasVideo: unit.hasVideo, audioClipIds: unit.audioClipIds }
    if (!result || result.success === false) {
      return { ...base, status: 'error', error: result?.error || 'Could not read this clip\'s sound.', deltaSeconds: 0, confidence: 0 }
    }
    if (!Number.isFinite(result.offsetSeconds)) {
      return { ...base, status: 'error', error: result.reason === 'silent' ? 'This clip is silent.' : 'No shared sound found.', deltaSeconds: 0, confidence: 0 }
    }
    const confidence = Number.isFinite(result.confidence) ? result.confidence : 0
    return {
      ...base,
      status: confidence >= minConfidence ? 'match' : 'unsure',
      deltaSeconds: result.offsetSeconds - lag0,
      confidence,
    }
  })
}

/**
 * Accepted rows -> one edit. Clips never go before 0: if a move would, every
 * synced clip (reference included) shifts right by the same amount.
 * muteCameraAudio disables the audio clips linked to camera clips, but only
 * when a separate audio-only recording is part of the sync.
 */
export function buildAudioSyncApply(plan, rows, { acceptedKeys, muteCameraAudio = false, linkClips = false, clips = [] } = {}) {
  const accepted = rows.filter((row) => acceptedKeys.has(row.key) && row.status !== 'error' && Number.isFinite(row.deltaSeconds))
  const startById = new Map(clips.map((clip) => [clip.id, clip.startTime]))
  const moves = []
  for (const row of accepted) {
    for (const id of row.clipIds) if (startById.has(id)) moves.push({ id, startTime: startById.get(id) + row.deltaSeconds })
  }
  const minStart = Math.min(0, ...moves.map((move) => move.startTime))
  if (minStart < 0) {
    for (const move of moves) move.startTime -= minStart
    // Everything else in the sync (the reference and any clip left in place)
    // shifts by the same amount, so unticked clips keep their rough position.
    const moved = new Set(moves.map((move) => move.id))
    const stayingUnits = [plan.reference, ...plan.others.map((entry) => entry.unit)]
    for (const unit of stayingUnits) {
      for (const id of unit.clipIds) {
        if (!moved.has(id) && startById.has(id)) { moved.add(id); moves.push({ id, startTime: startById.get(id) - minStart }) }
      }
    }
  }
  const syncedUnits = [plan.reference, ...plan.others.map((entry) => entry.unit).filter((unit) => accepted.some((row) => row.key === unit.key))]
  const hasSeparateAudio = syncedUnits.some((unit) => !unit.hasVideo)
  const disableClipIds = muteCameraAudio && hasSeparateAudio
    ? syncedUnits.filter((unit) => unit.hasVideo).flatMap((unit) => unit.audioClipIds)
    : []
  const linkClipIds = linkClips && syncedUnits.length >= 2 ? syncedUnits.flatMap((unit) => unit.clipIds) : []
  return { moves, disableClipIds, linkClipIds }
}

const timingKeys = ['id', 'assetId', 'trackId', 'startTime', 'duration', 'trimStart', 'trimEnd', 'sourceTimeScale', 'speed', 'reverse', 'linkGroupId']
/** Snapshot of the clips involved; analysis results only apply if it is unchanged. */
export function audioSyncTimingKey(clips, plan) {
  const ids = new Set([plan.reference, ...plan.others.map((entry) => entry.unit)].flatMap((unit) => unit.clipIds))
  return JSON.stringify(clips.filter((clip) => ids.has(clip.id)).map((clip) => timingKeys.map((key) => clip[key] ?? null)))
}
