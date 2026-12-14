import { isCompoundLocked, isCompoundCacheBusy } from './compoundDocument.mjs'

// Cut time ranges out of ONE clip (and its linked partners) and ripple what
// follows on the same tracks: the shared range cutter behind "Remove fillers
// and silences" and transcript-based editing. Each kept stretch becomes its
// own clip piece with the source trim moved to match, so the picture, the
// linked sound and the captions stay in sync. Planning is read-only and
// refuses the whole edit (moving nothing) when anything is unsafe.

const EPSILON = 1e-6
const finite = value => typeof value === 'number' && Number.isFinite(value)
const fail = (code, reason, extra = {}) => ({ ok: false, changed: false, code, reason, ...extra })
const linkId = clip => (typeof clip?.linkGroupId === 'string' && clip.linkGroupId.trim()) || null
const absoluteTransitionFields = ['startTime', 'endTime', 'editPoint', 'originalClipAStart', 'originalClipAEnd', 'originalClipBStart', 'originalClipBEnd']
const CUTTABLE_TYPES = new Set(['video', 'audio'])
const CACHE_FIELDS = ['cacheUrl', 'cachePath', 'cacheKind', 'cacheSignature']

/** Same rule as the timeline store: source seconds per timeline second. */
export function getClipTimeScale(clip) {
  if (!clip) return 1
  const baseScale = Number(clip.sourceTimeScale)
    || (clip.timelineFps && clip.sourceFps ? clip.timelineFps / clip.sourceFps : 1)
  const speed = Number(clip.speed)
  return (finite(baseScale) && baseScale > 0 ? baseScale : 1) * (finite(speed) && speed > 0 ? speed : 1)
}

/** Sort, clamp and merge [{start, end}] ranges (seconds). Touching ranges join. */
export function mergeTimeRanges(ranges = [], { gapSeconds = 0 } = {}) {
  const list = (Array.isArray(ranges) ? ranges : [])
    .map(range => ({ start: Number(range?.start), end: Number(range?.end) }))
    .filter(range => finite(range.start) && finite(range.end) && range.end - range.start > EPSILON)
    .sort((a, b) => a.start - b.start)
  const merged = []
  for (const range of list) {
    const last = merged[merged.length - 1]
    if (last && range.start <= last.end + gapSeconds + EPSILON) last.end = Math.max(last.end, range.end)
    else merged.push({ ...range })
  }
  return merged
}

/** Seconds removed before `time`; a time inside a removed range lands on its start. */
export function mapTimeThroughCuts(time, ranges = []) {
  let removed = 0
  for (const range of ranges) {
    if (time >= range.end - EPSILON) removed += range.end - range.start
    else if (time > range.start) return range.start - removed
    else break
  }
  return time - removed
}

const overlapsCut = (start, end, ranges) => ranges.some(range => start < range.end - EPSILON && end > range.start + EPSILON)

const wordTextOf = word => String(word?.text ?? word?.word ?? '').trim()
const tokenKey = text => String(text || '').toLowerCase().replace(/[^\p{L}\p{N}']+/gu, '')

// Drop the cut words' tokens from a cue's text, in order, so a creator's own
// wording and punctuation elsewhere in the line survive. Tokens that no
// longer match (the creator retyped the line) are left alone.
function removeWordTokens(text, droppedWords) {
  const tokens = String(text || '').split(/\s+/).filter(Boolean)
  let cursor = 0
  let removedFirst = false
  for (const word of droppedWords) {
    const key = tokenKey(wordTextOf(word))
    if (!key) continue
    const index = tokens.findIndex((token, i) => i >= cursor && tokenKey(token) === key)
    if (index === -1) continue
    if (index === 0) removedFirst = /^\p{Lu}/u.test(tokens[0])
    tokens.splice(index, 1)
    cursor = index
  }
  if (removedFirst && tokens.length) tokens[0] = tokens[0].charAt(0).toUpperCase() + tokens[0].slice(1)
  return tokens.join(' ')
}

/**
 * Re-time live captions through the cuts: cues and words inside a removed
 * range disappear, later ones move left by what was removed before them.
 * A word counts as removed when at least half of it lies inside the cuts
 * (filler cuts keep a short handle of air, so they never cover the whole
 * word). Cue text is rebuilt from the surviving words when a cue lost some.
 * Cues without their own word list (the local engine keeps its words in
 * captions.workspace.words) borrow the workspace words that fall inside them,
 * and lose just the removed words' text.
 * `dropWordSpans` (timeline seconds, like `ranges`): words a filler cut
 * removes. Such a word is dropped whenever a cut touches it, even when the
 * handles leave less than half of it inside the cut.
 */
export function shiftCaptionsThroughCuts(captions, ranges, clipStart = 0, { dropWordSpans = [] } = {}) {
  if (!captions || typeof captions !== 'object' || !ranges.length) return captions
  const local = ranges.map(range => ({ start: range.start - clipStart, end: range.end - clipStart }))
  const coveredSeconds = (start, end) => local.reduce((sum, range) => sum + Math.max(0, Math.min(end, range.end) - Math.max(start, range.start)), 0)
  const dropSpans = (Array.isArray(dropWordSpans) ? dropWordSpans : [])
    .map(span => ({ start: Number(span?.start) - clipStart, end: Number(span?.end) - clipStart }))
    .filter(span => finite(span.start) && finite(span.end) && span.end > span.start)
  // The same word as a filler span: they overlap by at least half of the
  // shorter of the two (the spans come from these caption words).
  const isDroppedFiller = (start, end) => dropSpans.some(span => {
    const overlap = Math.min(end, span.end) - Math.max(start, span.start)
    return overlap > EPSILON && overlap >= Math.min(end - start, span.end - span.start) * 0.5 - EPSILON
  })
  const mapWords = (words) => {
    if (!Array.isArray(words)) return { words, dropped: false, droppedWords: [] }
    const droppedWords = []
    const next = []
    for (const word of words) {
      const start = Number(word?.start), end = Number(word?.end)
      if (!finite(start) || !finite(end)) { next.push(word); continue }
      const mappedStart = mapTimeThroughCuts(start, local)
      const mappedEnd = mapTimeThroughCuts(end, local)
      const length = end - start
      const gone = (mappedEnd - mappedStart <= EPSILON && overlapsCut(start, end, local))
        || (length > EPSILON && coveredSeconds(start, end) >= length * 0.5 - EPSILON)
        || (overlapsCut(start, end, local) && isDroppedFiller(start, end))
      if (gone) { droppedWords.push(word); continue }
      next.push({ ...word, start: round3(mappedStart), end: round3(Math.max(mappedStart, mappedEnd)) })
    }
    return { words: next, dropped: droppedWords.length > 0, droppedWords }
  }
  const workspaceWords = Array.isArray(captions.workspace?.words) ? captions.workspace.words : []
  const workspaceWordsIn = (start, end) => workspaceWords.filter((word) => {
    const ws = Number(word?.start), we = Number(word?.end)
    if (!finite(ws) || !finite(we)) return false
    const middle = (ws + we) / 2
    return middle >= start - EPSILON && middle < end - EPSILON
  })
  const mapCues = (cues) => {
    if (!Array.isArray(cues)) return cues
    const next = []
    for (const cue of cues) {
      const start = Number(cue?.start), end = Number(cue?.end)
      if (!finite(start) || !finite(end)) { next.push(cue); continue }
      const mappedStart = mapTimeThroughCuts(start, local)
      const mappedEnd = mapTimeThroughCuts(end, local)
      if (mappedEnd - mappedStart <= 0.01) continue
      const nextCue = { ...cue, start: round3(mappedStart), end: round3(mappedEnd) }
      if (Array.isArray(cue.words) && cue.words.length) {
        const { words, dropped } = mapWords(cue.words)
        nextCue.words = words
        if (dropped) {
          if (!words.length) continue
          nextCue.text = words.map(wordTextOf).filter(Boolean).join(' ')
        }
      } else if (workspaceWords.length) {
        const { words, droppedWords } = mapWords(workspaceWordsIn(start, end))
        if (droppedWords.length) {
          const text = words.length ? removeWordTokens(cue.text, droppedWords) : ''
          if (!text.trim()) continue
          nextCue.text = text
        }
      }
      next.push(nextCue)
    }
    return next
  }
  const next = { ...captions, cues: mapCues(captions.cues) }
  if (captions.workspace && Array.isArray(captions.workspace.words)) {
    next.workspace = { ...captions.workspace, words: mapWords(captions.workspace.words).words }
  }
  if (captions.versions && typeof captions.versions === 'object') {
    next.versions = Object.fromEntries(Object.entries(captions.versions).map(([key, version]) => [key,
      version && Array.isArray(version.cues) ? { ...version, cues: mapCues(version.cues) } : version]))
  }
  return next
}

const round3 = value => Math.round(value * 1000) / 1000

function shiftKeyframes(keyframes, offset, duration) {
  if (!keyframes || typeof keyframes !== 'object') return keyframes
  const next = {}
  for (const [property, frames] of Object.entries(keyframes)) {
    if (!Array.isArray(frames)) { next[property] = frames; continue }
    const kept = frames
      .filter(frame => finite(frame?.time) && frame.time >= offset - EPSILON && frame.time <= offset + duration + EPSILON)
      .map(frame => ({ ...frame, time: Math.max(0, frame.time - offset) }))
    if (kept.length) next[property] = kept
  }
  return next
}

/**
 * Plan cutting `ranges` (timeline seconds) out of `clipId`.
 * Returns { ok, changed, clips, transitions, removedRanges, removedSeconds,
 * pieceIds, clipCounter } or { ok:false, code, reason }.
 */
export function planRangeCuts({
  clips, tracks, transitions = [], clipId, ranges, fps = 24,
  clipCounter = 1, linkSuffix = 'cut', shiftCaptions = true,
} = {}) {
  if (!Array.isArray(clips) || !Array.isArray(tracks) || !Array.isArray(transitions) || !finite(fps) || fps < 1) {
    return fail('invalid-input', 'The timeline could not be read.')
  }
  const target = clips.find(clip => clip?.id === clipId)
  if (!target) return fail('invalid-clip', `Clip "${clipId}" was not found.`)
  if (!CUTTABLE_TYPES.has(target.type)) return fail('unsupported-clip', 'Only video and audio clips can have parts cut out.')
  const frame = time => Math.round(time * fps)
  const startF = frame(target.startTime)
  const endF = frame(target.startTime + target.duration)

  // Frame-aligned cut ranges inside the clip.
  const cutFrames = mergeTimeRanges((Array.isArray(ranges) ? ranges : []).map(range => ({
    start: Math.max(startF, frame(Number(range?.start))),
    end: Math.min(endF, frame(Number(range?.end))),
  })))
    .filter(range => range.end - range.start >= 1)
  if (!cutFrames.length) {
    return { ok: true, changed: false, removedRanges: [], removedSeconds: 0, pieceIds: [], reason: 'Nothing to cut in this clip.' }
  }
  const totalCut = cutFrames.reduce((sum, range) => sum + range.end - range.start, 0)
  if (totalCut >= endF - startF) return fail('whole-clip', 'That would remove the whole clip. Delete it instead.')

  const group = linkId(target)
  const participants = clips.filter(clip => clip?.id === target.id || (group && linkId(clip) === group))
  const participantIds = new Set(participants.map(clip => clip.id))
  const trackById = new Map(tracks.map(track => [track.id, track]))
  for (const clip of participants) {
    const track = trackById.get(clip.trackId)
    if (isCompoundLocked(clip) || isCompoundLocked(track)) {
      return fail('locked', `"${clip.name || clip.id}" or its track is locked. Unlock it first; nothing was cut.`)
    }
    if (clip.type === 'compound') return fail('unsupported-clip', 'Compound clips cannot have parts cut out.')
    if (clip.reverse === true) return fail('reversed', `"${clip.name || clip.id}" plays in reverse. Turn reverse off before cutting parts out of it.`)
    if (isCompoundCacheBusy(clip)) return fail('busy', 'Wait for clip render jobs to finish before cutting.')
  }

  // Per participant: the kept stretches and the cut frames it actually covers.
  const transitionRefs = transition => [transition?.clipId, transition?.clipAId, transition?.clipBId].filter(Boolean)
  const pieceSpecs = new Map()
  const cutsByTrack = new Map()
  for (const clip of participants) {
    const cs = frame(clip.startTime)
    const ce = frame(clip.startTime + clip.duration)
    const own = cutFrames
      .map(range => ({ start: Math.max(cs, range.start), end: Math.min(ce, range.end) }))
      .filter(range => range.end > range.start)
    const keep = []
    let cursor = cs
    for (const range of own) {
      if (range.start > cursor) keep.push({ start: cursor, end: range.start })
      cursor = Math.max(cursor, range.end)
    }
    if (cursor < ce) keep.push({ start: cursor, end: ce })
    if (!keep.length) return fail('whole-clip', `That would remove all of "${clip.name || clip.id}". Delete it instead.`)
    // A transition on an edge that is cut away would lose its anchor.
    const cutsStart = own.length && own[0].start <= cs
    const cutsEnd = own.length && own[own.length - 1].end >= ce
    for (const transition of transitions) {
      if (!transitionRefs(transition).includes(clip.id)) continue
      const atStart = transition.clipBId === clip.id || (transition.kind === 'edge' && transition.clipId === clip.id && transition.edge !== 'out')
      const atEnd = transition.clipAId === clip.id || (transition.kind === 'edge' && transition.clipId === clip.id && transition.edge === 'out')
      if ((atStart && cutsStart) || (atEnd && cutsEnd)) {
        return fail('edge-transition', `A transition sits on the edge of "${clip.name || clip.id}" that would be cut. Remove it first; nothing was cut.`)
      }
    }
    pieceSpecs.set(clip.id, { keep, own, start: cs, end: ce })
    const trackCuts = cutsByTrack.get(clip.trackId) || []
    cutsByTrack.set(clip.trackId, mergeTimeRanges([...trackCuts, ...own]))
  }

  // Anything else on a cut track that touches a cut range would be cut blind.
  for (const clip of clips) {
    if (participantIds.has(clip?.id) || !cutsByTrack.has(clip?.trackId)) continue
    const cs = frame(clip.startTime), ce = frame(clip.startTime + clip.duration)
    if (cutsByTrack.get(clip.trackId).some(range => cs < range.end && ce > range.start)) {
      return fail('overlap', `"${clip.name || clip.id}" overlaps the part being cut. Move it first; nothing was cut.`)
    }
  }

  // Ripple: later clips on the cut tracks move left by what was removed before them.
  const removedBefore = (trackId, positionF) => (cutsByTrack.get(trackId) || [])
    .reduce((sum, range) => sum + (range.end <= positionF ? range.end - range.start : 0), 0)
  const shiftFrames = new Map()
  for (const clip of clips) {
    if (participantIds.has(clip?.id) || !cutsByTrack.has(clip?.trackId)) continue
    const shift = removedBefore(clip.trackId, frame(clip.startTime))
    if (shift > 0) shiftFrames.set(clip.id, shift)
  }
  // Linked partners of moved clips move with them, wherever they live.
  const groupShift = new Map()
  for (const clip of clips) {
    const id = linkId(clip)
    if (!id || participantIds.has(clip.id) || !cutsByTrack.has(clip.trackId)) continue
    const shift = shiftFrames.get(clip.id) || 0
    if (groupShift.has(id) && groupShift.get(id) !== shift) {
      return fail('split-link', `Linked clips after the cut would move by different amounts. Unlink "${clip.name || clip.id}" first; nothing was cut.`)
    }
    groupShift.set(id, shift)
  }
  for (const clip of clips) {
    const id = linkId(clip)
    if (!id || participantIds.has(clip.id) || cutsByTrack.has(clip.trackId) || !groupShift.has(id)) continue
    if (groupShift.get(id) > 0) shiftFrames.set(clip.id, groupShift.get(id))
  }
  for (const [id, shift] of shiftFrames) {
    const clip = clips.find(item => item.id === id)
    if (isCompoundLocked(clip) || isCompoundLocked(trackById.get(clip.trackId))) {
      return fail('locked-participant', `"${clip.name || clip.id}" or its track is locked and would have to move. Unlock it first; nothing was cut.`)
    }
    if (isCompoundCacheBusy(clip)) return fail('busy', 'Wait for clip render jobs to finish before cutting.')
    if (frame(clip.startTime) - shift < 0) return fail('invalid-timing', 'A clip would move before the start of the timeline.')
  }

  // Build the pieces.
  let counter = Math.max(1, Math.floor(Number(clipCounter) || 1))
  const usedIds = new Set(clips.map(clip => clip.id))
  const nextId = () => {
    let id
    do { id = `clip-${counter}`; counter += 1 } while (usedIds.has(id))
    usedIds.add(id)
    return id
  }
  const groupForPiece = new Map()
  const piecesById = new Map()
  const lastPieceId = new Map()
  const pieceIds = []
  for (const clip of participants) {
    const spec = pieceSpecs.get(clip.id)
    const timeScale = getClipTimeScale(clip)
    const trackCuts = cutsByTrack.get(clip.trackId)
    const hadCache = clip.cacheStatus === 'cached' || Boolean(clip.cacheUrl)
    const pieces = spec.keep.map((segment, index) => {
      const offset = (segment.start - spec.start) / fps
      const duration = (segment.end - segment.start) / fps
      const newStartF = segment.start - (trackCuts || []).reduce((sum, range) => sum + (range.end <= segment.start ? range.end - range.start : 0), 0)
      const trimStart = (Number(clip.trimStart) || 0) + offset * timeScale
      const piece = {
        ...clip,
        id: index === 0 ? clip.id : nextId(),
        startTime: newStartF / fps,
        duration,
        trimStart,
        trimEnd: trimStart + duration * timeScale,
      }
      // Fades stay on the outer edges of the original clip.
      if (index > 0 && clip.fadeIn !== undefined) piece.fadeIn = 0
      if (index < spec.keep.length - 1 && clip.fadeOut !== undefined) piece.fadeOut = 0
      if (clip.volumeEnvelope != null && offset > 0) {
        const envelope = clip.volumeEnvelope
        const base = finite(Number(envelope?.offsetSeconds)) ? Number(envelope.offsetSeconds) : 0
        piece.volumeEnvelope = { ...envelope, offsetSeconds: base + offset }
      }
      if (clip.keyframes) piece.keyframes = shiftKeyframes(clip.keyframes, offset, duration)
      if (hadCache) {
        piece.cacheStatus = index === 0 ? 'invalid' : 'none'
        if (index > 0) for (const field of CACHE_FIELDS) if (field in piece) piece[field] = null
      }
      delete piece.opticalFlowCache
      if (index > 0 && group) {
        const key = `${group}#${index}`
        if (!groupForPiece.has(key)) groupForPiece.set(key, `${group}-${linkSuffix}-${counter}-${index}`)
        piece.linkGroupId = groupForPiece.get(key)
      }
      return piece
    })
    piecesById.set(clip.id, pieces)
    lastPieceId.set(clip.id, pieces[pieces.length - 1].id)
    pieceIds.push(...pieces.map(piece => piece.id))
  }

  const removedRanges = cutFrames.map(range => ({ start: range.start / fps, end: range.end / fps }))
  const fillerWordSpans = (Array.isArray(ranges) ? ranges : []).flatMap(range => (Array.isArray(range?.fillerWords) ? range.fillerWords : []))
  const nextClips = []
  for (const clip of clips) {
    if (piecesById.has(clip.id)) { nextClips.push(...piecesById.get(clip.id)); continue }
    const shift = shiftFrames.get(clip.id) || 0
    if (shift > 0) { nextClips.push({ ...clip, startTime: (frame(clip.startTime) - shift) / fps }); continue }
    if (shiftCaptions && clip.type === 'captions' && clip.captions && !isCompoundLocked(clip) && !isCompoundLocked(trackById.get(clip.trackId))) {
      // Cues are clip-local: time removed before the captions clip moves the
      // clip itself; only time removed inside it re-times the cues.
      const clipStart = Number(clip.startTime) || 0
      const clipEnd = clipStart + (Number(clip.duration) || 0)
      const removedBeforeStart = removedRanges.reduce((sum, range) => sum
        + Math.max(0, Math.min(range.end, clipStart) - range.start), 0)
      const inside = removedRanges
        .map(range => ({ start: Math.max(range.start, clipStart), end: Math.min(range.end, clipEnd) }))
        .filter(range => range.end - range.start > EPSILON)
      if (!inside.length && removedBeforeStart <= EPSILON) { nextClips.push(clip); continue }
      const captions = inside.length ? shiftCaptionsThroughCuts(clip.captions, inside, clipStart, { dropWordSpans: fillerWordSpans }) : clip.captions
      const removedInside = inside.reduce((sum, range) => sum + range.end - range.start, 0)
      const duration = Math.max(1 / fps, clip.duration - removedInside)
      const startTime = Math.max(0, frame(clipStart - removedBeforeStart) / fps)
      nextClips.push({ ...clip, captions, startTime, duration, ...(finite(clip.trimEnd) ? { trimEnd: (Number(clip.trimStart) || 0) + duration } : {}),
        ...(finite(clip.sourceDuration) && clip.sourceDuration === clip.duration ? { sourceDuration: duration } : {}) })
      continue
    }
    nextClips.push(clip)
  }

  // Linked pairs on other tracks must not land on top of unrelated clips.
  const movedTrackIds = new Set([...shiftFrames.keys()].map(id => clips.find(clip => clip.id === id)?.trackId)
    .filter(trackId => trackId && !cutsByTrack.has(trackId)))
  for (const trackId of movedTrackIds) {
    const onTrack = nextClips.filter(clip => clip.trackId === trackId).sort((a, b) => a.startTime - b.startTime)
    for (let i = 1; i < onTrack.length; i += 1) {
      const prev = onTrack[i - 1], next = onTrack[i]
      if (next.startTime < prev.startTime + prev.duration - EPSILON) {
        return fail('linked-collision', `Moving linked clips would overlap "${next.name || next.id}" on "${trackById.get(trackId)?.name || trackId}". Nothing was cut.`)
      }
    }
  }

  // Transitions: the out edge follows the last piece; shifted ones move along.
  const startShift = id => (participantIds.has(id) ? 0 : shiftFrames.get(id) || 0)
  const endShift = id => (participantIds.has(id) ? pieceSpecs.get(id).own.reduce((sum, range) => sum + range.end - range.start, 0) : shiftFrames.get(id) || 0)
  const nextTransitions = []
  for (const transition of transitions) {
    const next = { ...transition }
    let delta = 0
    if (transition?.kind === 'edge' && transition.clipId) {
      delta = transition.edge === 'out' ? endShift(transition.clipId) : startShift(transition.clipId)
      if (transition.edge === 'out' && lastPieceId.has(transition.clipId)) next.clipId = lastPieceId.get(transition.clipId)
    } else if (transition?.clipAId || transition?.clipBId) {
      const a = transition.clipAId ? endShift(transition.clipAId) : null
      const b = transition.clipBId ? startShift(transition.clipBId) : null
      if (a !== null && b !== null && a !== b) {
        return fail('partial-transition', 'A transition connects clips that would move by different amounts. Remove it first; nothing was cut.')
      }
      delta = a ?? b ?? 0
      if (lastPieceId.has(transition.clipAId)) next.clipAId = lastPieceId.get(transition.clipAId)
    } else if (transition?.clipId) {
      delta = startShift(transition.clipId)
    }
    if (delta > 0) for (const field of absoluteTransitionFields) if (finite(transition[field])) next[field] = Math.max(0, transition[field] - delta / fps)
    nextTransitions.push(next)
  }

  return {
    ok: true,
    changed: true,
    clips: nextClips,
    transitions: nextTransitions,
    removedRanges,
    removedSeconds: totalCut / fps,
    pieceIds,
    shiftedClipIds: [...shiftFrames.keys()],
    clipCounter: counter,
    clip: { id: target.id, name: target.name, trackId: target.trackId },
  }
}
