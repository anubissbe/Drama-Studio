import assert from 'node:assert/strict'
import test from 'node:test'
import { applyCloudRunInputs, cloudRunNeedsImage } from './comfyCloudRun.mjs'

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
