// Map detected shot cuts (source seconds) onto timeline clips, then add
// markers or razor the clips at those cuts. Planning is pure; applying goes
// through the timeline store's own actions with one history checkpoint, so a
// whole "split at shots" is a single Undo.
import { getSafeTimelineFps, quantizeTimeToFrame } from './timelineFrames.js'
import { buildAudioClipSplitState } from './audioClipSplit.js'

export const SHOT_MARKER_COLOR = '#687323'
const EPSILON = 1e-6

const positive = (value, fallback) => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : fallback)
const isSyncLocked = (clip) => clip?.lockMode === 'sync' && clip?.syncLock?.mode === 'sync'
const groupOf = (clip) => (typeof clip?.linkGroupId === 'string' && clip.linkGroupId.trim() ? clip.linkGroupId : '')

/** Seconds of source media per second of timeline for a clip. */
export function getClipTimeScale(clip) {
  const base = positive(clip?.sourceTimeScale, (
    positive(clip?.timelineFps, null) && positive(clip?.sourceFps, null)
      ? Number(clip.timelineFps) / Number(clip.sourceFps) : 1
  ))
  return base * positive(clip?.speed, 1)
}

/** Why a clip cannot take shot cuts, or null when it can. */
export function getShotClipBlocker(clip, track) {
  if (!clip) return 'This clip is no longer on the timeline.'
  if (clip.type !== 'video' && clip.type !== 'audio') return 'Shots can only be found in video clips.'
  if (!clip.assetId) return 'This clip has no source media.'
  if (clip.reverse === true) return 'This clip plays in reverse. Turn reverse off to split it at shots.'
  if ((clip.keyframes?.speed?.length || 0) > 0) return 'This clip has a speed ramp. Remove the ramp to split it at shots.'
  if (track?.locked || clip.locked) return 'This clip is on a locked track.'
  if (isSyncLocked(clip)) return 'This clip is sync-locked.'
  return null
}

/**
 * Timeline times (frame-snapped, ascending) where source cut times fall
 * inside the clip's trimmed range. Cuts within a frame of either edge are
 * dropped: they would only shave a frame off the clip.
 */
export function mapSourceCutsToClipTimes(clip, sourceCuts, fps) {
  if (!clip) return []
  const safeFps = getSafeTimelineFps(fps)
  const frame = 1 / safeFps
  const start = Number(clip.startTime) || 0
  const duration = Number(clip.duration) || 0
  const scale = getClipTimeScale(clip)
  const trimStart = Number(clip.trimStart) || 0
  const trimEnd = Number.isFinite(Number(clip.trimEnd)) ? Number(clip.trimEnd) : trimStart + duration * scale
  const times = []
  for (const cut of Array.isArray(sourceCuts) ? sourceCuts : []) {
    const source = Number(cut?.time ?? cut)
    if (!Number.isFinite(source) || source <= trimStart + EPSILON || source >= trimEnd - EPSILON) continue
    const time = quantizeTimeToFrame(start + (source - trimStart) / scale, safeFps)
    if (time < start + frame - EPSILON || time > start + duration - frame + EPSILON) continue
    if (times.length && Math.abs(times[times.length - 1] - time) < EPSILON) continue
    times.push(time)
  }
  return times.sort((a, b) => a - b).filter((time, index, list) => index === 0 || time - list[index - 1] > EPSILON)
}

/**
 * Plan splitting one clip (and its linked picture/sound partners) at shots.
 * Returns { ok, times, memberIds, reason }.
 */
export function planShotSplit(state, clipId, sourceCuts) {
  const clips = state?.clips || []
  const tracksById = new Map((state?.tracks || []).map((track) => [track.id, track]))
  const clip = clips.find((candidate) => candidate.id === clipId)
  const blocker = getShotClipBlocker(clip, clip ? tracksById.get(clip.trackId) : null)
  if (blocker) return { ok: false, reason: blocker, clipId, times: [], memberIds: [] }
  const times = mapSourceCutsToClipTimes(clip, sourceCuts, state?.timelineFps)
  if (!times.length) return { ok: false, reason: 'No shot changes fall inside this clip.', clipId, times, memberIds: [] }
  const group = groupOf(clip)
  const partners = group
    ? clips.filter((candidate) => candidate.id !== clip.id && groupOf(candidate) === group
      && !getShotClipBlocker(candidate, tracksById.get(candidate.trackId)))
    : []
  return { ok: true, clipId, times, memberIds: [clip.id, ...partners.map((partner) => partner.id)] }
}

/** Marker entries (timeline seconds) for cuts across the given clips. */
export function planShotMarkers(state, clipIds, sourceCuts, { label = 'Shot' } = {}) {
  const clips = state?.clips || []
  const seen = new Set()
  const markers = []
  for (const clipId of clipIds || []) {
    const clip = clips.find((candidate) => candidate.id === clipId)
    if (!clip || clip.reverse === true || (clip.keyframes?.speed?.length || 0) > 0) continue
    for (const time of mapSourceCutsToClipTimes(clip, sourceCuts, state?.timelineFps)) {
      const key = time.toFixed(6)
      if (seen.has(key)) continue
      seen.add(key)
      markers.push({ time, label, color: SHOT_MARKER_COLOR })
    }
  }
  return markers.sort((a, b) => a.time - b.time)
}

// The Timeline razor for a media clip, with speed kept on the right piece.
function razorMediaClip(store, clip, splitPosition, asset, track, fps) {
  const api = store.getState()
  const splitTime = splitPosition - clip.startTime
  const remainder = clip.duration - splitTime
  api.resizeClip(clip.id, splitTime)
  const audioSplitState = buildAudioClipSplitState(clip, track, asset, { left: splitTime, right: remainder })
  if (audioSplitState) {
    store.setState((current) => ({
      clips: current.clips.map((candidate) => (candidate.id === clip.id ? { ...candidate, ...audioSplitState.leftClipUpdates } : candidate)),
    }))
  }
  const scale = getClipTimeScale(clip)
  const sourceAtCut = (Number(clip.trimStart) || 0) + splitTime * scale
  return store.getState().addClip(clip.trackId, audioSplitState?.asset || asset, splitPosition, fps, {
    duration: remainder,
    trimStart: sourceAtCut,
    trimEnd: sourceAtCut + remainder * scale,
    enabled: clip.enabled !== false,
    transform: clip.transform,
    effects: clip.effects,
    frameSampling: clip.type === 'video' ? clip.frameSampling : undefined,
    sourceTimeScale: scale / positive(clip.speed, 1),
    speed: positive(clip.speed, 1),
    ...(positive(clip.sourceFps, null) ? { sourceFps: Number(clip.sourceFps) } : {}),
    ...(positive(clip.timelineFps, null) ? { timelineFps: Number(clip.timelineFps) } : {}),
    ...(audioSplitState?.rightClipOptions || {}),
    selectAfterAdd: false,
    saveHistory: false,
  })
}

/**
 * Apply a planShotSplit result. `store` is the timeline store (getState /
 * setState); `getAsset(id)` returns the clip's asset. One history checkpoint
 * for every cut. Linked pieces between the same two cuts stay linked to each
 * other. Returns { ok, pieceIds, reason }.
 */
export function applyShotSplit(store, plan, getAsset, { saveHistory = true } = {}) {
  if (!plan?.ok || !plan.times?.length) return { ok: false, reason: plan?.reason || 'Nothing to split.', pieceIds: [] }
  const state = store.getState()
  const tracksById = new Map((state.tracks || []).map((track) => [track.id, track]))
  const fps = getSafeTimelineFps(state.timelineFps)
  const members = plan.memberIds.map((id) => state.clips.find((clip) => clip.id === id)).filter(Boolean)
  if (!members.length) return { ok: false, reason: 'This clip is no longer on the timeline.', pieceIds: [] }
  for (const member of members) {
    if (!getAsset(member.assetId)) return { ok: false, reason: `“${member.name || member.id}” has no loadable media.`, pieceIds: [] }
  }

  if (saveHistory) state.saveToHistory()
  const pieceIds = []
  const relink = []
  const stamp = Date.now().toString(36)
  for (const member of members) {
    const group = groupOf(member)
    let current = member
    const memberPieces = [member.id]
    for (const time of plan.times) {
      const live = store.getState().clips.find((clip) => clip.id === current.id)
      if (!live || time <= live.startTime + EPSILON || time >= live.startTime + live.duration - EPSILON) continue
      const right = razorMediaClip(store, live, time, getAsset(live.assetId), tracksById.get(live.trackId), fps)
      if (!right?.id) break
      memberPieces.push(right.id)
      // Pieces that start at the same cut belong together.
      if (group) relink.push({ id: right.id, linkGroupId: `${group}-shot-${stamp}-${plan.times.indexOf(time) + 1}` })
      current = right
    }
    pieceIds.push(...memberPieces)
  }
  if (relink.length) {
    const byId = new Map(relink.map((entry) => [entry.id, entry.linkGroupId]))
    store.setState((current) => ({
      clips: current.clips.map((clip) => (byId.has(clip.id) ? { ...clip, linkGroupId: byId.get(clip.id) } : clip)),
    }))
  }
  return { ok: pieceIds.length > members.length, pieceIds, reason: pieceIds.length > members.length ? '' : 'No cuts could be made.' }
}

/**
 * Split several clips at the same source cuts as one Undo step. Linked
 * partners are split with their clip and not again on their own. Returns
 * { ok, splitClipIds, pieceIds, skipped: [{ clipId, reason }] }.
 */
export function applyShotSplitToClips(store, clipIds, sourceCuts, getAsset) {
  const handled = new Set()
  const plans = []
  const skipped = []
  for (const clipId of clipIds || []) {
    if (handled.has(clipId)) continue
    const plan = planShotSplit(store.getState(), clipId, sourceCuts)
    if (!plan.ok) { skipped.push({ clipId, reason: plan.reason }); continue }
    plan.memberIds.forEach((id) => handled.add(id))
    plans.push(plan)
  }
  if (!plans.length) {
    return { ok: false, splitClipIds: [], pieceIds: [], skipped, reason: skipped[0]?.reason || 'No shot changes fall inside these clips.' }
  }
  store.getState().saveToHistory()
  const pieceIds = []
  const splitClipIds = []
  for (const plan of plans) {
    const result = applyShotSplit(store, plan, getAsset, { saveHistory: false })
    if (result.ok) { splitClipIds.push(plan.clipId); pieceIds.push(...result.pieceIds) } else skipped.push({ clipId: plan.clipId, reason: result.reason })
  }
  return { ok: splitClipIds.length > 0, splitClipIds, pieceIds, skipped, reason: splitClipIds.length ? '' : (skipped[0]?.reason || 'No cuts could be made.') }
}
