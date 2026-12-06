/**
 * ComfyUI's own workflow folder — listing and reading.
 *
 * CivitAI installs workflow files into `<comfyRoot>/user/default/workflows`
 * (that is where ComfyUI itself reads them) and anyone can drop a `.json` in
 * there. Drama Studio only runs workflows it has imported, so this module finds
 * those files and reads them; `services/comfyUiWorkflows.js` adds the import
 * step on top, the same path the MCP `import_comfyui_workflow` tool uses.
 *
 * Kept free of app imports so `node --test` can exercise it with a stubbed
 * preload bridge.
 */

const COMFY_ROOT_SETTING_KEY = 'comfyRootPath'
const COMFY_WORKFLOWS_SEGMENTS = ['user', 'default', 'workflows']

const api = () => (typeof window !== 'undefined' ? window.electronAPI : null)

/** Files in that folder are plain `.json`; anything else is not a workflow. */
export function isComfyWorkflowFileName(name) {
  return /\.json$/i.test(String(name || '').trim())
}

/** A UI-format workflow: the format ComfyUI saves and Drama Studio imports. */
export function looksLikeUiWorkflow(value) {
  return Boolean(value && typeof value === 'object' && Array.isArray(value.nodes))
}

/** API-format graphs (prompt JSON) carry `class_type` and cannot be imported. */
export function looksLikeApiWorkflow(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  return Object.values(value).some((entry) => (
    entry && typeof entry === 'object' && !Array.isArray(entry) && typeof entry.class_type === 'string'
  ))
}

export function workflowTitleFromFileName(name) {
  return String(name || '')
    .replace(/\.json$/i, '')
    .replace(/[_]+/g, ' ')
    .trim()
    .slice(0, 120) || 'ComfyUI workflow'
}

/** Absolute path of the folder, or '' when no ComfyUI folder is configured. */
export async function getComfyWorkflowsDir() {
  const electron = api()
  if (!electron?.getSetting || !electron?.pathJoin) return ''
  let root = ''
  try {
    root = String((await electron.getSetting(COMFY_ROOT_SETTING_KEY)) || '').trim()
  } catch {
    return ''
  }
  if (!root) return ''
  return electron.pathJoin(root, ...COMFY_WORKFLOWS_SEGMENTS)
}

/**
 * `{ dir, available, items, error }` — `available:false` means the folder does
 * not exist yet (no ComfyUI folder configured, or ComfyUI never saved one).
 */
export async function listComfyUiWorkflows() {
  const dir = await getComfyWorkflowsDir()
  if (!dir) return { dir: '', available: false, items: [], error: '' }
  const electron = api()
  if (!electron?.listDirectory) return { dir, available: false, items: [], error: '' }

  let listing = null
  try {
    listing = await electron.listDirectory(dir, { includeStats: true })
  } catch (error) {
    return { dir, available: false, items: [], error: error?.message || String(error) }
  }
  if (!listing?.success) {
    return { dir, available: false, items: [], error: listing?.error || '' }
  }
  const items = (listing.items || [])
    .filter((item) => item && item.isFile !== false && isComfyWorkflowFileName(item?.name))
    .map((item) => ({
      name: item.name,
      path: item.path,
      title: workflowTitleFromFileName(item.name),
      sizeBytes: Number(item.size) > 0 ? Number(item.size) : 0,
      modifiedAt: String(item.modified || ''),
    }))
    .sort((a, b) => String(b.modifiedAt).localeCompare(String(a.modifiedAt)))
  return { dir, available: true, items, error: '' }
}

/** Read and classify one file: `{ uiWorkflow }` or a readable error. */
export async function readComfyUiWorkflow(filePath) {
  const electron = api()
  if (!electron?.readFile) throw new Error('Reading workflows is only available in the desktop build.')
  const read = await electron.readFile(String(filePath || ''), { encoding: 'utf8' })
  if (!read?.success || !read.data) throw new Error(read?.error || 'That workflow file could not be read.')
  let parsed = null
  try {
    parsed = JSON.parse(read.data)
  } catch {
    throw new Error('That file is not valid JSON, so it is not a ComfyUI workflow.')
  }
  if (looksLikeUiWorkflow(parsed)) return { uiWorkflow: parsed }
  if (looksLikeApiWorkflow(parsed)) {
    throw new Error('That file is an API-format workflow. Open it in ComfyUI and use "Save to Drama Studio", which converts it.')
  }
  throw new Error('That JSON has no ComfyUI nodes, so Drama Studio cannot import it.')
}
