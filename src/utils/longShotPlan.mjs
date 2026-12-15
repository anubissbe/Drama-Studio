// Long Shot planner: one long video built from chained generated shots.
//
// Pure functions only, so the split, the prompts, the cost shown before any
// spend and the timeline layout are testable without ComfyUI, Comfy Cloud or
// a project. The runner (longShotRunner.mjs) executes the plan; the UI
// (components/generate/LongShotBuilder.jsx) only collects inputs and confirms.
//
// Chaining: segment N+1 starts from the LAST frame of segment N. That frame is
// therefore in both clips, so every chained segment drops its first frame on
// the timeline (trimStart = one frame). The split accounts for that frame so
// the finished timeline is exactly as long as asked.

import { getClipChainFrameTime } from './frameChaining.mjs'
import { COMFY_CREDITS_PER_USD, normalizeCreditsEstimate } from './comfyCredits.js'

/** Image-to-video workflows a Long Shot can chain: they take one start image
 * and a prompt. Audio-, dialogue- and music-conditioned graphs are left out.
 * The Studio X NSFW scene templates (src/config/nsfwVideoTemplates.js) are
 * cloud i2v cards too, so they chain the same way; ids are duplicated here
 * because this module stays import-free. */
export const LONG_SHOT_WORKFLOW_IDS = Object.freeze([
  'wan22-i2v',
  'ltx23-i2v',
  'kling-o3-i2v',
  'grok-video-i2v',
  'vidu-q2-i2v',
  'nsfw-woman-solo',
  'nsfw-solo-squirt',
  'nsfw-pov-closeup',
  'nsfw-missionary',
  'nsfw-cowgirl',
  'nsfw-doggystyle',
])

export const LONG_SHOT_ROUTES = Object.freeze([
  Object.freeze({ id: 'local', label: 'Local', helper: 'Runs through ComfyUI on this computer.' }),
  Object.freeze({ id: 'cloud', label: 'Comfy Cloud', helper: 'Runs the same workflow on comfy.org with your Cloud key.' }),
  Object.freeze({ id: 'direct', label: 'Direct', helper: 'Straight to a video provider. Coming later.' }),
])

/** The length the bundled partner graphs are priced at. The dependency check
 * evaluates a node's price badge against the bundled graph as shipped, so its
 * credits are for this many seconds, not for the length picked in the form.
 * Kept in step with public/workflows/* by longShotPlan.test.mjs. */
export const LONG_SHOT_PRICE_REFERENCE_SECONDS = Object.freeze({
  'kling-o3-i2v': 5,
  'grok-video-i2v': 6,
  'vidu-q2-i2v': 5,
})

export const LONG_SHOT_LIMITS = Object.freeze({
  minTotalSeconds: 2,
  maxTotalSeconds: 300,
  maxSegments: 40,
  maxCrossfadeSeconds: 1,
})

export const isLongShotWorkflowId = (workflowId) => LONG_SHOT_WORKFLOW_IDS.includes(String(workflowId || '').trim())

const safeFps = (fps) => (Number(fps) > 0 ? Number(fps) : 24)
const toFrames = (seconds, fps) => Math.round(Number(seconds) * fps)

/** Snap a requested segment length to the lengths this workflow can make. */
export function snapSegmentSeconds(requested, allowedDurations = []) {
  const allowed = [...new Set((allowedDurations || []).map(Number).filter((value) => value > 0))].sort((a, b) => a - b)
  const wanted = Number(requested)
  if (allowed.length === 0) return wanted > 0 ? wanted : 5
  if (!(wanted > 0)) return allowed[allowed.length - 1]
  return allowed.reduce((best, value) => (Math.abs(value - wanted) < Math.abs(best - wanted) ? value : best), allowed[0])
}

/**
 * Split a total length into generated segments.
 * Returns { ok, segments: [{ index, generateSeconds, useSeconds, trimStartSeconds }], ... }.
 * generateSeconds is what the workflow is asked for; useSeconds is what lands
 * on the timeline after the shared first frame is dropped and the last
 * segment is cut to the exact total.
 */
export function splitLongShot({ totalSeconds, segmentSeconds, allowedDurations = [], fps = 24, chained = true } = {}) {
  const rate = safeFps(fps)
  const total = Number(totalSeconds)
  if (!(total >= LONG_SHOT_LIMITS.minTotalSeconds)) {
    return { ok: false, reason: `A Long Shot needs at least ${LONG_SHOT_LIMITS.minTotalSeconds} seconds.`, segments: [] }
  }
  if (total > LONG_SHOT_LIMITS.maxTotalSeconds) {
    return { ok: false, reason: `A Long Shot can be at most ${LONG_SHOT_LIMITS.maxTotalSeconds / 60} minutes.`, segments: [] }
  }
  const segment = snapSegmentSeconds(segmentSeconds, allowedDurations)
  const totalFrames = toFrames(total, rate)
  const segmentFrames = toFrames(segment, rate)
  if (segmentFrames < 2) return { ok: false, reason: 'The segment length is too short to chain.', segments: [] }

  const allowedFrames = [...new Set((allowedDurations || []).map(Number).filter((value) => value > 0))]
    .sort((a, b) => a - b)
    .map((seconds) => ({ seconds, frames: toFrames(seconds, rate) }))
  // The shortest allowed length that still yields `neededFrames` new frames.
  const fitLength = (neededFrames, chained) => {
    const required = neededFrames + (chained ? 1 : 0)
    const fit = allowedFrames.find((entry) => entry.frames >= required && entry.frames <= segmentFrames)
    return fit || { seconds: segment, frames: segmentFrames }
  }

  const segments = []
  let covered = 0
  while (covered < totalFrames) {
    const index = segments.length
    // A chained segment repeats the previous last frame and drops it again; a
    // cut segment (storyboard, one still per shot) starts on its own still.
    const shared = chained && index > 0
    const freshPerFull = segmentFrames - (shared ? 1 : 0)
    const remaining = totalFrames - covered
    const useFrames = Math.min(freshPerFull, remaining)
    const length = useFrames === freshPerFull ? { seconds: segment, frames: segmentFrames } : fitLength(useFrames, shared)
    segments.push({
      index,
      generateSeconds: length.seconds,
      useSeconds: useFrames / rate,
      trimStartSeconds: shared ? 1 / rate : 0,
    })
    covered += useFrames
    if (segments.length > LONG_SHOT_LIMITS.maxSegments) {
      return { ok: false, reason: `That needs more than ${LONG_SHOT_LIMITS.maxSegments} segments. Pick a longer segment or a shorter total.`, segments: [] }
    }
  }
  // Every segment but the last is used to its final frame (the next one
  // starts there), so a leftover under half a second cannot be spread out.
  // Generating a whole segment for a blip wastes a run: drop it instead.
  let usedFrames = totalFrames
  let roundedDown = false
  const tail = segments[segments.length - 1]
  if (segments.length > 1 && tail.useSeconds * rate < rate / 2) {
    usedFrames -= Math.round(tail.useSeconds * rate)
    segments.pop()
    roundedDown = true
  }
  return { ok: true, reason: '', segmentSeconds: segment, totalSeconds: usedFrames / rate, roundedDown, segments }
}

const cleanText = (value) => String(value || '').replace(/\s+/g, ' ').trim()

function evolveStage(index, count) {
  if (count <= 2) return 'as the shot continues'
  const progress = index / (count - 1)
  if (progress < 0.4) return 'early in the shot'
  if (progress < 0.75) return 'midway through the shot'
  return 'toward the end of the shot'
}

/**
 * One prompt per segment.
 * mode 'evolve': the base prompt on every segment plus the evolve note from
 * segment 2 on, with where in the shot it is. mode 'per-segment': the
 * creator's own line per segment; an empty line repeats the one before it
 * (or the base prompt).
 */
export function buildSegmentPrompts({ count, mode = 'evolve', basePrompt = '', evolveNote = '', segmentPrompts = [] } = {}) {
  const total = Math.max(0, Math.floor(Number(count) || 0))
  const base = cleanText(basePrompt)
  const evolve = cleanText(evolveNote)
  const prompts = []
  for (let index = 0; index < total; index += 1) {
    if (mode === 'per-segment') {
      const own = cleanText(segmentPrompts?.[index])
      prompts.push(own || prompts[index - 1] || base)
      continue
    }
    if (index === 0 || !evolve) {
      prompts.push(base)
      continue
    }
    const lead = base ? `${base.replace(/[.\s]+$/, '')}. ` : ''
    prompts.push(`${lead}Same continuous shot, ${evolveStage(index, total)}: ${evolve}`)
  }
  return prompts
}

const scaleRange = (range, factor) => (range ? { min: range.min * factor, max: range.max * factor } : null)
const addRange = (a, b) => ({ min: a.min + b.min, max: a.max + b.max })

/**
 * Credits before any spend, per route.
 * creditsPerRun: the workflow's own price for one run at referenceSeconds
 * (partner-node credits from the dependency check), or null when it has no
 * price metadata. perSecond: scale that price by each segment's generated
 * length (partner video nodes mostly bill per second).
 */
export function estimateLongShotCost({ segments = [], route = 'local', creditsPerRun = null, hasPriceMetadata = false, perSecond = true, referenceSeconds = 0 } = {}) {
  const perRun = normalizeCreditsEstimate(creditsPerRun)
  const reference = Number(referenceSeconds) > 0 ? Number(referenceSeconds) : null
  const notes = []
  let unknown = false

  if (route === 'direct') {
    return { route, available: false, perSegment: segments.map(() => null), total: null, usd: null, known: false,
      notes: ['Direct provider runs are not available yet.'] }
  }

  const perSegment = segments.map((segment) => {
    if (perRun) return perSecond && reference ? scaleRange(perRun, segment.generateSeconds / reference) : { ...perRun }
    if (hasPriceMetadata) { unknown = true; return null }
    return { min: 0, max: 0 }
  })
  const total = unknown ? null : perSegment.reduce((sum, range) => addRange(sum, range), { min: 0, max: 0 })

  if (unknown) notes.push('This workflow uses paid nodes without a published price, so the total is not known up front.')
  else if (route === 'local' && total.max === 0) notes.push('Runs on this computer: no credits are spent.')
  if (route === 'cloud') notes.push('Comfy Cloud GPU time is billed by your Comfy Cloud plan and is not included in this total.')

  return {
    route,
    available: true,
    perSegment,
    total,
    usd: total ? { min: total.min / COMFY_CREDITS_PER_USD, max: total.max / COMFY_CREDITS_PER_USD } : null,
    known: !unknown,
    notes,
  }
}

/** Clamp a crossfade to what two neighbouring segments can give (a centred
 * dissolve takes half from each side) and to the frame grid. */
export function clampCrossfade(seconds, useSecondsA, useSecondsB, fps = 24) {
  const rate = safeFps(fps)
  const wanted = Math.max(0, Math.min(Number(seconds) || 0, LONG_SHOT_LIMITS.maxCrossfadeSeconds))
  const limit = Math.min(Number(useSecondsA) || 0, Number(useSecondsB) || 0)
  const frames = Math.floor(Math.min(wanted, limit) * rate + 1e-6)
  return frames >= 2 ? frames / rate : 0
}

/**
 * The whole plan the confirm step shows.
 */
export function buildLongShotPlan({
  workflowId = '',
  totalSeconds,
  segmentSeconds,
  allowedDurations = [],
  fps = 24,
  promptMode = 'evolve',
  localQuality = 'draft',
  basePrompt = '',
  evolveNote = '',
  segmentPrompts = [],
  route = 'local',
  creditsPerRun = null,
  hasPriceMetadata = false,
  referenceSeconds = 0,
  crossfadeSeconds = 0,
  chained = true,
  keyframePrompts = [],
} = {}) {
  if (!isLongShotWorkflowId(workflowId)) {
    return { ok: false, reason: 'Long Shot needs an image-to-video workflow that starts from one picture.' }
  }
  const split = splitLongShot({ totalSeconds, segmentSeconds, allowedDurations, fps, chained })
  if (!split.ok) return { ok: false, reason: split.reason }
  const prompts = buildSegmentPrompts({ count: split.segments.length, mode: promptMode, basePrompt, evolveNote, segmentPrompts })
  if (prompts.some((value) => !value)) return { ok: false, reason: 'Write a prompt for the shot first.' }
  // A storyboard's own shooting note per shot drives that shot's still, so the
  // picture matches the framing instead of the whole scene prompt.
  const stillNotes = Array.isArray(keyframePrompts) ? keyframePrompts : []
  const segments = split.segments.map((segment, index) => {
    const note = String(stillNotes[index] ?? '').replace(/\s+/g, ' ').trim()
    return note ? { ...segment, prompt: prompts[index], keyframePrompt: note } : { ...segment, prompt: prompts[index] }
  })
  const priceReference = LONG_SHOT_PRICE_REFERENCE_SECONDS[workflowId] || referenceSeconds
  const cost = estimateLongShotCost({ segments, route, creditsPerRun, hasPriceMetadata, referenceSeconds: priceReference })
  if (!cost.available) return { ok: false, reason: cost.notes[0] || 'That route is not available.' }
  const shortest = Math.min(...segments.map((segment) => segment.useSeconds))
  const crossfade = segments.length > 1 ? clampCrossfade(crossfadeSeconds, shortest, shortest, fps) : 0
  return {
    ok: true,
    reason: '',
    workflowId,
    route,
    fps: safeFps(fps),
    segmentSeconds: split.segmentSeconds,
    totalSeconds: split.totalSeconds,
    roundedDown: Boolean(split.roundedDown),
    chained: Boolean(chained),
    localQuality: normalizeLocalQuality(localQuality),
    generatedSeconds: segments.reduce((sum, segment) => sum + segment.generateSeconds, 0),
    crossfadeSeconds: crossfade,
    segments,
    cost,
  }
}

/** Where to take segment N's start picture from: the last whole frame of the
 * previous generated video (same rule as Continue from last frame). */
export function getChainFrameTime(durationSeconds, fps = 24) {
  return getClipChainFrameTime({ startTime: 0, duration: durationSeconds }, safeFps(fps))
}

/**
 * Timeline layout for the finished segments: back to back on one track, the
 * shared first frame of every chained segment trimmed away, optional centred
 * crossfades at the cuts. The cuts do not move; a dissolve of length c
 * blends the last c/2 of one segment with the first c/2 of the next, so the
 * total length stays the same. Crossfades and the compound grouping are
 * exclusive: a compound cannot hold transitions on its clips yet.
 */
export function buildLongShotTimeline({ plan, finished = [], crossfadeSeconds = null } = {}) {
  const fps = safeFps(plan?.fps)
  const ordered = [...finished].sort((a, b) => a.index - b.index)
  const clips = []
  let cursor = 0
  for (const result of ordered) {
    const segment = plan?.segments?.[result.index]
    if (!segment || !result?.assetId) continue
    // A cancelled run keeps the segments it finished; they stay contiguous.
    // A cut plan may skip a refused shot, so gaps are allowed there.
    if (plan?.chained !== false && result.index !== clips.length) break
    const trimStart = segment.trimStartSeconds || 0
    const actual = Number(result.durationSeconds)
    const available = actual > 0 ? actual - trimStart : segment.useSeconds
    const frames = Math.floor(Math.min(segment.useSeconds, available) * fps + 1e-6)
    if (frames < 1) break
    const duration = frames / fps
    clips.push({ index: result.index, assetId: result.assetId, startTime: cursor, duration, trimStart, trimEnd: trimStart + duration })
    cursor = (Math.round(cursor * fps) + frames) / fps
  }
  const wanted = crossfadeSeconds == null ? (plan?.crossfadeSeconds || 0) : crossfadeSeconds
  const transitions = []
  for (let i = 1; i < clips.length; i += 1) {
    const duration = clampCrossfade(wanted, clips[i - 1].duration, clips[i].duration, fps)
    if (duration > 0) {
      const cut = clips[i].startTime
      transitions.push({ fromIndex: clips[i - 1].index, toIndex: clips[i].index, duration, start: cut - duration / 2, end: cut + duration / 2 })
    }
  }
  return {
    clips,
    transitions,
    totalSeconds: cursor,
    // A storyboard stays a set of individual shots: grouping them into one
    // compound would hide the cuts and stop per-shot edits.
    groupAsCompound: plan?.chained !== false && transitions.length === 0 && clips.length > 1,
  }
}

/**
 * A storyboard is cut together, not a master: local diffusion at 720p costs
 * minutes per step. Shrink to fit the box while keeping the aspect, snapping
 * to a multiple of 16 (the VAE's patch size).
 */
export function capResolution(resolution, maxWidth, maxHeight) {
  const width = Math.max(16, Math.round((Number(resolution?.width) || maxWidth) / 16) * 16)
  const height = Math.max(16, Math.round((Number(resolution?.height) || maxHeight) / 16) * 16)
  const scale = Math.min(1, maxWidth / width, maxHeight / height)
  if (scale >= 1) return { width, height }
  const snap = (value) => Math.max(16, Math.round((value * scale) / 16) * 16)
  return { width: snap(width), height: snap(height) }
}

/**
 * What a local adult segment renders at. A storyboard is drafted small (a cut
 * does not need 720p and Wan spends minutes per step); 'final' is for the take
 * that leaves the app, and only then pays the long render.
 */
/** Anything that is not 'final' is a draft; stored values stay trustworthy. */
export function normalizeLocalQuality(value) {
  return String(value || '') === 'final' ? 'final' : 'draft'
}

export function localSegmentResolution(resolution, quality) {
  return normalizeLocalQuality(quality) === 'final'
    ? capResolution(resolution, 1280, 720)
    : capResolution(resolution, 832, 480)
}
