'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { createFalAdapter, isFalQueueUrl } = require('../electron/providers/fal.cjs')
const { fixture, scriptedFetch, plainHttp } = require('./providerTestHelpers.cjs')

const KEY = 'fal-key-1234567890'
const fal = createFalAdapter()

test('fal lists its models with prices and the fields Generate needs', () => {
  const models = fal.listModels()
  assert.ok(models.length >= 3)
  for (const model of models) {
    assert.ok(['image', 'video'].includes(model.kind), model.id)
    assert.ok(model.pricing.usd > 0, model.id)
    assert.equal(typeof model.label, 'string')
  }
  assert.ok(models.some((model) => model.kind === 'video' && model.needsImage))
})

test('fal cost estimates follow the published per-unit prices', () => {
  // FLUX schnell: 1024x576 rounds up to 1 MP, $0.003 per MP.
  assert.equal(fal.estimateCost({ modelId: 'fal-ai/flux/schnell', aspectRatio: '16:9', count: 1 }).usd, 0.003)
  assert.equal(fal.estimateCost({ modelId: 'fal-ai/flux/dev', aspectRatio: '1:1', count: 4 }).usd, 0.1)
  // Kling 2.1 standard: $0.25 for 5s + $0.05 per extra second.
  assert.equal(fal.estimateCost({ modelId: 'fal-ai/kling-video/v2.1/standard/image-to-video', durationSeconds: 5 }).usd, 0.25)
  assert.equal(fal.estimateCost({ modelId: 'fal-ai/kling-video/v2.1/standard/image-to-video', durationSeconds: 10 }).usd, 0.5)
  // Unsupported lengths snap to the nearest one the model offers.
  assert.equal(fal.estimateCost({ modelId: 'fal-ai/kling-video/v2.1/standard/image-to-video', durationSeconds: 8 }).usd, 0.5)
  assert.equal(fal.estimateCost({ modelId: 'fal-ai/minimax/hailuo-02/standard/text-to-video', durationSeconds: 6 }).usd, 0.27)
  assert.equal(fal.estimateCost({ modelId: 'fal-ai/flux/schnell' }).approximate, true)
  assert.throws(() => fal.estimateCost({ modelId: 'fal-ai/unknown' }), /not available/)
})

test('fal submit sends the key only to the queue host and keeps the returned urls', async () => {
  const { fetchImpl, calls } = scriptedFetch([
    ['POST https://queue.fal.run/fal-ai/flux/schnell', () => ({ json: fixture('fal-submit') })],
  ])
  const handle = await fal.submit({ key: KEY, http: plainHttp(fetchImpl), request: { modelId: 'fal-ai/flux/schnell', prompt: 'a lighthouse', aspectRatio: '16:9', count: 1, seed: 7 } })
  assert.equal(handle.requestId, '764cabcf-b745-4b3e-ae38-1200304cf45b')
  assert.match(handle.statusUrl, /\/requests\/764cabcf.*\/status$/)
  assert.equal(calls[0].headers.Authorization, `Key ${KEY}`)
  const body = JSON.parse(calls[0].body)
  assert.deepEqual(body, { prompt: 'a lighthouse', image_size: 'landscape_16_9', num_images: 1, enable_safety_checker: true, num_inference_steps: 4, seed: 7 })
})

test('fal ignores status urls that point anywhere but its queue host', async () => {
  const hostile = { ...fixture('fal-submit'), status_url: 'https://evil.example/steal', response_url: 'http://queue.fal.run/x', cancel_url: 'https://queue.fal.run.evil.example/c' }
  const { fetchImpl } = scriptedFetch([['queue.fal.run/fal-ai/kling-video', () => ({ json: hostile })]])
  const handle = await fal.submit({
    key: KEY,
    http: plainHttp(fetchImpl),
    request: { modelId: 'fal-ai/kling-video/v2.1/standard/image-to-video', prompt: 'p', durationSeconds: 5, image: { base64: 'AAAA', mimeType: 'image/png' } },
  })
  for (const url of [handle.statusUrl, handle.responseUrl, handle.cancelUrl]) assert.ok(isFalQueueUrl(url), url)
  assert.ok(handle.statusUrl.startsWith('https://queue.fal.run/fal-ai/kling-video/requests/'))
})

test('fal image-to-video sends the reference as a data URI and the length as a string', async () => {
  const { fetchImpl, calls } = scriptedFetch([['queue.fal.run', () => ({ json: fixture('fal-submit') })]])
  await fal.submit({
    key: KEY,
    http: plainHttp(fetchImpl),
    request: { modelId: 'fal-ai/kling-video/v2.1/standard/image-to-video', prompt: 'slow push in', negativePrompt: 'blur', durationSeconds: 10, image: { base64: 'iVBORw0KGgo=', mimeType: 'image/png' } },
  })
  const body = JSON.parse(calls[0].body)
  assert.equal(body.image_url, 'data:image/png;base64,iVBORw0KGgo=')
  assert.equal(body.duration, '10')
  assert.equal(body.negative_prompt, 'blur')
})

test('fal poll reports the queue, then reads the result on COMPLETED', async () => {
  const handle = { requestId: 'r', statusUrl: 'https://queue.fal.run/fal-ai/flux/requests/r/status', responseUrl: 'https://queue.fal.run/fal-ai/flux/requests/r' }
  let statusFixture = 'fal-status-queued'
  const { fetchImpl } = scriptedFetch([
    ['/requests/r/status', () => ({ json: fixture(statusFixture) })],
    ['/requests/r', () => ({ json: fixture('fal-result-flux') })],
  ])
  const request = { modelId: 'fal-ai/flux/schnell' }
  const queued = await fal.poll({ key: KEY, http: plainHttp(fetchImpl), request, handle })
  assert.deepEqual(queued, { status: 'queued', queuePosition: 2 })
  statusFixture = 'fal-status-completed'
  const done = await fal.poll({ key: KEY, http: plainHttp(fetchImpl), request, handle })
  assert.equal(done.status, 'succeeded')
  assert.equal(done.seed, 1234567)
  assert.deepEqual(done.outputs, [{ type: 'image', url: 'https://v3.fal.media/files/penguin/abc123.jpeg', contentType: 'image/jpeg' }])
})

test('fal video results come back as one mp4 output', async () => {
  const handle = { statusUrl: 'https://queue.fal.run/fal-ai/kling-video/requests/r/status', responseUrl: 'https://queue.fal.run/fal-ai/kling-video/requests/r' }
  const { fetchImpl } = scriptedFetch([
    ['/status', () => ({ json: fixture('fal-status-completed') })],
    ['/requests/r', () => ({ json: fixture('fal-result-kling') })],
  ])
  const done = await fal.poll({ key: KEY, http: plainHttp(fetchImpl), request: { modelId: 'fal-ai/kling-video/v2.1/standard/image-to-video' }, handle })
  assert.deepEqual(done.outputs, [{ type: 'video', url: 'https://v3.fal.media/files/zebra/out.mp4', contentType: 'video/mp4' }])
})

test('fal errors become plain words: bad key, empty balance, moderation, bad input', async () => {
  const cases = [
    [401, { detail: 'Invalid key' }, 'PROVIDER_BAD_KEY', /rejected the API key/],
    [403, fixture('fal-error-balance'), 'PROVIDER_NO_CREDIT', /balance is empty/],
    [422, fixture('fal-error-moderation'), 'PROVIDER_MODERATION', /content policy/],
    [422, { detail: [{ msg: 'duration must be one of 5, 10', type: 'value_error' }] }, 'PROVIDER_INVALID_INPUT', /duration must be one of/],
    [429, {}, 'PROVIDER_RATE_LIMIT', /rate limit/],
  ]
  for (const [status, json, code, message] of cases) {
    const { fetchImpl } = scriptedFetch([['queue.fal.run', () => ({ status, json })]])
    await assert.rejects(
      fal.submit({ key: KEY, http: plainHttp(fetchImpl), request: { modelId: 'fal-ai/flux/schnell', prompt: 'p' } }),
      (error) => error.code === code && message.test(error.message) && !error.message.includes(KEY),
    )
  }
})

test('fal key test: 401 is a bad key, 404 on the probe means the key works', async () => {
  const bad = scriptedFetch([['queue.fal.run', () => ({ status: 401, json: { detail: 'no' } })]])
  assert.equal((await fal.testKey({ key: KEY, http: plainHttp(bad.fetchImpl) })).ok, false)
  assert.equal((await fal.testKey({ key: KEY, http: plainHttp(bad.fetchImpl) })).rejected, true)
  const good = scriptedFetch([['queue.fal.run', () => ({ status: 404, json: { detail: 'Request not found' } })]])
  const result = await fal.testKey({ key: KEY, http: plainHttp(good.fetchImpl) })
  assert.equal(result.ok, true)
  assert.equal(good.calls[0].headers.Authorization, `Key ${KEY}`)
  const broke = scriptedFetch([['queue.fal.run', () => ({ status: 403, json: fixture('fal-error-balance') })]])
  const locked = await fal.testKey({ key: KEY, http: plainHttp(broke.fetchImpl) })
  assert.equal(locked.ok, true)
  assert.match(locked.message, /balance is empty/)
})

test('fal cancel uses PUT on the cancel url; downloads never carry the key', async () => {
  const { fetchImpl, calls } = scriptedFetch([
    ['PUT /cancel', () => ({ status: 202, json: { status: 'CANCELLATION_REQUESTED' } })],
    ['v3.fal.media', () => ({ bytes: 'jpeg-bytes' })],
  ])
  const cancel = await fal.cancel({ key: KEY, http: plainHttp(fetchImpl), handle: { cancelUrl: 'https://queue.fal.run/fal-ai/flux/requests/r/cancel' } })
  assert.equal(cancel.ok, true)
  const bytes = await fal.download({ key: KEY, http: plainHttp(fetchImpl), output: { url: 'https://v3.fal.media/files/a.jpeg' } })
  assert.equal(bytes.toString(), 'jpeg-bytes')
  assert.equal(calls[1].headers.Authorization, undefined)
  await assert.rejects(fal.download({ http: plainHttp(fetchImpl), output: { url: 'file:///etc/passwd' } }), /will not open/)
})
