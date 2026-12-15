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
  runsElsewhereWorkflowInfo,
  shouldResetToCategoryDefault,
} from './workflowManifestSelection.mjs'

const require = createRequire(import.meta.url)
const root = new URL('../../', import.meta.url)

async function loadCatalog() {
  return (await loadConfig()).GENERATE_WORKFLOW_CATALOG
}

async function loadConfig() {
  const result = await build({
    stdin: {
      contents: "export { GENERATE_WORKFLOW_CATALOG } from './src/config/generateWorkflowCatalog.js'\nexport { WORKFLOWS } from './src/config/generateWorkspaceConfig.js'",
      resolveDir: fileURLToPath(root),
      loader: 'js',
    },
    bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent',
  })
  const mod = { exports: {} }
  Function('require', 'module', 'exports', result.outputFiles[0].text)(require, mod, mod.exports)
  return mod.exports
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

// Round 2: the "category changed, pick default workflow" effect reset the
// runs-elsewhere workflowId (not in WORKFLOWS[category]) to Music Generation
// or the Custom Video Workflow, so the MMAudio card offered a Music
// Generation queue and cloud run. Replay that effect for every such card.
test('runs-elsewhere cards survive the category default-workflow effect', async () => {
  const { GENERATE_WORKFLOW_CATALOG: catalog, WORKFLOWS } = await loadConfig()
  const runsElsewhere = catalog.filter((entry) => !entry.hidden && isRunsElsewhereManifest(entry))
  const ids = runsElsewhere.map((entry) => entry.id)
  for (const id of ['foley-mmaudio', 'object-removal', 'yue2-song', 'stable-audio-underscore', 'minimax-music3-cloud']) {
    assert.ok(ids.includes(id), `${id} is a runs-elsewhere card`)
  }
  for (const manifest of runsElsewhere) {
    const plan = planManifestSelection(manifest)
    const categoryWorkflowIds = (WORKFLOWS[plan.category] || []).map((workflow) => workflow.id)
    assert.ok(categoryWorkflowIds.length > 0)
    assert.equal(
      shouldResetToCategoryDefault({ workflowId: plan.workflowId, categoryWorkflowIds, manifest, imported: false }),
      false,
      `${manifest.id} keeps its own workflow`,
    )
    const info = runsElsewhereWorkflowInfo(manifest)
    assert.equal(info.id, manifest.workflowId)
    assert.equal(info.label, manifest.title)
  }
})

test('category default-workflow effect still resets unknown and stale ids', () => {
  const categoryWorkflowIds = ['music-gen', 'sonilo-v2m']
  assert.equal(shouldResetToCategoryDefault({ workflowId: 'wan22-i2v', categoryWorkflowIds }), true)
  assert.equal(shouldResetToCategoryDefault({ workflowId: 'music-gen', categoryWorkflowIds }), false)
  assert.equal(shouldResetToCategoryDefault({ workflowId: 'imported:x', categoryWorkflowIds, imported: true }), false)
  // Bundled workflows outside the static list (NSFW scene templates) keep their id.
  assert.equal(shouldResetToCategoryDefault({ workflowId: 'nsfw-woman-solo', categoryWorkflowIds, bundled: true }), false)
  const runnable = { workflowId: 'wan22-i2v', runnable: true }
  assert.equal(shouldResetToCategoryDefault({ workflowId: 'wan22-i2v', categoryWorkflowIds, manifest: runnable }), true)
  assert.equal(runsElsewhereWorkflowInfo(runnable), null)
})

test('GenerateWorkspace category effect uses shouldResetToCategoryDefault', () => {
  const src = fs.readFileSync(new URL('src/components/GenerateWorkspace.jsx', root), 'utf8')
  const effect = src.slice(src.indexOf('// When category changes, pick default workflow'))
  assert.match(effect.slice(0, 900), /shouldResetToCategoryDefault\(\{/)
  assert.match(src, /runsElsewhereWorkflowInfo\(getWorkflowManifestByWorkflowId\(workflowId\)\)/)
})
