// E2E round 2: Workflow Setup showed "No pack, 0 node, 0 model" for LTX 2.3
// Lip-Sync (six large local models) and MiniMax H3, so there was no way to
// install or check them, and premium cloud graphs were badged "Local".
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const require = createRequire(import.meta.url)
const root = new URL('../../', import.meta.url)

async function loadConfig() {
  const result = await build({
    stdin: {
      contents: [
        "export { BUILTIN_WORKFLOWS } from './src/config/workflowRegistry.js'",
        "export { WORKFLOW_DEPENDENCY_PACKS } from './src/config/workflowDependencyPacks.js'",
        "export { getWorkflowSetupGalleryMeta } from './src/config/workflowSetupGallery.js'",
      ].join('\n'),
      resolveDir: fileURLToPath(root),
      loader: 'js',
    },
    bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent',
  })
  const mod = { exports: {} }
  Function('require', 'module', 'exports', result.outputFiles[0].text)(require, mod, mod.exports)
  return mod.exports
}

const MODEL_FILE = /\.(safetensors|ckpt|pt|pth|bin|gguf|onnx)$/i

function graphModelFiles(file) {
  const graph = JSON.parse(fs.readFileSync(new URL(`public/workflows/${file}`, root), 'utf8'))
  const files = new Set()
  for (const node of Object.values(graph)) {
    for (const value of Object.values(node?.inputs || {})) {
      if (typeof value === 'string' && MODEL_FILE.test(value)) files.add(value)
    }
  }
  return files
}

test('LTX 2.3 Lip-Sync has a dependency pack that lists every model its graph loads', async () => {
  const { BUILTIN_WORKFLOWS, WORKFLOW_DEPENDENCY_PACKS } = await loadConfig()
  const entry = BUILTIN_WORKFLOWS.find((workflow) => workflow.id === 'ltx23-id-lora')
  const pack = WORKFLOW_DEPENDENCY_PACKS['ltx23-id-lora']
  assert.ok(pack, 'ltx23-id-lora has a pack')
  const packFiles = new Set(pack.requiredModels.map((model) => model.filename))
  for (const file of graphModelFiles(entry.file)) {
    assert.ok(packFiles.has(file), `pack lists ${file}`)
  }
  assert.ok(packFiles.has('ltx-2.3-id-lora-talkvid-3k.safetensors'))
  const graph = JSON.parse(fs.readFileSync(new URL(`public/workflows/${entry.file}`, root), 'utf8'))
  const packNodes = new Set(pack.requiredNodes.map((node) => node.classType))
  for (const node of Object.values(graph)) {
    if (/^Primitive|^CLIPTextEncode$/.test(node.class_type)) continue
    assert.ok(packNodes.has(node.class_type), `pack checks node ${node.class_type}`)
  }
})

test('every bundled cloud graph has a pack and is badged as cloud, not Local', async () => {
  const { BUILTIN_WORKFLOWS, WORKFLOW_DEPENDENCY_PACKS, getWorkflowSetupGalleryMeta } = await loadConfig()
  for (const workflow of BUILTIN_WORKFLOWS.filter((entry) => /^api_/.test(entry.file || ''))) {
    const meta = getWorkflowSetupGalleryMeta(workflow.id)
    assert.equal(meta.runtime, 'cloud', `${workflow.id} runtime`)
    assert.ok(!meta.badges.includes('Local'), `${workflow.id} is not badged Local`)
  }
  for (const id of ['minimax-h3-r2v', 'seedance2-mini-t2v', 'seedance2-mini-r2v']) {
    assert.ok(WORKFLOW_DEPENDENCY_PACKS[id], `${id} has a pack`)
    assert.equal(WORKFLOW_DEPENDENCY_PACKS[id].requiresComfyOrgApiKey, true)
  }
  assert.equal(getWorkflowSetupGalleryMeta('ltx23-id-lora').runtime, 'local')
})
