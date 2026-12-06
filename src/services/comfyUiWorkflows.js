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
  const progress = (step, message) => { try { onProgress?.(step, message) } catch { /* UI only */ } }

  progress('read', 'Reading the workflow file...')
  const { uiWorkflow } = await readComfyUiWorkflow(filePath)
  const title = String(item?.title || '').trim() || workflowTitleFromFileName(item?.name)
  const template = {
    ...buildMcpImportTemplate({ name: item?.name, title }),
    description: 'Imported from your ComfyUI workflows folder.',
    tags: ['comfyui-folder'],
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
