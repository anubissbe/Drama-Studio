// Generate › picking a "runs elsewhere" card (MMAudio, Object Removal) must
// switch the active workflow, so the page no longer shows the previous card's
// fields, dependencies, Long Shot or a Comfy Cloud button that runs it.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import {
  PREVIEW_WORKFLOW_MESSAGE,
  canRunManifestHere,
  isRunsElsewhereManifest,
  planManifestSelection,
} from './workflowManifestSelection.mjs'

const require = createRequire(import.meta.url)
const root = new URL('../../', import.meta.url)

async function loadCatalog() {
  const result = await build({
    stdin: {
      contents: "export { GENERATE_WORKFLOW_CATALOG } from './src/config/generateWorkflowCatalog.js'",
      resolveDir: fileURLToPath(root),
      loader: 'js',
    },
    bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent',
  })
  const mod = { exports: {} }
  Function('require', 'module', 'exports', result.outputFiles[0].text)(require, mod, mod.exports)
  return mod.exports.GENERATE_WORKFLOW_CATALOG
}

test('MMAudio and Object Removal cards make their own workflow active, with no form error', async () => {
  const catalog = await loadCatalog()
  for (const id of ['foley-mmaudio', 'object-removal']) {
    const manifest = catalog.find((entry) => entry.id === id)
    assert.ok(manifest, `${id} is in the catalog`)
    assert.equal(isRunsElsewhereManifest(manifest), true)
    assert.equal(canRunManifestHere(manifest), false)
    const plan = planManifestSelection(manifest)
    assert.equal(plan.kind, 'runs-elsewhere')
    assert.equal(plan.workflowId, manifest.workflowId)
    assert.equal(plan.formError, null)
  }
  assert.equal(planManifestSelection(catalog.find((entry) => entry.id === 'foley-mmaudio')).category, 'audio')
  assert.equal(planManifestSelection(catalog.find((entry) => entry.id === 'object-removal')).category, 'video')
})

test('runnable, imported and preview cards', () => {
  const runnable = { id: 'wan', workflowId: 'wan22-i2v', runnable: true, outputType: 'video' }
  assert.deepEqual(planManifestSelection(runnable), { kind: 'runnable', workflowId: 'wan22-i2v', category: 'video', formError: null })
  assert.equal(canRunManifestHere(runnable), true)

  const imported = { id: 'imp', workflowId: 'imported:x', runnable: false, imported: true, outputType: 'image' }
  assert.equal(planManifestSelection(imported).kind, 'runnable')
  assert.equal(canRunManifestHere(imported), true)

  const preview = { id: 'p', workflowId: 'p', runnable: false }
  const plan = planManifestSelection(preview)
  assert.equal(plan.kind, 'preview')
  assert.equal(plan.workflowId, null)
  assert.equal(plan.formError, PREVIEW_WORKFLOW_MESSAGE)
  assert.doesNotMatch(plan.formError, /bindings|graph/i, 'no developer wording on a creator surface')
  assert.equal(canRunManifestHere(preview), false)
})

test('GenerateWorkspace gates Long Shot and Comfy Cloud on the selected card', () => {
  const src = fs.readFileSync(new URL('src/components/GenerateWorkspace.jsx', root), 'utf8')
  assert.match(src, /const plan = planManifestSelection\(manifest\)/)
  assert.match(src, /const longShotEligible = [^\n]*\n(?:[^\n]*\n){0,3}[^\n]*canRunManifestHere\(selectedWorkflowManifest\)/)
  assert.match(src, /cloudReady: Boolean\([\s\S]{0,200}canRunManifestHere\(selectedWorkflowManifest\)/)
  const handleRunInCloud = src.slice(src.indexOf('const handleRunInCloud = useCallback'))
  assert.match(handleRunInCloud.slice(0, 1500), /canRunManifestHere\(selectedWorkflowManifest\)/)
  const detail = fs.readFileSync(new URL('src/components/generate/WorkflowDetail.jsx', root), 'utf8')
  assert.match(detail, /runsElsewhere \? \[\] : \(workflow\.fields/)
})
