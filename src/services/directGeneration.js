/**
 * Direct provider generation (your own fal.ai / Gemini API keys), renderer side.
 *
 * The main process holds the keys and talks to the provider; this file asks it
 * for prices, starts a run with the price the person confirmed, follows its
 * progress in the generation monitor and imports the results into
 * Assets › Generated › <type> › <model> with a provenance sidecar. Nothing here
 * needs ComfyUI, so it works in cloud-only mode too.
 */
import useProjectStore from '../stores/projectStore'
import useAssetsStore from '../stores/assetsStore'
import useGenerationMonitorStore from '../stores/generationMonitorStore'
import { getProjectFileUrl, importAsset } from './fileSystem'
import {
  assetProvenanceFromOutput,
  buildDirectAssetName,
  directGeneratedFolderPath,
  importCategoryForOutput,
  monitorProgressForPhase,
  monitorStatusForPhase,
  newDirectJobId,
} from '../utils/directGeneration.mjs'

const api = () => (typeof window !== 'undefined' ? window.electronAPI?.providers || null : null)

export function isDirectProvidersAvailable() {
  return Boolean(api()?.run)
}

const unwrap = (response, fallback) => {
  if (!response || response.success === false) {
    const error = new Error(response?.error || fallback)
    if (response?.code) error.code = response.code
    throw error
  }
  return response
}

export async function listDirectProviders() {
  const bridge = api()
  if (!bridge?.list) return { encryptionAvailable: false, providers: [] }
  const result = unwrap(await bridge.list(), 'Could not read the cloud providers.')
  return { encryptionAvailable: Boolean(result.encryptionAvailable), providers: Array.isArray(result.providers) ? result.providers : [] }
}

export async function saveDirectProviderKey(providerId, key) {
  const value = String(key || '').trim()
  if (!value) throw new Error('Paste an API key first.')
  return unwrap(await api()?.saveKey(providerId, value), 'Could not save that key.')
}

export async function forgetDirectProviderKey(providerId) {
  return unwrap(await api()?.forgetKey(providerId), 'Could not remove that key.')
}

export async function testDirectProviderKey(providerId, key = '') {
  const bridge = api()
  if (!bridge?.testKey) return { ok: false, message: 'Cloud providers are only available in the desktop app.' }
  try {
    return unwrap(await bridge.testKey(providerId, String(key || '')), 'Could not test that key.')
  } catch (error) {
    return { ok: false, message: error?.message || String(error) }
  }
}

export async function estimateDirectCost(input = {}) {
  return unwrap(await api()?.estimate(input), 'Could not estimate the price.')
}

export async function cancelDirectGeneration(jobId) {
  return unwrap(await api()?.cancel(jobId), 'Could not cancel that job.')
}

const MIME_BY_EXTENSION = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' }

async function blobToBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  const chunkSize = 0x8000
  let binary = ''
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize))
  }
  return btoa(binary)
}

/** A project image asset (or a File) as base64 for the provider request. */
export async function readImageForProvider(source) {
  if (!source) return null
  let blob = null
  let name = ''
  if (typeof Blob !== 'undefined' && source instanceof Blob) {
    blob = source
    name = source.name || ''
  } else {
    const handle = useProjectStore.getState().currentProjectHandle
    const url = source.url || (source.path && handle ? await getProjectFileUrl(handle, source.path) : null)
    if (!url) throw new Error('Could not read the reference image.')
    const response = await fetch(url)
    if (!response.ok) throw new Error(`Could not read the reference image (${response.status}).`)
    blob = await response.blob()
    name = source.path || source.name || ''
  }
  const extension = String(name).split('.').pop().toLowerCase()
  const mimeType = MIME_BY_EXTENSION[extension] || blob.type || 'image/png'
  return { base64: await blobToBase64(blob), mimeType }
}

function ensureAssetFolderPath(segments = []) {
  let parentId = null
  for (const segment of segments.map((value) => String(value || '').trim()).filter(Boolean)) {
    const { folders = [], addFolder } = useAssetsStore.getState()
    const wanted = segment.toLowerCase()
    let folder = folders.find((entry) => (entry?.parentId || null) === parentId && String(entry?.name || '').trim().toLowerCase() === wanted)
    if (!folder) folder = addFolder({ name: segment, parentId })
    parentId = folder?.id || parentId
  }
  return parentId
}

async function importOutputs(result, { prompt, folderId = null }) {
  const project = useProjectStore.getState()
  const handle = project.currentProjectHandle
  if (!handle) {
    return { assets: [], kept: result.outputs.map((output) => output.path) }
  }
  const assets = []
  for (let index = 0; index < result.outputs.length; index += 1) {
    const output = result.outputs[index]
    const category = importCategoryForOutput(output.type)
    const info = await importAsset(handle, output.path, category)
    const provenance = assetProvenanceFromOutput(output, result)
    const targetFolderId = folderId && useAssetsStore.getState().folders.some((folder) => folder.id === folderId)
      ? folderId
      : ensureAssetFolderPath(directGeneratedFolderPath(output.type, result.modelLabel))
    let url = null
    try {
      url = await getProjectFileUrl(handle, info.path)
    } catch {
      url = null
    }
    // The sidecar travels with the file inside the project, so the record of
    // who made it and for how much survives a move to another machine.
    if (info.absolutePath && window.electronAPI?.writeFile) {
      try {
        await window.electronAPI.writeFile(`${info.absolutePath}.provenance.json`, JSON.stringify(output.provenance || provenance, null, 2), { encoding: 'utf8' })
      } catch {
        // The asset keeps its provenance in the project file regardless.
      }
    }
    const asset = useAssetsStore.getState().addAsset({
      ...info,
      name: buildDirectAssetName(prompt, index, result.outputs.length),
      type: category === 'images' ? 'image' : category,
      url,
      prompt,
      isImported: true,
      folderId: targetFolderId,
      provenance,
      settings: { ...(info.settings || {}), seed: provenance.seed },
    })
    assets.push(asset)
  }
  try {
    await project.saveProject?.()
  } catch (error) {
    console.warn('Saving the project after a direct generation failed:', error)
  }
  return { assets, kept: [] }
}

/**
 * Run one direct generation end to end. `confirmedCostUsd` must be the price
 * the person agreed to; main refuses anything lower than its own estimate.
 * Resolves with { jobId, assets, kept, result } or throws a plain-words error.
 */
export async function runDirectGeneration({
  providerId,
  modelId,
  modelLabel = '',
  kind = 'image',
  prompt,
  negativePrompt = '',
  imageSource = null,
  durationSeconds = null,
  aspectRatio = '16:9',
  count = 1,
  seed = null,
  confirmedCostUsd,
  folderId = null,
  jobId = newDirectJobId(),
} = {}) {
  const bridge = api()
  if (!bridge?.run) throw new Error('Cloud providers are only available in the desktop app.')
  const monitor = useGenerationMonitorStore.getState()
  const startedAt = Date.now()
  monitor.upsertDirectJob({
    id: jobId,
    route: 'direct',
    workflowId: `${providerId}:${modelId}`,
    workflowLabel: modelLabel || modelId,
    category: kind,
    status: 'uploading',
    progress: 2,
    prompt,
    createdAt: startedAt,
    startedAt,
  })
  const unsubscribe = bridge.onProgress?.((event) => {
    if (event?.jobId !== jobId) return
    if (event.phase === 'failed' || event.phase === 'canceled' || event.phase === 'done') return
    useGenerationMonitorStore.getState().upsertDirectJob({
      id: jobId,
      status: monitorStatusForPhase(event.phase),
      progress: monitorProgressForPhase(event.phase),
    })
  }) || (() => {})

  try {
    const image = imageSource ? await readImageForProvider(imageSource) : null
    const result = unwrap(await bridge.run({
      jobId,
      providerId,
      modelId,
      prompt,
      negativePrompt,
      imageBase64: image?.base64 || '',
      imageMimeType: image?.mimeType || '',
      durationSeconds,
      aspectRatio,
      count,
      seed,
      confirmedCostUsd,
    }), 'The provider could not make that.')
    useGenerationMonitorStore.getState().upsertDirectJob({ id: jobId, status: 'saving', progress: monitorProgressForPhase('importing') })
    const imported = await importOutputs(result, { prompt, folderId })
    const completedAt = Date.now()
    useGenerationMonitorStore.getState().upsertDirectJob({
      id: jobId,
      status: 'done',
      progress: 100,
      completedAt,
      elapsedMs: completedAt - startedAt,
      resultAssetIds: imported.assets.map((asset) => asset.id),
    })
    return { jobId, result, ...imported }
  } catch (error) {
    const canceled = error?.code === 'PROVIDER_CANCELED'
    useGenerationMonitorStore.getState().upsertDirectJob({
      id: jobId,
      status: 'error',
      error: canceled ? 'Canceled.' : (error?.message || String(error)),
      completedAt: Date.now(),
    })
    throw error
  } finally {
    unsubscribe()
  }
}
