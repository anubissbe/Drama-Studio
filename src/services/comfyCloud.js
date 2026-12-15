/**
 * Comfy Cloud (comfy.org) execution, renderer side.
 *
 * Every other generation path queues to a ComfyUI on this machine. This one
 * hands the API-format graph to the main process, which submits it to
 * cloud.comfy.org, polls the job and saves the outputs. The API key never
 * reaches this file.
 */
import { getImportedWorkflowEntry } from '../config/importedWorkflowRegistry'
import { BUILTIN_WORKFLOW_PATHS } from '../config/workflowRegistry'
import { applyCloudRunInputs } from '../utils/comfyCloudRun.mjs'
import { importedCloudPrimaryInputs, importedWorkflowCloudReady, readImportedCloudGraph } from '../utils/importedWorkflowCloud.mjs'
import { applyImportedWorkflowBindings } from './importedWorkflowBindings'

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

/** Ask Comfy Cloud to stop a running job. The run then ends as "cancelled". */
export async function cancelComfyCloudJob(jobId) {
  const id = String(jobId || '').trim()
  if (!id) throw new Error('There is no Comfy Cloud job to cancel yet.')
  const bridge = api()
  if (!bridge?.cancel) throw new Error('Comfy Cloud is only available in the desktop app.')
  const result = unwrap(await bridge.cancel(id), 'Could not cancel the Comfy Cloud job.')
  if (result.ok === false) throw new Error(`Comfy Cloud did not accept the cancel (${result.status || 'no answer'}).`)
  return result
}

export function subscribeComfyCloudProgress(callback) {
  const unsubscribe = api()?.onProgress?.(callback)
  return typeof unsubscribe === 'function' ? unsubscribe : () => {}
}

/**
 * The API-format graph an imported workflow was converted to, or null. Works
 * from the registry entry as it was reloaded from disk, so a workflow imported
 * in an earlier session runs just like one imported a minute ago.
 */
export async function readImportedWorkflowGraph(workflowId) {
  const entry = getImportedWorkflowEntry(workflowId)
  return readImportedCloudGraph(entry, window.electronAPI?.readFile)
}

/** True when an imported workflow has a saved graph Comfy Cloud can run. */
export function isImportedWorkflowCloudReady(workflowId) {
  return importedWorkflowCloudReady(getImportedWorkflowEntry(workflowId))
}

/**
 * Run an imported workflow in Comfy Cloud. Without `values` the saved graph
 * runs as imported. With `values` (prompt, negativePrompt, seed,
 * templateParameters) they go through the same field bindings the local queue
 * uses, and `imageFile` is uploaded first for the primary image input.
 * Returns the saved output paths; importing them into the project is the
 * caller's job.
 */
export async function runImportedWorkflowInCloud(workflowId, { onProgress, values = null, imageFile = null } = {}) {
  let graph = await readImportedWorkflowGraph(workflowId)
  if (!graph) {
    throw new Error('That workflow has no API-format graph yet. Install its node packs in ComfyUI and import it again.')
  }
  const bindings = getImportedWorkflowEntry(workflowId)?.bindings || null
  if (bindings && (values || imageFile)) {
    const needs = importedCloudPrimaryInputs(bindings)
    if (needs.video) throw new Error('This workflow takes a video input, which Comfy Cloud cannot receive from here yet. Queue it in your ComfyUI instead.')
    if (needs.image && !imageFile) throw new Error('This workflow needs a reference image before Comfy Cloud can run it.')
    const upload = imageFile ? await uploadFileToComfyCloud(imageFile) : null
    graph = applyImportedWorkflowBindings(graph, bindings, {
      ...(values || {}),
      inputImage: upload?.reference || '',
    })
  }
  const unsubscribe = onProgress ? subscribeComfyCloudProgress(onProgress) : () => {}
  try {
    const result = unwrap(await api()?.run({ workflow: graph, workflowId }), 'Comfy Cloud could not run that workflow.')
    return { jobId: result.jobId || '', outputs: Array.isArray(result.outputs) ? result.outputs : [] }
  } finally {
    unsubscribe()
  }
}

/** Base64 of a File/Blob, in chunks so a large still or video does not blow the stack. */
async function blobToBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  const chunkSize = 0x8000
  let binary = ''
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize))
  }
  return btoa(binary)
}

/**
 * Send one input file to Comfy Cloud and return what a LoadImage node has to
 * reference. Cloud validates that value against the files it stored, so the
 * bytes have to travel before the graph does.
 */
export async function uploadFileToComfyCloud(file, { filename = '' } = {}) {
  const bridge = api()
  if (!bridge?.upload) throw new Error('Uploading inputs to Comfy Cloud needs the desktop app.')
  if (!file) throw new Error('Choose the input file first.')
  const name = String(filename || file.name || `input_${Date.now()}.png`)
  const dataBase64 = await blobToBase64(file)
  const result = unwrap(
    await bridge.upload({ filename: name, contentType: String(file.type || ''), dataBase64 }),
    'Comfy Cloud did not accept that input file.',
  )
  return {
    name: String(result.name || name),
    subfolder: String(result.subfolder || ''),
    reference: String(result.reference || result.name || name),
  }
}

/** The API-format graph a bundled workflow ships with, or null. */
export async function readBundledWorkflowGraph(workflowId) {
  const path = BUILTIN_WORKFLOW_PATHS[String(workflowId || '').trim()]
  if (!path) return null
  const response = await fetch(path)
  if (!response.ok) throw new Error(`Could not read the bundled workflow graph (${response.status}).`)
  const parsed = await response.json()
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('That bundled workflow has no API-format graph.')
  }
  return parsed
}

/**
 * Run a bundled workflow on Comfy Cloud: its own API graph with the creator's
 * prompt, negative prompt, output size and seed, and the reference image
 * uploaded first when the graph loads one.
 * prepareGraph(graph) may return a patched copy (prompt, length) first.
 */
export async function runBundledWorkflowInCloud(workflowId, {
  imageFile = null,
  seed = null,
  prompt = '',
  negativePrompt = '',
  width = null,
  height = null,
  onProgress,
  prepareGraph = null,
} = {}) {
  const bundled = await readBundledWorkflowGraph(workflowId)
  if (!bundled) throw new Error('That workflow only runs in a local ComfyUI; it has no bundled graph.')
  // Optional: the same prompt/length patching a local run applies (Long Shot
  // sends one prompt per segment). The creator inputs and image are set after.
  const graph = typeof prepareGraph === 'function' ? await prepareGraph(bundled) : bundled

  const upload = imageFile ? await uploadFileToComfyCloud(imageFile) : null
  const patched = applyCloudRunInputs(graph, {
    imageReference: upload?.reference || '',
    seed,
    prompt,
    negativePrompt,
    width,
    height,
  })
  if (!upload && patched.imageNodes > 0) {
    throw new Error('This workflow needs a reference image before Comfy Cloud can run it.')
  }

  const unsubscribe = onProgress ? subscribeComfyCloudProgress(onProgress) : () => {}
  try {
    const raw = await api()?.run({ workflow: patched.graph, workflowId })
    const result = unwrap(
      raw,
      'Comfy Cloud could not run that workflow.',
    )
    return { jobId: result.jobId || '', outputs: Array.isArray(result.outputs) ? result.outputs : [], patched }
  } finally {
    unsubscribe()
  }
}
