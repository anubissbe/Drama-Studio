/**
 * Clip stabilization (renderer side).
 *
 * Turning Stabilize on is one undoable store change (`clip.stabilization`).
 * The stabilized file is prepared in the background by the Electron media
 * preparation queue (`stabilize:run`, see electron/stabilize.cjs) and
 * described on the clip as `clip.stabilizedMedia`, which never creates an
 * undo step. Preview and export use the file only while it matches the
 * clip's settings, source and used range (utils/stabilization.mjs).
 */
import useTimelineStore from '../stores/timelineStore'
import useAssetsStore from '../stores/assetsStore'
import useProjectStore from '../stores/projectStore'
import { getProjectFileUrl, isElectron } from './fileSystem'
import { getOpticalFlowSourceSignature, getRequiredOpticalFlowHandleSeconds } from '../utils/frameSampling'
import {
  STABILIZATION_VERSION,
  buildStabilizationCacheKeys,
  getStabilizationSourceRange,
  getStabilizedMediaUsability,
  isSafeStabilizationCachePath,
  isStabilizationEnabled,
  normalizeStabilizationSettings,
} from '../utils/stabilization.mjs'

const activeJobs = new Map() // clipId -> { outputPath, request, promise }

const errorMessage = (error) => error?.message || String(error || 'Stabilization failed.')

async function resolveSourcePath(projectPath, asset) {
  if (asset?.absolutePath) return asset.absolutePath
  if (!asset?.path || !projectPath || !window.electronAPI?.pathJoin) return null
  return window.electronAPI.pathJoin(projectPath, asset.path)
}

async function readSourceSignature(sourcePath) {
  if (!sourcePath || !window.electronAPI?.getFileInfo) return null
  try {
    return getOpticalFlowSourceSignature(await window.electronAPI.getFileInfo(sourcePath))
  } catch {
    return null
  }
}

function findClip(clipId) {
  return useTimelineStore.getState().clips.find((clip) => clip.id === clipId) || null
}

function getHandleSeconds(clip) {
  const state = useTimelineStore.getState()
  return getRequiredOpticalFlowHandleSeconds(clip, state.transitions, state.clips)
}

export function isStabilizationJobActive(clipId) {
  return activeJobs.has(clipId)
}

/**
 * Everything the native job needs, or a creator-facing reason it cannot run.
 * Exported for tests; has no side effects besides file-info reads.
 */
export async function planStabilization(clipId) {
  if (!isElectron() || !window.electronAPI?.runStabilization) {
    return { ok: false, error: 'Stabilize is available in the Drama Studio desktop app.' }
  }
  const clip = findClip(clipId)
  if (!clip || clip.type !== 'video') return { ok: false, error: 'Select a video clip to stabilize.' }
  const projectPath = useProjectStore.getState().currentProjectHandle
  if (!projectPath || typeof projectPath !== 'string') {
    return { ok: false, error: 'Save the project first. The stabilized file is stored in the project cache.' }
  }
  const asset = useAssetsStore.getState().getAssetById(clip.assetId)
  if (!asset) return { ok: false, error: 'The source media for this clip is missing.' }
  if (asset.settings?.hasAlpha === true) return { ok: false, error: 'Transparent video cannot be stabilized yet.' }
  const sourcePath = await resolveSourcePath(projectPath, asset)
  if (!sourcePath) return { ok: false, error: 'Stabilize needs a local source file.' }
  if (window.electronAPI.exists && !(await window.electronAPI.exists(sourcePath))) {
    return { ok: false, error: 'The source video is offline. Relink it, then stabilize again.' }
  }
  const sourceSignature = await readSourceSignature(sourcePath)
  if (!sourceSignature) return { ok: false, error: 'Drama Studio could not read the source file. Relink it and try again.' }
  const settings = normalizeStabilizationSettings(clip.stabilization)
  const range = getStabilizationSourceRange(clip, { handleSeconds: getHandleSeconds(clip) })
  if (range.duration < 0.1) return { ok: false, error: 'This clip is too short to stabilize.' }
  const keys = buildStabilizationCacheKeys({
    assetId: asset.id, sourceSignature, sourceStart: range.sourceStart, sourceEnd: range.sourceEnd,
    smoothing: settings.smoothing, cropMode: settings.cropMode,
  })
  const [outputPath, trfPath] = await Promise.all([
    window.electronAPI.pathJoin(projectPath, keys.outputPath),
    window.electronAPI.pathJoin(projectPath, keys.trfPath),
  ])
  return {
    ok: true,
    projectPath,
    clip,
    asset,
    settings,
    keys,
    request: {
      projectPath, inputPath: sourcePath, outputPath, trfPath,
      sourceStart: range.sourceStart, sourceEnd: range.sourceEnd,
      smoothing: settings.smoothing, cropMode: settings.cropMode,
      clipId, assetId: asset.id, label: clip.name || asset.name || undefined,
    },
    descriptor: {
      version: STABILIZATION_VERSION,
      key: keys.outputKey,
      path: keys.outputPath,
      trfPath: keys.trfPath,
      assetId: asset.id,
      sourceSignature,
      sourceStart: range.sourceStart,
      sourceEnd: range.sourceEnd,
      smoothing: settings.smoothing,
      cropMode: settings.cropMode,
    },
  }
}

/** The job result may only land on the same clip, source and settings. */
function stillWanted(plan) {
  if (useProjectStore.getState().currentProjectHandle !== plan.projectPath) return null
  const clip = findClip(plan.clip.id)
  if (!clip || !isStabilizationEnabled(clip) || clip.assetId !== plan.asset.id) return null
  const settings = normalizeStabilizationSettings(clip.stabilization)
  if (settings.smoothing !== plan.settings.smoothing || settings.cropMode !== plan.settings.cropMode) return null
  return clip
}

/**
 * May a finished (or failed) job write its outcome onto the clip? Yes while
 * the clip still wants exactly this result, and also when the clip still
 * shows this job's progress (e.g. the creator undid the toggle or a setting
 * while it ran). Otherwise the clip would stay "working" with no job behind
 * it. Usability re-checks settings and range on every read, so landing a
 * file for other settings never shows it.
 */
function canLandResult(plan, run) {
  if (useProjectStore.getState().currentProjectHandle !== plan.projectPath) return false
  const clip = findClip(plan.clip.id)
  if (!clip || clip.assetId !== plan.asset.id) return false
  const newer = activeJobs.get(plan.clip.id)
  if (newer && newer.promise !== run) return false
  if (stillWanted(plan)) return true
  return clip.stabilizedMedia?.status === 'rendering' && clip.stabilizedMedia.key === plan.descriptor.key
}

/**
 * Make sure the clip has a stabilized file for its current settings.
 * `allowBuild: false` only reuses a file that already exists (undo, project
 * open); otherwise the clip is marked so the Inspector offers a re-run.
 */
export async function prepareStabilizedMedia(clipId, { allowBuild = true } = {}) {
  watchStabilizationSources()
  const current = findClip(clipId)
  if (!isStabilizationEnabled(current)) return null
  if (getStabilizedMediaUsability(current, { handleSeconds: getHandleSeconds(current) }).usable) {
    return current.stabilizedMedia
  }
  const plan = await planStabilization(clipId)
  const store = useTimelineStore.getState()
  if (!plan.ok) {
    if (allowBuild && findClip(clipId)) {
      store.setStabilizedMedia(clipId, { ...(current.stabilizedMedia || {}), status: 'failed', error: plan.error, url: undefined, progress: 0 })
    }
    throw new Error(plan.error)
  }
  const active = activeJobs.get(clipId)
  if (active?.outputPath === plan.request.outputPath) return active.promise
  if (active) await cancelStabilization(clipId)

  // Reuse-only: leave the clip as it is when no file exists yet, so the
  // Inspector keeps offering "Stabilize again" without starting work.
  if (!allowBuild && !(await window.electronAPI.exists?.(plan.request.outputPath))) return null

  const previous = current.stabilizedMedia ? { ...current.stabilizedMedia } : null
  store.setStabilizedMedia(clipId, { ...plan.descriptor, status: 'rendering', progress: 0 })

  const removeStatusListener = window.electronAPI.onMediaPreparationStatus?.((snapshot) => {
    const record = (snapshot?.jobs || []).find((job) => job?.kind === 'stabilize' && job.clipId === clipId
      && (job.status === 'encoding' || job.status === 'queued'))
    if (!record || !stillWanted(plan)) return
    const progress = Math.max(0, Math.min(0.99, Number(record.progress) || 0))
    const media = findClip(clipId)?.stabilizedMedia
    if (media?.status !== 'rendering') return
    if (Math.round(progress * 100) === Math.round((Number(media.progress) || 0) * 100) && media.phase === record.phase) return
    useTimelineStore.getState().updateStabilizedMedia(clipId, {
      progress, phase: typeof record.phase === 'string' ? record.phase : undefined,
    })
  })

  const run = (async () => {
    try {
      const result = await window.electronAPI.runStabilization(plan.request)
      if (result?.cancelled) throw Object.assign(new Error('Stabilization cancelled.'), { cancelled: true })
      if (!result?.success) throw new Error(result?.error || 'Stabilization failed.')
      if (!canLandResult(plan, run)) return null
      const url = await getProjectFileUrl(plan.projectPath, plan.descriptor.path)
      if (!url) throw new Error('Drama Studio could not open the stabilized file.')
      if (!canLandResult(plan, run)) return null
      const media = {
        ...plan.descriptor,
        status: 'ready',
        progress: 1,
        url,
        engine: result.engine || 'vidstab',
        sourceStart: Number.isFinite(Number(result.sourceStart)) ? Number(result.sourceStart) : plan.descriptor.sourceStart,
        sourceEnd: Number.isFinite(Number(result.sourceEnd)) ? Number(result.sourceEnd) : plan.descriptor.sourceEnd,
        mediaDuration: Number(result.mediaDuration) > 0 ? Number(result.mediaDuration) : undefined,
        generatedAt: new Date().toISOString(),
      }
      useTimelineStore.getState().setStabilizedMedia(clipId, media)
      return media
    } catch (error) {
      if (canLandResult(plan, run)) {
        const store = useTimelineStore.getState()
        if (error?.cancelled) {
          // Cancel restores whatever the clip had before (original footage if nothing).
          store.setStabilizedMedia(clipId, previous && previous.status === 'ready' ? previous : null)
        } else {
          store.setStabilizedMedia(clipId, { ...plan.descriptor, status: 'failed', progress: 0, error: errorMessage(error) })
        }
      }
      throw error
    } finally {
      if (typeof removeStatusListener === 'function') removeStatusListener()
      if (activeJobs.get(clipId)?.promise === run) activeJobs.delete(clipId)
    }
  })()
  activeJobs.set(clipId, { outputPath: plan.request.outputPath, request: plan.request, promise: run })
  return run
}

/** Turn Stabilize on (one undo step) and start preparing the file. */
export async function stabilizeClip(clipId, settings = {}) {
  const clip = findClip(clipId)
  if (!clip || clip.type !== 'video') throw new Error('Select a video clip to stabilize.')
  useTimelineStore.getState().setClipStabilization(clipId, { ...settings, enabled: true }, true)
  return prepareStabilizedMedia(clipId, { allowBuild: true })
}

/** Change smoothing / crop mode (one undo step) and re-run when on. */
export async function updateStabilizationSettings(clipId, settings = {}) {
  const changed = useTimelineStore.getState().setClipStabilization(clipId, settings, true)
  if (!changed || !isStabilizationEnabled(findClip(clipId))) return null
  return prepareStabilizedMedia(clipId, { allowBuild: true })
}

/** Turn Stabilize off (one undo step): the clip plays the original again. */
export async function turnOffStabilization(clipId) {
  await cancelStabilization(clipId)
  return useTimelineStore.getState().setClipStabilization(clipId, { enabled: false }, true)
}

export async function cancelStabilization(clipId) {
  const active = activeJobs.get(clipId)
  if (!active) return false
  activeJobs.delete(clipId)
  try {
    await window.electronAPI?.cancelStabilization?.(active.request)
  } catch {
    // The job settles on its own; its result is ignored once superseded.
  }
  try { await active.promise } catch { /* Cancelled or failed; state already restored. */ }
  return true
}

/**
 * After a project opens: point saved descriptors at their files, or mark
 * them missing (e.g. the project was moved to another computer without its
 * cache) so the Inspector offers to run Stabilize again.
 */
export async function hydrateStabilizedMedia(projectPath) {
  if (!projectPath || !isElectron() || !window.electronAPI?.exists) return
  watchStabilizationSources()
  const clips = useTimelineStore.getState().clips.filter((clip) => isStabilizationEnabled(clip)
    && clip.stabilizedMedia?.path && clip.stabilizedMedia.status === 'ready' && !clip.stabilizedMedia.url)
  for (const clip of clips) {
    const media = clip.stabilizedMedia
    const stillCurrent = () => useProjectStore.getState().currentProjectHandle === projectPath
      && findClip(clip.id)?.stabilizedMedia?.path === media.path
    try {
      if (!isSafeStabilizationCachePath(media.path)) {
        if (stillCurrent()) useTimelineStore.getState().setStabilizedMedia(clip.id, null)
        continue
      }
      const absolutePath = await window.electronAPI.pathJoin(projectPath, media.path)
      const exists = await window.electronAPI.exists(absolutePath)
      if (!stillCurrent()) continue
      if (!exists) {
        useTimelineStore.getState().updateStabilizedMedia(clip.id, { status: 'missing', url: undefined })
        continue
      }
      const asset = useAssetsStore.getState().getAssetById(clip.assetId)
      const signature = await readSourceSignature(await resolveSourcePath(projectPath, asset))
      if (!stillCurrent()) continue
      if (media.sourceSignature && signature && media.sourceSignature !== signature) {
        useTimelineStore.getState().updateStabilizedMedia(clip.id, {
          status: 'stale', url: undefined, error: 'The source file changed. Run Stabilize again.',
        })
        continue
      }
      const url = await getProjectFileUrl(projectPath, media.path)
      if (!stillCurrent()) continue
      useTimelineStore.getState().updateStabilizedMedia(clip.id, url
        ? { status: 'ready', url }
        : { status: 'missing', url: undefined })
    } catch (error) {
      if (stillCurrent()) {
        useTimelineStore.getState().updateStabilizedMedia(clip.id, { status: 'failed', url: undefined, error: errorMessage(error) })
      }
    }
  }
}

// Relinking a source to a different file must not keep showing frames that
// were stabilized from the old one. Moving the same file is fine: its size
// and modified time (the source signature) are unchanged.
let unsubscribeSourceWatch = null
const sourceLocation = (asset) => JSON.stringify([asset?.path || null, asset?.absolutePath || null, asset?.url || null])

export async function revalidateStabilizedSources(assetIds) {
  const projectPath = useProjectStore.getState().currentProjectHandle
  if (!projectPath || !assetIds?.size) return
  const clips = useTimelineStore.getState().clips.filter((clip) => assetIds.has(clip.assetId)
    && clip.stabilizedMedia?.sourceSignature && clip.stabilizedMedia.status === 'ready')
  for (const clip of clips) {
    const asset = useAssetsStore.getState().getAssetById(clip.assetId)
    const signature = await readSourceSignature(await resolveSourcePath(projectPath, asset))
    const latest = findClip(clip.id)?.stabilizedMedia
    if (!latest || latest.sourceSignature !== clip.stabilizedMedia.sourceSignature) continue
    if (signature !== latest.sourceSignature) {
      useTimelineStore.getState().updateStabilizedMedia(clip.id, {
        status: 'stale', url: undefined,
        error: signature ? 'The source was relinked to a different file. Run Stabilize again.' : 'The source video is offline. Relink it, then run Stabilize again.',
      })
    }
  }
}

export function watchStabilizationSources() {
  if (unsubscribeSourceWatch || typeof useAssetsStore.subscribe !== 'function') return
  let locations = new Map(useAssetsStore.getState().assets.map((asset) => [asset.id, sourceLocation(asset)]))
  unsubscribeSourceWatch = useAssetsStore.subscribe((state) => {
    const changed = new Set()
    const next = new Map()
    for (const asset of state.assets) {
      const location = sourceLocation(asset)
      next.set(asset.id, location)
      if (locations.has(asset.id) && locations.get(asset.id) !== location) changed.add(asset.id)
    }
    locations = next
    if (changed.size) void revalidateStabilizedSources(changed).catch(() => {})
  })
}

/**
 * Export: clipId -> { url, path } of each usable stabilized file. The file is
 * on the source timeline, so the exporter swaps it in without time remapping.
 * Clips whose file is not ready export the original (Export readiness warns).
 */
export async function resolveStabilizedExportSources(clips, { projectHandle, transitions = [], timelineClips = [] } = {}) {
  const sources = new Map()
  for (const clip of clips || []) {
    if (!isStabilizationEnabled(clip)) continue
    const name = clip.name || clip.id
    const usability = getStabilizedMediaUsability(clip, {
      requireUrl: false,
      handleSeconds: getRequiredOpticalFlowHandleSeconds(clip, transitions, timelineClips),
    })
    if (!usability.usable || typeof projectHandle !== 'string' || !projectHandle || !window.electronAPI?.pathJoin) {
      console.warn(`[Export] Stabilized file for "${name}" is not ready; exporting the original footage.`)
      continue
    }
    try {
      const filePath = await window.electronAPI.pathJoin(projectHandle, usability.media.path)
      if (window.electronAPI.exists && !(await window.electronAPI.exists(filePath))) {
        console.warn(`[Export] Stabilized file for "${name}" is missing; exporting the original footage.`)
        continue
      }
      const url = await window.electronAPI.getFileUrlDirect?.(filePath)
      if (url) sources.set(clip.id, { url, path: filePath })
    } catch (error) {
      console.warn(`[Export] Could not open the stabilized file for "${name}":`, errorMessage(error))
    }
  }
  return sources
}
