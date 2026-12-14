/**
 * Storyboard planner: pure planning helpers behind the plan_storyboard and
 * assemble_storyboard_review_cut MCP tools (electron/mcpServer.js).
 *
 *   1. normalizeStoryboardRequest + buildStoryboardShotList turn a brief into a
 *      shot list with image/video prompts. Nothing is queued, nothing is spent.
 *   2. buildStoryboardBatchArgs turns an approved shot list into the arguments
 *      for the existing queue_prompt_generation_batch path (one job per shot
 *      and kind, in shot order), and buildStoryboardManifest records which job
 *      belongs to which shot.
 *   3. collectStoryboardResults + buildReviewCutLayout read finished jobs back
 *      in shot order and lay out the "Storyboard review" timeline.
 *
 * No Electron, no I/O: everything here is plain data in, plain data out.
 */

const STORYBOARD_MAX_SHOTS = 12
const STORYBOARD_MIN_SHOTS = 1
const STORYBOARD_MAX_JOBS = 24
const STORYBOARD_MIN_SECONDS = 3
const STORYBOARD_MAX_SECONDS = 600
const STORYBOARD_DEFAULT_SECONDS = 30
const STORYBOARD_TIMELINE_NAME = 'Storyboard review'
const STORYBOARD_MAX_BRIEF_CHARS = 4000
const STORYBOARD_MAX_PROMPT_CHARS = 1500

const STORYBOARD_ROUTES = Object.freeze({
  // Runs on the user's own ComfyUI: GPU time, no credits.
  local: Object.freeze({ image: 'z-image-turbo', video: 'ltx23-t2v', spendsCredits: false }),
  // Comfy API nodes (partner models): spends Comfy.org credits.
  cloud: Object.freeze({ image: 'gpt-image-2-t2i', video: 'seedance2-t2v', spendsCredits: true }),
})

// Long edge 1280 (or square 1024), every side a multiple of 16.
const STORYBOARD_ASPECTS = Object.freeze({
  '16:9': Object.freeze({ width: 1280, height: 720 }),
  '9:16': Object.freeze({ width: 720, height: 1280 }),
  '1:1': Object.freeze({ width: 1024, height: 1024 }),
  '4:5': Object.freeze({ width: 896, height: 1120 }),
  '21:9': Object.freeze({ width: 1344, height: 576 }),
})
const STORYBOARD_ASPECT_ALIASES = new Map([
  ['landscape', '16:9'], ['widescreen', '16:9'], ['horizontal', '16:9'], ['169', '16:9'],
  ['portrait', '9:16'], ['vertical', '9:16'], ['916', '9:16'], ['reels', '9:16'], ['tiktok', '9:16'], ['shorts', '9:16'],
  ['square', '1:1'], ['11', '1:1'],
  ['45', '4:5'], ['feed', '4:5'],
  ['219', '21:9'], ['cinemascope', '21:9'], ['scope', '21:9'], ['239', '21:9'], ['2.39:1', '21:9'], ['ultrawide', '21:9'],
])

const STORYBOARD_GENERATE_KINDS = Object.freeze({
  image: Object.freeze(['image']),
  video: Object.freeze(['video']),
  both: Object.freeze(['image', 'video']),
})

const SHOT_TYPES = Object.freeze([
  { framing: 'Wide establishing shot', camera: 'slow push in' },
  { framing: 'Medium shot', camera: 'gentle handheld drift' },
  { framing: 'Close-up', camera: 'slow dolly in' },
  { framing: 'Over-the-shoulder shot', camera: 'subtle parallax move' },
  { framing: 'Low-angle shot', camera: 'slow tilt up' },
  { framing: 'Detail insert shot', camera: 'locked-off, shallow focus pull' },
  { framing: 'Tracking shot', camera: 'smooth lateral tracking move' },
  { framing: 'High-angle shot', camera: 'slow crane down' },
])
const CLOSING_SHOT = Object.freeze({ framing: 'Wide closing shot', camera: 'slow pull back' })

function cleanText(value, limit) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, limit)
}

function roundTenth(value) {
  return Math.round(Number(value) * 10) / 10
}

function normalizeAspect(value) {
  const raw = String(value ?? '').trim().toLowerCase()
  if (!raw) return '16:9'
  if (STORYBOARD_ASPECTS[raw]) return raw
  const compact = raw.replace(/\s+/g, '')
  if (STORYBOARD_ASPECTS[compact]) return compact
  return STORYBOARD_ASPECT_ALIASES.get(compact) || STORYBOARD_ASPECT_ALIASES.get(compact.replace(/[^a-z0-9.:]/g, ''))
    || STORYBOARD_ASPECT_ALIASES.get(compact.replace(/[^a-z0-9]/g, '')) || null
}

/**
 * Validate and normalize a plan_storyboard request.
 * Returns { request } or { error }.
 */
function normalizeStoryboardRequest(args = {}) {
  const source = args && typeof args === 'object' ? args : {}
  const brief = cleanText(source.brief ?? source.prompt ?? source.idea, STORYBOARD_MAX_BRIEF_CHARS)
  const providedShots = Array.isArray(source.shots) ? source.shots : null
  if (!brief && !(providedShots && providedShots.length > 0)) {
    return { error: 'Provide a brief (what the film is about) or an explicit shots list.' }
  }

  const rawSeconds = source.targetSeconds ?? source.targetLengthSeconds ?? source.durationSeconds ?? source.lengthSeconds
  let targetSeconds = STORYBOARD_DEFAULT_SECONDS
  if (rawSeconds !== undefined && rawSeconds !== null && rawSeconds !== '') {
    const parsed = Number(rawSeconds)
    if (!Number.isFinite(parsed) || parsed <= 0) return { error: 'targetSeconds must be a positive number of seconds.' }
    targetSeconds = Math.min(STORYBOARD_MAX_SECONDS, Math.max(STORYBOARD_MIN_SECONDS, parsed))
  }

  const aspect = normalizeAspect(source.aspect ?? source.aspectRatio)
  if (!aspect) {
    return { error: `Unsupported aspect "${source.aspect ?? source.aspectRatio}". Use one of ${Object.keys(STORYBOARD_ASPECTS).join(', ')}.` }
  }

  const route = String(source.route || 'local').trim().toLowerCase()
  if (!STORYBOARD_ROUTES[route]) return { error: 'route must be "local" (your ComfyUI, no credits) or "cloud" (Comfy API nodes, spends credits).' }

  const generate = String(source.generate || 'image').trim().toLowerCase()
  if (!STORYBOARD_GENERATE_KINDS[generate]) return { error: 'generate must be "image", "video" or "both".' }
  const kinds = STORYBOARD_GENERATE_KINDS[generate]

  let shotCount
  if (providedShots && providedShots.length > 0) {
    shotCount = providedShots.length
  } else if (source.shotCount !== undefined && source.shotCount !== null && source.shotCount !== '') {
    const parsed = Number(source.shotCount)
    if (!Number.isInteger(parsed) || parsed < STORYBOARD_MIN_SHOTS) return { error: 'shotCount must be a whole number of 1 or more.' }
    shotCount = parsed
  } else {
    shotCount = Math.round(targetSeconds / 4)
  }
  shotCount = Math.max(STORYBOARD_MIN_SHOTS, shotCount)
  if (shotCount > STORYBOARD_MAX_SHOTS) return { error: `A storyboard holds at most ${STORYBOARD_MAX_SHOTS} shots; ${shotCount} were asked for.` }
  if (shotCount * kinds.length > STORYBOARD_MAX_JOBS) {
    return { error: `${shotCount} shots × ${kinds.length} kinds is ${shotCount * kinds.length} jobs; keep it at ${STORYBOARD_MAX_JOBS} or fewer.` }
  }

  const routeInfo = STORYBOARD_ROUTES[route]
  const imageWorkflowId = cleanText(source.imageWorkflowId, 120) || routeInfo.image
  const videoWorkflowId = cleanText(source.videoWorkflowId, 120) || routeInfo.video
  const baseSeedRaw = Number(source.baseSeed)
  const baseSeed = Number.isFinite(baseSeedRaw) ? Math.max(0, Math.floor(baseSeedRaw)) : null

  return {
    request: {
      brief,
      title: cleanText(source.title, 120) || (brief ? cleanText(brief.split(/[.!?\n]/)[0], 60) : 'Storyboard'),
      style: cleanText(source.style, 400),
      targetSeconds: roundTenth(targetSeconds),
      aspect,
      resolution: { ...STORYBOARD_ASPECTS[aspect] },
      route,
      spendsCredits: routeInfo.spendsCredits,
      generate,
      kinds: [...kinds],
      shotCount,
      imageWorkflowId,
      videoWorkflowId,
      baseSeed,
      providedShots,
    },
  }
}

function splitBriefIntoBeats(brief) {
  const sentences = String(brief || '')
    .split(/(?<=[.!?])\s+|\n+|;\s+/)
    .map((part) => part.replace(/[.!?;]+$/, '').trim())
    .filter((part) => part.length > 0)
  return sentences.length > 0 ? sentences : [String(brief || '').trim()].filter(Boolean)
}

// Each shot's prompt is its own text-to-image job, so a later beat such as
// "She reads it by candlelight" must name its subject again.
const LEAD_DETERMINERS = new Set(['a', 'an', 'the', 'one', 'our', 'my', 'his', 'her', 'their', 'this', 'that'])
const PHRASE_BREAKERS = new Set(['with', 'of', 'in', 'on', 'at', 'and', 'to', 'from', 'by', 'for', 'who', 'that', 'which', 'as', 'into'])
const COMMON_VERBS = new Set([
  'is', 'are', 'was', 'were', 'has', 'have', 'had', 'can', 'will', 'must', 'sat', 'ran', 'saw', 'went', 'took', 'found', 'held',
  'stood', 'made', 'came', 'fell', 'met', 'left', 'got', 'gave', 'sent', 'kept', 'lay', 'rode', 'wrote', 'woke', 'won', 'lost',
])
// A brief that opens with a count ("Two kids build a treehouse") has a plural
// subject; the noun ends in -s like a verb, so it is read separately.
const NUMBER_WORDS = new Set(['two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'])
const PLURAL_QUANTIFIERS = new Set(['several', 'some', 'many', 'few', 'both'])
const SUBJECT_PRONOUN = /\b(he|she|they)\b/i
const PLURAL_SUBJECT_PRONOUN = /\b(they)\b/i
const UNRESOLVED_PRONOUN = /\b(he|she|they|it|him|her|them|his|its|their)\b/i

function looksLikeVerb(word) {
  const clean = String(word || '').toLowerCase().replace(/[^a-z']/g, '')
  if (!clean) return false
  if (COMMON_VERBS.has(clean)) return true
  return /(?:[^s]s|ed)$/.test(clean) && !/(?:us|is|ss)$/.test(clean)
}

function looksLikePluralNoun(word) {
  return /^[A-Za-z'-]+$/.test(word) && /[^s]s$/i.test(word) && !/(?:us|is|ss)$/i.test(word)
}

/** "Two kids build a treehouse" → "the two kids"; '' when it is not a counted plural. */
function leadingPluralSubject(words) {
  const lead = words[0].toLowerCase()
  const isNumber = NUMBER_WORDS.has(lead) || /^\d+$/.test(lead)
  if (!isNumber && !PLURAL_QUANTIFIERS.has(lead)) return ''
  for (let end = 1; end < Math.min(words.length - 1, 4); end += 1) {
    const word = words[end]
    if (PHRASE_BREAKERS.has(word.toLowerCase()) || /[^A-Za-z'-]/.test(word)) return ''
    if (!looksLikePluralNoun(word)) continue
    const nounPhrase = words.slice(1, end + 1).join(' ')
    return isNumber ? `the ${words[0].toLowerCase()} ${nounPhrase}` : `the ${nounPhrase}`
  }
  return ''
}

/** "A lighthouse keeper finds a message" → "the lighthouse keeper"; '' when unsure. */
function leadingSubject(sentence) {
  const words = String(sentence || '').trim().split(/\s+/).filter(Boolean)
  if (words.length < 2) return ''
  const lead = words[0].toLowerCase()
  if (NUMBER_WORDS.has(lead) || PLURAL_QUANTIFIERS.has(lead) || /^\d+$/.test(lead)) {
    const plural = leadingPluralSubject(words)
    return plural ? { text: plural, plural: true } : ''
  }
  const hasDeterminer = LEAD_DETERMINERS.has(words[0].toLowerCase())
  const start = hasDeterminer ? 1 : 0
  for (let end = start + 1; end < Math.min(words.length, start + 5); end += 1) {
    if (!looksLikeVerb(words[end])) continue
    const phrase = words.slice(start, end)
    if (phrase.some((word) => PHRASE_BREAKERS.has(word.toLowerCase()) || /[^A-Za-z'-]/.test(word))) return ''
    if (phrase.length === 1 && SUBJECT_PRONOUN.test(phrase[0])) return ''
    return { text: hasDeterminer ? `the ${phrase.join(' ')}` : phrase.join(' '), plural: false }
  }
  return ''
}

function capitalizeFirst(text) {
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : text
}

/**
 * Make every beat stand alone: "She reads it by candlelight" after "A
 * lighthouse keeper finds a message in a bottle" becomes "The lighthouse
 * keeper reads it by candlelight", and a pronoun that is left gets the opening
 * beat as context.
 */
function standaloneBeats(beats) {
  const opening = String(beats[0] || '').trim()
  const subject = leadingSubject(opening)
  return beats.map((raw, index) => {
    let beat = String(raw || '').trim()
    if (index === 0 || !beat) return capitalizeFirst(beat)
    const pronoun = subject && (subject.plural ? PLURAL_SUBJECT_PRONOUN : SUBJECT_PRONOUN)
    if (pronoun && pronoun.test(beat)) {
      beat = beat.replace(pronoun, (match, _word, offset) => (offset === 0 ? capitalizeFirst(subject.text) : subject.text))
    }
    beat = capitalizeFirst(beat)
    if (opening && opening !== raw && UNRESOLVED_PRONOUN.test(beat)) {
      beat = `${beat} (story so far: ${opening.charAt(0).toLowerCase()}${opening.slice(1)})`
    }
    return beat
  })
}

function pickShotType(index, total) {
  if (total > 2 && index === total - 1) return CLOSING_SHOT
  return SHOT_TYPES[index % SHOT_TYPES.length]
}

function videoDurationFor(shotSeconds) {
  return Math.max(2, Math.min(10, Math.round(Number(shotSeconds) || 5)))
}

/**
 * Build the shot list. Uses explicit shots when given (the agent's own
 * breakdown), otherwise splits the brief into beats and assigns coverage.
 */
function buildStoryboardShotList(request) {
  const total = request.shotCount
  const evenSeconds = roundTenth(request.targetSeconds / total)
  const styleSuffix = request.style ? ` ${request.style}.` : ''
  const framingNote = `${request.aspect} frame, consistent characters, wardrobe and lighting across shots.`

  if (Array.isArray(request.providedShots) && request.providedShots.length > 0) {
    const shots = []
    const values = request.providedShots.map((entry) => (entry && typeof entry === 'object' ? entry : { description: entry }))
    const descriptions = values.map((value) => cleanText(value.description ?? value.beat ?? value.action, 600))
    const promptBeats = standaloneBeats(descriptions)
    for (let index = 0; index < values.length; index += 1) {
      const value = values[index]
      const description = descriptions[index]
      const type = pickShotType(index, total)
      const imagePrompt = cleanText(value.imagePrompt ?? value.prompt, STORYBOARD_MAX_PROMPT_CHARS)
        || (description ? `${type.framing}. ${promptBeats[index]}.${styleSuffix} Cinematic storyboard frame, ${framingNote}`.slice(0, STORYBOARD_MAX_PROMPT_CHARS) : '')
      if (!imagePrompt) return { error: `Shot ${index + 1} needs a description or imagePrompt.` }
      const videoPrompt = cleanText(value.videoPrompt, STORYBOARD_MAX_PROMPT_CHARS)
        || `${description ? promptBeats[index] : imagePrompt}. ${type.camera}.${styleSuffix} Cinematic, ${framingNote}`.slice(0, STORYBOARD_MAX_PROMPT_CHARS)
      const seconds = Number(value.durationSeconds)
      const durationSeconds = Number.isFinite(seconds) && seconds > 0 ? roundTenth(Math.min(60, seconds)) : evenSeconds
      shots.push({
        index: index + 1,
        title: cleanText(value.title, 80) || `${type.framing}`,
        description: description || imagePrompt.slice(0, 200),
        imagePrompt,
        videoPrompt,
        negativePrompt: cleanText(value.negativePrompt, 600),
        durationSeconds,
        videoDurationSeconds: videoDurationFor(durationSeconds),
      })
    }
    return { shots }
  }

  const beats = splitBriefIntoBeats(request.brief)
  const promptBeats = standaloneBeats(beats)
  const shots = []
  for (let index = 0; index < total; index += 1) {
    // Spread the beats across the shots so the story order is kept.
    const beatIndex = Math.min(beats.length - 1, Math.floor((index * beats.length) / total))
    const beat = beats[beatIndex]
    const promptBeat = promptBeats[beatIndex]
    const type = pickShotType(index, total)
    shots.push({
      index: index + 1,
      title: type.framing,
      description: beat,
      imagePrompt: `${type.framing}. ${promptBeat}.${styleSuffix} Cinematic storyboard frame, ${framingNote}`.slice(0, STORYBOARD_MAX_PROMPT_CHARS),
      videoPrompt: `${promptBeat}. ${type.framing}, ${type.camera}.${styleSuffix} Cinematic, ${framingNote}`.slice(0, STORYBOARD_MAX_PROMPT_CHARS),
      negativePrompt: '',
      durationSeconds: evenSeconds,
      videoDurationSeconds: videoDurationFor(evenSeconds),
    })
  }
  return { shots }
}

/** Short label stored on each job so results can be matched back to shots. */
function shotPromptLabel(shot, kind) {
  return `Shot ${String(shot.index).padStart(2, '0')} ${kind}: ${shot.title}`.slice(0, 120)
}

/**
 * queue_prompt_generation_batch arguments for an approved shot list. Jobs are
 * emitted shot by shot (image before video), so job N maps back to its shot.
 */
function buildStoryboardBatchArgs(request, shots, { folderId = null } = {}) {
  const jobs = []
  for (const shot of shots) {
    for (const kind of request.kinds) {
      const isVideo = kind === 'video'
      const job = {
        workflowId: isVideo ? request.videoWorkflowId : request.imageWorkflowId,
        prompt: isVideo ? shot.videoPrompt : shot.imagePrompt,
        negativePrompt: shot.negativePrompt || undefined,
        resolution: { ...request.resolution },
        promptLabel: shotPromptLabel(shot, kind),
        promptIndex: shot.index,
        promptCount: shots.length,
      }
      if (isVideo) job.durationSeconds = shot.videoDurationSeconds
      if (request.baseSeed !== null) job.seed = request.baseSeed + jobs.length
      if (folderId) job.folderId = folderId
      jobs.push(job)
    }
  }
  return { jobs, folderId: folderId || undefined }
}

/**
 * The manifest plan_storyboard returns after queueing; the agent hands it to
 * assemble_storyboard_review_cut. queuedJobs is the queue result's jobs list,
 * in submission order.
 */
function buildStoryboardManifest(request, shots, queuedJobs = [], { folderId = null } = {}) {
  const jobs = []
  let cursor = 0
  for (const shot of shots) {
    for (const kind of request.kinds) {
      const queued = queuedJobs[cursor] || {}
      jobs.push({ shotIndex: shot.index, kind, jobId: queued.id ? String(queued.id) : null })
      cursor += 1
    }
  }
  return {
    title: request.title,
    aspect: request.aspect,
    resolution: { ...request.resolution },
    route: request.route,
    generate: request.generate,
    folderId: folderId || null,
    shots: shots.map((shot) => ({ index: shot.index, title: shot.title, description: shot.description, durationSeconds: shot.durationSeconds })),
    jobs,
  }
}

/**
 * Validate a manifest passed back into assemble_storyboard_review_cut.
 * Returns { manifest } or { error }.
 */
function normalizeStoryboardManifest(value) {
  const source = value && typeof value === 'object' ? value : null
  if (!source) return { error: 'Provide the storyboard manifest returned by plan_storyboard.' }
  const shots = (Array.isArray(source.shots) ? source.shots : [])
    .map((shot, position) => ({
      index: Number.isInteger(Number(shot?.index)) && Number(shot.index) > 0 ? Number(shot.index) : position + 1,
      title: cleanText(shot?.title, 80) || `Shot ${position + 1}`,
      description: cleanText(shot?.description, 600),
      durationSeconds: Number(shot?.durationSeconds) > 0 ? roundTenth(Math.min(60, Number(shot.durationSeconds))) : 4,
    }))
    .sort((a, b) => a.index - b.index)
  if (shots.length === 0) return { error: 'The storyboard manifest has no shots.' }
  if (shots.length > STORYBOARD_MAX_SHOTS) return { error: `A storyboard holds at most ${STORYBOARD_MAX_SHOTS} shots.` }
  const shotIndexes = new Set(shots.map((shot) => shot.index))
  const jobs = (Array.isArray(source.jobs) ? source.jobs : [])
    .map((job) => ({
      shotIndex: Number(job?.shotIndex),
      kind: job?.kind === 'video' ? 'video' : 'image',
      jobId: cleanText(job?.jobId, 200) || null,
    }))
    .filter((job) => shotIndexes.has(job.shotIndex) && job.jobId)
  if (jobs.length === 0) return { error: 'The storyboard manifest has no queued job ids. Queue it with plan_storyboard first.' }
  const aspect = normalizeAspect(source.aspect) || '16:9'
  return {
    manifest: {
      title: cleanText(source.title, 120) || 'Storyboard',
      aspect,
      resolution: { ...STORYBOARD_ASPECTS[aspect] },
      route: STORYBOARD_ROUTES[source.route] ? source.route : 'local',
      generate: STORYBOARD_GENERATE_KINDS[source.generate] ? source.generate : 'image',
      folderId: cleanText(source.folderId, 200) || null,
      shots,
      jobs,
    },
  }
}

const TERMINAL_FAILED = new Set(['error', 'failed', 'cancelled', 'canceled'])
const TERMINAL_DONE = new Set(['done', 'completed', 'complete', 'success'])

function classifyJob(job) {
  if (!job) return 'missing'
  const status = String(job.status || '').toLowerCase()
  const assetIds = Array.isArray(job.resultAssetIds) ? job.resultAssetIds.filter(Boolean) : []
  if (assetIds.length > 0) return 'ready'
  if (TERMINAL_FAILED.has(status)) return 'failed'
  if (TERMINAL_DONE.has(status)) return 'failed' // finished without an imported result
  return 'pending'
}

/**
 * Match queue jobs back to shots, in shot order. Prefers the video result
 * when both kinds were generated (falls back to the still).
 * assetsById: Map of project assets (for type/duration).
 */
function collectStoryboardResults(manifest, queueJobs = [], assetsById = new Map()) {
  const byId = new Map((Array.isArray(queueJobs) ? queueJobs : []).map((job) => [String(job?.id || ''), job]))
  const shots = manifest.shots.map((shot) => {
    const shotJobs = manifest.jobs.filter((job) => job.shotIndex === shot.index)
    const entries = shotJobs.map((job) => {
      const live = byId.get(job.jobId) || null
      const state = classifyJob(live)
      const assetId = state === 'ready' ? String(live.resultAssetIds.filter(Boolean)[0]) : null
      return {
        kind: job.kind,
        jobId: job.jobId,
        state,
        progress: live ? Number(live.progress) || 0 : 0,
        error: live?.error || null,
        assetId,
        asset: assetId ? assetsById.get(assetId) || null : null,
      }
    })
    const ready = entries.filter((entry) => entry.state === 'ready' && entry.asset)
    const chosen = ready.find((entry) => entry.kind === 'video') || ready.find((entry) => entry.kind === 'image') || null
    let state = 'ready'
    if (!chosen) {
      if (entries.some((entry) => entry.state === 'pending')) state = 'pending'
      else if (entries.some((entry) => entry.state === 'ready')) state = 'pending' // result asset not in the snapshot yet
      else state = 'failed'
    }
    return {
      index: shot.index,
      title: shot.title,
      description: shot.description,
      durationSeconds: shot.durationSeconds,
      state,
      assetId: chosen?.asset?.id || null,
      assetType: chosen?.asset?.type || null,
      assetName: chosen?.asset?.name || null,
      assetDurationSeconds: Number(chosen?.asset?.duration) > 0 ? Number(chosen.asset.duration) : null,
      kind: chosen?.kind || null,
      jobs: entries.map(({ asset, ...rest }) => rest),
    }
  })
  const counts = { ready: 0, pending: 0, failed: 0 }
  for (const shot of shots) counts[shot.state] += 1
  return { shots, counts, complete: counts.pending === 0 }
}

/**
 * Lay out the review cut: ready shots back to back on one track, in shot
 * order, each with a title card on the layer above for the same span.
 */
function buildReviewCutLayout(collected, { titleCardPrefix = 'Shot' } = {}) {
  const placements = []
  const titleCards = []
  const skipped = []
  let cursor = 0
  for (const shot of collected.shots) {
    if (shot.state !== 'ready' || !shot.assetId) {
      skipped.push({ index: shot.index, title: shot.title, state: shot.state })
      continue
    }
    const durationSeconds = roundTenth(
      shot.assetType === 'video' && shot.assetDurationSeconds
        ? Math.min(shot.assetDurationSeconds, Math.max(shot.durationSeconds, 0.5))
        : shot.durationSeconds
    ) || 1
    placements.push({ shotIndex: shot.index, assetId: shot.assetId, startSeconds: roundTenth(cursor), durationSeconds })
    titleCards.push({
      shotIndex: shot.index,
      text: `${titleCardPrefix} ${String(shot.index).padStart(2, '0')} · ${shot.title}`,
      startSeconds: roundTenth(cursor),
      durationSeconds,
    })
    cursor += durationSeconds
  }
  return { placements, titleCards, skipped, totalSeconds: roundTenth(cursor) }
}

module.exports = {
  STORYBOARD_ASPECTS,
  STORYBOARD_MAX_JOBS,
  STORYBOARD_MAX_SHOTS,
  STORYBOARD_ROUTES,
  STORYBOARD_TIMELINE_NAME,
  buildReviewCutLayout,
  buildStoryboardBatchArgs,
  buildStoryboardManifest,
  buildStoryboardShotList,
  collectStoryboardResults,
  normalizeStoryboardManifest,
  normalizeStoryboardRequest,
  shotPromptLabel,
}
