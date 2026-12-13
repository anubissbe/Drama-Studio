/**
 * CivitAI browser (renderer side). Wraps window.electronAPI.civitai and adds
 * the product glue: the NSFW preference (a renderer-side setting), the install
 * orchestration that resolves the ComfyUI folder and the cloud-only guard.
 *
 * Main owns the token, the URLs and the folders; this file never builds a
 * download URL it does not hand back through buildCivitaiInstallTask.
 */
import { ensureComfyFor } from '../stores/comfySetupStore'
import {
  buildCivitaiInstallTask,
  civitaiEnumOptions,
  civitaiSizeBytes,
  primaryCivitaiFile,
  civitaiVersionOf,
} from '../utils/civitaiModels.mjs'
import { civitaiWorkflowImportNames, matchCivitaiShowcase } from '../utils/civitaiImageMeta.mjs'

export const OPEN_CIVITAI_BROWSER_EVENT = 'drama-studio-open-civitai-browser'
// Mature content is one app-wide preference (services/matureContent.js); these
// aliases keep the CivitAI names working for the browser and its tests.
export {
  MATURE_CONTENT_SETTING_KEY as CIVITAI_NSFW_SETTING_KEY,
  MATURE_CONTENT_ACK_STORAGE_KEY as CIVITAI_NSFW_ACK_STORAGE_KEY,
} from './matureContent'
export {
  acknowledgeMatureContent as acknowledgeCivitaiNsfw,
  hasAcknowledgedMatureContent as hasAcknowledgedCivitaiNsfw,
  readMatureContentEnabled as readCivitaiNsfwSetting,
  writeMatureContentEnabled as writeCivitaiNsfwSetting,
} from './matureContent'
const COMFY_ROOT_SETTING_KEY = 'comfyRootPath'

const civitaiApi = () => (typeof window !== 'undefined' ? window.electronAPI?.civitai || null : null)
const settingsApi = () => (typeof window !== 'undefined' ? window.electronAPI || null : null)

/** The browser needs the desktop bridge; a plain browser tab has no main process. */
export function isCivitaiBrowserAvailable() {
  return Boolean(civitaiApi()?.search)
}

/** Open the browser over the running app (Generate, Settings, Help). */
export function requestCivitaiBrowser() {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(OPEN_CIVITAI_BROWSER_EVENT))
}

const unwrap = (response, fallbackMessage) => {
  if (response && response.success === false) {
    const error = new Error(response.error || fallbackMessage)
    if (response.code) error.code = response.code
    throw error
  }
  return response || {}
}

export async function getCivitaiEnums() {
  const api = civitaiApi()
  if (!api) return civitaiEnumOptions(null)
  try {
    const response = await api.enums()
    const payload = unwrap(response, 'Could not load the CivitAI filter options.')
    return civitaiEnumOptions(payload)
  } catch {
    return civitaiEnumOptions(null)
  }
}

/** One page of models. Throws with CivitAI's own error name on a bad request. */
export async function searchCivitaiModels(params = {}) {
  const api = civitaiApi()
  if (!api) throw new Error('The CivitAI browser needs the desktop app.')
  const response = await api.search(params)
  const payload = unwrap(response, 'CivitAI search failed.')
  return {
    models: Array.isArray(payload.models) ? payload.models : [],
    nextCursor: String(payload.nextCursor || ''),
  }
}

/** Same normalizer as a list page, so the detail panel renders the same fields. */
export async function getCivitaiModel(id) {
  const api = civitaiApi()
  if (!api) throw new Error('The CivitAI browser needs the desktop app.')
  const payload = unwrap(await api.getModel(id), 'Could not load that CivitAI model.')
  const model = payload.model || payload
  if (!model?.id) throw new Error('Could not load that CivitAI model.')
  return model
}

/**
 * Example images of one version that carry generation data, limited to the
 * creator's own showcase when it can be matched (docs/CIVITAI_INTEGRATION.md §9).
 */
export async function getCivitaiImageExamples({ version = null, username = '', nsfw = false } = {}) {
  const api = civitaiApi()
  if (!api?.imageExamples) throw new Error('The CivitAI browser needs the desktop app.')
  const versionId = Number(version?.id) || 0
  if (!versionId) return { images: [], nextCursor: '' }
  const payload = unwrap(
    await api.imageExamples({ versionId, username: String(username || ''), nsfw: nsfw === true }),
    'Could not load the example images.',
  )
  const images = Array.isArray(payload.images) ? payload.images : []
  return { images: matchCivitaiShowcase(version?.images, images), nextCursor: String(payload.nextCursor || '') }
}

/**
 * Import the ComfyUI workflow saved with an example image as a `tpl-` workflow
 * (same analyze + importComfyTemplate path as Generate › My Workflows). Needs
 * ComfyUI, so cloud-only mode gets the shared prompt instead.
 */
export async function importCivitaiImageWorkflow({ image = {}, modelName = '', nsfw = false, onProgress } = {}) {
  if (!ensureComfyFor('Importing a CivitAI workflow')) {
    return { ok: false, code: 'COMFY_REQUIRED', error: 'Importing a workflow needs ComfyUI.' }
  }
  const api = civitaiApi()
  if (!api?.imageWorkflow) return { ok: false, code: 'BRIDGE', error: 'Importing needs the desktop app.' }
  const progress = (step, message) => { try { onProgress?.(step, message) } catch { /* UI only */ } }
  try {
    progress('fetch', 'Fetching the workflow from CivitAI...')
    const payload = unwrap(
      await api.imageWorkflow({ imageId: Number(image?.id) || 0, nsfw: nsfw === true }),
      'Could not load that workflow from CivitAI.',
    )
    const workflow = payload.image?.workflow
    if (!workflow) return { ok: false, code: 'NO_WORKFLOW', error: 'That image has no ComfyUI workflow attached.' }
    const names = civitaiWorkflowImportNames({ image, modelName })
    // Loaded on use: the importer pulls in the ComfyUI client the host does not need.
    const { importComfyUiWorkflowGraph } = await import('./comfyUiWorkflows')
    const result = await importComfyUiWorkflowGraph(workflow, {
      name: names.name,
      title: names.title,
      sourceUrl: names.sourceUrl,
      description: 'Imported from a CivitAI example image.',
      tags: ['civitai'],
      onProgress,
    })
    return { ok: true, ...result }
  } catch (error) {
    return { ok: false, code: error?.code || 'IMPORT', error: error?.message || 'The workflow could not be imported.' }
  }
}

export async function readCivitaiTokenState() {
  const api = civitaiApi()
  if (!api) return { hasToken: false, encryptionAvailable: false }
  try {
    const response = await api.getSettings()
    const payload = unwrap(response, 'Could not read the CivitAI settings.')
    return { hasToken: payload.hasToken === true, encryptionAvailable: payload.encryptionAvailable === true }
  } catch {
    return { hasToken: false, encryptionAvailable: false }
  }
}

export async function saveCivitaiToken(token) {
  const api = civitaiApi()
  if (!api) throw new Error('The CivitAI token can only be saved in the desktop app.')
  const response = await api.saveSettings({ token: String(token || '') })
  return unwrap(response, 'Could not save the CivitAI token.')
}

export async function forgetCivitaiToken() {
  const api = civitaiApi()
  if (!api) throw new Error('The CivitAI token can only be removed in the desktop app.')
  return unwrap(await api.forgetToken(), 'Could not remove the CivitAI token.')
}

export async function testCivitaiToken() {
  const api = civitaiApi()
  if (!api) return { ok: false, reason: 'bridge', message: 'The CivitAI token can only be tested in the desktop app.' }
  try {
    const response = await api.testToken()
    if (response && response.success === false) {
      return { ok: false, reason: 'error', message: response.error || 'Could not test the CivitAI token.' }
    }
    return { ok: response?.ok === true, reason: response?.reason || '', message: response?.message || '' }
  } catch (error) {
    return { ok: false, reason: 'error', message: error?.message || 'Could not test the CivitAI token.' }
  }
}

/** Where a file with no natural ComfyUI folder goes; '' when the picker was cancelled. */
export async function chooseCivitaiTargetFolder() {
  const api = civitaiApi()
  if (!api?.chooseFolder) return ''
  try {
    const response = await api.chooseFolder()
    if (response?.success === false) return ''
    return String(response?.folder || '')
  } catch {
    return ''
  }
}

/**
 * Which of these files are already in the folder an install would use (same
 * SHA-256, or same name + size). Main lists and hashes; this only asks.
 * Returns `{ folder, byFileId }`, where each answer is `{ installed, path,
 * matchedBy, nameTaken }`; empty when there is no ComfyUI folder or no bridge.
 */
export async function checkCivitaiInstalledFiles({ modelType = '', files = [] } = {}) {
  const empty = { folder: '', byFileId: {} }
  const api = civitaiApi()
  const list = Array.isArray(files) ? files.filter((file) => file?.id) : []
  if (!api?.installed || !list.length) return empty
  try {
    const response = await api.installed({
      modelType: String(modelType || ''),
      files: list.map((file) => ({
        fileId: file.id,
        filename: file.name,
        sizeBytes: civitaiSizeBytes(file.sizeKB),
        sha256: file.sha256,
      })),
    })
    if (!response || response.success === false) return empty
    const byFileId = {}
    for (const result of Array.isArray(response.results) ? response.results : []) {
      if (result?.fileId) byFileId[result.fileId] = result
    }
    return { folder: String(response.folder || ''), byFileId }
  } catch {
    return empty
  }
}

export function subscribeCivitaiProgress(callback) {
  const unsubscribe = civitaiApi()?.onProgress?.(callback)
  return typeof unsubscribe === 'function' ? unsubscribe : () => {}
}

async function resolveComfyRootPath() {
  try {
    const value = await settingsApi()?.getSetting?.(COMFY_ROOT_SETTING_KEY)
    return String(value || '').trim()
  } catch {
    return ''
  }
}

/**
 * Install one file of a model version. Returns `{ ok, skipped, error, targetPath }`
 * and reports byte progress through `onProgress` (the modal subscribes once).
 */
export async function installCivitaiFile({
  model = {},
  version = {},
  file = {},
  targetSubdir = '',
  absoluteTargetDir = '',
  onProgress,
} = {}) {
  if (!ensureComfyFor('civitai-browser')) {
    return { ok: false, code: 'COMFY_REQUIRED', error: 'Install needs ComfyUI. Continue without ComfyUI only browses.' }
  }
  const api = civitaiApi()
  if (!api?.install) return { ok: false, code: 'BRIDGE', error: 'Installing needs the desktop app.' }

  const comfyRootPath = await resolveComfyRootPath()
  if (!comfyRootPath) {
    return { ok: false, code: 'NO_COMFY_ROOT', error: 'Choose your ComfyUI folder in Settings › Workflow setup first.' }
  }

  let task = null
  try {
    task = buildCivitaiInstallTask({ model, version, file, targetSubdir, absoluteTargetDir })
  } catch (error) {
    return { ok: false, code: 'TASK', error: error?.message || 'That file cannot be installed.' }
  }

  const unsubscribe = typeof onProgress === 'function' ? subscribeCivitaiProgress(onProgress) : () => {}
  try {
    const response = await api.install({ comfyRootPath, tasks: [task] })
    if (response && response.success === false) {
      return { ok: false, code: response.code || 'INSTALL', error: response.error || 'The install failed.' }
    }
    const errors = Array.isArray(response?.errors) ? response.errors : []
    if (errors.length) return { ok: false, code: 'INSTALL', error: errors[0], targetPath: '' }
    const result = Array.isArray(response?.results) ? response.results[0] : null
    return {
      ok: true,
      skipped: result?.skipped === true,
      targetPath: result?.targetPath || '',
      error: '',
      filename: result?.filename || task.filename,
    }
  } catch (error) {
    return { ok: false, code: 'INSTALL', error: error?.message || 'The install failed.' }
  } finally {
    unsubscribe()
  }
}

/** The primary file of one version, ready for installCivitaiFile. */
export function civitaiPrimaryFileOf(model = {}, versionId = 0) {
  const version = civitaiVersionOf(model, versionId)
  return { version, file: version ? primaryCivitaiFile(version) : null }
}
