import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  applyModelSlotOverrides,
  applyModelSlotOverridesToRequirements,
  compatibleModelFiles,
  findModelSlots,
  normalizeModelOverrideStore,
  normalizeModelSlotOverrides,
  sanitizeModelFilename,
  updateModelOverrideStore,
} from './workflowModelSlots.mjs'

function loadBundled(file) {
  return JSON.parse(readFileSync(new URL(`../../public/workflows/${file}`, import.meta.url), 'utf8'))
}

// Every input of every node except the listed (nodeId, input) pairs must be identical.
function assertOnlyChanged(before, after, changed) {
  const allowed = new Set(changed.map(({ nodeId, input }) => `${nodeId}::${input}`))
  assert.deepEqual(Object.keys(after).sort(), Object.keys(before).sort())
  for (const nodeId of Object.keys(before)) {
    const a = before[nodeId]
    const b = after[nodeId]
    assert.equal(b.class_type, a.class_type, nodeId)
    assert.deepEqual(b._meta, a._meta, nodeId)
    assert.deepEqual(Object.keys(b.inputs || {}).sort(), Object.keys(a.inputs || {}).sort(), nodeId)
    for (const input of Object.keys(a.inputs || {})) {
      if (allowed.has(`${nodeId}::${input}`)) continue
      assert.deepEqual(b.inputs[input], a.inputs[input], `${nodeId}.${input}`)
    }
  }
}

test('finds unet, LoRA and text encoder slots in the bundled WAN 2.2 i2v graph', () => {
  const graph = loadBundled('video_wan2_2_14B_i2v.json')
  const slots = findModelSlots(graph)
  const summary = slots.map((slot) => [slot.kind, slot.defaultValue, slot.targets.map((t) => `${t.nodeId}.${t.input}`)])
  assert.deepEqual(summary, [
    ['unet', 'wan2.2_i2v_high_noise_14B_fp8_scaled.safetensors', ['129:95.unet_name']],
    ['unet', 'wan2.2_i2v_low_noise_14B_fp8_scaled.safetensors', ['129:96.unet_name']],
    ['lora', 'wan2.2_i2v_lightx2v_4steps_lora_v1_high_noise.safetensors', ['129:101.lora_name']],
    ['lora', 'wan2.2_i2v_lightx2v_4steps_lora_v1_low_noise.safetensors', ['129:102.lora_name']],
    ['clip', 'umt5_xxl_fp8_e4m3fn_scaled.safetensors', ['129:84.clip_name']],
  ])
  assert.equal(slots.find((slot) => slot.kind === 'lora').folder, 'loras')
  // VAE is not a slot.
  assert.ok(!slots.some((slot) => /vae/i.test(slot.defaultValue)))
})

test('applying overrides to the bundled WAN graph changes only the slot inputs', () => {
  const graph = loadBundled('video_wan2_2_14B_i2v.json')
  const snapshot = structuredClone(graph)
  const { workflow, applied } = applyModelSlotOverrides(graph, {
    'unet:wan2.2_i2v_high_noise_14B_fp8_scaled.safetensors': 'civitai/wan22_nsfw_high.safetensors',
    'lora:wan2.2_i2v_lightx2v_4steps_lora_v1_low_noise.safetensors': 'my_style_lora.safetensors',
  })
  assert.equal(workflow['129:95'].inputs.unet_name, 'civitai/wan22_nsfw_high.safetensors')
  assert.equal(workflow['129:102'].inputs.lora_name, 'my_style_lora.safetensors')
  assertOnlyChanged(snapshot, workflow, [
    { nodeId: '129:95', input: 'unet_name' },
    { nodeId: '129:102', input: 'lora_name' },
  ])
  assert.deepEqual(applied.map((entry) => entry.kind), ['unet', 'lora'])
  // The input graph is not mutated.
  assert.deepEqual(graph, snapshot)
})

test('one LTX checkpoint shared by three loader nodes is one slot and overrides all of them', () => {
  const graph = loadBundled('video_ltx2_3_ia2v.json')
  const slots = findModelSlots(graph)
  const checkpoint = slots.filter((slot) => slot.kind === 'checkpoint')
  assert.equal(checkpoint.length, 1)
  assert.equal(checkpoint[0].defaultValue, 'ltx-2.3-22b-dev-fp8.safetensors')
  assert.deepEqual(
    checkpoint[0].targets.map((t) => `${t.nodeId}.${t.input}`).sort(),
    ['340:317.ckpt_name', '340:318.ckpt_name', '340:335.ckpt_name'],
  )
  assert.ok(slots.some((slot) => slot.kind === 'clip' && slot.defaultValue === 'gemma_3_12B_it_fp4_mixed.safetensors'))

  const snapshot = structuredClone(graph)
  const { workflow } = applyModelSlotOverrides(graph, {
    'checkpoint:ltx-2.3-22b-dev-fp8.safetensors': 'ltx-2.3-finetune.safetensors',
  })
  assertOnlyChanged(snapshot, workflow, checkpoint[0].targets)
  for (const { nodeId, input } of checkpoint[0].targets) {
    assert.equal(workflow[nodeId].inputs[input], 'ltx-2.3-finetune.safetensors')
  }
})

test('defaults are unchanged without overrides, with stale keys, or with the default value', () => {
  const graph = loadBundled('image_z_image_turbo.json')
  assert.equal(applyModelSlotOverrides(graph, {}).workflow, graph)
  assert.equal(applyModelSlotOverrides(graph, null).workflow, graph)
  const stale = applyModelSlotOverrides(graph, { 'unet:an_old_default.safetensors': 'x.safetensors' })
  assert.equal(stale.workflow, graph)
  assert.deepEqual(stale.applied, [])
  const same = applyModelSlotOverrides(graph, { 'unet:z_image_turbo_bf16.safetensors': 'z_image_turbo_bf16.safetensors' })
  assert.equal(same.workflow, graph)
})

test('unsafe or non-model override values are dropped', () => {
  assert.equal(sanitizeModelFilename('../../etc/passwd.safetensors'), '')
  assert.equal(sanitizeModelFilename('C:\\models\\x.safetensors'), '')
  assert.equal(sanitizeModelFilename('/abs/x.safetensors'), '')
  assert.equal(sanitizeModelFilename('notes.txt'), '')
  assert.equal(sanitizeModelFilename('WAN\\high.safetensors'), 'WAN\\high.safetensors')
  assert.deepEqual(normalizeModelSlotOverrides({
    'unet:a.safetensors': '../b.safetensors',
    'vae:a.safetensors': 'b.safetensors',
    'lora:a.safetensors': ' good.safetensors ',
  }), { 'lora:a.safetensors': 'good.safetensors' })
})

test('linked loader inputs and UI-format graphs are not slots', () => {
  assert.deepEqual(findModelSlots({ nodes: [], links: [] }), [])
  assert.deepEqual(findModelSlots({
    1: { class_type: 'LoraLoader', inputs: { lora_name: ['5', 0], model: ['2', 0] } },
    2: { class_type: 'PrimitiveNode', inputs: { value: 'a.safetensors' } },
  }), [])
})

test('compatible files list the default first, dedupe and drop non-model files', () => {
  const slot = { defaultValue: 'base.safetensors' }
  assert.deepEqual(
    compatibleModelFiles(['zeta.safetensors', 'Base.safetensors', 'readme.md', 'alpha.gguf', 'zeta.safetensors'], slot),
    ['base.safetensors', 'alpha.gguf', 'zeta.safetensors'],
  )
  assert.deepEqual(compatibleModelFiles(null, slot), ['base.safetensors'])
})

test('override store sets, clears and normalizes per workflow', () => {
  let store = updateModelOverrideStore({}, 'wan22-i2v', 'lora:a.safetensors', 'b.safetensors')
  assert.deepEqual(store, { 'wan22-i2v': { 'lora:a.safetensors': 'b.safetensors' } })
  store = updateModelOverrideStore(store, 'ltx23-i2v', 'unet:c.safetensors', 'd.safetensors')
  assert.equal(Object.keys(store).length, 2)
  store = updateModelOverrideStore(store, 'wan22-i2v', 'lora:a.safetensors', '')
  assert.deepEqual(store, { 'ltx23-i2v': { 'unet:c.safetensors': 'd.safetensors' } })
  assert.deepEqual(normalizeModelOverrideStore('garbage'), {})
  assert.deepEqual(normalizeModelOverrideStore([1, 2]), {})
})

// E2E civitai-byok r1: overrides only reached the queued graph, so the
// dependency check still demanded the bundled defaults they replaced.
test('overridden slots no longer require their bundled default file', () => {
  const required = [
    { classType: 'CLIPLoader', inputKey: 'clip_name', filename: 'umt5_xxl_fp8_e4m3fn_scaled.safetensors', targetSubdir: 'text_encoders' },
    { classType: 'VAELoader', inputKey: 'vae_name', filename: 'wan_2.1_vae.safetensors', targetSubdir: 'vae' },
    { classType: 'LoraLoaderModelOnly', inputKey: 'lora_name', filename: 'wan2.2_t2v_lightx2v_4steps_lora_v1.1_high_noise.safetensors', targetSubdir: 'loras' },
    { classType: 'LoraLoaderModelOnly', inputKey: 'lora_name', filename: 'wan2.2_t2v_lightx2v_4steps_lora_v1.1_low_noise.safetensors', targetSubdir: 'loras' },
  ]
  // The slot keys the Advanced: models panel stores come from the bundled graph.
  const slots = findModelSlots(loadBundled('video_wan2_2_14B_t2v.json'))
  const clipSlot = slots.find((slot) => slot.defaultValue === required[0].filename)
  const loraSlot = slots.find((slot) => slot.defaultValue === required[2].filename)
  assert.ok(clipSlot && loraSlot)
  const overrides = {
    [clipSlot.key]: 'fake-te.safetensors',
    [loraSlot.key]: 'fake-detail-lora.safetensors',
  }
  const result = applyModelSlotOverridesToRequirements(required, overrides)
  const names = result.map((entry) => entry.filename)
  assert.deepEqual(names, [
    'fake-te.safetensors',
    'wan_2.1_vae.safetensors',
    'fake-detail-lora.safetensors',
    'wan2.2_t2v_lightx2v_4steps_lora_v1.1_low_noise.safetensors',
  ])
  assert.equal(result[0].targetSubdir, 'text_encoders')
  assert.equal(result[2].overrides, required[2].filename)
  // No overrides: the pack list is returned as is.
  assert.equal(applyModelSlotOverridesToRequirements(required, {}), required)
  // Both LoRA slots swapped to the same file need it once.
  const lowKey = slots.find((slot) => slot.defaultValue === required[3].filename).key
  const both = applyModelSlotOverridesToRequirements(required, {
    [loraSlot.key]: 'mine.safetensors',
    [lowKey]: 'mine.safetensors',
  })
  assert.equal(both.filter((entry) => entry.filename === 'mine.safetensors').length, 1)
})

test('the dependency check reads the stored model overrides', () => {
  const source = readFileSync(new URL('../services/workflowDependencies.js', import.meta.url), 'utf8')
  assert.match(source, /applyStoredModelOverridesToRequirements\(workflowId, pack\.requiredModels/)
  const generate = readFileSync(new URL('../components/GenerateWorkspace.jsx', import.meta.url), 'utf8')
  assert.match(generate, /addEventListener\(WORKFLOW_MODEL_OVERRIDES_CHANGED_EVENT/)
})
