'use strict'
// MCP queue_prompt_generation_batch with route "direct": preview prices the
// batch, applying needs previewOnly false plus the confirmed price.
const test = require('node:test')
const assert = require('node:assert/strict')
const { createComfyStudioMcpServer } = require('../electron/mcpServer.js')
const { resolveDirectGenerationBatchPlan, isDirectSpendConfirmed } = require('../electron/directGenerationMcp.cjs')
const { createProviderGateway } = require('../electron/providerGateway.cjs')
const { fakeSafeStorage, memorySettings } = require('./providerTestHelpers.cjs')

async function providersWithKeys(keys = ['fal']) {
  const gateway = createProviderGateway({ fetchImpl: async () => { throw new Error('no network in tests') }, ...memorySettings(), safeStorage: fakeSafeStorage() })
  for (const id of keys) await gateway.saveKey(id, `${id}-key-123456`)
  return { describe: () => gateway.describeProviders(), estimate: (input) => gateway.estimate(input) }
}

const snapshot = { assets: [{ id: 'img1', type: 'image', name: 'still.png' }, { id: 'vid1', type: 'video', name: 'clip.mp4' }] }
const parse = (result) => JSON.parse(result.content[0].text)

test('the plan prices every job and totals them', async () => {
  const providers = await providersWithKeys(['fal', 'gemini'])
  const plan = await resolveDirectGenerationBatchPlan(snapshot, {
    jobs: [
      { providerId: 'fal', modelId: 'fal-ai/kling-video/v2.1/standard/image-to-video', prompt: 'push in', durationSeconds: 10, imageAssetId: 'img1' },
      { providerId: 'gemini', modelId: 'veo-3.0-fast-generate-001', prompt: 'waves', aspectRatio: '9:16' },
    ],
  }, providers)
  assert.equal(plan.error, undefined)
  assert.deepEqual(plan.jobs.map((job) => job.estimatedUsd), [0.5, 1.2])
  assert.equal(plan.totalEstimatedUsd, 1.7)
  assert.deepEqual(plan.missingKeys, [])
  assert.equal(plan.jobs[1].aspectRatio, '9:16')
})

test('the plan refuses unknown models, missing images and non-image assets', async () => {
  const providers = await providersWithKeys()
  assert.match((await resolveDirectGenerationBatchPlan(snapshot, { prompt: 'x', providerId: 'fal', modelId: 'nope' }, providers)).error, /choose providerId and modelId/)
  assert.match((await resolveDirectGenerationBatchPlan(snapshot, { prompt: 'x', providerId: 'fal', modelId: 'fal-ai/kling-video/v2.1/standard/image-to-video' }, providers)).error, /needs a reference image/)
  assert.match((await resolveDirectGenerationBatchPlan(snapshot, { prompt: 'x', providerId: 'fal', modelId: 'fal-ai/kling-video/v2.1/standard/image-to-video', imageAssetId: 'vid1' }, providers)).error, /not an image asset/)
  assert.match((await resolveDirectGenerationBatchPlan(snapshot, { providerId: 'fal', modelId: 'fal-ai/flux/schnell' }, providers)).error, /Give a prompt/)
  assert.match((await resolveDirectGenerationBatchPlan(snapshot, { prompt: 'x' }, null)).error, /not available/)
})

test('spending is confirmed only at or above the planned total', () => {
  assert.equal(isDirectSpendConfirmed({}, 0.5), false)
  assert.equal(isDirectSpendConfirmed({ confirmedCostUsd: 0.49 }, 0.5), false)
  assert.equal(isDirectSpendConfirmed({ confirmedCostUsd: 0.5 }, 0.5), true)
  assert.equal(isDirectSpendConfirmed({ confirmedCostUsd: 'abc' }, 0.5), false)
})

test('MCP preview sends nothing and suggests the apply call with the price', async () => {
  const actions = []
  const server = createComfyStudioMcpServer({ providers: await providersWithKeys(), performAction: async (request) => { actions.push(request); return { success: true } } })
  const result = await server.queuePromptGenerationBatch(snapshot, { route: 'direct', providerId: 'fal', modelId: 'fal-ai/flux/dev', prompts: ['a', 'b'] })
  const body = parse(result)
  assert.equal(body.previewOnly, true)
  assert.equal(body.route, 'direct')
  assert.equal(body.plan.totalEstimatedUsd, 0.05)
  assert.match(body.message, /about \$0\.05/)
  assert.equal(body.suggestedApplyCall.arguments.previewOnly, false)
  assert.equal(body.suggestedApplyCall.arguments.confirmedCostUsd, 0.05)
  assert.equal(actions.length, 0)
})

test('MCP apply without the confirmed price is refused; with it the jobs go to the window', async () => {
  const actions = []
  const server = createComfyStudioMcpServer({ providers: await providersWithKeys(), performAction: async (request) => { actions.push(request); return { success: true, started: [] } } })
  const args = { route: 'direct', providerId: 'fal', modelId: 'fal-ai/flux/dev', prompt: 'a', previewOnly: false }
  const refused = await server.queuePromptGenerationBatch(snapshot, args)
  assert.equal(refused.isError, true)
  assert.match(refused.content[0].text, /confirmedCostUsd: 0\.025/)
  const tooLow = await server.queuePromptGenerationBatch(snapshot, { ...args, confirmedCostUsd: 0.01 })
  assert.equal(tooLow.isError, true)
  assert.equal(actions.length, 0)

  const applied = parse(await server.queuePromptGenerationBatch(snapshot, { ...args, confirmedCostUsd: 0.025 }))
  assert.equal(applied.success, true)
  assert.equal(actions.length, 1)
  assert.equal(actions[0].action, 'queue_direct_generation')
  assert.equal(actions[0].payload.jobs[0].confirmedCostUsd, 0.025)
  assert.ok(!JSON.stringify(actions).includes('fal-key-123456'), 'the key never reaches the window')
})

test('MCP apply asks for a key first when the provider has none', async () => {
  const server = createComfyStudioMcpServer({ providers: await providersWithKeys([]), performAction: async () => ({}) })
  const preview = parse(await server.queuePromptGenerationBatch(snapshot, { route: 'direct', providerId: 'gemini', modelId: 'gemini-2.5-flash-image', prompt: 'a' }))
  assert.deepEqual(preview.plan.missingKeys, ['Google Gemini API'])
  const applied = await server.queuePromptGenerationBatch(snapshot, { route: 'direct', providerId: 'gemini', modelId: 'gemini-2.5-flash-image', prompt: 'a', previewOnly: false, confirmedCostUsd: 1 })
  assert.equal(applied.isError, true)
  assert.match(applied.content[0].text, /Settings › Cloud providers/)
})
