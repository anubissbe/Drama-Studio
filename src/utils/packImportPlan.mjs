/**
 * Pure helpers for the Import pack review (PackImportDialog.jsx): what is
 * ticked by default, what a selection adds up to, and what the dependency
 * check found. No React, no Electron.
 */
import { validateRecipe } from './motion/contracts.mjs'

export const PACK_FILE_PATTERN = /\.(zip|dspack)$/i
export const PACK_ZIP_MIME_TYPES = Object.freeze(['application/zip', 'application/x-zip-compressed', 'application/x-zip'])

export const isPackFileName = (name) => PACK_FILE_PATTERN.test(String(name || ''))

/**
 * Does a drag (during dragover, names unknown) look like it carries a pack?
 * A .zip has a zip MIME type; Windows reports a .dspack (an extension it does
 * not know) with an empty type, so an untyped file may be a pack too. The
 * drop handler checks the real names (findDroppedPack).
 */
export function dragMayCarryPack(dataTransfer) {
  const items = Array.from(dataTransfer?.items || [])
  return items.some((item) => {
    if (item?.kind !== 'file') return false
    const type = String(item.type || '').trim().toLowerCase()
    return type === '' || type === 'application/octet-stream' || PACK_ZIP_MIME_TYPES.includes(type)
  })
}

/** The first .zip / .dspack among dropped files, or null. Read it synchronously in the drop handler. */
export function findDroppedPack(dataTransfer) {
  return Array.from(dataTransfer?.files || []).find((file) => isPackFileName(file?.name)) || null
}

/**
 * The pack's Motion Studio recipes with the validateRecipe() verdict on each:
 * { ...item, ok, errors }. Ids repeated inside the pack keep the first.
 */
export function reviewPackMotionRecipes(pack) {
  const taken = []
  return (pack?.motionRecipes || []).map((item) => {
    const result = validateRecipe(item?.recipe, { takenIds: taken })
    if (result.ok) taken.push(result.recipe.id)
    return { ...item, ok: result.ok, errors: result.errors }
  })
}

/** Ticked by default: every workflow, template, AI site recipe and valid Motion Studio recipe; media when it can land (LUTs always can). */
export function initialPackSelection(pack, { hasProject = false } = {}) {
  const ids = new Set()
  for (const item of pack?.workflows || []) ids.add(item.id)
  for (const item of pack?.templates || []) ids.add(item.id)
  for (const item of pack?.aiSiteRecipes || []) ids.add(item.id)
  for (const item of reviewPackMotionRecipes(pack)) if (item.ok) ids.add(item.id)
  for (const item of pack?.media || []) if (hasProject || item.mediaType === 'lut') ids.add(item.id)
  return ids
}

/** Can this media item be imported right now? */
export const canImportMediaItem = (item, { hasProject = false } = {}) => hasProject || item?.mediaType === 'lut'

/** What a selection adds up to, by destination. */
export function countPackSelection(pack, selected, { hasProject = false } = {}) {
  const has = (item) => selected?.has?.(item.id)
  const media = (pack?.media || []).filter((item) => has(item) && canImportMediaItem(item, { hasProject }))
  const counts = {
    workflows: (pack?.workflows || []).filter(has).length,
    templates: (pack?.templates || []).filter(has).length,
    assets: media.filter((item) => item.mediaType !== 'lut').length,
    luts: media.filter((item) => item.mediaType === 'lut').length,
    recipes: (pack?.aiSiteRecipes || []).filter(has).length,
    motionRecipes: reviewPackMotionRecipes(pack).filter((item) => item.ok && has(item)).length,
  }
  return { ...counts, total: counts.workflows + counts.templates + counts.assets + counts.luts + counts.recipes + counts.motionRecipes }
}

/** Unique API-prompt class types. */
export function apiNodeTypes(graph) {
  const types = new Set()
  for (const node of Object.values(graph || {})) {
    const type = String(node?.class_type || '').trim()
    if (type) types.add(type)
  }
  return Array.from(types)
}

/**
 * Summarize one workflow's dependency check.
 *   objectInfo: ComfyUI /object_info, or null when ComfyUI is not reachable
 *   models: [{ filename }] referenced by the workflow
 *   diskResults: [{ exists }] in the same order, or null when the models
 *                folder could not be checked
 * status: 'ready' | 'missing' | 'offline'
 */
export function summarizeWorkflowCheck({ nodeTypes = [], objectInfo = null, models = [], diskResults = null }) {
  const missingNodes = objectInfo ? nodeTypes.filter((type) => !objectInfo[type]) : []
  const missingModels = Array.isArray(diskResults)
    ? models.filter((model, index) => diskResults[index] && diskResults[index].exists === false).map((model) => model.filename)
    : []
  if (missingNodes.length || missingModels.length) return { status: 'missing', missingNodes, missingModels }
  return { status: objectInfo ? 'ready' : 'offline', missingNodes, missingModels }
}

/** Short list for one line of UI: "A, B, C +2". */
export function shortList(values, max = 3) {
  const list = Array.from(values || [])
  return list.length > max ? `${list.slice(0, max).join(', ')} +${list.length - max}` : list.join(', ')
}

const ERROR_CODES = new Set(['UNSAFE_PATH', 'ZIP_BOMB', 'TOO_MANY_FILES', 'TOO_BIG', 'NOT_ZIP', 'NOT_FOUND', 'EMPTY', 'EXPIRED'])

/** i18n key under packImport.errors for an importer error code. */
export const packErrorKey = (code) => (ERROR_CODES.has(code) ? code : 'generic')
