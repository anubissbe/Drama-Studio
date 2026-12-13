/**
 * ComfyUI's own workflow folder — import step.
 *
 * Listing and reading live in `utils/comfyWorkflowFolder.mjs` (node-testable);
 * this module adds the import, which needs the live ComfyUI for dependency
 * analysis and reuses the exact path the MCP `import_comfyui_workflow` tool
 * takes: analyze, then register a `tpl-` workflow My Workflows can launch.
 */

import { analyzeWorkflowForImport, buildMcpImportTemplate, importComfyTemplate } from './templateImporter'
import { comfyui } from './comfyui'
import {
  getComfyWorkflowsDir,
  isComfyWorkflowFileName,
  listComfyUiWorkflows,
  looksLikeApiWorkflow,
  looksLikeUiWorkflow,
  readComfyUiWorkflow,
  workflowTitleFromFileName,
} from '../utils/comfyWorkflowFolder.mjs'

export {
  getComfyWorkflowsDir,
  isComfyWorkflowFileName,
  listComfyUiWorkflows,
  looksLikeApiWorkflow,
  looksLikeUiWorkflow,
  readComfyUiWorkflow,
  workflowTitleFromFileName,
}

/**
 * Import one file from the folder as a `tpl-` workflow. Returns the workflow id
 * plus the dependency analysis, so the UI can warn about missing nodes or models.
 */
export async function importComfyUiWorkflow(item, { onProgress } = {}) {
  const filePath = String(item?.path || '').trim()
  if (!filePath) throw new Error('Pick a workflow file first.')
  try { onProgress?.('read', 'Reading the workflow file...') } catch { /* UI only */ }
  const { uiWorkflow } = await readComfyUiWorkflow(filePath)
  return importComfyUiWorkflowGraph(uiWorkflow, {
    name: item?.name,
    title: String(item?.title || '').trim() || workflowTitleFromFileName(item?.name),
    description: 'Imported from your ComfyUI workflows folder.',
    tags: ['comfyui-folder'],
    onProgress,
  })
}

/**
 * Import a UI-format graph that is already in memory (a CivitAI example
 * image's workflow, for one) through the same analyze + importComfyTemplate path.
 */
export async function importComfyUiWorkflowGraph(uiWorkflow, {
  name = '',
  title = '',
  sourceUrl = '',
  description = '',
  tags = [],
  onProgress,
} = {}) {
  if (!looksLikeUiWorkflow(uiWorkflow)) {
    throw new Error(looksLikeApiWorkflow(uiWorkflow)
      ? 'That is an API-format workflow. Open it in ComfyUI and use "Save to Drama Studio", which converts it.'
      : 'That workflow has no ComfyUI nodes, so Drama Studio cannot import it.')
  }
  const progress = (step, message) => { try { onProgress?.(step, message) } catch { /* UI only */ } }
  const base = buildMcpImportTemplate({ name, title, sourceUrl })
  const template = {
    ...base,
    description: String(description || '').trim() || base.description,
    tags: Array.isArray(tags) && tags.length ? tags.map((tag) => String(tag)) : base.tags,
  }

  progress('analyze', 'Checking node requirements against your ComfyUI...')
  let objectInfo = null
  try {
    objectInfo = await comfyui.getObjectInfo()
  } catch {
    throw new Error('Could not reach ComfyUI. Start it, then import the workflow again.')
  }
  const analysis = await analyzeWorkflowForImport(uiWorkflow, template, { objectInfo })

  progress('import', 'Registering the workflow in Drama Studio...')
  const { entry } = await importComfyTemplate(template, { uiWorkflow })
  progress('done', 'Workflow imported.')
  return { workflowId: entry?.workflowId || '', title: template.title, analysis }
}
