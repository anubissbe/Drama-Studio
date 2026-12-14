'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { createGeminiAdapter } = require('../electron/providers/gemini.cjs')
const { fixture, scriptedFetch, plainHttp } = require('./providerTestHelpers.cjs')

const KEY = 'AIzaSy-test-key-123456'
const gemini = createGeminiAdapter()
const OP = 'models/veo-3.0-fast-generate-001/operations/zc6vyb5ugz4p'

test('Gemini lists Nano Banana and Veo with prices', () => {
  const ids = gemini.listModels().map((model) => model.id)
  assert.ok(ids.includes('gemini-2.5-flash-image'))
  assert.ok(ids.includes('veo-3.0-fast-generate-001'))
  assert.ok(ids.includes('veo-3.0-generate-001'))
})

test('Gemini cost estimates: per image for Nano Banana, per second for Veo', () => {
  assert.equal(gemini.estimateCost({ modelId: 'gemini-2.5-flash-image', count: 1 }).usd, 0.039)
  assert.equal(gemini.estimateCost({ modelId: 'veo-3.0-fast-generate-001', durationSeconds: 8 }).usd, 1.2)
  assert.equal(gemini.estimateCost({ modelId: 'veo-3.0-generate-001', durationSeconds: 8 }).usd, 3.2)
  // Veo 3 makes 8-second clips; other lengths snap to 8.
  assert.equal(gemini.estimateCost({ modelId: 'veo-3.0-generate-001', durationSeconds: 5 }).usd, 3.2)
})

test('Nano Banana is synchronous: submit returns the image, poll hands it back', async () => {
  const { fetchImpl, calls } = scriptedFetch([
    ['POST models/gemini-2.5-flash-image:generateContent', () => ({ json: fixture('gemini-image') })],
  ])
  const handle = await gemini.submit({
    key: KEY,
    http: plainHttp(fetchImpl),
    request: { modelId: 'gemini-2.5-flash-image', prompt: 'a red door', aspectRatio: '9:16', image: { base64: 'AAAA', mimeType: 'image/jpeg' } },
  })
  assert.equal(calls[0].headers['x-goog-api-key'], KEY)
  assert.ok(calls[0].url.startsWith('https://generativelanguage.googleapis.com/v1beta/'))
  assert.ok(!calls[0].url.includes(KEY), 'the key travels in a header, not the URL')
  const body = JSON.parse(calls[0].body)
  assert.deepEqual(body.generationConfig, { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: '9:16' } })
  assert.deepEqual(body.contents[0].parts[1], { inline_data: { mime_type: 'image/jpeg', data: 'AAAA' } })
  assert.equal(handle.requestId, 'kR4jaPrXLu2n1dkP0Mqs2Q8')
  const done = await gemini.poll({ key: KEY, http: plainHttp(fetchImpl), handle })
  assert.equal(done.status, 'succeeded')
  assert.deepEqual(done.outputs, [{ type: 'image', base64: 'iVBORw0KGgo=', contentType: 'image/png' }])
  const bytes = await gemini.download({ key: KEY, http: plainHttp(fetchImpl), output: done.outputs[0] })
  assert.equal(bytes.toString('base64'), 'iVBORw0KGgo=')
})

test('Nano Banana blocked prompts are a moderation error', async () => {
  const { fetchImpl } = scriptedFetch([['generateContent', () => ({ json: fixture('gemini-image-blocked') })]])
  await assert.rejects(
    gemini.submit({ key: KEY, http: plainHttp(fetchImpl), request: { modelId: 'gemini-2.5-flash-image', prompt: 'x' } }),
    (error) => error.code === 'PROVIDER_MODERATION',
  )
})

test('Veo is a long-running operation: submit, poll until done, download through a redirect', async () => {
  let pollFixture = 'gemini-veo-running'
  const { fetchImpl, calls } = scriptedFetch([
    ['POST veo-3.0-fast-generate-001:predictLongRunning', () => ({ json: fixture('gemini-veo-submit') })],
    [`GET ${OP}`, () => ({ json: fixture(pollFixture) })],
    ['files/3ji2fjlz9r1d:download', () => ({ status: 302, headers: { location: 'https://storage.googleapis.com/signed/video.mp4?sig=1' } })],
    ['storage.googleapis.com', () => ({ bytes: 'mp4-bytes' })],
  ])
  const http = plainHttp(fetchImpl)
  const request = { modelId: 'veo-3.0-fast-generate-001', prompt: 'waves', aspectRatio: '9:16', negativePrompt: 'text', image: { base64: 'AAAA', mimeType: 'image/png' } }
  const handle = await gemini.submit({ key: KEY, http, request })
  assert.equal(handle.operationName, OP)
  const body = JSON.parse(calls[0].body)
  assert.deepEqual(body, {
    instances: [{ prompt: 'waves', image: { bytesBase64Encoded: 'AAAA', mimeType: 'image/png' } }],
    parameters: { aspectRatio: '9:16', negativePrompt: 'text' },
  })
  assert.deepEqual(await gemini.poll({ key: KEY, http, handle }), { status: 'running' })
  pollFixture = 'gemini-veo-done'
  const done = await gemini.poll({ key: KEY, http, handle })
  assert.equal(done.outputs[0].type, 'video')
  const bytes = await gemini.download({ key: KEY, http, output: done.outputs[0] })
  assert.equal(bytes.toString(), 'mp4-bytes')
  const download = calls.find((call) => call.url.includes(':download'))
  const signed = calls.find((call) => call.url.includes('storage.googleapis.com'))
  assert.equal(download.headers['x-goog-api-key'], KEY)
  assert.equal(signed.headers['x-goog-api-key'], undefined, 'the signed storage link is fetched without the key')
})

test('Veo filtered output and bad operation names are refused', async () => {
  const { fetchImpl } = scriptedFetch([[OP, () => ({ json: fixture('gemini-veo-filtered') })]])
  await assert.rejects(gemini.poll({ key: KEY, http: plainHttp(fetchImpl), handle: { operationName: OP } }), (error) => error.code === 'PROVIDER_MODERATION' && /usage guidelines/.test(error.message))
  await assert.rejects(gemini.poll({ key: KEY, http: plainHttp(fetchImpl), handle: { operationName: '../../files/x' } }), /not valid/)
  await assert.rejects(gemini.download({ key: KEY, http: plainHttp(fetchImpl), output: { url: 'https://evil.example/x.mp4' } }), /will not open/)
})

test('Gemini errors become plain words: bad key, billing, quota', async () => {
  const cases = [
    [400, fixture('gemini-error-bad-key'), 'PROVIDER_BAD_KEY'],
    [400, fixture('gemini-error-billing'), 'PROVIDER_NO_CREDIT'],
    [429, fixture('gemini-error-quota'), 'PROVIDER_RATE_LIMIT'],
    [400, { error: { code: 400, message: 'aspectRatio must be 16:9 or 9:16', status: 'INVALID_ARGUMENT' } }, 'PROVIDER_INVALID_INPUT'],
  ]
  for (const [status, json, code] of cases) {
    const { fetchImpl } = scriptedFetch([['predictLongRunning', () => ({ status, json })]])
    await assert.rejects(
      gemini.submit({ key: KEY, http: plainHttp(fetchImpl), request: { modelId: 'veo-3.0-generate-001', prompt: 'p' } }),
      (error) => error.code === code && !error.message.includes(KEY),
    )
  }
})

test('Gemini key test lists models with the key header', async () => {
  const good = scriptedFetch([['/v1beta/models?pageSize=1', () => ({ json: { models: [{ name: 'models/gemini-2.5-flash' }] } })]])
  assert.equal((await gemini.testKey({ key: KEY, http: plainHttp(good.fetchImpl) })).ok, true)
  const bad = scriptedFetch([['/v1beta/models', () => ({ status: 400, json: fixture('gemini-error-bad-key') })]])
  const result = await gemini.testKey({ key: KEY, http: plainHttp(bad.fetchImpl) })
  assert.equal(result.ok, false)
  assert.match(result.message, /rejected the Gemini API key/)
  // E2E civitai-byok r2: Settings marks a refused key, not a quota or outage.
  assert.equal(result.rejected, true)
})
