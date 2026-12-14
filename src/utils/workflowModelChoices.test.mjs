import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  classifyRequiredModel,
  extractChoiceListFromSpec,
  getSessionComfyRootPath,
  isComboInputSpec,
  pickComfyRootPath,
  setSessionComfyRootPath,
} from './workflowModelChoices.mjs'

// object_info from a ComfyUI with no model files at all.
const EMPTY_COMFY = {
  UNETLoader: { input: { required: { unet_name: [[], {}], weight_dtype: [['default', 'fp8_e4m3fn'], {}] } } },
  CLIPLoader: { input: { required: { clip_name: [[], {}], type: [['wan', 'sd3'], {}] } } },
  VAELoader: { input: { required: { vae_name: [['pixel_space'], {}] } } },
  CheckpointLoaderSimple: { input: { required: { ckpt_name: ['COMBO', { options: [] }] } } },
  FreeFormLoader: { input: { required: { model_path: ['STRING', { default: '' }] } } },
}

test('an empty combo list means the model is missing, not unresolved', () => {
  assert.deepEqual(
    classifyRequiredModel(EMPTY_COMFY.UNETLoader, { inputKey: 'unet_name', filename: 'wan2.1_vace_1.3B_fp16.safetensors' }),
    { state: 'missing', reason: 'empty-choice-list' },
  )
  assert.equal(
    classifyRequiredModel(EMPTY_COMFY.CLIPLoader, { inputKey: 'clip_name', filename: 'umt5_xxl_fp8_e4m3fn_scaled.safetensors' }).state,
    'missing',
  )
  // V3-style combo with no options.
  assert.equal(
    classifyRequiredModel(EMPTY_COMFY.CheckpointLoaderSimple, { inputKey: 'ckpt_name', filename: 'x.safetensors' }).state,
    'missing',
  )
})

test('Object Removal on an empty ComfyUI reports all three models missing', () => {
  const required = [
    ['CLIPLoader', 'clip_name', 'umt5_xxl_fp8_e4m3fn_scaled.safetensors'],
    ['UNETLoader', 'unet_name', 'wan2.1_vace_1.3B_fp16.safetensors'],
    ['VAELoader', 'vae_name', 'wan_2.1_vae.safetensors'],
  ]
  const missing = required
    .filter(([classType, inputKey, filename]) => classifyRequiredModel(EMPTY_COMFY[classType], { inputKey, filename }).state === 'missing')
    .map(([, , filename]) => filename)
  assert.deepEqual(missing, required.map(([, , filename]) => filename))
})

test('free-form inputs and missing nodes stay unresolved for the on-disk check', () => {
  assert.deepEqual(
    classifyRequiredModel(EMPTY_COMFY.FreeFormLoader, { inputKey: 'model_path', filename: 'a.pt' }),
    { state: 'unresolved', reason: 'choices-unavailable' },
  )
  assert.deepEqual(
    classifyRequiredModel(undefined, { inputKey: 'x', filename: 'a.pt' }),
    { state: 'unresolved', reason: 'missing-node' },
  )
})

test('installed models match by full value or by basename in a subfolder', () => {
  const schema = { input: { required: { unet_name: [['WAN/wan2.2_i2v.safetensors', 'other.safetensors'], {}] } } }
  assert.equal(classifyRequiredModel(schema, { inputKey: 'unet_name', filename: 'wan2.2_i2v.safetensors' }).state, 'present')
  assert.equal(classifyRequiredModel(schema, { inputKey: 'unet_name', filename: 'OTHER.safetensors' }).state, 'present')
  assert.equal(classifyRequiredModel(schema, { inputKey: 'unet_name', filename: 'nope.safetensors' }).state, 'missing')
  const v3 = { input: { optional: { ckpt_name: ['COMBO', { options: ['sd.safetensors'] }] } } }
  assert.deepEqual(extractChoiceListFromSpec(v3.input.optional.ckpt_name), ['sd.safetensors'])
  assert.equal(classifyRequiredModel(v3, { inputKey: 'ckpt_name', filename: 'sd.safetensors' }).state, 'present')
})

test('isComboInputSpec tells pick lists from free text', () => {
  assert.equal(isComboInputSpec([[], {}]), true)
  assert.equal(isComboInputSpec(['COMBO', { options: [] }]), true)
  assert.equal(isComboInputSpec(['STRING', {}]), false)
  assert.equal(isComboInputSpec(null), false)
})

test('a session-adopted ComfyUI folder is used when none is saved', () => {
  setSessionComfyRootPath('')
  assert.equal(pickComfyRootPath({ saved: undefined }), '')
  setSessionComfyRootPath('  C:/Comfy-Desktop/ComfyUI  ')
  assert.equal(getSessionComfyRootPath(), 'C:/Comfy-Desktop/ComfyUI')
  assert.equal(pickComfyRootPath({ saved: undefined }), 'C:/Comfy-Desktop/ComfyUI')
  assert.equal(pickComfyRootPath({ saved: 'D:/Saved' }), 'D:/Saved')
  assert.equal(pickComfyRootPath({ explicit: 'E:/Opt', saved: 'D:/Saved' }), 'E:/Opt')
  setSessionComfyRootPath('')
})

test('dependency checks and Workflow Setup share the session folder', () => {
  const deps = readFileSync(new URL('../services/workflowDependencies.js', import.meta.url), 'utf8')
  assert.match(deps, /classifyRequiredModel\(/)
  assert.match(deps, /pickComfyRootPath\(/)
  const section = readFileSync(new URL('../components/WorkflowSetupSection.jsx', import.meta.url), 'utf8')
  assert.match(section, /setSessionComfyRootPath\(accepted\)/)
  const flow = readFileSync(new URL('../hooks/useWorkflowSetupFlow.js', import.meta.url), 'utf8')
  assert.match(flow, /pickComfyRootPath\(/)
})

test('the shipped Object Removal pack needs all three models on a ComfyUI with none', async () => {
  const { build } = await import('esbuild')
  const { createRequire } = await import('node:module')
  const { fileURLToPath } = await import('node:url')
  const require = createRequire(import.meta.url)
  const result = await build({
    stdin: {
      contents: "export { getWorkflowDependencyPack } from './src/config/workflowDependencyPacks.js'",
      resolveDir: fileURLToPath(new URL('../../', import.meta.url)),
      loader: 'js',
    },
    bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent',
  })
  const mod = { exports: {} }
  Function('require', 'module', 'exports', result.outputFiles[0].text)(require, mod, mod.exports)
  const pack = mod.exports.getWorkflowDependencyPack('object-removal')
  // Every loader a ComfyUI with no models offers, each with an empty pick list.
  const objectInfo = {}
  for (const model of pack.requiredModels) {
    objectInfo[model.classType] ||= { input: { required: {} } }
    objectInfo[model.classType].input.required[model.inputKey] = [[], {}]
  }
  const missing = pack.requiredModels
    .filter((model) => classifyRequiredModel(objectInfo[model.classType], model).state === 'missing')
    .map((model) => model.filename)
    .sort()
  assert.deepEqual(missing, [
    'umt5_xxl_fp8_e4m3fn_scaled.safetensors',
    'wan2.1_vace_1.3B_fp16.safetensors',
    'wan_2.1_vae.safetensors',
  ])
})
