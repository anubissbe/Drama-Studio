// Clean voice: one click to remove background noise and room echo from a
// dialogue clip. Local mode renders a cached, project-owned copy with the
// bundled FFmpeg (electron/audioClean.cjs) — no ComfyUI needed. Studio mode
// runs the bundled Mel-Band RoFormer vocal extraction on ComfyUI; its entry
// points must call ensureComfyFor first.
//
// The clip keeps its original asset; only clip.cleanVoice changes, through
// timelineStore.setClipCleanVoice, as one undo step for the clip and its
// linked audio. Preview, captions and export read the cleaned copy via
// getCleanVoiceUrl / resolveCleanVoiceClipInput.
import { create } from 'zustand'
import useTimelineStore from '../stores/timelineStore'
import useAssetsStore from '../stores/assetsStore'
import useProjectStore from '../stores/projectStore'
import {
  CLEAN_VOICE_VERSION,
  findCleanVoiceStudioOutput,
  getCleanVoiceTargets,
  normalizeCleanVoice,
  normalizeCleanVoicePreset,
} from '../utils/cleanVoice.mjs'

/** Running jobs, keyed by the clip the user started them from. */
export const useCleanVoiceJobs = create(() => ({ jobs: {} }))

const setJob = (clipId, patch) => useCleanVoiceJobs.setState(state => ({
  jobs: patch ? { ...state.jobs, [clipId]: { ...(state.jobs[clipId] || {}), ...patch } } : Object.fromEntries(
    Object.entries(state.jobs).filter(([id]) => id !== clipId)),
}))

const controllers = new Map() // clipId -> { cancel }

const safeToken = value => String(value || 'clip').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60)

function getContext(clipId) {
  const timeline = useTimelineStore.getState()
  const clip = timeline.clips.find(item => item.id === clipId)
  const targets = getCleanVoiceTargets(clip, timeline.clips, timeline.tracks)
  return { clip, targets }
}

async function resolveSourcePath(projectPath, asset) {
  if (asset?.absolutePath) return asset.absolutePath
  if (!asset?.path || !projectPath) return null
  if (/^([a-zA-Z]:[\\/]|\/|\\\\)/.test(asset.path)) return asset.path
  return window.electronAPI.pathJoin(projectPath, asset.path)
}

/** What the Inspector and AI menu show for a selected clip. */
export function getCleanVoiceState(clip, clips, tracks) {
  const targets = getCleanVoiceTargets(clip, clips, tracks)
  const descriptors = targets.map(target => normalizeCleanVoice(target.cleanVoice))
  const enabled = targets.length > 0 && descriptors.every(descriptor => descriptor?.enabled)
  const first = descriptors.find(Boolean) || null
  return {
    available: targets.length > 0,
    targets,
    enabled,
    preset: first?.preset || null,
    mode: first?.mode || null,
  }
}

export function canCleanVoice() {
  return Boolean(window.electronAPI?.renderCleanVoice && window.electronAPI?.prepareCleanVoice)
}

async function runStudioRender({ projectPath, sourcePath, prepared, signal, onProgress }) {
  const [{ default: comfyui, modifyVocalExtractWorkflow }, { BUILTIN_WORKFLOW_PATHS }, { VOCAL_EXTRACT_WORKFLOW_ID },
    { checkWorkflowDependencies }, { markPromptHandledByApp }] = await Promise.all([
    import('./comfyui'), import('../config/workflowRegistry'), import('../config/musicVideoShotConfig'),
    import('./workflowDependencies'), import('./comfyPromptGuard'),
  ])
  if (!projectPath) throw new Error('Save the project before cleaning a voice.')
  onProgress(2, 'Checking the vocal isolation workflow…')
  const dependencyCheck = await checkWorkflowDependencies(VOCAL_EXTRACT_WORKFLOW_ID)
  if (dependencyCheck?.hasBlockingIssues) {
    throw new Error('Studio clean-up needs the ComfyUI-MelBandRoFormer nodes and the MelBandRoformer_fp16 model. Open Workflow Setup and use Install missing on Vocal Extract (Mel-Band), or use Light, Medium or Strong.')
  }
  if (signal.aborted) throw new Error('Clean voice cancelled.')
  onProgress(8, 'Sending audio to ComfyUI…')
  const filename = String(sourcePath).split(/[\\/]/).pop() || 'clean_voice_source.wav'
  const upload = await comfyui.uploadLocalFile(sourcePath, filename)
  const response = await fetch(BUILTIN_WORKFLOW_PATHS[VOCAL_EXTRACT_WORKFLOW_ID])
  if (!response.ok) throw new Error('The vocal isolation workflow could not be loaded.')
  const prefix = `audio/clean_voice_${prepared.key}`
  const workflow = modifyVocalExtractWorkflow(await response.json(), { inputAudio: upload?.name || filename, filenamePrefix: prefix })
  if (signal.aborted) throw new Error('Clean voice cancelled.')
  const promptId = await comfyui.queuePrompt(workflow)
  if (!promptId) throw new Error('ComfyUI did not accept the vocal isolation job.')
  markPromptHandledByApp(promptId)
  const startedAt = Date.now()
  let output = null
  while (!output) {
    if (signal.aborted) {
      const queue = await comfyui.getQueueStatus().catch(() => null)
      const running = (queue?.queue_running || []).some(entry => Array.isArray(entry) && entry[1] === promptId)
      if (running) await comfyui.interrupt()
      throw new Error('Clean voice cancelled.')
    }
    if (Date.now() - startedAt > 30 * 60 * 1000) throw new Error('Vocal isolation took too long. Try again or use a local preset.')
    await new Promise(resolve => setTimeout(resolve, 1000))
    const history = await comfyui.getHistory(promptId).catch(() => null)
    const entry = history?.[promptId]
    if (entry?.status?.status_str === 'error') throw new Error('ComfyUI could not isolate the voice. Check the ComfyUI tab for details.')
    output = findCleanVoiceStudioOutput(entry?.outputs, prefix)
    const elapsed = (Date.now() - startedAt) / 1000
    onProgress(Math.min(90, 10 + Math.round(elapsed / 2)), 'Isolating the voice in ComfyUI…')
  }
  onProgress(94, 'Saving the cleaned voice…')
  const download = await fetch(comfyui.getMediaUrl(output.filename, output.subfolder, output.type))
  if (!download.ok) throw new Error('The cleaned voice could not be downloaded from ComfyUI.')
  const cacheDir = await window.electronAPI.pathJoin(projectPath, 'cache', 'clean_voice')
  const created = await window.electronAPI.createDirectory(cacheDir)
  if (created?.success === false) throw new Error(created.error || 'Could not create the project cache folder.')
  const written = await window.electronAPI.writeFileFromArrayBuffer(prepared.outputPath, await download.arrayBuffer())
  if (written?.success === false) throw new Error(written.error || 'The cleaned voice could not be saved in the project.')
}

/**
 * Clean the voice of the clip (or the audio linked to a video clip) and swap
 * its audio to the cleaned copy. Resolves with the store result.
 */
export async function cleanVoiceForClip(clipId, { preset = 'medium', mode = 'local' } = {}) {
  if (controllers.has(clipId)) throw new Error('This voice is already being cleaned.')
  if (!canCleanVoice()) throw new Error('Clean voice is available in the Drama Studio desktop app.')
  const projectPath = useProjectStore.getState().currentProjectHandle
  if (!projectPath || typeof projectPath !== 'string') throw new Error('Save the project before cleaning a voice.')
  const { targets } = getContext(clipId)
  if (targets.length === 0) throw new Error('Select an audio clip, or a video clip with sound on an audio track.')
  const studio = mode === 'studio'
  const normalizedPreset = normalizeCleanVoicePreset(preset)
  const controller = new AbortController()
  const jobId = `clean-voice-${safeToken(clipId)}-${Date.now().toString(36)}`
  let nativeJob = null
  controllers.set(clipId, {
    cancel: () => {
      controller.abort()
      if (nativeJob) window.electronAPI.cancelCleanVoice?.(nativeJob).catch(() => {})
    },
  })
  setJob(clipId, { status: 'rendering', progress: 0, message: 'Preparing…', error: null, mode, preset: normalizedPreset })
  const report = (progress, message) => setJob(clipId, { progress, ...(message ? { message } : {}) })
  const removeListener = window.electronAPI.onCleanVoiceProgress?.((event = {}) => {
    if (event.jobId && event.jobId === nativeJob) report(Math.max(0, Math.min(99, Number(event.progress) || 0)), 'Cleaning the voice…')
  })
  try {
    const byAsset = new Map()
    const assets = useAssetsStore.getState()
    for (const target of targets) {
      if (byAsset.has(target.assetId)) continue
      const asset = assets.getAssetById(target.assetId)
      if (!asset) throw new Error('The source media for this clip is missing.')
      const sourcePath = await resolveSourcePath(projectPath, asset)
      if (!sourcePath) throw new Error('Clean voice needs a local source file. Relink the media first.')
      const options = { projectPath, inputPath: sourcePath, preset: normalizedPreset, mode: studio ? 'studio' : 'local',
        durationSeconds: Number(asset.duration ?? asset.settings?.duration) || undefined }
      const prepared = await window.electronAPI.prepareCleanVoice(options)
      if (!prepared?.success) throw new Error(prepared?.error || 'Clean voice could not start.')
      // Cancel pressed while preparing: do not start a render nobody wants.
      if (controller.signal.aborted) throw new Error('Clean voice cancelled.')
      if (!prepared.cached) {
        if (studio) {
          await runStudioRender({ projectPath, sourcePath, prepared, signal: controller.signal, onProgress: report })
        } else {
          nativeJob = `${jobId}-${byAsset.size}`
          const result = await window.electronAPI.renderCleanVoice({ ...options, jobId: nativeJob })
          nativeJob = null
          if (!result?.success) throw new Error(result?.cancelled ? 'Clean voice cancelled.' : (result?.error || 'Clean voice failed.'))
        }
      }
      if (controller.signal.aborted) throw new Error('Clean voice cancelled.')
      byAsset.set(target.assetId, prepared)
    }
    // The clip set may have changed while we rendered; re-resolve and apply once.
    const latest = getContext(clipId).targets.filter(target => byAsset.has(target.assetId))
    if (latest.length === 0) throw new Error('The clip changed while its voice was being cleaned. Try again.')
    const result = useTimelineStore.getState().setClipCleanVoice(latest.map(target => target.id), (target) => {
      const prepared = byAsset.get(target.assetId)
      return {
        version: CLEAN_VOICE_VERSION,
        enabled: true,
        mode: studio ? 'studio' : 'local',
        preset: studio ? 'studio' : normalizedPreset,
        path: prepared.relativePath,
        key: prepared.key,
      }
    })
    if (!result.ok) throw new Error(result.reason)
    setJob(clipId, null)
    return result
  } catch (error) {
    const cancelled = controller.signal.aborted || /cancelled/i.test(error?.message || '')
    setJob(clipId, cancelled ? null : { status: 'failed', progress: 0, error: error?.message || String(error) })
    if (cancelled) return { ok: false, cancelled: true }
    throw error
  } finally {
    removeListener?.()
    controllers.delete(clipId)
  }
}

/** Restore the original audio. The cleaned file stays cached for a quick re-enable. */
export function turnOffCleanVoice(clipId) {
  const { targets } = getContext(clipId)
  if (targets.length === 0) return { ok: false, changed: false, reason: 'Select an audio clip first.' }
  return useTimelineStore.getState().setClipCleanVoice(targets.map(target => target.id),
    target => (target.cleanVoice ? { ...target.cleanVoice, enabled: false } : null))
}

export function cancelCleanVoice(clipId) {
  const active = controllers.get(clipId)
  if (!active) return false
  active.cancel()
  return true
}

export function clearCleanVoiceError(clipId) {
  if (useCleanVoiceJobs.getState().jobs[clipId]?.status === 'failed') setJob(clipId, null)
}

/** AI-menu one-click: on with the last strength (Medium by default), or off. */
export async function toggleCleanVoice(clipId) {
  const timeline = useTimelineStore.getState()
  const clip = timeline.clips.find(item => item.id === clipId)
  const state = getCleanVoiceState(clip, timeline.clips, timeline.tracks)
  if (!state.available) throw new Error('Select an audio clip, or a video clip with sound on an audio track.')
  if (state.enabled) return { ...turnOffCleanVoice(clipId), enabled: false }
  // Studio needs ComfyUI; the one-click menu stays on the local path.
  const preset = state.preset && state.preset !== 'studio' ? state.preset : 'medium'
  const result = await cleanVoiceForClip(clipId, { mode: 'local', preset })
  return { ...result, enabled: result?.ok === true }
}
