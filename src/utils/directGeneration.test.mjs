import test from 'node:test'
import assert from 'node:assert/strict'
import {
  assetProvenanceFromOutput,
  buildDirectAssetName,
  defaultsForModel,
  directGeneratedFolderPath,
  directRunBlocker,
  flattenProviderModels,
  formatUsd,
  importCategoryForOutput,
  monitorStatusForPhase,
  newDirectJobId,
  parseModelKey,
} from './directGeneration.mjs'

test('results land in Generated › <type> › <model name>', () => {
  assert.deepEqual(directGeneratedFolderPath('image', 'FLUX.1 [schnell] — fast stills'), ['Generated', 'Images', 'FLUX.1 [schnell]'])
  assert.deepEqual(directGeneratedFolderPath('video', 'Veo 3 Fast — video with sound'), ['Generated', 'Videos', 'Veo 3 Fast'])
  assert.deepEqual(directGeneratedFolderPath('video', 'a/b:c'), ['Generated', 'Videos', 'a b c'])
  assert.deepEqual(directGeneratedFolderPath('image', ''), ['Generated', 'Images', 'Model'])
  assert.equal(importCategoryForOutput('image'), 'images')
  assert.equal(importCategoryForOutput('video'), 'video')
})

test('provider phases map onto generation monitor statuses', () => {
  assert.equal(monitorStatusForPhase('submitting'), 'uploading')
  assert.equal(monitorStatusForPhase('queued'), 'queued')
  assert.equal(monitorStatusForPhase('downloading'), 'saving')
  assert.equal(monitorStatusForPhase('failed'), 'error')
  assert.equal(monitorStatusForPhase('canceled'), 'error')
  assert.equal(monitorStatusForPhase('done'), 'done')
})

test('prices read in plain words', () => {
  assert.equal(formatUsd(0.25), '$0.25')
  assert.equal(formatUsd(3.2), '$3.20')
  assert.equal(formatUsd(0.003), 'under $0.01')
  assert.equal(formatUsd(undefined), '$0.00')
})

test('model options carry their provider and key state', () => {
  const options = flattenProviderModels([
    { id: 'fal', label: 'fal.ai', hasKey: true, models: [{ id: 'fal-ai/flux/schnell', label: 'FLUX', kind: 'image' }] },
    { id: 'gemini', label: 'Gemini', hasKey: false, models: [{ id: 'veo-3.0-generate-001', label: 'Veo 3', kind: 'video' }] },
  ])
  assert.deepEqual(options.map((option) => [option.key, option.hasKey]), [['fal::fal-ai/flux/schnell', true], ['gemini::veo-3.0-generate-001', false]])
  assert.deepEqual(parseModelKey('fal::fal-ai/flux/schnell'), { providerId: 'fal', modelId: 'fal-ai/flux/schnell' })
})

test('the Generate button says what is missing before the confirm step', () => {
  const model = { providerLabel: 'fal.ai', needsImage: true }
  assert.equal(directRunBlocker({ model: null }), 'Choose a model.')
  assert.match(directRunBlocker({ model, hasKey: false }), /Settings › Cloud providers/)
  assert.equal(directRunBlocker({ model, hasKey: true, prompt: ' ' }), 'Write a prompt.')
  assert.equal(directRunBlocker({ model, hasKey: true, prompt: 'p', hasImage: false }), 'Choose a reference image.')
  assert.match(directRunBlocker({ model, hasKey: true, prompt: 'p', hasImage: true, estimate: null }), /price/)
  assert.equal(directRunBlocker({ model, hasKey: true, prompt: 'p', hasImage: true, estimate: { usd: 0.25 } }), '')
})

test('model defaults, names, ids and provenance', () => {
  assert.deepEqual(defaultsForModel({ durations: [5, 10], aspectRatios: [] }), { durationSeconds: 5, aspectRatio: '16:9', count: 1 })
  assert.deepEqual(defaultsForModel({ durations: [], aspectRatios: ['9:16', '1:1'] }), { durationSeconds: null, aspectRatio: '9:16', count: 1 })
  assert.equal(buildDirectAssetName('a lighthouse at dusk over a stormy sea tonight', 1, 2), 'a lighthouse at dusk over a (2)')
  assert.match(newDirectJobId(), /^direct_[a-z0-9]+_[a-z0-9]+$/)
  const provenance = assetProvenanceFromOutput(
    { provenance: { provider: 'fal', model: 'fal-ai/flux/schnell', prompt: 'p', seed: 4, cost: { estimatedUsd: 0.003 }, requestId: 'r1', jobId: 'j1', createdAt: '2026-12-13T00:00:00.000Z' } },
    { modelLabel: 'FLUX' },
  )
  assert.deepEqual(provenance, {
    source: 'direct-provider', provider: 'fal', model: 'fal-ai/flux/schnell', modelLabel: 'FLUX', prompt: 'p', seed: 4,
    estimatedCostUsd: 0.003, requestId: 'r1', jobId: 'j1', createdAt: '2026-12-13T00:00:00.000Z',
  })
})
