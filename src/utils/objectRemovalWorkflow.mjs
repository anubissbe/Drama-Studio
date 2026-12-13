import { getSmartReplaceTransitionExtent } from './smartReplace.mjs'
import { normalizeShapeMask } from './shapeMask.js'

/**
 * Object removal (video inpainting) for a timeline clip: Timeline › clip menu
 * › "Remove an object (AI)…".
 *
 * Pure planning and graph patching for public/workflows/video_object_removal.json,
 * which runs locally on ComfyUI:
 *   VHS_LoadVideo (the clip's source range, cut with FFmpeg)
 *   → mask: SAM3 from a text description, or the clip's drawn shape mask
 *   → GrowMask → grey the object out → Wan 2.1 VACE 1.3B inpaints it
 *   → the inpainted area is blurred-edge composited back onto the ORIGINAL
 *     full-resolution frames, so pixels outside the mask stay untouched.
 *
 * Wan VACE 1.3B (about 4.3 GB) is the model because it fits comfortably on a
 * 24 GB card at ~480p with up to 121 frames; the 14B VACE is 34.7 GB in fp16.
 *
 * The result is imported as a new asset and swapped in through Smart Replace
 * with sourceInSeconds = trimStart - segmentStart, exactly like lip-sync.
 */

export const OBJECT_REMOVAL_WORKFLOW_ID = 'object-removal'
export const OBJECT_REMOVAL_MASK_SOURCES = Object.freeze(['text', 'shape'])
// 121 frames is about 5 s at 24 fps. Wan VACE memory grows with frame count.
export const OBJECT_REMOVAL_MAX_FRAMES = 121
export const OBJECT_REMOVAL_MARGIN_SECONDS = 0.25
// Wan 2.1 was trained around 832×480; keep about that many pixels.
const PROCESS_PIXELS = 832 * 480
const DIMENSION_STEP = 16
const MIN_DIMENSION = 256
const DEFAULT_SOURCE_FPS = 24
const DEFAULT_GROW_PIXELS = 12
const DEFAULT_STEPS = 20
const MIN_SEGMENT_SECONDS = 0.2
const EPS = 1e-6
const NEUTRAL_GREY = 0x7f7f7f

const finite = (value) => typeof value === 'number' && Number.isFinite(value)
const positive = (value) => finite(value) && value > 0
const fail = (reason) => ({ ok: false, reason })
const locked = (value) => Boolean(value?.locked || value?.syncLocked || value?.lockMode === 'sync' || value?.syncLock?.mode === 'sync')

function sourceRate(clip) {
  const speed = clip.speed ?? 1
  const scale = clip.sourceTimeScale
    ?? (clip.timelineFps && clip.sourceFps ? clip.timelineFps / clip.sourceFps : 1)
  return speed * scale
}

function timingReason(clip) {
  if (clip.reverse) return 'The clip plays in reverse. Turn reverse off before removing an object.'
  if (Array.isArray(clip.keyframes?.speed) && clip.keyframes.speed.length > 0) return 'The clip has a speed ramp. Remove it before removing an object.'
  if (!positive(sourceRate(clip))) return 'The clip has an invalid playback speed.'
  return ''
}

/** Quick menu check: is this a clip object removal could work on at all? */
export function canRemoveObjectFromClip(clip, track) {
  if (!clip || clip.type !== 'video' || track?.type !== 'video') return false
  if (locked(clip) || locked(track)) return false
  return !timingReason(clip)
}

/**
 * The clip's drawn shape mask as a removal mask: the INSIDE of the shape is
 * the object, whatever the clip's invert setting, with no feather (GrowMask
 * and the soft composite edge handle that). Null when the clip has none.
 */
export function getRemovalShapeMask(clip) {
  const normalized = normalizeShapeMask(clip?.shapeMask)
  if (!normalized) return null
  return { ...normalized, invert: false, feather: 0 }
}

/** Default mask source for the dialog: the drawn shape when the clip has one. */
export function getDefaultMaskSource(clip) {
  return getRemovalShapeMask(clip) ? 'shape' : 'text'
}

/**
 * Validate the chosen mask source. Text needs a description; shape needs a
 * shape mask drawn on the clip (Inspector › Mask, or draw in the viewer).
 */
export function resolveMaskSource({ source, clip, textPrompt } = {}) {
  const chosen = OBJECT_REMOVAL_MASK_SOURCES.includes(source) ? source : getDefaultMaskSource(clip)
  if (chosen === 'shape') {
    const shapeMask = getRemovalShapeMask(clip)
    if (!shapeMask) return fail('Draw a shape mask over the object on this clip first, or describe the object instead.')
    return { ok: true, source: 'shape', shapeMask }
  }
  const prompt = String(textPrompt || '').replace(/\s+/g, ' ').trim()
  if (!prompt) return fail('Describe the object to remove, for example “red car” or “microphone boom”.')
  if (prompt.length > 200) return fail('Keep the description short (under 200 characters).')
  return { ok: true, source: 'text', textPrompt: prompt }
}

/**
 * Processing size for Wan VACE: about 832×480 worth of pixels at the source
 * aspect ratio, not scaled up (beyond rounding), both sides multiples of 16.
 */
export function getProcessingSize(width, height) {
  if (!positive(width) || !positive(height)) {
    // Unknown source size: the standard 16:9 working size. The result is
    // stretched back onto the original frames, so alignment still holds.
    return { width: 848, height: 480 }
  }
  const scale = Math.min(1, Math.sqrt(PROCESS_PIXELS / (width * height)))
  const snap = (value) => Math.max(MIN_DIMENSION, Math.round((value * scale) / DIMENSION_STEP) * DIMENSION_STEP)
  return { width: snap(width), height: snap(height) }
}

/** WanVaceToVideo length: the smallest 4n+1 that covers the frames. */
export function getVaceLength(frameCount) {
  const frames = Math.max(1, Math.ceil(Number(frameCount) || 1))
  return Math.ceil((frames - 1) / 4) * 4 + 1
}

function assetFps(asset) {
  const fps = Number(asset?.fps ?? asset?.settings?.fps)
  return positive(fps) ? fps : null
}

function assetSize(asset) {
  const width = Number(asset?.width ?? asset?.settings?.width)
  const height = Number(asset?.height ?? asset?.settings?.height)
  return positive(width) && positive(height) ? { width, height } : { width: null, height: null }
}

/**
 * Which source seconds of the clip the edit needs (trim plus transition
 * handles plus a small margin), and how many frames that is.
 *
 * @returns {{ ok: false, reason: string } | {
 *   ok: true, clipId: string, assetId: string,
 *   video: { startSeconds: number, durationSeconds: number },
 *   sourceInSeconds: number, segmentSeconds: number, fps: number, frameCount: number,
 *   sourceWidth: number|null, sourceHeight: number|null, width: number, height: number,
 * }}
 */
export function planObjectRemoval({ clips = [], tracks = [], transitions = [], getAsset = () => null, clipId } = {}) {
  const matches = clips.filter((item) => item?.id === clipId)
  const clip = matches[0]
  if (matches.length !== 1) return fail('Select one video clip.')
  const track = tracks.find((item) => item?.id === clip.trackId)
  if (clip.type !== 'video' || track?.type !== 'video') return fail('Object removal works on video clips on a video track.')
  if (locked(clip) || locked(track)) return fail('Unlock the clip and its track first.')
  const reason = timingReason(clip)
  if (reason) return fail(reason)
  const asset = getAsset(clip.assetId)
  if (asset?.type !== 'video') return fail('The clip’s source video is not available.')
  const sourceDuration = Number(asset.duration ?? clip.sourceDuration)
  if (!positive(sourceDuration)) return fail('Wait for the source video’s duration to load.')
  if (!finite(clip.startTime) || !positive(clip.duration)) return fail('The clip has invalid timing.')

  const rate = sourceRate(clip)
  const trimStart = clip.trimStart ?? 0
  const extent = getSmartReplaceTransitionExtent(clip, clips, transitions)
  if (!extent.ok) return fail(extent.reason)
  const needStart = trimStart + (extent.start - clip.startTime) * rate
  const needEnd = trimStart + (extent.end - clip.startTime) * rate
  const trimEnd = trimStart + clip.duration * rate
  if (needStart < -1e-3 || needEnd > sourceDuration + 1e-3) return fail('The clip uses source media beyond the video file. Relink it first.')
  const segStart = Math.max(0, needStart - OBJECT_REMOVAL_MARGIN_SECONDS)
  const segEnd = Math.min(sourceDuration, needEnd + OBJECT_REMOVAL_MARGIN_SECONDS)
  if (segStart > trimStart + EPS || segEnd < trimEnd - 1e-3) return fail('The clip uses source media beyond the video file. Relink it first.')
  const segmentSeconds = segEnd - segStart
  if (segmentSeconds < MIN_SEGMENT_SECONDS) return fail('The clip is too short.')

  const fps = assetFps(asset) ?? (positive(clip.sourceFps) ? clip.sourceFps : DEFAULT_SOURCE_FPS)
  const frameCount = Math.ceil(segmentSeconds * fps - 1e-3)
  if (frameCount > OBJECT_REMOVAL_MAX_FRAMES) {
    const maxSeconds = Math.floor((OBJECT_REMOVAL_MAX_FRAMES / fps) * 10) / 10
    return fail(`Object removal handles up to ${OBJECT_REMOVAL_MAX_FRAMES} frames (about ${maxSeconds} s at this frame rate) per run, and this clip needs ${frameCount}. Split or trim the clip first.`)
  }
  const { width: sourceWidth, height: sourceHeight } = assetSize(asset)
  const size = getProcessingSize(sourceWidth, sourceHeight)

  return {
    ok: true,
    clipId: clip.id,
    assetId: asset.id,
    video: { startSeconds: segStart, durationSeconds: segmentSeconds },
    sourceInSeconds: trimStart - segStart,
    segmentSeconds,
    fps,
    frameCount,
    sourceWidth,
    sourceHeight,
    width: size.width,
    height: size.height,
  }
}

// ---------------------------------------------------------------------------
// Graph patching

const SAM3_CLASSES = new Set(['LoadSAM3Model', 'SAM3VideoSegmentation', 'SAM3Propagate', 'SAM3VideoOutput'])
const SHAPE_NODE_IDS = ['20', '21', '22', '23']
const TEXT_NODE_IDS = ['10', '11', '12', '13']

function clone(value) {
  return JSON.parse(JSON.stringify(value || {}))
}

function need(workflow, id, classType) {
  const node = workflow[id]
  if (!node || node.class_type !== classType || !node.inputs) throw new Error('The bundled object-removal workflow is incomplete.')
  return node
}

/** Keep only the nodes the given output nodes depend on. */
export function pruneToOutputs(workflow, outputIds = []) {
  const keep = new Set()
  const visit = (id) => {
    const key = String(id)
    if (keep.has(key) || !workflow[key]) return
    keep.add(key)
    for (const value of Object.values(workflow[key].inputs || {})) {
      if (Array.isArray(value) && value.length === 2 && typeof value[0] === 'string') visit(value[0])
    }
  }
  outputIds.forEach(visit)
  return Object.fromEntries(Object.entries(workflow).filter(([id]) => keep.has(id)))
}

function cleanPrompt(value, max = 200) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max)
}

function applyMaskSource(workflow, { maskSource, textPrompt, maskImageName, frameCount, width, height }) {
  const grow = need(workflow, '30', 'GrowMask')
  if (maskSource === 'shape') {
    if (!maskImageName) throw new Error('The drawn mask was not uploaded.')
    need(workflow, '20', 'LoadImage').inputs.image = String(maskImageName)
    const scale = need(workflow, '21', 'ImageScale')
    scale.inputs.width = width
    scale.inputs.height = height
    need(workflow, '22', 'RepeatImageBatch').inputs.amount = frameCount
    need(workflow, '23', 'ImageToMask')
    grow.inputs.mask = ['23', 0]
    for (const id of TEXT_NODE_IDS) delete workflow[id]
    return
  }
  if (maskSource !== 'text') throw new Error(`Unknown mask source: ${maskSource}`)
  const prompt = cleanPrompt(textPrompt)
  if (!prompt) throw new Error('Describe the object to remove.')
  const segmentation = need(workflow, '11', 'SAM3VideoSegmentation')
  segmentation.inputs.prompt_mode = 'text'
  segmentation.inputs.text_prompt = prompt
  segmentation.inputs.frame_idx = 0
  need(workflow, '12', 'SAM3Propagate')
  need(workflow, '13', 'SAM3VideoOutput')
  grow.inputs.mask = ['13', 0]
  for (const id of SHAPE_NODE_IDS) delete workflow[id]
}

function checkCommon({ videoName, frameCount, width, height }) {
  if (!videoName) throw new Error('The source video was not uploaded.')
  if (!Number.isInteger(frameCount) || frameCount < 1 || frameCount > OBJECT_REMOVAL_MAX_FRAMES) throw new Error('Invalid frame count.')
  for (const value of [width, height]) {
    if (!Number.isInteger(value) || value < 16 || value % DIMENSION_STEP !== 0) throw new Error('Invalid processing size.')
  }
}

/**
 * Fill video_object_removal.json for one run.
 * @param {object} template  the bundled API-format workflow
 * @param {object} options
 * @param {string} options.videoName      uploaded source range (ComfyUI input name)
 * @param {'text'|'shape'} options.maskSource
 * @param {string} [options.textPrompt]   what to remove (text source)
 * @param {string} [options.maskImageName] uploaded drawn mask PNG (shape source)
 * @param {number} options.frameCount     frames in the source range
 * @param {number} options.width          processing width (multiple of 16)
 * @param {number} options.height         processing height (multiple of 16)
 * @param {number} options.fps            output frame rate (the source's)
 * @param {number} [options.seed]
 * @param {string} [options.filenamePrefix]
 * @param {number} [options.growPixels]
 * @param {number} [options.steps]
 */
export function buildObjectRemovalWorkflow(template, options = {}) {
  const {
    videoName, maskSource, textPrompt, maskImageName, frameCount, width, height, fps,
    seed = 0, filenamePrefix, growPixels = DEFAULT_GROW_PIXELS, steps = DEFAULT_STEPS,
  } = options
  checkCommon({ videoName, frameCount, width, height })
  if (!positive(Number(fps))) throw new Error('Invalid frame rate.')
  const workflow = clone(template)

  const load = need(workflow, '1', 'VHS_LoadVideo')
  load.inputs.video = String(videoName)
  load.inputs.frame_load_cap = frameCount
  load.inputs.skip_first_frames = 0
  load.inputs.select_every_nth = 1
  load.inputs.force_rate = 0
  load.inputs.custom_width = 0
  load.inputs.custom_height = 0
  load.inputs.format = 'None'
  const scale = need(workflow, '2', 'ImageScale')
  scale.inputs.width = width
  scale.inputs.height = height

  applyMaskSource(workflow, { maskSource, textPrompt, maskImageName, frameCount, width, height })
  need(workflow, '30', 'GrowMask').inputs.expand = Math.max(0, Math.min(64, Math.round(Number(growPixels) || 0)))

  // Telling the model what NOT to paint helps it fill with background.
  const object = maskSource === 'text' ? cleanPrompt(textPrompt) : ''
  if (object) {
    const negative = need(workflow, '42', 'CLIPTextEncode')
    negative.inputs.text = `${object}, ${negative.inputs.text}`
  }
  const grey = need(workflow, '50', 'EmptyImage')
  grey.inputs.width = width
  grey.inputs.height = height
  grey.inputs.color = NEUTRAL_GREY
  const vace = need(workflow, '46', 'WanVaceToVideo')
  vace.inputs.width = width
  vace.inputs.height = height
  vace.inputs.length = getVaceLength(frameCount)
  const sampler = need(workflow, '47', 'KSampler')
  sampler.inputs.seed = Math.abs(Math.floor(Number(seed) || 0)) % 2147483647
  sampler.inputs.steps = Math.max(4, Math.min(50, Math.round(Number(steps) || DEFAULT_STEPS)))
  need(workflow, '70', 'CreateVideo').inputs.fps = Math.max(1, Math.min(120, Number(fps)))
  const save = need(workflow, '71', 'SaveVideo')
  if (filenamePrefix) save.inputs.filename_prefix = String(filenamePrefix)
  return pruneToOutputs(workflow, ['71'])
}

/**
 * A one-frame graph that only finds the object (SAM3) on the first frame of
 * the source range and returns the grown mask as an image, so the dialog can
 * show what will be removed before the slow inpaint run.
 */
export function buildObjectRemovalMaskPreviewWorkflow(template, { videoName, textPrompt, width, height } = {}) {
  checkCommon({ videoName, frameCount: 1, width, height })
  const workflow = clone(template)
  const load = need(workflow, '1', 'VHS_LoadVideo')
  load.inputs.video = String(videoName)
  load.inputs.frame_load_cap = 1
  load.inputs.skip_first_frames = 0
  load.inputs.format = 'None'
  const scale = need(workflow, '2', 'ImageScale')
  scale.inputs.width = width
  scale.inputs.height = height
  applyMaskSource(workflow, { maskSource: 'text', textPrompt, frameCount: 1, width, height })
  need(workflow, '60', 'MaskToImage')
  workflow['80'] = { inputs: { images: ['60', 0] }, class_type: 'PreviewImage', _meta: { title: 'Mask Preview' } }
  return pruneToOutputs(workflow, ['80'])
}

// Older ComfyUI-SAM3 releases named the model link `sam3_model` and took
// model_path / hf_token / offload_model; current ones use `sam3_model_config`
// and precision / compile. Fill what an older install requires.
const SAM3_LEGACY_DEFAULTS = Object.freeze({
  model_path: 'models/sam3/sam3.pt',
  hf_token: '',
  offload_model: false,
})
const SAM3_MODEL_LINK_KEYS = ['sam3_model_config', 'sam3_model']

function schemaInputs(schema) {
  return { ...(schema?.input?.required || {}), ...(schema?.input?.optional || {}) }
}

/**
 * Match the SAM3 nodes to the installed ComfyUI-SAM3 version (from
 * /object_info). Nodes the install does not have are left alone: the
 * dependency check reports those.
 */
export function adaptSam3NodesToObjectInfo(workflow, objectInfo) {
  if (!objectInfo || typeof objectInfo !== 'object') return workflow
  const adapted = clone(workflow)
  for (const node of Object.values(adapted)) {
    if (!SAM3_CLASSES.has(node?.class_type)) continue
    const schema = objectInfo[node.class_type]
    if (!schema) continue
    const known = schemaInputs(schema)
    const required = schema?.input?.required || {}
    const linkKey = SAM3_MODEL_LINK_KEYS.find((key) => key in node.inputs)
    const wantedLinkKey = SAM3_MODEL_LINK_KEYS.find((key) => key in known)
    if (linkKey && wantedLinkKey && linkKey !== wantedLinkKey) {
      node.inputs[wantedLinkKey] = node.inputs[linkKey]
      delete node.inputs[linkKey]
    }
    for (const key of Object.keys(node.inputs)) {
      if (!(key in known) && !Array.isArray(node.inputs[key])) delete node.inputs[key]
    }
    for (const key of Object.keys(required)) {
      if (!(key in node.inputs) && key in SAM3_LEGACY_DEFAULTS) node.inputs[key] = SAM3_LEGACY_DEFAULTS[key]
    }
  }
  return adapted
}

/**
 * What blocks a run, given a dependency check. A drawn-mask run does not use
 * SAM3, so a missing ComfyUI-SAM3 only blocks text runs.
 */
export function getBlockingDependencies(deps, maskSource) {
  if (!deps || deps.status === 'no-pack') return { nodes: [], models: [] }
  const nodes = (deps.missingNodes || [])
    .map((node) => node.classType)
    .filter((classType) => maskSource === 'text' || !SAM3_CLASSES.has(classType))
  const models = (deps.missingModels || []).map((model) => model.filename)
  return { nodes, models }
}
