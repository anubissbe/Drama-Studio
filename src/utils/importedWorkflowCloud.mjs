/**
 * Which imported workflows can run on Comfy Cloud, and how their saved graph
 * is found again in a later session.
 *
 * An import writes `entry.json` plus the converted API graph (`workflow.json`)
 * under userData/generate-templates/<templateName>/. After a restart the
 * registry rebuilds each entry from disk with `workflowPath` pointing at that
 * graph, so the cloud lane must work from the persisted entry alone and never
 * from state that only exists right after an import.
 *
 * Kept free of app imports so `node --test` can exercise it.
 */

export const IMPORTED_WORKFLOW_ID_PREFIX = 'tpl-'
const MCP_TEMPLATE_PREFIX = 'mcp-'

/** Same slug rule `buildMcpImportTemplate` uses for template names. */
export function importTemplateSlug(value) {
  return String(value || '').trim().toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48)
}

/**
 * The workflow id a file from ComfyUI's own workflows folder gets once it is
 * imported (`importComfyUiWorkflow` names the template after the file).
 */
export function comfyFolderItemWorkflowId(item) {
  const slug = importTemplateSlug(item?.name) || importTemplateSlug(item?.title) || 'workflow'
  return `${IMPORTED_WORKFLOW_ID_PREFIX}${MCP_TEMPLATE_PREFIX}${slug}`
}

/** Absolute path of the saved API graph, or ''. */
export function importedWorkflowGraphPath(entry) {
  if (!entry || typeof entry !== 'object') return ''
  return String(entry.workflowPath || entry.workflowFile || '').trim()
}

/**
 * True when the entry has a converted API graph on disk that Comfy Cloud can
 * take as is. Incomplete conversions (missing node packs) have no graph.
 */
export function importedWorkflowCloudReady(entry) {
  if (!entry || typeof entry !== 'object') return false
  if (entry.conversionIncomplete) return false
  if (entry.manifest && entry.manifest.runnable === false) return false
  return Boolean(importedWorkflowGraphPath(entry))
}

export function parseImportedCloudGraph(text) {
  let parsed = null
  try {
    parsed = JSON.parse(String(text || ''))
  } catch {
    throw new Error('That workflow graph could not be read. Import the workflow again.')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || Object.keys(parsed).length === 0) {
    throw new Error('That workflow graph could not be read. Import the workflow again.')
  }
  return parsed
}

/**
 * Read the API graph of a (possibly persisted) imported entry. `readFile`
 * follows the preload contract: `(path, { encoding }) => { success, data, error }`.
 * Returns null when the entry has no graph to send.
 */
export async function readImportedCloudGraph(entry, readFile) {
  if (!importedWorkflowCloudReady(entry)) return null
  if (typeof readFile !== 'function') throw new Error('Reading workflows is only available in the desktop app.')
  const read = await readFile(importedWorkflowGraphPath(entry), { encoding: 'utf8' })
  if (!read?.success || !read.data) {
    throw new Error(read?.error || 'That workflow has no API-format graph saved yet. Import it again.')
  }
  return parseImportedCloudGraph(read.data)
}

/**
 * Which primary inputs a cloud run with user values has to upload, read from
 * the entry's field bindings. A primary video input cannot be sent from the
 * Generate panel yet, so callers refuse it with a clear message.
 */
export function importedCloudPrimaryInputs(bindings) {
  const assets = Array.isArray(bindings?.assets) ? bindings.assets : []
  const primary = assets.filter((asset) => asset && asset.source === 'primary')
  return {
    image: primary.some((asset) => asset.assetType !== 'video'),
    video: primary.some((asset) => asset.assetType === 'video'),
  }
}
