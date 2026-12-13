import assert from 'node:assert/strict'
import test from 'node:test'
import {
  comfyFolderItemWorkflowId,
  importedCloudPrimaryInputs,
  importedWorkflowCloudReady,
  importedWorkflowGraphPath,
  importTemplateSlug,
  parseImportedCloudGraph,
  readImportedCloudGraph,
} from './importedWorkflowCloud.mjs'

const GRAPH_PATH = 'C:/Users/me/AppData/Roaming/Drama Studio/generate-templates/mcp-portrait-json/workflow.json'
const graph = { 3: { class_type: 'KSampler', inputs: { seed: 1 } } }

// The shape the registry rebuilds from entry.json after a restart: the graph
// path is `workflowPath`, and nothing from the import session is around.
const persistedEntry = () => ({
  workflowId: 'tpl-mcp-portrait-json',
  templateName: 'mcp-portrait-json',
  manifest: { workflowId: 'tpl-mcp-portrait-json', runnable: true },
  pack: {},
  conversionIncomplete: false,
  workflowPath: GRAPH_PATH,
  importedAt: 1_700_000_000_000,
})

const diskWith = (files) => {
  const reads = []
  const readFile = async (filePath, options) => {
    reads.push({ filePath, options })
    if (!(filePath in files)) return { success: false, error: 'ENOENT' }
    return { success: true, data: files[filePath] }
  }
  return { readFile, reads }
}

test('a workflow imported in an earlier session resolves its cloud graph from the persisted entry', async () => {
  const { readFile, reads } = diskWith({ [GRAPH_PATH]: JSON.stringify(graph) })
  const entry = persistedEntry()
  assert.equal(importedWorkflowCloudReady(entry), true)
  assert.equal(importedWorkflowGraphPath(entry), GRAPH_PATH)
  assert.deepEqual(await readImportedCloudGraph(entry, readFile), graph)
  assert.deepEqual(reads, [{ filePath: GRAPH_PATH, options: { encoding: 'utf8' } }])
})

test('older in-memory entries that carried workflowFile still resolve', async () => {
  const { readFile } = diskWith({ [GRAPH_PATH]: JSON.stringify(graph) })
  const entry = { ...persistedEntry(), workflowPath: '', workflowFile: GRAPH_PATH }
  assert.deepEqual(await readImportedCloudGraph(entry, readFile), graph)
})

test('imports without a converted graph get no cloud entry', async () => {
  const { readFile, reads } = diskWith({})
  assert.equal(importedWorkflowCloudReady(null), false)
  assert.equal(importedWorkflowCloudReady({ ...persistedEntry(), conversionIncomplete: true }), false)
  assert.equal(importedWorkflowCloudReady({ ...persistedEntry(), workflowPath: '' }), false)
  assert.equal(importedWorkflowCloudReady({ ...persistedEntry(), manifest: { runnable: false } }), false)
  assert.equal(await readImportedCloudGraph({ ...persistedEntry(), conversionIncomplete: true }, readFile), null)
  assert.equal(reads.length, 0, 'nothing is read for an entry that cannot run')
})

test('a missing or broken graph file explains itself instead of sending junk to Cloud', async () => {
  await assert.rejects(readImportedCloudGraph(persistedEntry(), diskWith({}).readFile), /ENOENT/)
  await assert.rejects(
    readImportedCloudGraph(persistedEntry(), diskWith({ [GRAPH_PATH]: '{not json' }).readFile),
    /could not be read/,
  )
  assert.throws(() => parseImportedCloudGraph('[]'), /could not be read/)
  assert.throws(() => parseImportedCloudGraph('{}'), /could not be read/)
  await assert.rejects(readImportedCloudGraph(persistedEntry(), undefined), /desktop app/)
})

test('a ComfyUI folder file maps to the workflow id its import registers', () => {
  // importComfyUiWorkflow -> buildMcpImportTemplate({ name: item.name }) -> `mcp-<slug>`
  // -> buildManifest -> `tpl-mcp-<slug>`.
  assert.equal(comfyFolderItemWorkflowId({ name: 'Portrait.json', title: 'Portrait' }), 'tpl-mcp-portrait-json')
  assert.equal(comfyFolderItemWorkflowId({ name: 'My WAN 2.2 flow (v3).json' }), 'tpl-mcp-my-wan-2-2-flow-v3-json')
  assert.equal(comfyFolderItemWorkflowId({ name: '', title: 'Only title' }), 'tpl-mcp-only-title')
  assert.equal(comfyFolderItemWorkflowId({}), 'tpl-mcp-workflow')
  assert.equal(importTemplateSlug('x'.repeat(80)).length, 48)
})

test('primary inputs a valued cloud run has to upload come from the bindings', () => {
  assert.deepEqual(importedCloudPrimaryInputs(null), { image: false, video: false })
  assert.deepEqual(
    importedCloudPrimaryInputs({ assets: [{ source: 'primary', assetType: 'image' }, { source: 'field', assetType: 'video' }] }),
    { image: true, video: false },
  )
  assert.deepEqual(
    importedCloudPrimaryInputs({ assets: [{ source: 'primary', assetType: 'video' }] }),
    { image: false, video: true },
  )
})
