/**
 * AI sound effects that match the picture (foley), Timeline clip menu.
 *
 * planFoley works out which source seconds of a video clip to send (the
 * clip's own trimmed range, capped per model), buildFoleyWorkflow fills the
 * bundled video_to_audio_mmaudio.json, and applyFoleyPlacement puts the
 * imported result on a new audio track at the clip's start as one undo step.
 *
 * Only real-time clips are supported: a retimed, reversed or ramped clip plays
 * its source at another rate, so audio made from the source would drift.
 */

export const FOLEY_WORKFLOW_ID = 'foley-mmaudio'

/**
 * Per-model limits. MMAudio was trained on 8 s clips; longer runs work but
 * get blurrier and use more memory (the frames are held as one tensor).
 */
export const FOLEY_MODELS = Object.freeze({
  mmaudio: Object.freeze({
    id: 'mmaudio',
    label: 'MMAudio',
    workflowId: FOLEY_WORKFLOW_ID,
    maxSeconds: 20,
    bestSeconds: 8,
    steps: 25,
    cfg: 4.5,
    // Synchformer reads frames at 25 fps; CLIP sees them at 384 px.
    inputFps: 25,
    inputMaxHeight: 384,
  }),
})
export const DEFAULT_FOLEY_MODEL = 'mmaudio'
export const DEFAULT_FOLEY_NEGATIVE = 'music, speech, talking, singing'
export const FOLEY_TRACK_NAME = 'AI sound effects'
const MIN_SECONDS = 0.5
const MAX_PROMPT_LENGTH = 500
const EPS = 1e-6

const finite = (value) => typeof value === 'number' && Number.isFinite(value)
const fail = (reason) => ({ ok: false, reason })

export function getFoleyModel(id = DEFAULT_FOLEY_MODEL) {
  return FOLEY_MODELS[id] || FOLEY_MODELS[DEFAULT_FOLEY_MODEL]
}

function sourceRate(clip) {
  const speed = clip.speed ?? 1
  const scale = clip.sourceTimeScale
    ?? (clip.timelineFps && clip.sourceFps ? clip.timelineFps / clip.sourceFps : 1)
  return speed * scale
}

function realtimeReason(clip) {
  if (clip.reverse) return 'The clip plays in reverse. AI sound effects need it at normal speed.'
  if (Array.isArray(clip.keyframes?.speed) && clip.keyframes.speed.length > 0) return 'The clip has a speed ramp. Remove it first.'
  if (Math.abs(sourceRate(clip) - 1) > 1e-4) return 'The clip is retimed. AI sound effects need it at 100% speed.'
  return ''
}

/** Quick menu check: is this a clip foley could work on at all? */
export function canMakeFoleyForClip(clip, track) {
  if (!clip || clip.type !== 'video' || track?.type !== 'video') return false
  return !realtimeReason(clip)
}

/** Trim a free-text hint to a single clean line the model can use. */
export function cleanFoleyText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_PROMPT_LENGTH)
}

/**
 * @returns {{ ok: false, reason: string } | {
 *   ok: true, clipId: string, modelId: string,
 *   video: { assetId: string, startSeconds: number, durationSeconds: number, fps: number, maxHeight: number },
 *   timelineStartSeconds: number, durationSeconds: number, clipDurationSeconds: number, truncated: boolean,
 * }}
 */
export function planFoley({ clips = [], tracks = [], getAsset = () => null, clipId, modelId = DEFAULT_FOLEY_MODEL } = {}) {
  const model = getFoleyModel(modelId)
  const matches = clips.filter((item) => item?.id === clipId)
  const clip = matches[0]
  if (matches.length !== 1) return fail('Select one video clip.')
  const track = tracks.find((item) => item?.id === clip.trackId)
  if (clip.type !== 'video' || track?.type !== 'video') return fail('AI sound effects work on video clips on a video track.')
  const reason = realtimeReason(clip)
  if (reason) return fail(reason)
  const asset = getAsset(clip.assetId)
  if (asset?.type !== 'video') return fail('The clip’s source video is not available.')
  if (!finite(clip.startTime) || !finite(clip.duration) || clip.duration <= 0) return fail('The clip has invalid timing.')
  if (clip.duration < MIN_SECONDS) return fail('The clip is too short. Use at least half a second.')

  const sourceDuration = Number(asset.duration ?? clip.sourceDuration)
  const trimStart = Math.max(0, clip.trimStart ?? 0)
  if (finite(sourceDuration) && sourceDuration > 0 && trimStart >= sourceDuration - EPS) {
    return fail('The clip uses source media beyond the video file. Relink it first.')
  }
  const available = finite(sourceDuration) && sourceDuration > 0 ? sourceDuration - trimStart : clip.duration
  const wanted = Math.min(clip.duration, available)
  const durationSeconds = Math.min(wanted, model.maxSeconds)
  if (durationSeconds < MIN_SECONDS) return fail('The clip is too short. Use at least half a second.')

  return {
    ok: true,
    clipId: clip.id,
    modelId: model.id,
    video: {
      assetId: asset.id,
      startSeconds: trimStart,
      durationSeconds,
      fps: model.inputFps,
      maxHeight: model.inputMaxHeight,
    },
    timelineStartSeconds: clip.startTime,
    durationSeconds,
    clipDurationSeconds: clip.duration,
    truncated: clip.duration - durationSeconds > 1e-3,
  }
}

/**
 * Fill the bundled video_to_audio_mmaudio.json. Nodes are found by class so
 * a re-exported graph with new ids still works.
 */
export function buildFoleyWorkflow(template, {
  videoName, prompt = '', negativePrompt = DEFAULT_FOLEY_NEGATIVE, seed = 0, durationSeconds,
  filenamePrefix, modelId = DEFAULT_FOLEY_MODEL,
} = {}) {
  const model = getFoleyModel(modelId)
  const workflow = JSON.parse(JSON.stringify(template || {}))
  const byClass = (classType) => Object.values(workflow).find((node) => node?.class_type === classType)
  const load = byClass('LoadVideo')
  const sampler = byClass('MMAudioSampler')
  const save = byClass('SaveAudioAdvanced')
  if (!load || !sampler || !save) throw new Error('The bundled sound-effects workflow is incomplete.')
  if (!videoName) throw new Error('No video was uploaded for the sound effects.')
  const seconds = Number(durationSeconds)
  if (!finite(seconds) || seconds <= 0) throw new Error('Sound effects need a length.')
  load.inputs.file = String(videoName)
  sampler.inputs.prompt = cleanFoleyText(prompt)
  sampler.inputs.negative_prompt = cleanFoleyText(negativePrompt)
  sampler.inputs.seed = Math.abs(Math.floor(Number(seed) || 0)) % 2147483647
  sampler.inputs.duration = Math.round(Math.min(seconds, model.maxSeconds) * 100) / 100
  sampler.inputs.steps = model.steps
  sampler.inputs.cfg = model.cfg
  if (filenamePrefix) save.inputs.filename_prefix = String(filenamePrefix)
  return workflow
}

/** A track name that is not taken yet: "AI sound effects", "AI sound effects 2", … */
export function nextFoleyTrackName(tracks = []) {
  const taken = new Set(tracks.map((track) => String(track?.name || '').trim().toLowerCase()))
  if (!taken.has(FOLEY_TRACK_NAME.toLowerCase())) return FOLEY_TRACK_NAME
  for (let index = 2; index < 1000; index += 1) {
    const name = `${FOLEY_TRACK_NAME} ${index}`
    if (!taken.has(name.toLowerCase())) return name
  }
  return FOLEY_TRACK_NAME
}

/**
 * Where the result goes: always a new audio track, starting where the clip
 * starts, no longer than the range that was sent (the model can round up).
 */
export function planFoleyPlacement({ plan, tracks = [], assetDuration = null } = {}) {
  if (!plan?.ok) return fail(plan?.reason || 'Nothing to place.')
  const generated = Number(assetDuration)
  const duration = finite(generated) && generated > 0 ? Math.min(generated, plan.durationSeconds) : plan.durationSeconds
  return {
    ok: true,
    trackName: nextFoleyTrackName(tracks),
    startTime: plan.timelineStartSeconds,
    duration,
  }
}

/**
 * Put the generated audio on a new audio track as ONE undo step: the history
 * checkpoint is taken before the track is added, and addClip skips its own.
 * `store` is the timeline store (anything with getState()).
 */
export function applyFoleyPlacement(store, { asset, placement } = {}) {
  if (!placement?.ok) return fail(placement?.reason || 'Nothing to place.')
  if (!asset?.id) return fail('The sound effects are not in the project.')
  const state = store.getState()
  state.saveToHistory()
  const track = state.addTrack('audio', { name: placement.trackName, channels: 'stereo' })
  if (!track?.id) return fail('Could not add an audio track.')
  const clip = store.getState().addClip(track.id, asset, placement.startTime, null, {
    saveHistory: false,
    duration: placement.duration,
    trimStart: 0,
    trimEnd: placement.duration,
  })
  if (!clip?.id) {
    // Leave no empty track behind (without removeTrack's own checkpoint); the
    // snapshot above then equals the present state, which undo skips.
    store.setState((current) => ({ tracks: current.tracks.filter((item) => item.id !== track.id) }))
    return fail('Could not place the sound effects on the timeline.')
  }
  return { ok: true, trackId: track.id, clipId: clip.id }
}
