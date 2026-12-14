'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {
  PROVIDER_KEYS_SETTING_KEY,
  createElectronProviderFetch,
  createProviderGateway,
  registerProviderIpc,
} = require('../electron/providerGateway.cjs')
const { installIpcSenderGuard, createTrustedPageCheck } = require('../electron/ipcSenderGuard.cjs')
const { fixture, scriptedFetch, fakeSafeStorage, memorySettings } = require('./providerTestHelpers.cjs')

const FAL_KEY = 'fal-secret-key-abcdef'
const GEMINI_KEY = 'AIzaSy-gemini-secret-xyz'

const TEMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-providers-'))
test.after(() => fs.rmSync(TEMP_ROOT, { recursive: true, force: true }))

function tempDir() {
  return fs.mkdtempSync(path.join(TEMP_ROOT, 'run-'))
}

function falRoutes({ statuses = ['fal-status-queued', 'fal-status-completed'] } = {}) {
  let poll = 0
  return [
    ['PUT /cancel', () => ({ status: 202, json: { status: 'CANCELLATION_REQUESTED' } })],
    ['/status', () => ({ json: fixture(statuses[Math.min(poll++, statuses.length - 1)]) })],
    ['POST https://queue.fal.run/fal-ai/flux/schnell', () => ({ json: fixture('fal-submit') })],
    ['GET https://queue.fal.run/fal-ai/flux/requests/', () => ({ json: fixture('fal-result-flux') })],
    ['v3.fal.media', () => ({ bytes: 'jpeg-bytes' })],
  ]
}

async function gatewayWithKeys(routes, extra = {}) {
  const settings = memorySettings({ theme: 'dark' })
  const { fetchImpl, calls } = scriptedFetch(routes)
  const events = []
  const gateway = createProviderGateway({
    fetchImpl,
    ...settings,
    safeStorage: fakeSafeStorage(),
    emit: (channel, payload) => events.push({ channel, payload }),
    sleep: async () => {},
    pollIntervalMs: 0,
    randomId: () => 'fixed-id',
    ...extra,
  })
  await gateway.saveKey('fal', FAL_KEY)
  await gateway.saveKey('gemini', GEMINI_KEY)
  return { gateway, settings, calls, events }
}

test('keys are stored encrypted, described only as hasKey, and removable', async () => {
  const { gateway, settings } = await gatewayWithKeys([])
  const stored = settings.current()[PROVIDER_KEYS_SETTING_KEY]
  assert.ok(stored.fal.keyEnc)
  assert.ok(!JSON.stringify(settings.current()).includes(FAL_KEY), 'settings.json never holds the plain key')
  const described = await gateway.describeProviders()
  assert.equal(described.encryptionAvailable, true)
  assert.deepEqual(described.providers.map((provider) => [provider.id, provider.hasKey]), [['fal', true], ['gemini', true]])
  assert.ok(!JSON.stringify(described).includes(FAL_KEY))
  await gateway.forgetKey('fal')
  assert.equal((await gateway.describeProviders()).providers[0].hasKey, false)
  assert.equal(settings.current().theme, 'dark')
})

test('saving a key needs OS encryption and refuses junk', async () => {
  const settings = memorySettings()
  const locked = createProviderGateway({ fetchImpl: async () => {}, ...settings, safeStorage: fakeSafeStorage({ available: false }) })
  await assert.rejects(locked.saveKey('fal', FAL_KEY), /keychain/)
  const basicText = createProviderGateway({
    fetchImpl: async () => {},
    ...settings,
    safeStorage: { ...fakeSafeStorage(), getSelectedStorageBackend: () => 'basic_text' },
  })
  await assert.rejects(basicText.saveKey('fal', FAL_KEY), /keychain/)
  const gateway = createProviderGateway({ fetchImpl: async () => {}, ...settings, safeStorage: fakeSafeStorage() })
  await assert.rejects(gateway.saveKey('fal', 'has spaces in it'), /does not look like/)
  await assert.rejects(gateway.saveKey('nope', FAL_KEY), /not supported/)
  assert.equal(settings.current()[PROVIDER_KEYS_SETTING_KEY], undefined)
})

test('estimate needs no key and no prompt', async () => {
  const gateway = createProviderGateway({ fetchImpl: async () => {}, ...memorySettings(), safeStorage: fakeSafeStorage() })
  const estimate = await gateway.estimate({ providerId: 'gemini', modelId: 'veo-3.0-fast-generate-001', durationSeconds: 8 })
  assert.equal(estimate.usd, 1.2)
  assert.equal(estimate.currency, 'USD')
  assert.equal(estimate.approximate, true)
})

test('run refuses to spend before the estimated cost is confirmed', async () => {
  const { gateway, calls } = await gatewayWithKeys(falRoutes())
  const request = { providerId: 'fal', modelId: 'fal-ai/flux/dev', prompt: 'p', aspectRatio: '16:9', count: 2 }
  await assert.rejects(gateway.run(request, { outputDir: tempDir() }), (error) => error.code === 'PROVIDER_NOT_CONFIRMED')
  await assert.rejects(gateway.run({ ...request, confirmedCostUsd: 0.01 }, { outputDir: tempDir() }), (error) => error.code === 'PROVIDER_NOT_CONFIRMED')
  assert.equal(calls.length, 0, 'nothing reached the provider')
})

test('run validates inputs before spending', async () => {
  const { gateway, calls } = await gatewayWithKeys(falRoutes())
  const base = { providerId: 'fal', confirmedCostUsd: 10 }
  await assert.rejects(gateway.run({ ...base, modelId: 'fal-ai/flux/schnell', prompt: '  ' }, { outputDir: tempDir() }), /Write a prompt/)
  await assert.rejects(gateway.run({ ...base, modelId: 'fal-ai/kling-video/v2.1/standard/image-to-video', prompt: 'p' }, { outputDir: tempDir() }), /needs a reference image/)
  await assert.rejects(gateway.run({ ...base, modelId: 'fal-ai/flux/schnell', prompt: 'p', imageBase64: 'AAAA' }, { outputDir: tempDir() }), /does not take a reference image/)
  await assert.rejects(
    gateway.run({ ...base, modelId: 'fal-ai/kling-video/v2.1/standard/image-to-video', prompt: 'p', imageBase64: 'AAAA', imageMimeType: 'image/svg+xml' }, { outputDir: tempDir() }),
    /PNG, JPEG or WebP/,
  )
  assert.equal(calls.length, 0)
})

test('run without a stored key says where to add one', async () => {
  const gateway = createProviderGateway({ fetchImpl: async () => { throw new Error('no network') }, ...memorySettings(), safeStorage: fakeSafeStorage() })
  await assert.rejects(
    gateway.run({ providerId: 'fal', modelId: 'fal-ai/flux/schnell', prompt: 'p', confirmedCostUsd: 1 }, { outputDir: tempDir() }),
    (error) => error.code === 'PROVIDER_NO_KEY' && /Settings › Cloud providers/.test(error.message),
  )
})

// E2E civitai-byok r1: "Add your Google Gemini API API key ...".
test('a missing Gemini key names the provider once', async () => {
  const gateway = createProviderGateway({ fetchImpl: async () => { throw new Error('no network') }, ...memorySettings(), safeStorage: fakeSafeStorage() })
  await assert.rejects(
    gateway.run({ providerId: 'gemini', modelId: 'veo-3.0-fast-generate-001', prompt: 'p', durationSeconds: 8, confirmedCostUsd: 5 }, { outputDir: tempDir() }),
    (error) => error.code === 'PROVIDER_NO_KEY' && error.message === 'Add your Google Gemini API key in Settings › Cloud providers first.',
  )
})

test('run submits, polls, downloads and writes a provenance sidecar', async () => {
  const { gateway, calls, events } = await gatewayWithKeys(falRoutes())
  const outputDir = tempDir()
  const result = await gateway.run({
    providerId: 'fal', modelId: 'fal-ai/flux/schnell', prompt: 'a lighthouse at dusk', aspectRatio: '16:9', seed: 9, confirmedCostUsd: 0.003, jobId: 'job_abc123',
  }, { outputDir })
  assert.equal(result.jobId, 'job_abc123')
  assert.equal(result.requestId, '764cabcf-b745-4b3e-ae38-1200304cf45b')
  assert.equal(result.seed, 1234567)
  assert.equal(result.outputs.length, 1)
  const [output] = result.outputs
  assert.equal(output.type, 'image')
  assert.ok(output.path.startsWith(path.join(outputDir, 'job_abc123')))
  assert.equal(path.extname(output.path), '.jpg')
  assert.equal(fs.readFileSync(output.path, 'utf8'), 'jpeg-bytes')
  const sidecar = JSON.parse(fs.readFileSync(`${output.path}.provenance.json`, 'utf8'))
  assert.equal(sidecar.provider, 'fal')
  assert.equal(sidecar.model, 'fal-ai/flux/schnell')
  assert.equal(sidecar.prompt, 'a lighthouse at dusk')
  assert.equal(sidecar.seed, 1234567)
  assert.equal(sidecar.cost.estimatedUsd, 0.003)
  assert.equal(sidecar.requestId, '764cabcf-b745-4b3e-ae38-1200304cf45b')
  assert.deepEqual(events.map((event) => event.payload.phase), ['submitting', 'queued', 'queued', 'downloading', 'done'])
  assert.ok(events.every((event) => event.channel === 'providers:progress'))
  // The key went only to fal's queue host, never to the CDN.
  for (const call of calls) {
    const auth = call.headers.Authorization || ''
    if (auth) assert.ok(call.url.startsWith('https://queue.fal.run/'), call.url)
    else assert.ok(!call.url.startsWith('https://queue.fal.run/'), call.url)
  }
  const everythingReturned = JSON.stringify({ result, events, describe: await gateway.describeProviders() })
  assert.ok(!everythingReturned.includes(FAL_KEY) && !everythingReturned.includes(GEMINI_KEY))
  assert.deepEqual(gateway.activeJobIds(), [])
})

test('cancel stops a running job and tells the provider', async () => {
  let gatewayRef = null
  const routes = falRoutes({ statuses: ['fal-status-queued'] })
  const { gateway, calls, events } = await gatewayWithKeys(routes, {
    sleep: async () => { await gatewayRef.cancel('job_cancel1') },
  })
  gatewayRef = gateway
  await assert.rejects(
    gateway.run({ providerId: 'fal', modelId: 'fal-ai/flux/schnell', prompt: 'p', confirmedCostUsd: 1, jobId: 'job_cancel1' }, { outputDir: tempDir() }),
    (error) => error.code === 'PROVIDER_CANCELED',
  )
  assert.ok(calls.some((call) => call.method === 'PUT' && call.url.endsWith('/cancel')))
  assert.equal(events.at(-1).payload.phase, 'canceled')
  assert.deepEqual(gateway.activeJobIds(), [])
  assert.equal((await gateway.cancel('job_cancel1')).ok, false)
})

test('a job that never finishes times out and is canceled at the provider', async () => {
  let clock = 0
  const { gateway, calls } = await gatewayWithKeys(falRoutes({ statuses: ['fal-status-queued'] }), {
    now: () => clock,
    sleep: async () => { clock += 60_000 },
  })
  await assert.rejects(
    gateway.run({ providerId: 'fal', modelId: 'fal-ai/flux/schnell', prompt: 'p', confirmedCostUsd: 1 }, { outputDir: tempDir(), timeoutMs: 120_000 }),
    (error) => error.code === 'PROVIDER_TIMEOUT',
  )
  assert.ok(calls.some((call) => call.method === 'PUT'))
})

test('provider errors reach the window in plain words, scrubbed of the key', async () => {
  const { gateway, events } = await gatewayWithKeys([
    ['queue.fal.run', () => ({ status: 403, json: { detail: `User is locked. Reason: Exhausted balance. key=${FAL_KEY}` } })],
  ])
  await assert.rejects(
    gateway.run({ providerId: 'fal', modelId: 'fal-ai/flux/schnell', prompt: 'p', confirmedCostUsd: 1 }, { outputDir: tempDir() }),
    (error) => error.code === 'PROVIDER_NO_CREDIT' && !error.message.includes(FAL_KEY),
  )
  assert.equal(events.at(-1).payload.phase, 'failed')
  assert.equal(events.at(-1).payload.code, 'PROVIDER_NO_CREDIT')
})

test('testKey checks a pasted key without saving it, and scrubs it from messages', async () => {
  const settings = memorySettings()
  const { fetchImpl } = scriptedFetch([['/v1beta/models', () => ({ status: 400, json: fixture('gemini-error-bad-key') })]])
  const gateway = createProviderGateway({ fetchImpl, ...settings, safeStorage: fakeSafeStorage() })
  const result = await gateway.testKey('gemini', GEMINI_KEY)
  assert.equal(result.ok, false)
  assert.equal(result.rejected, true, 'the gateway passes on that the key itself was refused')
  assert.ok(!result.message.includes(GEMINI_KEY))
  assert.equal(settings.current()[PROVIDER_KEYS_SETTING_KEY], undefined)
  assert.equal((await gateway.testKey('gemini')).ok, false)
})

test('IPC channels refuse senders other than Drama Studio and never return a key', async () => {
  const handlers = {}
  const ipcMain = {
    handle: (channel, listener) => { handlers[channel] = listener },
    handleOnce: () => {},
    emit: () => true,
  }
  const distIndexPath = path.resolve('dist', 'index.html')
  installIpcSenderGuard(ipcMain, createTrustedPageCheck({ distIndexPath }))
  const { gateway } = await gatewayWithKeys(falRoutes())
  registerProviderIpc(ipcMain, gateway, { resolveOutputDir: async () => tempDir() })
  assert.deepEqual(Object.keys(handlers).sort(), [
    'providers:cancel', 'providers:estimate', 'providers:key:forget', 'providers:key:save', 'providers:key:test', 'providers:list', 'providers:run',
  ])

  const trusted = { sender: {}, senderFrame: { parent: null, url: require('node:url').pathToFileURL(distIndexPath).href } }
  const untrusted = { sender: {}, senderFrame: { parent: null, url: 'https://evil.example/' } }
  await assert.rejects(async () => handlers['providers:list'](untrusted), /blocked/)
  await assert.rejects(async () => handlers['providers:run'](untrusted, { providerId: 'fal' }), /blocked/)

  const list = await handlers['providers:list'](trusted)
  assert.equal(list.success, true)
  assert.equal(list.providers.length, 2)
  const run = await handlers['providers:run'](trusted, { providerId: 'fal', modelId: 'fal-ai/flux/schnell', prompt: 'p', confirmedCostUsd: 0.003 })
  assert.equal(run.success, true)
  assert.equal(run.outputs.length, 1)
  const failure = await handlers['providers:run'](trusted, { providerId: 'fal', modelId: 'fal-ai/flux/schnell', prompt: 'p' })
  assert.deepEqual(Object.keys(failure).sort(), ['code', 'error', 'success'])
  assert.equal(failure.code, 'PROVIDER_NOT_CONFIRMED')
  const everything = JSON.stringify([list, run, failure])
  assert.ok(!everything.includes(FAL_KEY) && !everything.includes(GEMINI_KEY))
})

// Electron's net.fetch rejects redirect: 'manual' ("Redirect was cancelled"),
// so the main-process fetch answers a manual request through net.request.
function fakeNet({ redirectTo = '', status = 200, body = '' } = {}) {
  const { EventEmitter } = require('node:events')
  const calls = { fetch: [], request: [] }
  return {
    calls,
    fetch: async (url, init) => { calls.fetch.push({ url, init }); return new Response('fetched') },
    request(options) {
      const request = new EventEmitter()
      const headers = {}
      request.setHeader = (name, value) => { headers[name] = value }
      request.write = () => {}
      request.abort = () => { request.aborted = true }
      request.end = () => {
        calls.request.push({ options, headers })
        setImmediate(() => {
          if (redirectTo) return request.emit('redirect', 302, 'GET', redirectTo, {})
          const response = new EventEmitter()
          response.statusCode = status
          response.headers = { 'content-type': 'text/plain' }
          request.emit('response', response)
          response.emit('data', Buffer.from(body))
          response.emit('end')
        })
      }
      return request
    },
  }
}

test('electron provider fetch: manual redirects report the hop instead of failing', async () => {
  const net = fakeNet({ redirectTo: 'https://storage.example/signed' })
  const fetchImpl = createElectronProviderFetch(net)
  const response = await fetchImpl('https://generativelanguage.googleapis.com/v1beta/files/a:download', {
    redirect: 'manual', headers: { 'x-goog-api-key': GEMINI_KEY },
  })
  assert.equal(response.status, 302)
  assert.equal(response.headers.get('location'), 'https://storage.example/signed')
  assert.equal(net.calls.request[0].options.redirect, 'manual')
  assert.equal(net.calls.request[0].headers['x-goog-api-key'], GEMINI_KEY)
  assert.equal(net.calls.fetch.length, 0)
})

test('electron provider fetch: a manual request without redirect returns the body; others use net.fetch', async () => {
  const net = fakeNet({ status: 403, body: 'nope' })
  const fetchImpl = createElectronProviderFetch(net)
  const response = await fetchImpl('https://example.test/x', { redirect: 'manual' })
  assert.equal(response.status, 403)
  assert.equal(await response.text(), 'nope')
  assert.equal(await (await fetchImpl('https://example.test/y', {})).text(), 'fetched')
  assert.equal(net.calls.fetch.length, 1)
})
