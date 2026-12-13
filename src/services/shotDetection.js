/**
 * Renderer side of shot detection. The desktop app runs one FFmpeg scdet pass
 * per file in the main process (electron/shotDetect.cjs) and caches the score
 * list there; this module adds progress, cancel and a same-session cache so
 * reopening the dialog or an agent's second call is instant.
 */
import useProjectStore from '../stores/projectStore'

const IN_FLIGHT = new Map()
const RESULTS = new Map()
const MAX_RESULTS = 32

function sourceFor(asset) {
  const projectHandle = useProjectStore.getState().currentProjectHandle
  return {
    url: asset?.url || '',
    absolutePath: asset?.absolutePath || '',
    path: asset?.path || '',
    projectPath: typeof projectHandle === 'string' ? projectHandle : '',
  }
}

const keyFor = (asset) => JSON.stringify([asset?.id, asset?.path || '', asset?.absolutePath || ''])

export function isShotDetectionAvailable() {
  return typeof globalThis.window?.electronAPI?.detectShots === 'function'
}

export function canDetectShotsInAsset(asset) {
  return Boolean(asset && asset.type === 'video' && (asset.path || asset.absolutePath || asset.url))
}

/** The score list from an earlier run in this session, or null. */
export function getCachedShotScores(asset) {
  return RESULTS.get(keyFor(asset)) || null
}

export function isShotDetectionRunning(asset) {
  return IN_FLIGHT.has(keyFor(asset))
}

/**
 * Detect shot changes in a video asset. Resolves to
 * { scores: [{ time, score }], duration, cached }. `onProgress(0..1)` is
 * called while FFmpeg reads the file; aborting `signal` cancels it.
 */
export function detectShotsInAsset(asset, { onProgress, signal } = {}) {
  if (!canDetectShotsInAsset(asset)) return Promise.reject(new Error('Choose a video to look for shots in.'))
  if (!isShotDetectionAvailable()) return Promise.reject(new Error('Shot detection needs the Drama Studio desktop app.'))
  const key = keyFor(asset)
  const cached = RESULTS.get(key)
  if (cached) return Promise.resolve({ ...cached, cached: true })
  const existing = IN_FLIGHT.get(key)
  if (existing) {
    existing.listeners.add(onProgress)
    return existing.promise
  }

  const bridge = globalThis.window.electronAPI
  const jobId = `shots-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  const listeners = new Set([onProgress])
  const unsubscribe = typeof bridge.onShotDetectionProgress === 'function'
    ? bridge.onShotDetectionProgress((event) => {
      if (event?.jobId !== jobId) return
      for (const listener of listeners) { try { listener?.(Number(event.progress) || 0) } catch { /* UI gone. */ } }
    })
    : () => {}
  const onAbort = () => { void bridge.cancelShotDetection?.(jobId) }
  signal?.addEventListener?.('abort', onAbort, { once: true })

  const promise = Promise.resolve()
    .then(() => bridge.detectShots({ source: sourceFor(asset), jobId }))
    .then((response) => {
      if (!response?.success || !Array.isArray(response.scores)) {
        const error = new Error(response?.error || 'Could not look for shots in this video.')
        if (response?.code) error.code = response.code
        throw error
      }
      const result = { scores: response.scores, duration: Number(response.duration) || Number(asset.duration) || null, truncated: Boolean(response.truncated) }
      RESULTS.delete(key)
      RESULTS.set(key, result)
      while (RESULTS.size > MAX_RESULTS) RESULTS.delete(RESULTS.keys().next().value)
      return { ...result, cached: Boolean(response.cached) }
    })
    .finally(() => {
      unsubscribe?.()
      signal?.removeEventListener?.('abort', onAbort)
      if (IN_FLIGHT.get(key)?.promise === promise) IN_FLIGHT.delete(key)
    })
  IN_FLIGHT.set(key, { promise, listeners })
  return promise
}
