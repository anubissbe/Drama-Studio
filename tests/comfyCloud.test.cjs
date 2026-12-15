// Comfy Cloud execution lane (electron/comfyCloud.cjs): key handling, the v2
// job contract, polling and output download. Everything runs against a fake
// fetch so the contract — not the network — is what gets checked.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { createComfyCloud, describeJobError } = require('../electron/comfyCloud.cjs')

const jsonResponse = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: () => null },
  text: async () => JSON.stringify(body),
  json: async () => body,
})

const bytesResponse = (status, bytes, location = '') => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: (name) => (String(name).toLowerCase() === 'location' ? location : null) },
  text: async () => '',
  json: async () => ({}),
  arrayBuffer: async () => new Uint8Array(Buffer.from(bytes)).buffer,
})

const memorySettings = (initial = {}) => {
  let store = { ...initial }
  return {
    read: async () => store,
    write: async (updater) => { store = updater(store) },
    dump: () => store,
  }
}

const fakeSafeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (value) => Buffer.from(`enc:${value}`, 'utf8'),
  decryptString: (buffer) => String(buffer.toString('utf8')).replace(/^enc:/, ''),
}

const build = (routes, settings = memorySettings(), extra = {}) => {
  const calls = []
  const events = []
  const cloud = createComfyCloud({
    ...extra,
    fetchImpl: async (url, init = {}) => {
      // Electron's net.fetch rejects a manual redirect instead of returning it.
      if (extra.netFetchRejectsManualRedirect && init.redirect === 'manual') {
        calls.push({ url, method: init.method || 'GET', body: null, headers: init.headers || {}, redirect: init.redirect, rejected: true })
        throw new Error('Redirect was cancelled')
      }
      const rawBody = init.body
      const body = typeof rawBody === 'string' ? JSON.parse(rawBody) : (rawBody || null)
      calls.push({ url, method: init.method || 'GET', body, headers: init.headers || {}, redirect: init.redirect })
      const route = routes.find((entry) => entry.match(url, init.method || 'GET'))
      if (!route) throw new Error(`no route for ${init.method || 'GET'} ${url}`)
      return route.respond(url, init)
    },
    readSettings: settings.read,
    writeSettings: settings.write,
    safeStorage: fakeSafeStorage,
    emit: (channel, payload) => events.push({ channel, payload }),
    sleep: async () => {},
    pollIntervalMs: 1,
    now: () => Date.now(),
  })
  return { cloud, calls, events, settings }
}

const apiWorkflow = { '3': { class_type: 'KSampler', inputs: {} }, '9': { class_type: 'SaveImage', inputs: {} } }

test('the API key is stored encrypted and never returned to the renderer', async () => {
  const settings = memorySettings()
  const { cloud } = build([], settings)
  assert.deepEqual(await cloud.describeSettings(), { hasKey: false, keySource: '', encryptionAvailable: true, baseUrl: 'https://cloud.comfy.org' })
  await cloud.saveKey('  test-key-123  ')
  assert.equal(await cloud.readKey(), 'test-key-123')
  assert.match(settings.dump().comfyCloud.keyEnc, /^[A-Za-z0-9+/=]+$/)
  assert.equal(JSON.stringify(await cloud.describeSettings()).includes('test-key-123'), false)
  await cloud.saveKey('')
  assert.equal(await cloud.readKey(), 'test-key-123', 'an empty save keeps the stored key')
  await cloud.forgetKey()
  assert.equal(await cloud.readKey(), '')
})

test('a video output is typed by its file, not by the label', async () => {
  // The API labels SaveVideo output "image" on some graphs; the downloader
  // must not hand it back as an image or the caller drops it.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cloud-out-'))
  const routes = [
    { match: (url, method) => method === 'POST' && url.endsWith('/api/v2/jobs'), respond: () => jsonResponse(201, { id: 'job-1', status: 'queued' }) },
    { match: (url, method) => method === 'GET' && url.includes('/api/v2/jobs/job-1'), respond: () => jsonResponse(200, { id: 'job-1', status: 'succeeded', outputs: [
      { id: 'asset-v', name: 'clip.mp4', type: 'image', content_type: 'video/mp4' },
    ] }) },

    { match: (url) => url.includes('/content'), respond: () => bytesResponse(200, Buffer.from('MP4')) },
  ]
  const { cloud } = build(routes)
  await cloud.saveKey('k')
  const result = await cloud.run({ workflow: apiWorkflow, outputDir: dir })
  assert.equal(result.outputs.length, 1)
  assert.equal(result.outputs[0].type, 'video')
  assert.match(result.outputs[0].path, /\.mp4$/)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('object info lists the model names of a loader input', async () => {
  const settings = memorySettings()
  await (async () => {
    const { cloud } = build([], settings)
    await cloud.saveKey('k')
  })()
  const { cloud, calls } = build([
    { match: (url) => url.endsWith('/api/object_info'), respond: () => jsonResponse(200, {
      UNETLoader: { input: { required: { unet_name: [['b.safetensors', 'a.safetensors'], {}] } } },
    }) },
  ], settings)
  await cloud.saveKey('k')
  assert.deepEqual(await cloud.objectInfo('UNETLoader', 'unet_name'), { options: ['a.safetensors', 'b.safetensors'] })
  assert.match(calls.at(-1).url, /\/api\/object_info$/)
  assert.equal(calls.at(-1).headers.Authorization, 'Bearer k')
  // A node without that input just reports nothing.
  assert.deepEqual(await cloud.objectInfo('OtherNode', 'x'), { options: [] })
  await assert.rejects(() => cloud.objectInfo(''), /Which node/)
})

test('the Cloud lane falls back to the comfy.org partner key', async () => {
  // No dedicated Comfy Cloud key, but the partner key is stored: same
  // comfy.org credential, so the Cloud lane uses it instead of "no key".
  const settings = memorySettings({
    comfyOrg: { keyEnc: fakeSafeStorage.encryptString('partner-key-456').toString('base64') },
  })
  const { cloud } = build([], settings)
  const described = await cloud.describeSettings()
  assert.equal(described.hasKey, true)
  assert.equal(described.keySource, 'comfyOrg')
  assert.equal(await cloud.readKey(), 'partner-key-456')
  assert.equal(JSON.stringify(described).includes('partner-key-456'), false, 'the key itself stays in main')

  // A dedicated Comfy Cloud key wins over the fallback.
  settings.write((current) => ({
    ...current,
    comfyCloud: { keyEnc: fakeSafeStorage.encryptString('cloud-key-789').toString('base64') },
  }))
  assert.equal((await cloud.describeSettings()).keySource, 'comfyCloud')
  assert.equal(await cloud.readKey(), 'cloud-key-789')

  // The pre-encryption plain partner key works too.
  const legacy = memorySettings({ comfyApiKeyComfyOrg: 'legacy-plain-key' })
  const legacyCloud = build([], legacy).cloud
  assert.equal((await legacyCloud.describeSettings()).keySource, 'comfyOrg')
  assert.equal(await legacyCloud.readKey(), 'legacy-plain-key')

  // Nothing stored anywhere: still "no key".
  const empty = memorySettings()
  const emptyCloud = build([], empty).cloud
  assert.equal((await emptyCloud.describeSettings()).hasKey, false)
  assert.equal(await emptyCloud.readKey(), '')
})

test('submit attaches the comfy.org partner key so paid nodes authorize', async () => {
  // Paid partner nodes (Kling, Vidu, Grok) answer "Unauthorized: Please login
  // first to use this node" without extra_data.api_key_comfy_org on the job.
  const settings = memorySettings({
    comfyOrg: { keyEnc: fakeSafeStorage.encryptString('partner-key-456').toString('base64') },
  })
  const { cloud, calls } = build([
    { match: (url) => url.endsWith('/api/v2/jobs'), respond: () => jsonResponse(201, { id: 'job-9', status: 'queued' }) },
  ], settings)
  await cloud.saveKey('cloud-key-789')
  await cloud.submit({ workflow: apiWorkflow })
  assert.deepEqual(calls.at(-1).body, {
    workflow: apiWorkflow,
    extra_data: { api_key_comfy_org: 'partner-key-456' },
  })

  // An explicit extra_data key wins over the stored one.
  await cloud.submit({ workflow: apiWorkflow, extraData: { api_key_comfy_org: 'explicit', other: 1 } })
  assert.deepEqual(calls.at(-1).body.extra_data, { api_key_comfy_org: 'explicit', other: 1 })

  // No partner key anywhere: the Cloud lane's own key is used for the node too.
  const cloudOnly = memorySettings()
  const built = build([
    { match: (url) => url.endsWith('/api/v2/jobs'), respond: () => jsonResponse(201, { id: 'job-8', status: 'queued' }) },
  ], cloudOnly)
  await built.cloud.saveKey('cloud-only-key')
  await built.cloud.submit({ workflow: apiWorkflow })
  assert.deepEqual(built.calls.at(-1).body, {
    workflow: apiWorkflow,
    extra_data: { api_key_comfy_org: 'cloud-only-key' },
  })
})

test('the key test reads a 404 as success and a 401 as a rejected key', async () => {
  const settings = memorySettings({ comfyCloud: { keyEnc: fakeSafeStorage.encryptString('good').toString('base64') } })

  const good = build([{ match: () => true, respond: () => jsonResponse(404, { message: 'not found' }) }], settings)
  assert.equal((await good.cloud.testKey()).ok, true)

  const bad = build([{ match: () => true, respond: () => jsonResponse(401, { message: 'unauthorized' }) }], settings)
  const rejected = await bad.cloud.testKey()
  assert.equal(rejected.ok, false)
  assert.match(rejected.message, /rejected/i)

  const offline = build([{ match: () => true, respond: () => { throw new Error('getaddrinfo ENOTFOUND') } }], settings)
  assert.equal((await offline.cloud.testKey()).ok, false)
})

test('submitting needs a stored key and an API-format graph', async () => {
  const { cloud } = build([])
  await assert.rejects(() => cloud.submit({ workflow: apiWorkflow }), /Comfy Cloud API key/)
  await cloud.saveKey('k')
  await assert.rejects(() => cloud.submit({ workflow: { nodes: [], links: [] } }), /API-format graph/)
  await assert.rejects(() => cloud.submit({ workflow: null }), /no API-format graph/)
})

test('submit passes the graph verbatim with the bearer key and maps Cloud errors', async () => {
  const settings = memorySettings()
  const created = build([{ match: (url) => url.endsWith('/api/v2/jobs'), respond: () => jsonResponse(201, { id: 'job-1', status: 'queued' }) }], settings)
  await created.cloud.saveKey('k')
  const result = await created.cloud.submit({ workflow: apiWorkflow, extraData: { api_key_comfy_org: 'partner' } })
  assert.equal(result.jobId, 'job-1')
  const call = created.calls.at(-1)
  assert.equal(call.headers.Authorization, 'Bearer k')
  assert.deepEqual(call.body, { workflow: apiWorkflow, extra_data: { api_key_comfy_org: 'partner' } })

  const noCredits = build([{ match: () => true, respond: () => jsonResponse(402, { message: 'insufficient_credits' }) }], settings)
  await assert.rejects(() => noCredits.cloud.submit({ workflow: apiWorkflow }), (error) => error.code === 'CLOUD_NO_CREDITS')

  const invalid = build([{ match: () => true, respond: () => jsonResponse(422, { message: 'invalid_workflow: unknown node class Foo' }) }], settings)
  await assert.rejects(() => invalid.cloud.submit({ workflow: apiWorkflow }), /unknown node class Foo/)

  const broken = build([{ match: () => true, respond: () => jsonResponse(500, {}) }], settings)
  await assert.rejects(() => broken.cloud.submit({ workflow: apiWorkflow }), (error) => error.code === 'CLOUD_SUBMIT_FAILED')
})

test('run polls to a terminal status, then downloads only media outputs', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-cloud-out-'))
  const settings = memorySettings()
  const statuses = ['queued', 'running', 'succeeded']
  let poll = 0
  const routes = [
    { match: (url, method) => method === 'POST' && url.endsWith('/api/v2/jobs'), respond: () => jsonResponse(201, { id: 'job-7', status: 'queued' }) },
    {
      match: (url, method) => method === 'GET' && url.includes('/api/v2/jobs/job-7'),
      respond: () => {
        const status = statuses[Math.min(poll, statuses.length - 1)]
        poll += 1
        const outputs = status === 'succeeded'
          ? [
            { node_id: '9', name: 'shot.png', type: 'image', content_type: 'image/png', size_bytes: 3, id: 'asset-1', url: 'https://cloud/x', url_expires_at: '' },
            { node_id: '9', name: 'notes.txt', type: 'text', content_type: 'text/plain', size_bytes: 1, id: 'asset-2', url: 'https://cloud/y', url_expires_at: '' },
          ]
          : []
        return jsonResponse(200, { id: 'job-7', status, progress: { percent: poll * 10 }, outputs })
      },
    },
    { match: (url) => url.includes('/api/v2/assets/asset-1/content'), respond: () => bytesResponse(302, [], 'https://storage.example/signed?token=abc') },
    { match: (url) => url.startsWith('https://storage.example/'), respond: () => bytesResponse(200, Buffer.from('PNG')) },
  ]
  const { cloud, calls, events } = build(routes, settings)
  await cloud.saveKey('k')
  const result = await cloud.run({ workflow: apiWorkflow, outputDir: dir })

  assert.equal(result.jobId, 'job-7')
  assert.equal(result.outputs.length, 1, 'text outputs are not media')
  assert.equal(result.outputs[0].name, 'shot.png')
  assert.equal(fs.readFileSync(result.outputs[0].path, 'utf8'), 'PNG')
  assert.equal(path.dirname(result.outputs[0].path), dir)

  // The signed URL is fetched without the key, as the docs require.
  const signed = calls.find((call) => call.url.startsWith('https://storage.example/'))
  assert.equal(signed.headers.Authorization, undefined)
  assert.equal(calls.find((call) => call.url.includes('/assets/asset-1/content')).headers.Authorization, 'Bearer k')

  const phases = events.map((event) => event.payload.phase)
  assert.deepEqual(phases, ['queued', 'running', 'running', 'running', 'done'])
  fs.rmSync(dir, { recursive: true, force: true })
})

test('a failed job reports Cloud\'s own reason instead of a bare status', async () => {
  const settings = memorySettings()
  const routes = [
    { match: (url, method) => method === 'POST' && url.endsWith('/api/v2/jobs'), respond: () => jsonResponse(201, { id: 'job-9', status: 'queued' }) },
    {
      match: (url, method) => method === 'GET' && url.includes('/api/v2/jobs/job-9'),
      respond: () => jsonResponse(200, {
        id: 'job-9',
        status: 'failed',
        error: { message: 'Prompt outputs failed validation', code: 'prompt_outputs_failed_validation', node_id: '12' },
        outputs: [],
      }),
    },
  ]
  const { cloud } = build(routes, settings)
  await cloud.saveKey('k')
  await assert.rejects(
    () => cloud.run({ workflow: apiWorkflow, outputDir: os.tmpdir() }),
    (error) => error.code === 'CLOUD_JOB_UNSUCCESSFUL' && /prompt outputs failed validation/i.test(error.message) && /node 12/.test(error.message),
  )
})

test('a job that never finishes is cancelled instead of hanging forever', async () => {
  const settings = memorySettings()
  const routes = [
    { match: (url, method) => method === 'POST' && url.endsWith('/api/v2/jobs'), respond: () => jsonResponse(201, { id: 'job-3', status: 'queued' }) },
    { match: (url, method) => method === 'GET' && url.includes('/api/v2/jobs/job-3'), respond: () => jsonResponse(200, { id: 'job-3', status: 'running', outputs: [] }) },
    { match: (url, method) => method === 'POST' && url.includes('/cancel'), respond: () => jsonResponse(200, {}) },
  ]
  const { cloud, calls } = build(routes, settings)
  await cloud.saveKey('k')
  await assert.rejects(
    () => cloud.run({ workflow: apiWorkflow, outputDir: os.tmpdir(), timeoutMs: -1 }),
    (error) => error.code === 'CLOUD_TIMEOUT',
  )
  assert.ok(calls.some((call) => call.url.includes('/cancel')), 'the stuck job is cancelled')
})

test('an input file is uploaded to the Cloud image endpoint so LoadImage can reference it', async () => {
  const settings = memorySettings()
  const seen = []
  const routes = [
    {
      match: (url, method) => method === 'POST' && url.endsWith('/api/upload/image'),
      respond: (url, init) => {
        seen.push({ url, init })
        return jsonResponse(200, { name: 'cloud-input.png', subfolder: '', type: 'input' })
      },
    },
  ]
  const { cloud } = build(routes, settings)
  await cloud.saveKey('k')
  const bytes = Buffer.from('fake-png-bytes')
  const result = await cloud.uploadFile({
    filename: 'reference.png',
    contentType: 'image/png',
    dataBase64: bytes.toString('base64'),
  })
  assert.equal(result.name, 'cloud-input.png')
  assert.equal(result.reference, 'cloud-input.png')
  assert.equal(seen.length, 1)
  assert.equal(seen[0].init.headers.Authorization, 'Bearer k', 'the key travels, the window never saw it')
  assert.ok(seen[0].init.body instanceof FormData, 'upload is multipart, not JSON')
  const file = seen[0].init.body.get('image')
  assert.equal(file.name, 'reference.png')
  assert.equal(seen[0].init.body.get('type'), 'input')
})

test('a Cloud refusal on upload keeps the reason Cloud gave', async () => {
  const settings = memorySettings()
  const routes = [
    {
      match: (url, method) => method === 'POST' && url.endsWith('/api/upload/image'),
      respond: () => jsonResponse(413, { error: { message: 'That file is too large.' } }),
    },
  ]
  const { cloud } = build(routes, settings)
  await cloud.saveKey('k')
  await assert.rejects(
    () => cloud.uploadFile({ filename: 'clip.mp4', dataBase64: Buffer.from('x').toString('base64') }),
    (error) => error.code === 'CLOUD_UPLOAD_FAILED' && /too large/i.test(error.message),
  )
})

test('an upload without a key or without bytes is refused before it reaches Cloud', async () => {
  const { cloud } = build([], memorySettings())
  await assert.rejects(() => cloud.uploadFile({ filename: 'a.png', dataBase64: Buffer.from('x').toString('base64') }), /API key/i)
  await cloud.saveKey('k')
  await assert.rejects(() => cloud.uploadFile({ filename: 'a.png', dataBase64: '' }), (error) => error.code === 'CLOUD_NO_UPLOAD')
})

// ---- E2E round 1 regressions -------------------------------------------------

const succeededJobRoutes = (jobId, { contentRoute }) => [
  { match: (url, method) => method === 'POST' && url.endsWith('/api/v2/jobs'), respond: () => jsonResponse(201, { id: jobId, status: 'queued' }) },
  { match: (url, method) => method === 'GET' && url.includes('/api/v2/jobs/00000000'), respond: () => jsonResponse(404, {}) },
  {
    match: (url, method) => method === 'GET' && url.includes(`/api/v2/jobs/${jobId}`),
    respond: () => jsonResponse(200, {
      id: jobId,
      status: 'succeeded',
      outputs: [{ name: 'still.png', type: 'image', content_type: 'image/png', id: 'asset-9' }],
    }),
  },
  contentRoute,
  { match: (url) => url.startsWith('https://storage.example/'), respond: () => bytesResponse(200, Buffer.from('IMG')) },
]

test('an output is downloaded although net.fetch cannot return a manual redirect', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-cloud-out-'))
  const routes = succeededJobRoutes('job-r1', {
    contentRoute: { match: (url) => url.includes('/api/v2/assets/asset-9/content'), respond: () => bytesResponse(302, [], 'https://storage.example/signed?sig=1') },
  })
  const downloadCalls = []
  const nodeFetch = async (url, init = {}) => {
    downloadCalls.push({ url, headers: init.headers || {}, redirect: init.redirect })
    const route = routes.find((entry) => entry.match(url, init.method || 'GET'))
    return route.respond(url, init)
  }
  const { cloud } = build(routes, memorySettings(), { netFetchRejectsManualRedirect: true, downloadFetchImpl: nodeFetch })
  await cloud.saveKey('k', { verify: false })
  const result = await cloud.run({ workflow: apiWorkflow, outputDir: dir })
  assert.equal(result.outputs.length, 1)
  assert.equal(fs.readFileSync(result.outputs[0].path, 'utf8'), 'IMG')
  const signed = downloadCalls.find((call) => call.url.startsWith('https://storage.example/'))
  assert.equal(signed.headers.Authorization, undefined, 'the signed URL never sees the key')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('without a manual-redirect fetch the download follows the redirect instead of failing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-cloud-out-'))
  const routes = succeededJobRoutes('job-r2', {
    contentRoute: { match: (url) => url.includes('/api/v2/assets/asset-9/content'), respond: () => bytesResponse(200, Buffer.from('FOLLOWED')) },
  })
  const { cloud, calls } = build(routes, memorySettings(), { netFetchRejectsManualRedirect: true })
  await cloud.saveKey('k', { verify: false })
  const result = await cloud.run({ workflow: apiWorkflow, outputDir: dir })
  assert.equal(fs.readFileSync(result.outputs[0].path, 'utf8'), 'FOLLOWED')
  assert.ok(calls.some((call) => call.url.includes('/content') && call.redirect === 'follow'))
  fs.rmSync(dir, { recursive: true, force: true })
})

test('a failed download names the job so a paid result can be found again', async () => {
  const routes = succeededJobRoutes('job-r3', {
    contentRoute: { match: (url) => url.includes('/api/v2/assets/asset-9/content'), respond: () => bytesResponse(500, []) },
  })
  const { cloud } = build(routes, memorySettings())
  await cloud.saveKey('k', { verify: false })
  await assert.rejects(
    () => cloud.run({ workflow: apiWorkflow, outputDir: os.tmpdir() }),
    (error) => error.code === 'CLOUD_DOWNLOAD_FAILED' && /job-r3/.test(error.message) && error.jobId === 'job-r3',
  )
})

test('a rejected key reads as the friendly bad-key message on submit, poll, upload and cancel', async () => {
  const settings = memorySettings({ comfyCloud: { keyEnc: fakeSafeStorage.encryptString('bogus').toString('base64') } })
  const rawJwtText = "This API accepts `comfyui-` API keys only: JWT bearer authentication is not enabled on this API."
  for (const status of [401, 403]) {
    const { cloud } = build([{ match: () => true, respond: () => jsonResponse(status, { message: rawJwtText }) }], settings)
    const isFriendly = (error) => error.code === 'CLOUD_KEY_REJECTED'
      && /rejected that API key/.test(error.message)
      && /Settings › ComfyUI Connection/.test(error.message)
      && !error.message.includes('JWT')
    await assert.rejects(() => cloud.submit({ workflow: apiWorkflow }), isFriendly)
    await assert.rejects(() => cloud.getJob('job-x'), isFriendly)
    await assert.rejects(() => cloud.cancel('job-x'), isFriendly)
    await assert.rejects(() => cloud.uploadFile({ filename: 'a.png', dataBase64: Buffer.from('x').toString('base64') }), isFriendly)
  }
})

test('a cancelled job is reported as cancelled, not as a failure', async () => {
  assert.equal(describeJobError({ status: 'canceled', error: null }), 'Comfy Cloud job cancelled.')
  assert.equal(describeJobError({ status: 'failed', error: null }), 'The job failed.')
  const routes = [
    { match: (url, method) => method === 'POST' && url.endsWith('/api/v2/jobs'), respond: () => jsonResponse(201, { id: 'job-c', status: 'queued' }) },
    { match: (url, method) => method === 'GET' && url.includes('/api/v2/jobs/job-c'), respond: () => jsonResponse(200, { id: 'job-c', status: 'canceled', error: null, outputs: [] }) },
  ]
  const { cloud, events } = build(routes, memorySettings())
  await cloud.saveKey('k', { verify: false })
  await assert.rejects(
    () => cloud.run({ workflow: apiWorkflow, outputDir: os.tmpdir() }),
    (error) => error.code === 'CLOUD_JOB_CANCELED' && error.message === 'Comfy Cloud job cancelled.',
  )
  assert.equal(events.at(-1).payload.phase, 'canceled')
})

test('saving a key checks it: a rejected key is not stored, an unchecked one is stored with a warning', async () => {
  const rejectedSettings = memorySettings()
  const rejected = build([{ match: () => true, respond: () => jsonResponse(401, { message: 'unauthorized' }) }], rejectedSettings)
  await assert.rejects(() => rejected.cloud.saveKey('bogus-e2e-key-0000'), (error) => error.code === 'CLOUD_KEY_REJECTED' && /not saved/.test(error.message))
  assert.equal(await rejected.cloud.readKey(), '', 'a rejected key is not stored')

  const good = build([{ match: () => true, respond: () => jsonResponse(404, {}) }], memorySettings())
  const saved = await good.cloud.saveKey('comfyui-good')
  assert.equal(saved.hasKey, true)
  assert.equal(saved.verification.checked, true)
  assert.equal(good.calls.length, 1, 'one cheap GET, like Test key')

  const offline = build([{ match: () => true, respond: () => { throw new Error('getaddrinfo ENOTFOUND') } }], memorySettings())
  const unchecked = await offline.cloud.saveKey('comfyui-maybe')
  assert.equal(unchecked.hasKey, true)
  assert.equal(unchecked.verification.checked, false)
  assert.match(unchecked.verification.message, /ENOTFOUND/)
})
