/**
 * Auto-reframe: follow the subject when a clip's aspect differs from the
 * timeline (e.g. 16:9 footage on a 9:16 timeline).
 *
 * Two ways to find the subject:
 * - 'subject-mask' (preferred): the bundled SAM3 mask workflow in ComfyUI,
 *   on a cut of just the clip's source range. Callers must pass the
 *   ensureComfyFor('Auto-reframe') guard first.
 * - 'motion' (no ComfyUI): FFmpeg decodes tiny grayscale frames in the main
 *   process (electron/reframeAnalysis.cjs); motion + contrast give a
 *   subject estimate here.
 *
 * Both end in utils/reframePath.mjs: smoothing, keyframes, and a stored
 * track (clip.reframe) that "Follow subject" exports reuse. The timeline
 * change is one undo step (timelineStore.applyAutoReframe).
 */

import comfyui, { modifyMaskWorkflow } from './comfyui'
import { BUILTIN_WORKFLOW_PATHS } from '../config/workflowRegistry'
import { checkWorkflowDependencies } from './workflowDependencies'
import { isElectron } from './fileSystem'
import { markPromptHandledByApp } from './comfyPromptGuard'
import useTimelineStore from '../stores/timelineStore'
import useAssetsStore from '../stores/assetsStore'
import useProjectStore from '../stores/projectStore'
import { getClipPlaybackTimingAtTimeline } from '../utils/clipPlaybackTiming'
import {
  analyzeLumaFrames,
  buildReframeKeyframes,
  checkAutoReframeEligibility,
  createReframeRecord,
  maskFramesToSamples,
  orientSourceSize,
  smoothSubjectTrack,
} from '../utils/reframePath.mjs'
import {
  DEFAULT_REFRAME_SUBJECT,
  REFRAME_MASK_WORKFLOW_ID,
  applyMaskSampling,
  getMaskJobError,
  getMaskJobImages,
  planMaskSampling,
  rgbaToLumaGrid,
  timeMaskFrames,
} from '../utils/reframeMaskJob.mjs'

const POLL_INTERVAL_MS = 2000
const MASK_JOB_TIMEOUT_MS = 30 * 60 * 1000
const MASK_GRID_WIDTH = 96

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function throwIfAborted(signal) {
  if (signal?.aborted) throw new Error('Auto-reframe was cancelled.')
}

function firstPositive(...values) {
  for (const value of values) {
    const number = Number(value)
    if (Number.isFinite(number) && number > 0) return number
  }
  return 0
}

function getTimelineFrame() {
  const project = useProjectStore.getState()
  const settings = typeof project.getCurrentTimelineSettings === 'function'
    ? project.getCurrentTimelineSettings()
    : (project.currentProject?.settings || {})
  const fps = Number(useTimelineStore.getState().timelineFps) || Number(settings?.fps) || 24
  return {
    frameWidth: firstPositive(settings?.width, 1920),
    frameHeight: firstPositive(settings?.height, 1080),
    fps,
  }
}

/** Displayed source size as the asset records it. */
export function getAssetSourceSize(asset) {
  return {
    width: firstPositive(asset?.settings?.width, asset?.width, asset?.metadata?.width, asset?.mediaInfo?.width),
    height: firstPositive(asset?.settings?.height, asset?.height, asset?.metadata?.height, asset?.mediaInfo?.height),
  }
}

/** Source seconds the clip plays, as [start, end] (works for speed, reverse and ramps). */
export function getClipSourceRange(clip) {
  const duration = Math.max(0, Number(clip?.duration) || 0)
  const start = Number(clip?.startTime) || 0
  const steps = 24
  let lo = Infinity
  let hi = -Infinity
  for (let i = 0; i <= steps; i += 1) {
    const time = getClipPlaybackTimingAtTimeline(clip, start + (duration * i) / steps, 0, { useFrameSampling: false }).time
    if (time < lo) lo = time
    if (time > hi) hi = time
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [0, duration]
  return [Math.max(0, lo), Math.max(lo + 0.05, hi)]
}

/** clip time → source time, for keyframe generation. */
function makeSourceTimeAt(clip) {
  const start = Number(clip?.startTime) || 0
  return (clipTime) => getClipPlaybackTimingAtTimeline(clip, start + clipTime, 0, { useFrameSampling: false }).time
}

/** Can the command run on this clip? { ok, reason, aspectDiffers }. */
export function getAutoReframeEligibility(clip, asset = null) {
  const resolvedAsset = asset || (clip?.assetId ? useAssetsStore.getState().getAssetById?.(clip.assetId) : null)
  const size = getAssetSourceSize(resolvedAsset)
  const frame = getTimelineFrame()
  return checkAutoReframeEligibility({ clip, sourceWidth: size.width, sourceHeight: size.height, ...frame })
}

function clipSignature(clip) {
  return JSON.stringify([clip?.assetId, clip?.startTime, clip?.duration, clip?.trimStart, clip?.trimEnd, clip?.speed, clip?.reverse, clip?.keyframes?.speed || null])
}

async function analyzeWithMotion({ asset, range, signal }) {
  const bridge = typeof window !== 'undefined' ? window.electronAPI : null
  if (typeof bridge?.analyzeReframe !== 'function') {
    throw new Error('Quick tracking needs the Drama Studio desktop app. Restart or update Drama Studio and try again.')
  }
  const projectPath = useProjectStore.getState().currentProjectHandle
  const response = await bridge.analyzeReframe({
    source: {
      ...(asset.path ? { path: asset.path } : {}),
      ...(asset.absolutePath ? { absolutePath: asset.absolutePath } : {}),
      ...(asset.url && !/^blob:/i.test(asset.url) ? { url: asset.url } : {}),
      ...(typeof projectPath === 'string' && projectPath ? { projectPath } : {}),
    },
    options: { startSeconds: range[0], endSeconds: range[1] },
  })
  throwIfAborted(signal)
  if (!response?.success) throw new Error(response?.error || 'Could not analyze this clip.')
  const data = response.data instanceof Uint8Array ? response.data : new Uint8Array(response.data || [])
  const { samples, cuts } = analyzeLumaFrames({ data, width: response.width, height: response.height, fps: response.fps, startTime: response.startSeconds })
  return {
    samples,
    cuts,
    analysisSize: { width: response.displayWidth || response.width, height: response.displayHeight || response.height },
  }
}

async function loadMaskGrid(url) {
  const response = await fetch(url)
  if (!response.ok) throw new Error('Could not read a mask frame from ComfyUI.')
  const bitmap = await createImageBitmap(await response.blob())
  try {
    const scale = Math.min(1, MASK_GRID_WIDTH / Math.max(1, bitmap.width))
    const width = Math.max(1, Math.round(bitmap.width * scale))
    const height = Math.max(1, Math.round(bitmap.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    ctx.drawImage(bitmap, 0, 0, width, height)
    return { grid: rgbaToLumaGrid(ctx.getImageData(0, 0, width, height)), sourceWidth: bitmap.width, sourceHeight: bitmap.height }
  } finally {
    bitmap.close?.()
  }
}

async function waitForMaskJob(promptId, { onStatus, signal }) {
  const startedAt = Date.now()
  let failures = 0
  while (Date.now() - startedAt < MASK_JOB_TIMEOUT_MS) {
    await sleep(POLL_INTERVAL_MS)
    throwIfAborted(signal)
    try {
      const history = await comfyui.getHistory(promptId)
      failures = 0
      const entry = history?.[promptId]
      if (!entry) {
        onStatus(`Finding the subject in ComfyUI… ${Math.round((Date.now() - startedAt) / 1000)}s`)
        continue
      }
      const error = getMaskJobError(entry)
      if (error) throw new Error(error)
      if (entry.status?.completed || Object.keys(entry.outputs || {}).length > 0) return entry
    } catch (error) {
      if (error instanceof Error && !/fetch|network|Failed to/i.test(error.message)) throw error
      failures += 1
      if (failures >= 10) throw new Error('Lost connection to ComfyUI while finding the subject.')
    }
  }
  throw new Error('Finding the subject took too long. It may still finish in ComfyUI; check its queue.')
}

async function analyzeWithSubjectMask({ asset, range, prompt, onStatus, signal }) {
  if (!isElectron() || typeof window.electronAPI?.trimVideoSegment !== 'function') {
    throw new Error('AI subject tracking needs the Drama Studio desktop app.')
  }
  if (!asset.absolutePath) throw new Error('AI subject tracking needs the clip’s video as a local file in this project.')
  onStatus('Checking ComfyUI…')
  if (!(await comfyui.checkConnection())) throw new Error('ComfyUI is not running. Start it, or use Quick track instead.')
  const deps = await checkWorkflowDependencies(REFRAME_MASK_WORKFLOW_ID)
  if ((deps?.missingNodes || []).length) {
    throw new Error('ComfyUI is missing the SAM3 mask nodes. Install Mask Generation in the workflow setup, or use Quick track instead.')
  }
  throwIfAborted(signal)

  const duration = range[1] - range[0]
  const sampling = planMaskSampling(duration)
  onStatus('Cutting the clip…')
  const cut = await window.electronAPI.trimVideoSegment({
    inputPath: asset.absolutePath,
    startSeconds: range[0],
    durationSeconds: duration,
    outputName: 'reframe_source',
  })
  if (!cut?.success) throw new Error(cut?.error || 'Could not cut the clip for tracking.')
  throwIfAborted(signal)

  onStatus('Uploading to ComfyUI…')
  const stamp = Date.now()
  const upload = await comfyui.uploadLocalFile(cut.outputPath, `drama_studio_reframe_${stamp}.mp4`)
  const response = await fetch(BUILTIN_WORKFLOW_PATHS[REFRAME_MASK_WORKFLOW_ID])
  if (!response.ok) throw new Error('Could not load the bundled mask workflow.')
  const outputPrefix = `DramaStudioReframe_${stamp}`
  const workflow = applyMaskSampling(modifyMaskWorkflow(await response.json(), {
    inputFilename: upload?.subfolder ? `${upload.subfolder}/${upload.name}` : (upload?.name || `drama_studio_reframe_${stamp}.mp4`),
    textPrompt: String(prompt || '').trim() || DEFAULT_REFRAME_SUBJECT,
    outputPrefix,
  }), sampling)
  throwIfAborted(signal)

  onStatus('Finding the subject in ComfyUI…')
  const promptId = await comfyui.queuePrompt(workflow)
  if (!promptId) throw new Error('ComfyUI did not accept the tracking job.')
  markPromptHandledByApp(promptId)
  const entry = await waitForMaskJob(promptId, { onStatus, signal })
  const images = timeMaskFrames(getMaskJobImages(entry, outputPrefix), { startSeconds: range[0], rate: sampling.rate })
  if (images.length === 0) throw new Error('ComfyUI finished without mask frames. Try a different subject description.')

  const frames = []
  let analysisSize = null
  for (let index = 0; index < images.length; index += 1) {
    throwIfAborted(signal)
    if (index % 10 === 0) onStatus(`Reading the subject path… ${index + 1}/${images.length}`)
    const image = images[index]
    const { grid, sourceWidth, sourceHeight } = await loadMaskGrid(comfyui.getMediaUrl(image.filename, image.subfolder || '', image.type || 'output'))
    analysisSize ||= { width: sourceWidth, height: sourceHeight }
    frames.push({ time: image.time, grid })
  }
  const samples = maskFramesToSamples(frames)
  if (!samples.some((sample) => sample.x !== null)) {
    throw new Error(`No "${String(prompt || DEFAULT_REFRAME_SUBJECT).trim()}" was found in this clip. Try another description, or Quick track.`)
  }
  // SAM3 has no scene-cut output; shots inside one clip still reset when
  // the subject jumps far between two samples.
  const cuts = []
  for (let i = 1; i < samples.length; i += 1) {
    const a = samples[i - 1]
    const b = samples[i]
    if (a.x !== null && b.x !== null && Math.hypot(b.x - a.x, b.y - a.y) > 0.45) cuts.push(b.time)
  }
  return { samples, cuts, analysisSize }
}

/**
 * Analyze the clip and apply the reframe.
 *
 * @param {object} options
 * @param {string} options.clipId
 * @param {'subject-mask'|'motion'} options.method
 * @param {string} [options.prompt] - what SAM3 should follow (default "person")
 * @param {(message: string) => void} [options.onStatus]
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<{ keyframeCount: number, isStatic: boolean, aspectDiffers: boolean, cuts: number }>}
 */
export async function runAutoReframe({ clipId, method = 'motion', prompt = '', onStatus = () => {}, signal } = {}) {
  const timeline = useTimelineStore.getState()
  const clip = timeline.clips.find((item) => item.id === clipId)
  const asset = clip?.assetId ? useAssetsStore.getState().getAssetById(clip.assetId) : null
  const eligibility = getAutoReframeEligibility(clip, asset)
  if (!eligibility.ok) throw new Error(eligibility.reason)
  const signature = clipSignature(clip)
  const range = getClipSourceRange(clip)

  const analysis = method === 'subject-mask'
    ? await analyzeWithSubjectMask({ asset, range, prompt, onStatus, signal })
    : (onStatus('Tracking motion in the clip…'), await analyzeWithMotion({ asset, range, signal }))
  throwIfAborted(signal)

  const current = useTimelineStore.getState().clips.find((item) => item.id === clipId)
  if (!current || clipSignature(current) !== signature) {
    throw new Error('The clip changed during analysis. Nothing was applied; run Auto-reframe again.')
  }

  onStatus('Building the camera path…')
  const frame = getTimelineFrame()
  const source = orientSourceSize(getAssetSourceSize(asset), analysis.analysisSize)
  const track = smoothSubjectTrack(analysis.samples, { cuts: analysis.cuts })
  const result = buildReframeKeyframes({
    track,
    clipDuration: current.duration,
    sourceTimeAt: makeSourceTimeAt(current),
    sourceWidth: source.width,
    sourceHeight: source.height,
    frameWidth: frame.frameWidth,
    frameHeight: frame.frameHeight,
    transform: current.transform || {},
    fps: frame.fps,
  })
  const reframe = createReframeRecord({
    track,
    method,
    prompt,
    sourceWidth: source.width,
    sourceHeight: source.height,
    range,
    keyframed: eligibility.aspectDiffers,
  })

  // Same aspect as the timeline: nothing to crop in the edit, so only the
  // subject path is saved (for vertical/square "Follow subject" exports).
  const applied = useTimelineStore.getState().applyAutoReframe(clipId, eligibility.aspectDiffers
    ? { transform: result.transform, keyframes: result.keyframes, reframe }
    : { reframe })
  if (!applied) throw new Error('Could not update the clip.')
  return {
    keyframeCount: eligibility.aspectDiffers ? result.keyframeCount : 0,
    isStatic: eligibility.aspectDiffers ? result.isStatic : true,
    aspectDiffers: eligibility.aspectDiffers,
    cuts: track.cuts.length,
  }
}
