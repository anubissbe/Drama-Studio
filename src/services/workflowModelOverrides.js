// Per-workflow model slot overrides for bundled local workflows
// (docs/CIVITAI_INTEGRATION.md §10.2). The overrides name files on this
// machine's ComfyUI, so they live in app storage, not in the project file.

import { BUILTIN_WORKFLOW_PATHS } from '../config/workflowRegistry'
import {
  MODEL_SLOT_FOLDERS,
  applyModelSlotOverrides,
  applyModelSlotOverridesToRequirements,
  findModelSlots,
  normalizeModelOverrideStore,
  updateModelOverrideStore,
} from '../utils/workflowModelSlots.mjs'

export const WORKFLOW_MODEL_OVERRIDES_STORAGE_KEY = 'drama-studio-workflow-model-overrides-v1'
export const WORKFLOW_MODEL_OVERRIDES_CHANGED_EVENT = 'drama-studio-workflow-model-overrides-changed'

function readStore() {
  try {
    if (typeof localStorage === 'undefined') return {}
    return normalizeModelOverrideStore(JSON.parse(localStorage.getItem(WORKFLOW_MODEL_OVERRIDES_STORAGE_KEY) || '{}'))
  } catch {
    return {}
  }
}

function writeStore(store) {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(WORKFLOW_MODEL_OVERRIDES_STORAGE_KEY, JSON.stringify(store))
  } catch {
    // Quota or private mode: the override just does not persist.
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(WORKFLOW_MODEL_OVERRIDES_CHANGED_EVENT))
  }
}

export function getWorkflowModelOverrides(workflowId) {
  return readStore()[String(workflowId || '').trim()] || {}
}

export function setWorkflowModelOverride(workflowId, slotKey, filename) {
  writeStore(updateModelOverrideStore(readStore(), workflowId, slotKey, filename))
}

export function clearWorkflowModelOverrides(workflowId) {
  const store = readStore()
  const id = String(workflowId || '').trim()
  if (!store[id]) return
  delete store[id]
  writeStore(store)
}

// Only bundled graphs that run on the user's own ComfyUI get overrides.
export function supportsModelOverrides(manifest) {
  return Boolean(
    manifest
    && !manifest.imported
    && !manifest.runsFrom
    && manifest.route === 'local'
    && manifest.workflowId
    && BUILTIN_WORKFLOW_PATHS[manifest.workflowId],
  )
}

export async function loadBundledWorkflowModelSlots(workflowId) {
  const workflowPath = BUILTIN_WORKFLOW_PATHS[workflowId]
  if (!workflowPath) return []
  const response = await fetch(workflowPath)
  if (!response.ok) throw new Error(`Could not load the workflow graph (${response.status}).`)
  return findModelSlots(await response.json())
}

// Model files on disk per folder, from workflowSetup:checkFiles. Returns
// { success, listings: { [folder]: string[] }, error }.
export async function listModelFilesForSlots(slots) {
  const api = typeof window !== 'undefined' ? window.electronAPI : null
  if (!api?.checkWorkflowSetupFiles || !api?.getSetting) {
    return { success: false, listings: {}, error: 'no-desktop' }
  }
  let comfyRootPath = ''
  try {
    comfyRootPath = String(await api.getSetting('comfyRootPath') || '').trim()
  } catch {
    comfyRootPath = ''
  }
  if (!comfyRootPath) return { success: false, listings: {}, error: 'no-root' }
  const listSubdirs = [...new Set((slots || []).map((slot) => MODEL_SLOT_FOLDERS[slot.kind]).filter(Boolean))]
  try {
    const response = await api.checkWorkflowSetupFiles({ comfyRootPath, files: [], listSubdirs })
    if (!response?.success) return { success: false, listings: {}, error: response?.error || 'no-root' }
    return { success: true, listings: response.listings || {}, error: '' }
  } catch (error) {
    return { success: false, listings: {}, error: error?.message || 'failed' }
  }
}

// Applied by the Generate queue right before a bundled local graph is queued.
export function applyStoredModelOverrides(workflowId, workflow) {
  if (!BUILTIN_WORKFLOW_PATHS[workflowId]) return { workflow, applied: [] }
  return applyModelSlotOverrides(workflow, getWorkflowModelOverrides(workflowId))
}

// The dependency check asks for the files that will actually be queued: an
// overridden slot needs the chosen file, not the bundled default it replaced.
export function applyStoredModelOverridesToRequirements(workflowId, requiredModels) {
  if (!BUILTIN_WORKFLOW_PATHS[workflowId]) return requiredModels || []
  return applyModelSlotOverridesToRequirements(requiredModels, getWorkflowModelOverrides(workflowId))
}
