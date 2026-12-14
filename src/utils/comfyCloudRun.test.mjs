import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import {
  applyCloudRunInputs,
  cloudRunNeedsImage,
  cloudRunStateFromError,
  cloudRunStateFromProgress,
  describeCloudKeySave,
  describeCloudRunInputGaps,
} from './comfyCloudRun.mjs'

const bundledGraph = () => ({
  25: { class_type: 'LoadImage', inputs: { image: 'milano.jpg' } },
  31: { class_type: 'KSampler', inputs: { seed: 1, steps: 8 } },
  32: { class_type: 'KSampler', inputs: { noise_seed: 2, steps: 8, seed: 'randomize' } },
  40: { class_type: 'CLIPTextEncode', inputs: { text: 'a portrait', clip: ['38', 0] } },
})

test('the uploaded image replaces every LoadImage file and the user seed replaces sampler seeds', () => {
  const { graph, imageNodes, seedNodes } = applyCloudRunInputs(bundledGraph(), {
    imageReference: 'input-123.png',
    seed: 4242,
  })
  assert.equal(imageNodes, 1)
  assert.equal(graph[25].inputs.image, 'input-123.png')
  assert.equal(graph[31].inputs.seed, 4242)
  assert.equal(graph[32].inputs.noise_seed, 4242)
  assert.equal(graph[32].inputs.seed, 'randomize', 'a non-numeric seed field is left alone')
  assert.equal(graph[40].inputs.text, 'a portrait', 'prompts stay the workflow\'s own text')
  assert.equal(seedNodes, 2)
})

test('a cloud run without an image or seed keeps the graph as shipped, without touching the original', () => {
  const original = bundledGraph()
  const { graph, imageNodes, seedNodes } = applyCloudRunInputs(original, {})
  assert.equal(imageNodes, 0)
  assert.equal(seedNodes, 0)
  assert.deepEqual(graph, original)
  assert.notEqual(graph, original, 'the caller gets a copy')
  assert.equal(original[25].inputs.image, 'milano.jpg')
})

test('a subfolder upload is referenced the way ComfyUI nests input files', () => {
  const { graph } = applyCloudRunInputs(bundledGraph(), { imageReference: 'clips/take-1.png' })
  assert.equal(graph[25].inputs.image, 'clips/take-1.png')
})

test('graphs that load an image are flagged so a cloud run can ask for one first', () => {
  assert.equal(cloudRunNeedsImage(bundledGraph()), true)
  assert.equal(cloudRunNeedsImage({ 1: { class_type: 'KSampler', inputs: { seed: 1 } } }), false)
  assert.equal(cloudRunNeedsImage(null), false)
  assert.throws(() => applyCloudRunInputs(null, {}), /no API-format graph/)
  assert.throws(() => applyCloudRunInputs([], {}), /no API-format graph/)
})

// ---- E2E round 1 regressions -------------------------------------------------

const zImageTurboGraph = () => JSON.parse(readFileSync(new URL('../../public/workflows/image_z_image_turbo.json', import.meta.url), 'utf8'))

test('a bundled cloud run sends the creator\'s prompt and image size, like a local Queue', () => {
  const prompt = 'A red bicycle leaning on a stone wall in fresh snow'
  const { graph, promptNodes, sizeNodes, seedNodes } = applyCloudRunInputs(zImageTurboGraph(), {
    seed: 77,
    prompt,
    negativePrompt: 'blurry, low quality, watermark',
    width: 1920,
    height: 1080,
  })
  assert.equal(graph['57:27'].inputs.text, prompt)
  assert.equal(graph['57:13'].inputs.width, 1920)
  assert.equal(graph['57:13'].inputs.height, 1080)
  assert.equal(graph['57:3'].inputs.seed, 77)
  assert.equal(promptNodes, 1)
  assert.equal(sizeNodes, 1)
  assert.equal(seedNodes, 1)
  assert.equal(describeCloudRunInputGaps({ promptNodes, sizeNodes }, { prompt, width: 1920, height: 1080 }), '')
})

test('a negative prompt node gets the negative prompt, never the positive one', () => {
  const graph = {
    6: { class_type: 'CLIPTextEncode', inputs: { text: 'a castle' }, _meta: { title: 'Positive' } },
    7: { class_type: 'CLIPTextEncode', inputs: { text: 'blurry, watermark' }, _meta: { title: 'CLIP Text Encode (Negative Prompt)' } },
    8: { class_type: 'EmptyLatentImage', inputs: { width: 512, height: 512, batch_size: 1 } },
  }
  const result = applyCloudRunInputs(graph, { prompt: 'a lighthouse', negativePrompt: 'text, logo', width: 768, height: 1344 })
  assert.equal(result.graph[6].inputs.text, 'a lighthouse')
  assert.equal(result.graph[7].inputs.text, 'text, logo')
  assert.deepEqual([result.graph[8].inputs.width, result.graph[8].inputs.height], [768, 1344])
})

test('a graph with nowhere to put the prompt says so instead of silently ignoring it', () => {
  const fixed = { 3: { class_type: 'KSampler', inputs: { seed: 1 } } }
  const patched = applyCloudRunInputs(fixed, { prompt: 'my own prompt', width: 1920, height: 1080, seed: 5 })
  assert.equal(patched.promptNodes, 0)
  const note = describeCloudRunInputGaps(patched, { prompt: 'my own prompt', width: 1920, height: 1080 })
  assert.match(note, /prompt was not sent/)
  assert.match(note, /output size is set by the workflow/)
})

test('a cancelled cloud job reads as a notice, a failure as an error, and progress keeps the job id', () => {
  const canceled = Object.assign(new Error('Comfy Cloud job cancelled.'), { code: 'CLOUD_JOB_CANCELED' })
  assert.deepEqual(
    [cloudRunStateFromError(canceled).message, cloudRunStateFromError(canceled).error, cloudRunStateFromError(canceled).phase],
    ['Comfy Cloud job cancelled.', '', 'canceled'],
  )
  const failed = cloudRunStateFromError(Object.assign(new Error('The job failed.'), { code: 'CLOUD_JOB_UNSUCCESSFUL' }))
  assert.equal(failed.error, 'The job failed.')
  assert.equal(failed.message, '')

  let state = { busy: true, phase: 'starting', jobId: '' }
  state = cloudRunStateFromProgress(state, { phase: 'queued', status: 'queued', jobId: 'job-42' })
  assert.equal(state.jobId, 'job-42', 'Cancel needs the job id from the first progress event')
  state = cloudRunStateFromProgress(state, { phase: 'running', status: 'in_progress' })
  assert.equal(state.jobId, 'job-42')
  assert.equal(state.phase, 'in_progress')
})

test('the Save line in Settings reflects whether the key was checked', () => {
  assert.match(describeCloudKeySave({ hasKey: true, verification: { checked: true } }).message, /checked/)
  const warning = describeCloudKeySave({ hasKey: true, verification: { checked: false, message: 'Comfy Cloud did not answer in time.' } })
  assert.equal(warning.tone, 'warning')
  assert.match(warning.message, /could not be checked: Comfy Cloud did not answer in time/)
})
