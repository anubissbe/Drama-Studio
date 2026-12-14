// Workflow Setup install recipes for the local voice tools:
// - TTS-Audio-Suite runs its install.py (prepares the Shared Runtime the
//   Qwen3 TTS engine needs; without it every take is 1 s of silence).
// - Mel-Band RoFormer (Vocal Extract, Studio voice clean-up, dub background)
//   has an automatic node pack and model recipe, in the folder its loader
//   reads (models/diffusion_models).
// - A model whose loader node is missing too is listed as missing when it
//   is verified absent on disk, so one Install missing fetches both.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const require = createRequire(import.meta.url)
const root = new URL('..', import.meta.url)
const { planNodePackPythonSteps } = require('../electron/nodePackInstallSteps.cjs')

async function bundle(contents, stubs = {}) {
  const names = Object.keys(stubs)
  const result = await build({
    stdin: { contents, resolveDir: fileURLToPath(root), loader: 'js' },
    bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent',
    plugins: [{ name: 'stubs', setup(b) {
      if (!names.length) return
      b.onResolve({ filter: new RegExp(`^(${names.map((n) => n.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('|')})$`) }, (args) => ({ path: args.path, namespace: 'stub' }))
      b.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => ({ contents: stubs[args.path], loader: 'js' }))
    } }],
  })
  const mod = { exports: {} }
  Function('require', 'module', 'exports', result.outputFiles[0].text)(require, mod, mod.exports)
  return mod.exports
}

const catalog = await bundle([
  "export { getModelInstallInfo, getNodeInstallInfo } from './src/config/workflowInstallCatalog.js'",
  "export { getWorkflowDependencyPack } from './src/config/workflowDependencyPacks.js'",
].join('\n'))

test('TTS-Audio-Suite installs run its install.py after requirements.txt', () => {
  const pack = catalog.getNodeInstallInfo('Qwen3TTSEngineNode')
  assert.equal(pack.kind, 'auto')
  assert.equal(pack.installScript, 'install.py')
  const steps = planNodePackPythonSteps({
    task: pack, targetDir: '/comfy/custom_nodes/TTS-Audio-Suite', python: { command: 'python', baseArgs: ['-s'] },
    hasRequirements: true, hasInstallScript: true,
  })
  assert.deepEqual(steps.map((step) => step.args.slice(1).join(' ').replace(/\\/g, '/')), [
    '-m pip install -r /comfy/custom_nodes/TTS-Audio-Suite/requirements.txt',
    '/comfy/custom_nodes/TTS-Audio-Suite/install.py',
  ])
  assert.ok(steps.every((step) => step.command === 'python' && step.args[0] === '-s'))
})

test('other packs keep the requirements-only install, and only install.py is ever run', () => {
  const kj = catalog.getNodeInstallInfo('ImageResizeKJv2')
  assert.equal(planNodePackPythonSteps({ task: kj, targetDir: '/x', python: { command: 'py' }, hasRequirements: true, hasInstallScript: true }).length, 1)
  const sneaky = { ...kj, installScript: '../../evil.py' }
  assert.equal(planNodePackPythonSteps({ task: sneaky, targetDir: '/x', python: { command: 'py' }, hasRequirements: false, hasInstallScript: true }).length, 0)
  assert.throws(() => planNodePackPythonSteps({ task: kj, targetDir: '/x', python: null, hasRequirements: true }), /Python interpreter/)
  assert.deepEqual(planNodePackPythonSteps({ task: kj, targetDir: '/x', python: null, hasRequirements: false }), [])
})

test('Mel-Band RoFormer nodes and model install automatically into models/diffusion_models', () => {
  for (const classType of ['MelBandRoFormerModelLoader', 'MelBandRoFormerSampler']) {
    const info = catalog.getNodeInstallInfo(classType)
    assert.equal(info.kind, 'auto', classType)
    assert.equal(info.repoUrl, 'https://github.com/kijai/ComfyUI-MelBandRoFormer')
  }
  const pack = catalog.getWorkflowDependencyPack('vocal-extract-melband')
  const model = pack.requiredModels.find((entry) => entry.classType === 'MelBandRoFormerModelLoader')
  assert.equal(model.targetSubdir, 'diffusion_models')
  const recipe = catalog.getModelInstallInfo(model)
  assert.match(recipe.downloadUrl, /^https:\/\/huggingface\.co\/Kijai\/MelBandRoFormer_comfy\/resolve\/main\/MelBandRoformer_fp16\.safetensors$/)
  assert.match(recipe.sha256, /^[0-9a-f]{64}$/)
})

test('a model whose loader node is missing is listed as missing when it is absent on disk', async () => {
  const deps = await bundle("export { checkWorkflowDependencies } from './src/services/workflowDependencies.js'", {
    './comfyui': 'export const comfyui = { getObjectInfo: async () => ({}), hasComfyOrgApiKey: async () => true }; export default comfyui',
  })
  const checked = []
  globalThis.window = { electronAPI: { checkWorkflowSetupFiles: async ({ files }) => { checked.push(...files); return { success: true, results: files.map(() => ({ exists: false })) } } } }
  globalThis.fetch = async () => ({ ok: false })
  try {
    const result = await deps.checkWorkflowDependencies('vocal-extract-melband', {
      objectInfo: { LoadAudio: {}, SaveAudioMP3: {} }, comfyRootPath: '/comfy',
    })
    assert.deepEqual(result.missingNodes.map((node) => node.classType).sort(), ['MelBandRoFormerModelLoader', 'MelBandRoFormerSampler'])
    assert.deepEqual(result.missingModels.map((model) => `${model.targetSubdir}/${model.filename}`), ['diffusion_models/MelBandRoformer_fp16.safetensors'])
    assert.equal(result.unresolvedModels.length, 0)
    assert.deepEqual(checked, [{ filename: 'MelBandRoformer_fp16.safetensors', targetSubdir: 'diffusion_models' }])
  } finally {
    delete globalThis.window
  }
})

// E2E round 2: install.py ran with the pack folder as cwd and no ComfyUI on
// the path, so TTS-Audio-Suite's install.py ended in "No module named
// 'folder_paths'" after it had set up the Shared Runtime, and the whole
// install was reported as failed with no restart.
test('install.py runs with ComfyUI on PYTHONPATH and COMFYUI_PATH, and a failure there is not fatal', () => {
  const pack = catalog.getNodeInstallInfo('Qwen3TTSEngineNode')
  const steps = planNodePackPythonSteps({
    task: pack, targetDir: 'C:/Comfy/custom_nodes/TTS-Audio-Suite', python: { command: 'python' },
    hasRequirements: true, hasInstallScript: true,
    comfyRoot: 'C:/Users/me/Documents/ComfyUI', comfySourceRoot: 'C:/Program Files/ComfyUI/resources/ComfyUI',
    baseEnv: { PATH: 'C:/Windows', PYTHONPATH: 'C:/extra' }, platform: 'win32',
  })
  const script = steps.find((step) => step.label.endsWith('install.py'))
  assert.equal(script.cwd, 'C:/Comfy/custom_nodes/TTS-Audio-Suite')
  assert.equal(script.env.COMFYUI_PATH, 'C:/Program Files/ComfyUI/resources/ComfyUI')
  assert.equal(script.env.PYTHONPATH, 'C:/Program Files/ComfyUI/resources/ComfyUI;C:/extra')
  assert.equal(script.env.PATH, 'C:/Windows')
  assert.equal(script.optional, true)
  assert.equal(steps.find((step) => step.label.endsWith('requirements')).optional, undefined, 'requirements stay a real failure')
})

test('a repair runs only install.py on the pack that is already there', () => {
  const pack = { ...catalog.getNodeInstallInfo('Qwen3TTSEngineNode'), repair: true }
  const steps = planNodePackPythonSteps({ task: pack, targetDir: '/c/TTS-Audio-Suite', python: { command: 'python' }, hasRequirements: true, hasInstallScript: true, comfySourceRoot: '/comfy', platform: 'linux', baseEnv: {} })
  assert.equal(steps.length, 1)
  assert.match(steps[0].label, /install\.py$/)
  assert.equal(steps[0].env.PYTHONPATH, '/comfy')
})

const repair = await bundle("export * from './src/utils/workflowSetupRepair.mjs'")

// E2E round 2: an older TTS-Audio-Suite without the Shared Runtime showed
// "All set" with no way to run install.py again from the app.
test('Workflow Setup offers Repair for an installed TTS-Audio-Suite, and the plan repairs only that pack', () => {
  const pack = catalog.getWorkflowDependencyPack('qwen3-tts')
  const ready = { workflowId: 'qwen3-tts', workflowLabel: 'Text to Speech (Qwen3 TTS)', hasPack: true, pack, missingNodes: [], missingModels: [] }
  const packs = repair.listRepairableNodePacks(ready, catalog.getNodeInstallInfo)
  assert.deepEqual(packs.map((entry) => entry.id), ['tts-audio-suite'])
  const plan = repair.buildWorkflowRepairPlan(ready, catalog.getNodeInstallInfo)
  assert.equal(plan.hasActionableTasks, true)
  assert.equal(plan.nodePacks[0].repair, true)
  assert.equal(plan.nodePacks[0].installScript, 'install.py')
  assert.deepEqual(plan.models, [])
  // Packs without an install script (Mel-Band RoFormer) have nothing to repair.
  const vocal = { workflowId: 'vocal-extract-melband', hasPack: true, pack: catalog.getWorkflowDependencyPack('vocal-extract-melband'), missingNodes: [] }
  assert.deepEqual(repair.listRepairableNodePacks(vocal, catalog.getNodeInstallInfo), [])
  // A missing node is an install, not a repair.
  assert.deepEqual(repair.listRepairableNodePacks({ ...ready, missingNodes: pack.requiredNodes.map((node) => ({ classType: node.classType })) }, catalog.getNodeInstallInfo), [])
})

test('an install with one failed step names only that step', () => {
  const summary = repair.installProblemSummary({
    success: true,
    errors: [],
    warnings: ["TTS-Audio-Suite install.py failed: [X] Installation failed: No module named 'folder_paths'"],
  })
  assert.match(summary, /install\.py failed: \[X\] Installation failed: No module named 'folder_paths'\.$/)
  assert.equal(repair.installProblemSummary({ success: true, errors: [], warnings: [] }), null)
  const long = repair.installProblemSummary({ errors: ['pip log line 1\npip log line 2\nERROR: could not build wheel'] })
  assert.equal(long, 'ERROR: could not build wheel.')
})
