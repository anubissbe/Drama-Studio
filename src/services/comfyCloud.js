/**
 * Comfy Cloud (comfy.org) execution, renderer side.
 *
 * Every other generation path queues to a ComfyUI on this machine. This one
 * hands the API-format graph to the main process, which submits it to
 * cloud.comfy.org, polls the job and saves the outputs. The API key never
 * reaches this file.
 */
import { getImportedWorkflowEntry } from '../config/importedWorkflowRegistry'

export const COMFY_CLOUD_PROGRESS_EVENT = 'comfyCloud:progress'

const api = () => (typeof window !== 'undefined' ? window.electronAPI?.comfyCloud || null : null)

export function isComfyCloudAvailable() {
  return Boolean(api()?.run)
}

const unwrap = (response, fallback) => {
  if (response && response.success === false) {
    const error = new Error(response.error || fallback)
    if (response.code) error.code = response.code
    throw error
  }
  return response || {}
}

export async function readComfyCloudSettings() {
  const bridge = api()
  if (!bridge?.getSettings) return { hasKey: false, encryptionAvailable: false }
  try {
    return unwrap(await bridge.getSettings(), 'Could not read the Comfy Cloud settings.')
  } catch {
    return { hasKey: false, encryptionAvailable: false }
  }
}

export async function saveComfyCloudKey(key) {
  const value = String(key || '').trim()
  if (!value) throw new Error('Paste a Comfy Cloud API key first.')
  return unwrap(await api()?.saveKey(value), 'Could not save the Comfy Cloud API key.')
}

export async function forgetComfyCloudKey() {
  return unwrap(await api()?.forgetKey(), 'Could not remove the Comfy Cloud API key.')
}

export async function testComfyCloudKey(key = '') {
  const bridge = api()
  if (!bridge?.testKey) return { ok: false, message: 'Comfy Cloud is only available in the desktop app.' }
  try {
    return unwrap(await bridge.testKey(String(key || '')), 'Could not test the Comfy Cloud API key.')
  } catch (error) {
    return { ok: false, message: error?.message || String(error) }
  }
}

export function subscribeComfyCloudProgress(callback) {
  const unsubscribe = api()?.onProgress?.(callback)
  return typeof unsubscribe === 'function' ? unsubscribe : () => {}
}

/** The API-format graph an imported workflow was converted to, or null. */
export async function readImportedWorkflowGraph(workflowId) {
  const entry = getImportedWorkflowEntry(workflowId)
  const workflowFile = String(entry?.workflowFile || '').trim()
  if (!workflowFile) return null
  const read = await window.electronAPI?.readFile?.(workflowFile, { encoding: 'utf8' })
  if (!read?.success || !read.data) {
    throw new Error(read?.error || 'That workflow has no API-format graph saved yet.')
  }
  const parsed = JSON.parse(read.data)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('That workflow graph could not be read.')
  }
  return parsed
}

/**
 * Run an imported workflow in Comfy Cloud. Returns the saved output paths;
 * importing them into the project is the caller's job.
 */
export async function runImportedWorkflowInCloud(workflowId, { onProgress } = {}) {
  const graph = await readImportedWorkflowGraph(workflowId)
  if (!graph) {
    throw new Error('That workflow has no API-format graph yet. Install its node packs in ComfyUI and import it again.')
  }
  const unsubscribe = onProgress ? subscribeComfyCloudProgress(onProgress) : () => {}
  try {
    const result = unwrap(await api()?.run({ workflow: graph, workflowId }), 'Comfy Cloud could not run that workflow.')
    return { jobId: result.jobId || '', outputs: Array.isArray(result.outputs) ? result.outputs : [] }
  } finally {
    unsubscribe()
  }
}
