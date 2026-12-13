/**
 * AI sound effects for a timeline video clip (MMAudio through ComfyUI,
 * kijai/ComfyUI-MMAudio). The plan comes from utils/foleyWorkflow.mjs; this
 * module cuts the clip's source range with FFmpeg (main process, conformed to
 * 25 fps and 384 px high), uploads it to ComfyUI, runs the bundled
 * video_to_audio_mmaudio.json, imports the result into Assets › Generated ›
 * Audio and places it on a new audio track at the clip's start as one undo
 * step (applyFoleyPlacement).
 *
 * Local only: nothing here spends credits.
 */

import comfyui from './comfyui'
import { BUILTIN_WORKFLOW_PATHS } from '../config/workflowRegistry'
import { GENERATED_ASSET_FOLDERS } from '../config/generateWorkspaceConfig'
import { checkWorkflowDependencies } from './workflowDependencies'
import { importAsset, isElectron } from './fileSystem'
import { markPromptHandledByApp } from './comfyPromptGuard'
import { useAssetsStore } from '../stores/assetsStore'
import { useProjectStore } from '../stores/projectStore'
import useTimelineStore from '../stores/timelineStore'
import {
  FOLEY_WORKFLOW_ID, applyFoleyPlacement, buildFoleyWorkflow, cleanFoleyText, planFoleyPlacement,
} from '../utils/foleyWorkflow.mjs'

const POLL_INTERVAL_MS = 2000
// First run also downloads the BigVGAN vocoder (~0.5 GB) inside ComfyUI.
const JOB_TIMEOUT_MS = 30 * 60 * 1000
const AUDIO_EXT_RE = /\.(flac|wav|mp3|ogg|opus|m4a)$/i

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function safeToken(value, fallback) {
  const cleaned = String(value || '').replace(/\.[a-zA-Z0-9]{1,8}$/, '').replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40)
  return cleaned || fallback
}

export function findAudioOutput(entry) {
  for (const nodeOut of Object.values(entry?.outputs || {})) {
    for (const items of Object.values(nodeOut || {})) {
      if (!Array.isArray(items)) continue
      for (const item of items) {
        const filename = String(item?.filename || '')
        if (AUDIO_EXT_RE.test(filename) && String(item?.type || 'output') === 'output') {
          return { filename, subfolder: item.subfolder || '', type: 'output' }
        }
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

async function waitForResult(promptId, onStatus) {
  const startedAt = Date.now()
  let failures = 0
  while (Date.now() - startedAt < JOB_TIMEOUT_MS) {
    await sleep(POLL_INTERVAL_MS)
    try {
      const history = await comfyui.getHistory(promptId)
      failures = 0
      const entry = history?.[promptId]
      if (!entry) {
        onStatus({ status: 'running', message: `Making sound effects… ${Math.round((Date.now() - startedAt) / 1000)}s` })
        continue
      }
      const error = executionError(entry)
      if (error) throw new Error(error)
      const output = findAudioOutput(entry)
      if (output) return output
      if (entry?.status?.completed) throw new Error('ComfyUI finished without an audio file.')
    } catch (error) {
      if (error instanceof Error && !/fetch|network|Failed to/i.test(error.message)) throw error
      failures += 1
      if (failures >= 10) throw new Error('Lost connection to ComfyUI while waiting for the sound effects.')
    }
  }
  throw new Error('The sound effects timed out. They may still finish in ComfyUI; check its queue.')
}

function ensureGeneratedAudioFolder() {
  let parentId = null
  for (const segment of GENERATED_ASSET_FOLDERS.audio) {
    const { folders = [], addFolder } = useAssetsStore.getState()
    if (typeof addFolder !== 'function') return parentId
    const key = segment.toLowerCase()
    let folder = folders.find((entry) => (entry?.parentId || null) === parentId
      && String(entry?.name || '').trim().toLowerCase() === key)
    if (!folder) folder = addFolder({ name: segment, parentId })
    parentId = folder?.id || parentId
  }
  return parentId
}

/**
 * @param {object} options
 * @param {ReturnType<import('../utils/foleyWorkflow.mjs').planFoley>} options.plan
 * @param {string} [options.prompt]          optional text hint ("footsteps on gravel")
 * @param {string} [options.negativePrompt]  sounds to avoid
 * @param {(status: {status: string, message: string}) => void} [options.onStatus]
 * @returns {Promise<{ asset: object, promptId: string, placed: object }>}
 */
export async function runFoley({ plan, prompt = '', negativePrompt, onStatus = () => {} } = {}) {
  if (!plan?.ok) throw new Error(plan?.reason || 'Nothing to make sound effects for.')
  if (!isElectron() || !window.electronAPI?.trimVideoSegment) throw new Error('AI sound effects need the Drama Studio desktop app (FFmpeg).')
  const projectHandle = useProjectStore.getState().currentProjectHandle
  if (!projectHandle) throw new Error('Open a project first.')

  const videoAsset = useAssetsStore.getState().getAssetById(plan.video.assetId)
  if (!videoAsset?.absolutePath) throw new Error('AI sound effects need the clip’s video as a local file in this project.')

  onStatus({ status: 'checking', message: 'Checking the sound-effects setup…' })
  const deps = await checkWorkflowDependencies(FOLEY_WORKFLOW_ID)
  if (deps?.status === 'error') throw new Error(deps.error || 'Could not reach ComfyUI.')
  if ((deps?.missingNodes || []).length || (deps?.missingModels || []).length) {
    throw new Error('MMAudio is not set up yet. Open Settings › Workflow Setup and install “AI Sound Effects (MMAudio)”.')
  }

  const base = safeToken(videoAsset.name, 'clip')
  onStatus({ status: 'preparing', message: 'Cutting the clip…' })
  const video = await window.electronAPI.trimVideoSegment({
    inputPath: videoAsset.absolutePath,
    startSeconds: plan.video.startSeconds,
    durationSeconds: plan.video.durationSeconds,
    fps: plan.video.fps,
    maxHeight: plan.video.maxHeight,
    outputName: `${base}_foley_src`,
  })
  if (!video?.success) throw new Error(video?.error || 'Could not cut the clip.')

  onStatus({ status: 'uploading', message: 'Uploading to ComfyUI…' })
  const stamp = Date.now()
  const uploadName = `drama_studio_foley_src_${stamp}.mp4`
  const upload = await comfyui.uploadLocalFile(video.outputPath, uploadName)

  const response = await fetch(BUILTIN_WORKFLOW_PATHS[FOLEY_WORKFLOW_ID])
  if (!response.ok) throw new Error('Could not load the bundled sound-effects workflow.')
  const hint = cleanFoleyText(prompt)
  const workflow = buildFoleyWorkflow(await response.json(), {
    videoName: upload?.subfolder ? `${upload.subfolder}/${upload.name}` : (upload?.name || uploadName),
    prompt: hint,
    ...(negativePrompt !== undefined ? { negativePrompt } : {}),
    seed: Math.floor(Math.random() * 2147483647),
    durationSeconds: plan.durationSeconds,
    filenamePrefix: `audio/drama_studio_foley_${base}_${stamp}`,
    modelId: plan.modelId,
  })

  onStatus({ status: 'queued', message: 'Queued in ComfyUI…' })
  const promptId = await comfyui.queuePrompt(workflow)
  if (!promptId) throw new Error('ComfyUI did not accept the sound-effects job.')
  markPromptHandledByApp(promptId)

  const output = await waitForResult(promptId, onStatus)
  onStatus({ status: 'importing', message: 'Importing the sound effects…' })
  const fileResponse = await fetch(comfyui.getMediaUrl(output.filename, output.subfolder, output.type))
  if (!fileResponse.ok) throw new Error(`Could not download the sound effects (${fileResponse.status}).`)
  const blob = await fileResponse.blob()
  const file = new File([blob], output.filename, { type: blob.type || 'audio/flac' })
  const assetInfo = await importAsset(projectHandle, file, 'audio')
  const asset = useAssetsStore.getState().addAsset({
    ...assetInfo,
    name: `${videoAsset.name || 'Clip'} (AI sound effects)`,
    type: 'audio',
    url: URL.createObjectURL(file),
    isImported: true,
    folderId: ensureGeneratedAudioFolder(),
    promptId,
    generatedFoley: {
      workflowId: FOLEY_WORKFLOW_ID,
      model: plan.modelId,
      prompt: hint,
      sourceAssetId: videoAsset.id,
      sourceStartSeconds: plan.video.startSeconds,
      durationSeconds: plan.durationSeconds,
      promptId,
      importedAt: new Date().toISOString(),
    },
  })
  if (!asset?.id) throw new Error('The sound effects could not be added to the project.')

  const timeline = useTimelineStore.getState()
  const placement = planFoleyPlacement({ plan, tracks: timeline.tracks, assetDuration: asset.duration ?? assetInfo?.duration })
  const placed = applyFoleyPlacement(useTimelineStore, { asset, placement })
  if (!placed.ok) throw new Error(`${placed.reason} The sound effects are in Assets › Generated › Audio.`)
  onStatus({ status: 'done', message: `Placed on “${placement.trackName}”. Undo with Ctrl+Z.` })
  return { asset, promptId, placed: { ...placed, trackName: placement.trackName } }
}
