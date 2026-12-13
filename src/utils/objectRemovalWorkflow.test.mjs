// Object removal (Timeline › Remove an object (AI)…): the graph patcher, the
// mask-source selection, the planner and the registry wiring. The bundled
// graph is validated against node schemas transcribed from ComfyUI 0.41.1,
// VideoHelperSuite and ComfyUI-SAM3
// (tests/fixtures/comfyui-object-removal-object-info.json). Nothing here
// talks to a real ComfyUI.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import {
  OBJECT_REMOVAL_MAX_FRAMES, OBJECT_REMOVAL_WORKFLOW_ID, adaptSam3NodesToObjectInfo,
  buildObjectRemovalMaskPreviewWorkflow, buildObjectRemovalWorkflow, canRemoveObjectFromClip,
  getBlockingDependencies, getDefaultMaskSource, getProcessingSize, getRemovalShapeMask, getVaceLength,
  planObjectRemoval, pruneToOutputs, resolveMaskSource,
} from './objectRemovalWorkflow.mjs'
import { buildSmartReplacePlan } from './smartReplace.mjs'

const require = createRequire(import.meta.url)
const root = new URL('../../', import.meta.url)
const readJson = (rel) => JSON.parse(fs.readFileSync(new URL(rel, root), 'utf8'))
const TEMPLATE = readJson('public/workflows/video_object_removal.json')
const OBJECT_INFO = readJson('tests/fixtures/comfyui-object-removal-object-info.json')

// ---------------------------------------------------------------------------
// A ComfyUI-style /prompt validator over /object_info schemas (same rules as
// tests/musicEnginesLipSync.test.mjs): classes exist, required inputs are
// present, no unknown inputs, combo values valid, numbers in range, links
// point at an existing output of the matching type.
function specOptions(spec) {
  if (Array.isArray(spec?.[0])) return spec[0]
  if (spec?.[0] === 'COMBO') return spec[1]?.options || []
  return null
}
const specType = (spec) => (Array.isArray(spec?.[0]) ? 'COMBO' : spec?.[0])
function effectiveInputs(schema, values) {
  const required = { ...(schema.input?.required || {}) }
  const optional = { ...(schema.input?.optional || {}) }
  for (const [name, spec] of Object.entries({ ...schema.input?.required })) {
    if (spec[0] !== 'COMFY_DYNAMICCOMBO_V3') continue
    const option = spec[1].options.find((item) => item.key === values[name])
    required[name] = ['COMBO', { options: spec[1].options.map((item) => item.key) }]
    for (const [sub, subSpec] of Object.entries(option?.inputs?.required || {})) required[`${name}.${sub}`] = subSpec
  }
  for (const [name, spec] of Object.entries({ ...schema.input?.optional })) {
    if (spec[0] === 'COMFY_DYNAMICCOMBO_V3') optional[name] = ['COMBO', { options: spec[1].options.map((item) => item.key) }]
  }
  return { required, optional }
}
function validatePrompt(workflow, objectInfo) {
  const errors = []
  for (const [id, node] of Object.entries(workflow)) {
    const schema = objectInfo[node.class_type]
    if (!schema) { errors.push(`${id}: unknown class ${node.class_type}`); continue }
    const { required, optional } = effectiveInputs(schema, node.inputs)
    for (const name of Object.keys(required)) if (!(name in node.inputs)) errors.push(`${id} ${node.class_type}: missing ${name}`)
    for (const [name, value] of Object.entries(node.inputs)) {
      const spec = required[name] || optional[name]
      if (!spec) { errors.push(`${id} ${node.class_type}: unknown input ${name}`); continue }
      if (Array.isArray(value)) {
        const [fromId, slot] = value
        const from = workflow[fromId]
        const outType = from && objectInfo[from.class_type]?.output?.[slot]
        if (!outType) errors.push(`${id}.${name}: link to missing output ${fromId}[${slot}]`)
        else if (outType !== specType(spec)) errors.push(`${id}.${name}: ${outType} into ${specType(spec)}`)
        continue
      }
      const options = specOptions(spec)
      if (options && !options.includes(value)) errors.push(`${id}.${name}: ${JSON.stringify(value)} not in options`)
      const type = specType(spec)
      if (type === 'INT' || type === 'FLOAT') {
        if (typeof value !== 'number' || (type === 'INT' && !Number.isInteger(value))) errors.push(`${id}.${name}: not ${type}`)
        if (spec[1]?.min != null && value < spec[1].min) errors.push(`${id}.${name}: below min`)
        if (spec[1]?.max != null && value > spec[1].max) errors.push(`${id}.${name}: above max`)
        if (type === 'INT' && spec[1]?.step > 1 && name !== 'length' && value % spec[1].step !== 0) errors.push(`${id}.${name}: not a multiple of ${spec[1].step}`)
      }
      if (type === 'BOOLEAN' && typeof value !== 'boolean') errors.push(`${id}.${name}: not a boolean`)
      if (type === 'STRING' && typeof value !== 'string') errors.push(`${id}.${name}: not a string`)
    }
  }
  if (!Object.values(workflow).some((node) => objectInfo[node.class_type]?.output_node)) errors.push('no output node')
  return errors
}
const classes = (workflow) => new Set(Object.values(workflow).map((node) => node.class_type))
const byClass = (workflow, classType) => Object.entries(workflow).filter(([, node]) => node.class_type === classType)

const RUN = {
  videoName: 'object_removal_source.mp4',
  frameCount: 77,
  width: 848,
  height: 480,
  fps: 25,
  seed: 1234,
  filenamePrefix: 'video/drama_studio_object_removal_clip_1',
}

// ---------------------------------------------------------------------------
// Graph patcher

test('the bundled graph is valid as shipped', () => {
  assert.deepEqual(validatePrompt(TEMPLATE, OBJECT_INFO), [])
})

test('text runs: video, frames, size, seed, prompt and SAM3 are filled in; the drawn-mask branch is gone', () => {
  const wf = buildObjectRemovalWorkflow(TEMPLATE, { ...RUN, maskSource: 'text', textPrompt: '  red   car ' })
  assert.deepEqual(validatePrompt(wf, OBJECT_INFO), [])
  assert.equal(wf['1'].inputs.video, RUN.videoName)
  assert.equal(wf['1'].inputs.frame_load_cap, 77)
  assert.equal(wf['1'].inputs.format, 'None', 'no format resizing of the original frames')
  assert.equal(wf['11'].inputs.text_prompt, 'red car')
  assert.equal(wf['11'].inputs.frame_idx, 0)
  assert.deepEqual(wf['30'].inputs.mask, ['13', 0])
  assert.ok(!classes(wf).has('LoadImage') && !classes(wf).has('RepeatImageBatch'))
  assert.equal(wf['46'].inputs.length, 77, '77 is already 4n+1')
  assert.equal(wf['46'].inputs.width, 848)
  assert.equal(wf['50'].inputs.width, 848)
  assert.equal(wf['2'].inputs.height, 480)
  assert.equal(wf['47'].inputs.seed, 1234)
  assert.equal(wf['70'].inputs.fps, 25)
  assert.match(wf['42'].inputs.text, /^red car, /, 'the object goes into the negative prompt')
  assert.match(wf['71'].inputs.filename_prefix, /^video\/drama_studio_object_removal_/, 'auto-import must skip app-owned outputs')
  // The inpainted area is patched into the ORIGINAL full-size frames.
  assert.deepEqual(wf['63'].inputs.destination, ['1', 0])
  assert.equal(wf['63'].inputs.resize_source, true)
  // VACE sees the object greyed out, not the object itself.
  assert.deepEqual(wf['46'].inputs.control_video, ['51', 0])
  assert.deepEqual(wf['51'].inputs.mask, ['30', 0])
  assert.equal(TEMPLATE['11'].inputs.text_prompt, '', 'the template is not mutated')
})

test('shape runs: the uploaded mask is repeated over every frame and SAM3 is gone', () => {
  const wf = buildObjectRemovalWorkflow(TEMPLATE, { ...RUN, frameCount: 50, maskSource: 'shape', maskImageName: 'object_removal_mask.png', textPrompt: 'ignored' })
  assert.deepEqual(validatePrompt(wf, OBJECT_INFO), [])
  assert.equal(wf['20'].inputs.image, 'object_removal_mask.png')
  assert.equal(wf['22'].inputs.amount, 50)
  assert.equal(wf['21'].inputs.width, 848)
  assert.deepEqual(wf['30'].inputs.mask, ['23', 0])
  assert.equal(wf['46'].inputs.length, 53)
  for (const classType of ['LoadSAM3Model', 'SAM3VideoSegmentation', 'SAM3Propagate', 'SAM3VideoOutput']) assert.ok(!classes(wf).has(classType), classType)
  assert.doesNotMatch(wf['42'].inputs.text, /ignored/)
})

test('seeds are clamped to ComfyUI’s range and bad requests are refused', () => {
  assert.equal(buildObjectRemovalWorkflow(TEMPLATE, { ...RUN, maskSource: 'text', textPrompt: 'x', seed: -5 })['47'].inputs.seed, 5)
  assert.equal(buildObjectRemovalWorkflow(TEMPLATE, { ...RUN, maskSource: 'text', textPrompt: 'x', seed: 2147483647 + 3 })['47'].inputs.seed, 3)
  assert.throws(() => buildObjectRemovalWorkflow(TEMPLATE, { ...RUN, maskSource: 'text', textPrompt: '' }), /Describe/)
  assert.throws(() => buildObjectRemovalWorkflow(TEMPLATE, { ...RUN, maskSource: 'shape' }), /drawn mask/)
  assert.throws(() => buildObjectRemovalWorkflow(TEMPLATE, { ...RUN, maskSource: 'lasso', textPrompt: 'x' }), /Unknown mask source/)
  assert.throws(() => buildObjectRemovalWorkflow(TEMPLATE, { ...RUN, maskSource: 'text', textPrompt: 'x', frameCount: OBJECT_REMOVAL_MAX_FRAMES + 1 }), /frame count/)
  assert.throws(() => buildObjectRemovalWorkflow(TEMPLATE, { ...RUN, maskSource: 'text', textPrompt: 'x', width: 850 }), /processing size/)
  assert.throws(() => buildObjectRemovalWorkflow(TEMPLATE, { ...RUN, maskSource: 'text', textPrompt: 'x', videoName: '' }), /uploaded/)
  const broken = structuredClone(TEMPLATE)
  delete broken['46']
  assert.throws(() => buildObjectRemovalWorkflow(broken, { ...RUN, maskSource: 'text', textPrompt: 'x' }), /incomplete/)
})

test('mask preview: one frame, SAM3 only, mask out as an image', () => {
  const wf = buildObjectRemovalMaskPreviewWorkflow(TEMPLATE, { videoName: RUN.videoName, textPrompt: 'boom mic', width: 640, height: 640 })
  assert.deepEqual(validatePrompt(wf, OBJECT_INFO), [])
  assert.equal(wf['1'].inputs.frame_load_cap, 1)
  assert.equal(wf['11'].inputs.text_prompt, 'boom mic')
  assert.deepEqual(wf['80'], { inputs: { images: ['60', 0] }, class_type: 'PreviewImage', _meta: { title: 'Mask Preview' } })
  for (const classType of ['WanVaceToVideo', 'KSampler', 'UNETLoader', 'SaveVideo', 'LoadImage']) assert.ok(!classes(wf).has(classType), classType)
})

test('pruneToOutputs keeps only what an output depends on', () => {
  const pruned = pruneToOutputs(TEMPLATE, ['60'])
  assert.deepEqual(Object.keys(pruned).sort(), ['1', '10', '11', '12', '13', '2', '30', '60'])
})

test('older ComfyUI-SAM3 installs get the inputs they expect', () => {
  const legacy = structuredClone(OBJECT_INFO)
  legacy.LoadSAM3Model = { input: { required: { model_path: ['STRING', {}], hf_token: ['STRING', {}] } }, output: ['SAM3_MODEL'], output_name: ['sam3_model'] }
  legacy.SAM3Propagate = structuredClone(OBJECT_INFO.SAM3Propagate)
  delete legacy.SAM3Propagate.input.required.sam3_model_config
  legacy.SAM3Propagate.input.required.sam3_model = ['SAM3_MODEL', {}]
  legacy.SAM3Propagate.input.optional.offload_model = ['BOOLEAN', {}]
  const wf = buildObjectRemovalWorkflow(TEMPLATE, { ...RUN, maskSource: 'text', textPrompt: 'sign' })
  const adapted = adaptSam3NodesToObjectInfo(wf, legacy)
  assert.deepEqual(adapted['10'].inputs, { model_path: 'models/sam3/sam3.pt', hf_token: '' })
  assert.deepEqual(adapted['12'].inputs.sam3_model, ['10', 0])
  assert.ok(!('sam3_model_config' in adapted['12'].inputs))
  assert.deepEqual(validatePrompt(adapted, legacy), [])
  // Current installs: unchanged. No /object_info: unchanged.
  assert.deepEqual(adaptSam3NodesToObjectInfo(wf, OBJECT_INFO), wf)
  assert.equal(adaptSam3NodesToObjectInfo(wf, null), wf)
})

test('processing size keeps the aspect, ~832×480 pixels, multiples of 16, small sources kept small', () => {
  assert.deepEqual(getProcessingSize(1920, 1080), { width: 848, height: 480 })
  assert.deepEqual(getProcessingSize(1080, 1920), { width: 480, height: 848 })
  assert.deepEqual(getProcessingSize(1080, 1080), { width: 624, height: 624 })
  assert.deepEqual(getProcessingSize(640, 360), { width: 640, height: 368 })
  assert.deepEqual(getProcessingSize(null, 720), { width: 848, height: 480 })
  assert.equal(getVaceLength(1), 1)
  assert.equal(getVaceLength(81), 81)
  assert.equal(getVaceLength(82), 85)
  assert.equal(getVaceLength(120), 121)
})

// ---------------------------------------------------------------------------
// Mask-source selection

const SHAPE = { shape: 'ellipse', centerX: 40, centerY: 30, width: 10, height: 20, feather: 8, invert: true }

test('the drawn shape is the default when the clip has one; inside the shape is removed', () => {
  assert.equal(getDefaultMaskSource({ shapeMask: SHAPE }), 'shape')
  assert.equal(getDefaultMaskSource({}), 'text')
  assert.equal(getDefaultMaskSource({ shapeMask: { shape: 'spline', points: [] } }), 'text', 'an unusable spline is no mask')
  const mask = getRemovalShapeMask({ shapeMask: SHAPE })
  assert.equal(mask.invert, false)
  assert.equal(mask.feather, 0)
  assert.equal(mask.centerX, 40)
})

test('resolveMaskSource validates each source', () => {
  assert.deepEqual(resolveMaskSource({ source: 'text', clip: {}, textPrompt: '  boom   mic ' }), { ok: true, source: 'text', textPrompt: 'boom mic' })
  assert.equal(resolveMaskSource({ source: 'text', clip: { shapeMask: SHAPE }, textPrompt: '' }).ok, false)
  assert.equal(resolveMaskSource({ source: 'text', clip: {}, textPrompt: 'x'.repeat(201) }).ok, false)
  assert.equal(resolveMaskSource({ source: 'shape', clip: {} }).ok, false)
  const shape = resolveMaskSource({ source: 'shape', clip: { shapeMask: SHAPE }, textPrompt: 'also typed' })
  assert.equal(shape.source, 'shape')
  assert.equal(shape.shapeMask.invert, false)
  // No explicit choice: follow the default.
  assert.equal(resolveMaskSource({ clip: { shapeMask: SHAPE } }).source, 'shape')
  assert.equal(resolveMaskSource({ clip: {}, textPrompt: 'logo' }).source, 'text')
})

test('a drawn-mask run is not blocked by a missing SAM3; models always block', () => {
  const deps = {
    status: 'missing',
    missingNodes: [{ classType: 'SAM3Propagate' }, { classType: 'LoadSAM3Model' }],
    missingModels: [{ filename: 'wan2.1_vace_1.3B_fp16.safetensors' }],
  }
  assert.deepEqual(getBlockingDependencies(deps, 'shape'), { nodes: [], models: ['wan2.1_vace_1.3B_fp16.safetensors'] })
  assert.deepEqual(getBlockingDependencies(deps, 'text').nodes, ['SAM3Propagate', 'LoadSAM3Model'])
  assert.deepEqual(getBlockingDependencies({ ...deps, missingNodes: [{ classType: 'WanVaceToVideo' }] }, 'shape').nodes, ['WanVaceToVideo'])
  assert.deepEqual(getBlockingDependencies(null, 'text'), { nodes: [], models: [] })
})

// ---------------------------------------------------------------------------
// Planner and the Smart Replace swap

const tracks = [{ id: 'v1', type: 'video', name: 'V1' }, { id: 'a1', type: 'audio', name: 'A1' }]
const assets = { src: { id: 'src', type: 'video', duration: 20, fps: 24, width: 1920, height: 1080, url: 'blob:src' } }
const getAsset = (id) => assets[id] || null
const baseClip = { id: 'c1', type: 'video', trackId: 'v1', assetId: 'src', startTime: 10, duration: 3, trimStart: 5, trimEnd: 8, sourceDuration: 20, sourceFps: 24, timelineFps: 24, url: 'blob:src' }

test('plan: the clip range plus margins, frames at the source rate, processing size from the asset', () => {
  const plan = planObjectRemoval({ clips: [baseClip], tracks, getAsset, clipId: 'c1' })
  assert.equal(plan.ok, true, plan.reason)
  assert.equal(plan.video.startSeconds, 4.75)
  assert.ok(Math.abs(plan.segmentSeconds - 3.5) < 1e-9)
  assert.equal(plan.frameCount, 84)
  assert.equal(plan.fps, 24)
  assert.ok(Math.abs(plan.sourceInSeconds - 0.25) < 1e-9)
  assert.deepEqual([plan.width, plan.height], [848, 480])
})

test('plan: refuses what it cannot do, and says why', () => {
  const plan = (clip, extra = {}) => planObjectRemoval({ clips: [clip], tracks, getAsset, clipId: clip.id, ...extra })
  assert.match(plan({ ...baseClip, duration: 6, trimEnd: 11 }).reason, /up to 121 frames/)
  assert.match(plan({ ...baseClip, reverse: true }).reason, /reverse/)
  assert.match(plan({ ...baseClip, keyframes: { speed: [{ time: 0, value: 1 }] } }).reason, /speed ramp/)
  assert.match(plan({ ...baseClip, locked: true }).reason, /Unlock/)
  assert.match(plan({ ...baseClip, type: 'image' }).reason, /video clips/)
  assert.match(plan({ ...baseClip, assetId: 'gone' }).reason, /not available/)
  assert.match(plan({ ...baseClip, trimStart: 18, trimEnd: 21 }).reason, /beyond the video file/)
  assert.equal(canRemoveObjectFromClip(baseClip, tracks[0]), true)
  assert.equal(canRemoveObjectFromClip({ ...baseClip, reverse: true }, tracks[0]), false)
  assert.equal(canRemoveObjectFromClip(baseClip, tracks[1]), false)
})

test('plan: a constant-speed clip maps timeline seconds to source seconds', () => {
  const plan = planObjectRemoval({ clips: [{ ...baseClip, speed: 2, duration: 1.5 }], tracks, getAsset, clipId: 'c1' })
  assert.equal(plan.ok, true, plan.reason)
  assert.ok(Math.abs(plan.segmentSeconds - 3.5) < 1e-9)
})

test('the cleaned take swaps in through Smart Replace with the same picture timing', () => {
  const plan = planObjectRemoval({ clips: [baseClip], tracks, getAsset, clipId: 'c1' })
  const take = { id: 'take', type: 'video', duration: plan.segmentSeconds, fps: plan.fps, url: 'blob:take' }
  const swap = buildSmartReplacePlan({ clips: [baseClip], tracks, transitions: [], clipId: 'c1', asset: take, sourceInSeconds: plan.sourceInSeconds, timelineFps: 24 })
  assert.equal(swap.ok, true, swap.reason)
  assert.equal(swap.updates.assetId, 'take')
  assert.ok(Math.abs(swap.updates.trimStart - 0.25) < 1e-9)
})

// ---------------------------------------------------------------------------
// Registry wiring (the real config modules, bundled)

async function bundleConfig() {
  const entry = [
    "export { BUILTIN_WORKFLOWS, BUILTIN_WORKFLOW_PATHS } from './src/config/workflowRegistry.js'",
    "export { getWorkflowDependencyPack } from './src/config/workflowDependencyPacks.js'",
    "export { getModelInstallInfo, getNodeInstallInfo } from './src/config/workflowInstallCatalog.js'",
    "export { GENERATE_WORKFLOW_CATALOG } from './src/config/generateWorkflowCatalog.js'",
    "export { getWorkflowHardwareInfo } from './src/config/generateWorkspaceConfig.js'",
  ].join('\n')
  const result = await build({
    stdin: { contents: entry, resolveDir: fileURLToPath(root), loader: 'js' },
    bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent',
  })
  const mod = { exports: {} }
  Function('require', 'module', 'exports', result.outputFiles[0].text)(require, mod, mod.exports)
  return mod.exports
}

test('registry, dependency pack, install recipes, Generate catalog and hardware info', async () => {
  const config = await bundleConfig()
  assert.ok(config.BUILTIN_WORKFLOWS.some((w) => w.id === OBJECT_REMOVAL_WORKFLOW_ID && w.file === 'video_object_removal.json'))
  assert.match(config.BUILTIN_WORKFLOW_PATHS[OBJECT_REMOVAL_WORKFLOW_ID], /workflows\/video_object_removal\.json$/)

  const pack = config.getWorkflowDependencyPack(OBJECT_REMOVAL_WORKFLOW_ID)
  const graphClasses = classes(TEMPLATE)
  for (const node of pack.requiredNodes) {
    assert.ok(graphClasses.has(node.classType), `${node.classType} is not in the graph`)
    assert.ok(OBJECT_INFO[node.classType], `${node.classType} has no schema in the fixture`)
    assert.notEqual(config.getNodeInstallInfo(node.classType).kind, 'unknown', node.classType)
  }
  for (const classType of ['WanVaceToVideo', 'GrowMask', 'ImageCompositeMasked', 'EmptyImage', 'RepeatImageBatch', 'ImageBlur', 'TrimVideoLatent']) {
    assert.equal(config.getNodeInstallInfo(classType).kind, 'core', classType)
  }
  for (const model of pack.requiredModels) {
    assert.ok(byClass(TEMPLATE, model.classType).some(([, node]) => node.inputs[model.inputKey] === model.filename), model.filename)
    const recipe = config.getModelInstallInfo(model)
    assert.ok(recipe.downloadUrl.startsWith('https://huggingface.co/'), model.filename)
  }
  const vace = config.getModelInstallInfo(pack.requiredModels.find((m) => m.filename.startsWith('wan2.1_vace')))
  assert.equal(vace.sizeBytes, 4309519800)
  assert.match(vace.sha256, /^[0-9a-f]{64}$/)

  const entry = config.GENERATE_WORKFLOW_CATALOG.find((item) => item.workflowId === OBJECT_REMOVAL_WORKFLOW_ID)
  assert.equal(entry.route, 'local')
  assert.equal(entry.runnable, false, 'runs from the Timeline clip menu, not from Generate')
  assert.match(entry.runsFrom, /Remove an object/)
  assert.equal(config.getWorkflowHardwareInfo(OBJECT_REMOVAL_WORKFLOW_ID)?.runtime, 'local')
})
