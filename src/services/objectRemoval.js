/**
 * Timeline object removal (video inpainting) on local ComfyUI with the bundled
 * video_object_removal.json (Wan 2.1 VACE 1.3B, SAM3 for text masks). The plan
 * and graph patching live in utils/objectRemovalWorkflow.mjs; this module cuts
 * the clip's source range with FFmpeg (main process, the lip-sync IPC),
 * uploads it, previews or runs the job, and imports the result as a new video
 * asset.
 *
 * It never touches the timeline. The dialog swaps the result in through
 * timelineStore.previewSmartReplace / applySmartReplace, so the change is one
 * undo step and the original stays in the project.
 */

import comfyui from './comfyui'
import { BUILTIN_WORKFLOW_PATHS } from '../config/workflowRegistry'
import { checkWorkflowDependencies } from './workflowDependencies'
import { importAsset, isElectron } from './fileSystem'
import { markPromptHandledByApp } from './comfyPromptGuard'
import { useAssetsStore } from '../stores/assetsStore'
import { useProjectStore } from '../stores/projectStore'
import { getShapeMaskCanvases } from '../utils/shapeMask'
import {
  OBJECT_REMOVAL_WORKFLOW_ID,
  adaptSam3NodesToObjectInfo,
  buildObjectRemovalMaskPreviewWorkflow,
  buildObjectRemovalWorkflow,
  getBlockingDependencies,
} from '../utils/objectRemovalWorkflow.mjs'

const POLL_INTERVAL_MS = 2000
const PREVIEW_TIMEOUT_MS = 10 * 60 * 1000 // first run may download SAM3
const JOB_TIMEOUT_MS = 60 * 60 * 1000
const VIDEO_EXT_RE = /\.(mp4|webm|mov|mkv)$/i
const IMAGE_EXT_RE = /\.(png|jpe?g|webp)$/i

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function safeToken(value, fallback) {
  const cleaned = String(value || '').replace(/\.[a-zA-Z0-9]{1,8}$/, '').replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40)
  return cleaned || fallback
}

const uploadedName = (upload, fallback) => (upload?.subfolder ? `${upload.subfolder}/${upload.name}` : (upload?.name || fallback))

function findOutput(entry, pattern, types) {
  for (const nodeOut of Object.values(entry?.outputs || {})) {
    for (const items of Object.values(nodeOut || {})) {
      if (!Array.isArray(items)) continue
      for (const item of items) {
        const filename = String(item?.filename || '')
        const type = String(item?.type || 'output')
        if (pattern.test(filename) && types.includes(type)) return { filename, subfolder: item.subfolder || '', type }
      }
    }
  }
  return null
}

function executionError(entry) {
  if (String(entry?.status?.status_str || '').toLowerCase() !== 'error') return null
  const messages = Array.isArray(entry?.status?.messages) ? entry.status.messages : []
  const detail = messages
    .filter((message) => Array.isArray(message) && message[0] === 'execution_error')
    .map((message) => message?.[1]?.exception_message || '')
    .filter(Boolean)
    .join('; ')
  return detail || 'ComfyUI reported an execution error.'
}

async function waitForOutput(promptId, { pattern, types, timeoutMs, label, onStatus }) {
  const startedAt = Date.now()
  let failures = 0
  while (Date.now() - startedAt < timeoutMs) {
    await sleep(POLL_INTERVAL_MS)
    try {
      const history = await comfyui.getHistory(promptId)
      failures = 0
      const entry = history?.[promptId]
      if (!entry) {
        onStatus({ status: 'running', message: `${label}… ${Math.round((Date.now() - startedAt) / 1000)}s` })
        continue
      }
      const error = executionError(entry)
      if (error) throw new Error(error)
      const output = findOutput(entry, pattern, types)
      if (output) return output
      if (entry?.status?.completed) throw new Error('ComfyUI finished without an output.')
    } catch (error) {
      if (error instanceof Error && !/fetch|network|Failed to/i.test(error.message)) throw error
      failures += 1
      if (failures >= 10) throw new Error('Lost connection to ComfyUI while waiting for the result.')
    }
  }
  throw new Error('The job timed out. It may still finish in ComfyUI; check its queue.')
}

async function loadTemplate() {
  const response = await fetch(BUILTIN_WORKFLOW_PATHS[OBJECT_REMOVAL_WORKFLOW_ID])
  if (!response.ok) throw new Error('Could not load the bundled object-removal workflow.')
  return response.json()
}

/** Dependency check, filtered to what this mask source needs. Returns /object_info for SAM3 adaptation. */
async function checkSetup(maskSource) {
  let objectInfo
  try {
    objectInfo = await comfyui.getObjectInfo()
  } catch {
    throw new Error('Could not reach ComfyUI. Start it and try again.')
  }
  const deps = await checkWorkflowDependencies(OBJECT_REMOVAL_WORKFLOW_ID, { objectInfo })
  if (deps?.status === 'error') throw new Error(deps.error || 'Could not reach ComfyUI.')
  const blocking = getBlockingDependencies(deps, maskSource)
  if (blocking.nodes.length || blocking.models.length) {
    const parts = []
    if (blocking.models.length) parts.push(`models: ${blocking.models.join(', ')}`)
    if (blocking.nodes.length) parts.push(`nodes: ${blocking.nodes.join(', ')}`)
    throw new Error(`Object Removal is not set up yet (missing ${parts.join('; ')}). Open Settings › Workflow Setup and install Object Removal (Wan VACE).`)
  }
  return objectInfo
}

/**
 * Cut the clip's source range and upload it to ComfyUI. The result is reused
 * by the mask preview and the run.
 * @returns {Promise<{ videoName: string }>}
 */
export async function prepareObjectRemovalSource({ plan, onStatus = () => {} } = {}) {
  if (!plan?.ok) throw new Error(plan?.reason || 'Nothing to process.')
  if (!isElectron() || !window.electronAPI?.trimVideoSegment) throw new Error('Object removal needs the Drama Studio desktop app (FFmpeg).')
  const videoAsset = useAssetsStore.getState().getAssetById(plan.assetId)
  if (!videoAsset?.absolutePath) throw new Error('Object removal needs the clip’s video as a local file in this project.')
  const base = safeToken(videoAsset.name, 'clip')
  onStatus({ status: 'preparing', message: 'Cutting the clip’s source range…' })
  const video = await window.electronAPI.trimVideoSegment({
    inputPath: videoAsset.absolutePath,
    startSeconds: plan.video.startSeconds,
    durationSeconds: plan.video.durationSeconds,
    outputName: `${base}_object_removal_src`,
  })
  if (!video?.success) throw new Error(video?.error || 'Could not cut the video segment.')
  onStatus({ status: 'uploading', message: 'Uploading to ComfyUI…' })
  const fallback = `drama_studio_object_removal_src_${Date.now()}.mp4`
  const upload = await comfyui.uploadLocalFile(video.outputPath, fallback)
  return { videoName: uploadedName(upload, fallback) }
}

/**
 * Find the described object on the first frame of the source range and
 * return the mask as an image URL (blob:, safe to draw on a canvas).
 */
export async function previewObjectRemovalMask({ plan, source, textPrompt, onStatus = () => {} } = {}) {
  if (!source?.videoName) throw new Error('Prepare the source first.')
  onStatus({ status: 'checking', message: 'Checking Object Removal setup…' })
  const objectInfo = await checkSetup('text')
  const workflow = adaptSam3NodesToObjectInfo(buildObjectRemovalMaskPreviewWorkflow(await loadTemplate(), {
    videoName: source.videoName, textPrompt, width: plan.width, height: plan.height,
  }), objectInfo)
  onStatus({ status: 'queued', message: 'Finding the object…' })
  const promptId = await comfyui.queuePrompt(workflow)
  if (!promptId) throw new Error('ComfyUI did not accept the mask preview.')
  markPromptHandledByApp(promptId)
  const output = await waitForOutput(promptId, {
    pattern: IMAGE_EXT_RE, types: ['temp', 'output'], timeoutMs: PREVIEW_TIMEOUT_MS, label: 'Finding the object', onStatus,
  })
  const response = await fetch(comfyui.getMediaUrl(output.filename, output.subfolder, output.type))
  if (!response.ok) throw new Error('Could not load the mask preview.')
  return URL.createObjectURL(await response.blob())
}

/** Rasterize the clip's shape mask (white object on black) and upload it. */
async function uploadShapeMask(shapeMask, stamp) {
  const canvases = getShapeMaskCanvases(shapeMask)
  if (!canvases?.luma) throw new Error('The drawn mask could not be rendered.')
  const blob = await new Promise((resolve) => canvases.luma.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('The drawn mask could not be rendered.')
  const name = `drama_studio_object_removal_mask_${stamp}.png`
  const upload = await comfyui.uploadFile(blob, name)
  return uploadedName(upload, name)
}

/**
 * Run the removal and import the result as a new video asset.
 * @param {object} options
 * @param {object} options.plan     from planObjectRemoval
 * @param {{ videoName: string }} options.source  from prepareObjectRemovalSource
 * @param {{ source: 'text'|'shape', textPrompt?: string, shapeMask?: object }} options.mask  from resolveMaskSource
 * @returns {Promise<{ asset: object, promptId: string }>}
 */
export async function runObjectRemoval({ plan, source, mask, onStatus = () => {} } = {}) {
  if (!plan?.ok) throw new Error(plan?.reason || 'Nothing to process.')
  if (!mask?.ok) throw new Error(mask?.reason || 'Choose what to remove.')
  if (!source?.videoName) throw new Error('Prepare the source first.')
  const projectHandle = useProjectStore.getState().currentProjectHandle
  if (!projectHandle) throw new Error('Open a project first.')
  const videoAsset = useAssetsStore.getState().getAssetById(plan.assetId)
  if (!videoAsset) throw new Error('The clip’s source video is no longer in the project.')

  onStatus({ status: 'checking', message: 'Checking Object Removal setup…' })
  const objectInfo = await checkSetup(mask.source)
  const stamp = Date.now()
  const maskImageName = mask.source === 'shape' ? await uploadShapeMask(mask.shapeMask, stamp) : ''
  const base = safeToken(videoAsset.name, 'clip')
  const seed = Math.floor(Math.random() * 2147483647)
  const workflow = adaptSam3NodesToObjectInfo(buildObjectRemovalWorkflow(await loadTemplate(), {
    videoName: source.videoName,
    maskSource: mask.source,
    textPrompt: mask.textPrompt,
    maskImageName,
    frameCount: plan.frameCount,
    width: plan.width,
    height: plan.height,
    fps: plan.fps,
    seed,
    filenamePrefix: `video/drama_studio_object_removal_${base}_${stamp}`,
  }), objectInfo)

  onStatus({ status: 'queued', message: 'Queued on ComfyUI…' })
  const promptId = await comfyui.queuePrompt(workflow)
  if (!promptId) throw new Error('ComfyUI did not accept the object-removal job.')
  markPromptHandledByApp(promptId)
  const output = await waitForOutput(promptId, {
    pattern: VIDEO_EXT_RE, types: ['output'], timeoutMs: JOB_TIMEOUT_MS, label: 'Removing the object', onStatus,
  })

  onStatus({ status: 'importing', message: 'Importing the cleaned take…' })
  const file = await comfyui.downloadVideo(output.filename, output.subfolder, output.type)
  const assetInfo = await importAsset(projectHandle, file, 'video')
  const asset = useAssetsStore.getState().addAsset({
    ...assetInfo,
    // Smart Replace needs the frame rate; the result keeps the source's.
    fps: assetInfo?.fps ?? plan.fps,
    name: `${videoAsset.name || 'Clip'} (object removed)`,
    type: 'video',
    url: URL.createObjectURL(file),
    isImported: true,
    folderId: videoAsset.folderId ?? null,
    promptId,
    objectRemoval: {
      workflowId: OBJECT_REMOVAL_WORKFLOW_ID,
      model: 'wan2.1_vace_1.3B',
      maskSource: mask.source,
      textPrompt: mask.source === 'text' ? mask.textPrompt : '',
      sourceAssetId: videoAsset.id,
      sourceStartSeconds: plan.video.startSeconds,
      durationSeconds: plan.segmentSeconds,
      seed,
      promptId,
      importedAt: new Date().toISOString(),
    },
  })
  if (!asset?.id) throw new Error('The cleaned take could not be added to the project.')
  onStatus({ status: 'done', message: 'Cleaned take imported.' })
  return { asset, promptId }
}
