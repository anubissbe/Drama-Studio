// CivitAI client and installer (electron/civitaiBrowser.cjs): token storage,
// the verified API contract, Range resume, SHA-256 verification and the
// folder resolution the renderer must not control. No Electron app starts.
import test from 'node:test'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { CIVITAI_SETTING_KEY, createCivitaiBrowser } = require('../electron/civitaiBrowser.cjs')

const tempDirs = []
const tempDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-civitai-'))
  tempDirs.push(dir)
  return dir
}
test.after(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true })
})

const sha256 = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex')

/** Minimal safeStorage stand-in: base64 with a marker so leaks are obvious. */
function fakeSafeStorage({ available = true } = {}) {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (value) => Buffer.from(`enc:${value}`, 'utf8'),
    decryptString: (buffer) => String(buffer.toString('utf8')).replace(/^enc:/, ''),
  }
}

function memorySettings(initial = {}) {
  let settings = structuredClone(initial)
  return {
    read: async () => structuredClone(settings),
    write: async (updater) => {
      settings = updater(structuredClone(settings))
    },
    dump: () => settings,
  }
}

function jsonResponse(payload, { status = 200 } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    text: async () => JSON.stringify(payload),
    async: null,
  }
}

function binaryResponse(buffer, { status = 200, totalBytes = buffer.length } = {}) {
  const headers = new Map([['content-length', String(buffer.length)]])
  if (status === 206) headers.set('content-range', `bytes 0-${buffer.length - 1}/${totalBytes}`)
  return {
    ok: status >= 200 && status < 300,
    status,
    body: null,
    headers: { get: (name) => headers.get(String(name).toLowerCase()) ?? null },
    arrayBuffer: async () => buffer,
    text: async () => '',
  }
}

function makeBrowser({ fetchImpl, settings = memorySettings(), safeStorage = fakeSafeStorage(), targetDir = tempDir(), events = [] } = {}) {
  const browser = createCivitaiBrowser({
    fetchImpl,
    readSettings: settings.read,
    writeSettings: settings.write,
    safeStorage,
    emit: (channel, payload) => events.push({ channel, payload }),
    resolveTargetFolder: async ({ task }) => (task?.absoluteTargetDir ? task.absoluteTargetDir : targetDir),
    minRequestGapMs: 0,
  })
  return { browser, settings, events, targetDir }
}

// --- Token --------------------------------------------------------------------

test('the token is stored encrypted, never echoed back, and can be forgotten', async () => {
  const settings = memorySettings()
  const { browser } = makeBrowser({ fetchImpl: async () => jsonResponse({ items: [] }), settings })

  assert.deepEqual(await browser.describeSettings(), { hasToken: false, encryptionAvailable: true })
  assert.deepEqual(await browser.saveSettings({ token: 'abc123' }), { hasToken: true, encryptionAvailable: true })
  assert.equal(Buffer.from(settings.dump()[CIVITAI_SETTING_KEY].tokenEnc, 'base64').toString('utf8'), 'enc:abc123')
  assert.equal(settings.dump()[CIVITAI_SETTING_KEY].tokenEnc.includes('abc123'), false)
  assert.equal(JSON.stringify(await browser.describeSettings()).includes('abc123'), false)
  assert.equal(await browser.readToken(), 'abc123')

  assert.deepEqual(await browser.forgetToken(), { hasToken: false, encryptionAvailable: true })
  assert.equal(await browser.readToken(), '')
})

test('a blank save keeps the stored token, and an unencryptable system refuses to store one', async () => {
  const settings = memorySettings({ [CIVITAI_SETTING_KEY]: { tokenEnc: Buffer.from('enc:keepme', 'utf8').toString('base64') } })
  const { browser } = makeBrowser({ fetchImpl: async () => jsonResponse({ items: [] }), settings })
  await browser.saveSettings({ token: '' })
  assert.equal(await browser.readToken(), 'keepme')

  const refused = makeBrowser({
    fetchImpl: async () => jsonResponse({ items: [] }),
    settings: memorySettings(),
    safeStorage: fakeSafeStorage({ available: false }),
  })
  await assert.rejects(() => refused.browser.saveSettings({ token: 'abc' }), /cannot encrypt/i)
  assert.deepEqual(await refused.browser.describeSettings(), { hasToken: false, encryptionAvailable: false })
})

// --- Browse -------------------------------------------------------------------

test('search builds the verified query, never sends the token, and caches the page', async () => {
  const calls = []
  const settings = memorySettings({ [CIVITAI_SETTING_KEY]: { tokenEnc: Buffer.from('enc:tok', 'utf8').toString('base64') } })
  const { browser } = makeBrowser({
    settings,
    fetchImpl: async (url, init) => {
      calls.push({ url, init })
      return jsonResponse({
        items: [{ id: 5, name: 'Thing', type: 'LORA', modelVersions: [{ id: 9, files: [{ id: 3, name: 'a.safetensors' }] }] }],
        metadata: { nextCursor: 'next-1' },
      })
    },
  })

  const page = await browser.searchModels({ types: ['lora'], sort: 'Most Downloaded', limit: 10 })
  assert.equal(page.models[0].id, 5)
  assert.equal(page.nextCursor, 'next-1')
  assert.match(calls[0].url, /^https:\/\/civitai\.com\/api\/v1\/models\?types=LORA&sort=Most\+Downloaded&limit=10&primaryFileOnly=true$/)
  assert.equal(calls[0].init.headers.Authorization, undefined, 'public browse must not spend the token')

  await browser.searchModels({ types: ['lora'], sort: 'Most Downloaded', limit: 10 })
  assert.equal(calls.length, 1, 'the page cache answers the second call')
})

test('account favorites need the token, send favorites=true and are never cached', async () => {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, init })
    return jsonResponse({ items: [{ id: 7, name: 'Fav', type: 'LORA', modelVersions: [{ id: 2 }] }], metadata: {} })
  }

  const anonymous = makeBrowser({ fetchImpl })
  await assert.rejects(() => anonymous.browser.searchModels({ favorites: true }), (error) => error.code === 'CIVITAI_TOKEN' || /token/i.test(error.message))
  assert.equal(calls.length, 0, 'no request goes out without a token')

  const settings = memorySettings({ [CIVITAI_SETTING_KEY]: { tokenEnc: Buffer.from('enc:tok', 'utf8').toString('base64') } })
  const { browser } = makeBrowser({ fetchImpl, settings })
  const page = await browser.searchModels({ favorites: true, limit: 5 })
  assert.equal(page.models[0].id, 7)
  assert.match(calls[0].url, /[?&]favorites=true(&|$)/)
  assert.equal(calls[0].init.headers.Authorization, 'Bearer tok')
  await browser.searchModels({ favorites: true, limit: 5 })
  assert.equal(calls.length, 2, 'favorites skip the page cache')
})

// E2E civitai-byok r1: a rejected token showed only "Unauthorized" in the
// account favorites view.
test('a rejected token on account favorites says so in plain words', async () => {
  const settings = memorySettings({ [CIVITAI_SETTING_KEY]: { tokenEnc: Buffer.from('enc:bogus', 'utf8').toString('base64') } })
  const { browser } = makeBrowser({
    settings,
    fetchImpl: async () => jsonResponse({ error: 'Unauthorized' }, { status: 401 }),
  })
  await assert.rejects(
    () => browser.searchModels({ favorites: true }),
    (error) => error.code === 'CIVITAI_TOKEN_REJECTED'
      && error.message === 'CivitAI rejected your token. Replace or remove it in Settings › CivitAI; browsing works without one.',
  )
})

test('a CivitAI error body becomes a readable error, not an empty result list', async () => {
  const { browser } = makeBrowser({
    fetchImpl: async () => jsonResponse({ error: { name: 'ZodError', message: 'Invalid sort value' } }, { status: 400 }),
  })
  await assert.rejects(
    () => browser.searchModels({ sort: 'Highest Rated' }),
    (error) => error.code === 'ZodError' && /Invalid sort value/.test(error.message),
  )
})

test('model detail and enums fall back instead of breaking the filter row', async () => {
  const { browser } = makeBrowser({
    fetchImpl: async (url) => {
      if (url.endsWith('/enums')) return jsonResponse({ BaseModel: ['SDXL 1.0'] })
      return jsonResponse({ id: 827184, name: 'Detail Slider XL', type: 'LORA', modelVersions: [{ id: 2883731, name: 'v2' }] })
    },
  })
  assert.equal((await browser.getModel(827184)).name, 'Detail Slider XL')
  await assert.rejects(() => browser.getModel(0), /model id/)
  assert.deepEqual((await browser.getEnums()).baseModels, ['SDXL 1.0'])

  const offline = makeBrowser({ fetchImpl: async () => { throw new Error('offline') } })
  const options = await offline.browser.getEnums()
  assert.ok(options.baseModels.length > 5)
  assert.match(options.error, /offline/)
})

test('the Test button discriminates valid, rejected and missing tokens', async () => {
  const seen = []
  const settings = memorySettings({ [CIVITAI_SETTING_KEY]: { tokenEnc: Buffer.from('enc:good', 'utf8').toString('base64') } })
  const valid = makeBrowser({
    settings,
    fetchImpl: async (url, init) => {
      seen.push({ url, init })
      return jsonResponse({ items: [] })
    },
  })
  const ok = await valid.browser.testToken()
  assert.equal(ok.ok, true)
  assert.match(seen[0].url, /favorites=true/)
  assert.equal(seen[0].init.headers.Authorization, 'Bearer good')

  const rejected = makeBrowser({
    settings,
    fetchImpl: async () => jsonResponse({ error: { name: 'Unauthorized', message: 'nope' } }, { status: 401 }),
  })
  assert.equal((await rejected.browser.testToken()).reason, 'rejected')

  const missing = makeBrowser({ settings: memorySettings(), fetchImpl: async () => jsonResponse({}) })
  assert.equal((await missing.browser.testToken()).reason, 'missing')
})

// --- Install ------------------------------------------------------------------

test('install rebuilds the download URL, verifies the hash and reports progress', async () => {
  const payload = Buffer.from('a'.repeat(4096))
  const calls = []
  const { browser, events, targetDir } = makeBrowser({
    fetchImpl: async (url, init) => {
      calls.push({ url, init })
      return binaryResponse(payload)
    },
  })

  const result = await browser.installModel({
    comfyRootPath: 'C:/ComfyUI',
    tasks: [{
      filename: 'my-lora.safetensors',
      targetSubdir: 'loras',
      civitai: { versionId: 2883731, fileId: 2763986 },
      sha256: sha256(payload).toUpperCase(),
      sizeBytes: payload.length,
      displayName: 'My LoRA — v2',
    }],
  })

  assert.deepEqual(result.errors, [])
  assert.equal(result.results[0].skipped, false)
  assert.equal(calls[0].url, 'https://civitai.com/api/download/models/2883731?fileId=2763986')
  const saved = fs.readFileSync(path.join(targetDir, 'my-lora.safetensors'))
  assert.deepEqual(saved, payload)
  assert.equal(fs.existsSync(path.join(targetDir, 'my-lora.safetensors.part')), false)
  assert.equal(events[0].channel, 'civitai:progress')
  assert.equal(events.at(-1).payload.status, 'finished')
  assert.equal(events.at(-1).payload.level, 'success')
})

test('a resumable partial file is continued with a Range request', async () => {
  const full = Buffer.from('b'.repeat(1000))
  const head = full.subarray(0, 400)
  const tail = full.subarray(400)
  const targetDir = tempDir()
  fs.writeFileSync(path.join(targetDir, 'resume.safetensors.part'), head)
  const calls = []
  const { browser } = makeBrowser({
    targetDir,
    fetchImpl: async (url, init) => {
      calls.push({ url, init })
      return binaryResponse(tail, { status: 206, totalBytes: full.length })
    },
  })

  const result = await browser.installModel({
    comfyRootPath: 'C:/ComfyUI',
    tasks: [{
      filename: 'resume.safetensors',
      civitai: { versionId: 11, fileId: 22 },
      sha256: sha256(full),
      sizeBytes: full.length,
    }],
  })

  assert.deepEqual(result.errors, [])
  assert.equal(calls[0].init.headers.Range, 'bytes=400-')
  assert.deepEqual(fs.readFileSync(path.join(targetDir, 'resume.safetensors')), full)
})

test('a checksum mismatch drops the partial file and reports the error', async () => {
  const payload = Buffer.from('c'.repeat(256))
  const { browser } = makeBrowser({ fetchImpl: async () => binaryResponse(payload) })
  const result = await browser.installModel({
    comfyRootPath: 'C:/ComfyUI',
    tasks: [{
      filename: 'bad.safetensors',
      civitai: { versionId: 1, fileId: 2 },
      sha256: 'deadbeef',
      sizeBytes: payload.length,
    }],
  })
  assert.equal(result.results.length, 0)
  assert.equal(result.errors.length, 1)
  assert.match(result.errors[0], /Checksum mismatch/)
})

test('an existing file is skipped, and an in-flight install is refused', async () => {
  const targetDir = tempDir()
  fs.writeFileSync(path.join(targetDir, 'there.safetensors'), 'x')
  let release = () => {}
  const gate = new Promise((resolve) => { release = resolve })
  const payload = Buffer.from('d'.repeat(128))
  const { browser } = makeBrowser({
    targetDir,
    fetchImpl: async () => {
      await gate
      return binaryResponse(payload)
    },
  })

  const first = browser.installModel({
    comfyRootPath: 'C:/ComfyUI',
    tasks: [{ filename: 'slow.safetensors', civitai: { versionId: 3, fileId: 4 }, sha256: sha256(payload) }],
  })
  await assert.rejects(
    () => browser.installModel({ comfyRootPath: 'C:/ComfyUI', tasks: [{ filename: 'x.safetensors', civitai: { versionId: 3, fileId: 4 } }] }),
    /wait for the current/i,
  )
  release()
  const result = await first
  assert.deepEqual(result.errors, [])

  const skipped = await browser.installModel({
    comfyRootPath: 'C:/ComfyUI',
    tasks: [{ filename: 'there.safetensors', civitai: { versionId: 5, fileId: 6 } }],
  })
  assert.equal(skipped.results[0].skipped, true)
  // Skipping is a success, not an error: an installed file must never be
  // reported as a failed download (that used to throw on a stale reference).
  assert.deepEqual(skipped.errors, [])
})

// E2E civitai-byok r1: a different badhandv4.pt in the folder made Install
// report "That file is already installed." and do nothing.
test('a different file with the same name is reported, not skipped as installed', async () => {
  const targetDir = tempDir()
  const mine = crypto.randomBytes(5000)
  fs.writeFileSync(path.join(targetDir, 'badhandv4.pt'), mine)
  const payload = Buffer.from('e'.repeat(2000))
  let fetched = 0
  const { browser } = makeBrowser({
    targetDir,
    fetchImpl: async () => {
      fetched += 1
      return binaryResponse(payload)
    },
  })
  const result = await browser.installModel({
    comfyRootPath: 'C:/ComfyUI',
    tasks: [{ filename: 'badhandv4.pt', civitai: { versionId: 9, fileId: 10 }, sha256: sha256(payload), sizeBytes: payload.length }],
  })
  assert.equal(result.results.length, 0)
  assert.equal(result.errors.length, 1)
  assert.match(result.errors[0], /different file named badhandv4\.pt/)
  assert.equal(fetched, 0)
  assert.deepEqual(fs.readFileSync(path.join(targetDir, 'badhandv4.pt')), mine, 'the user file is untouched')

  // Same name and size but different content (small file): also not this file.
  const sameSize = crypto.randomBytes(payload.length)
  fs.writeFileSync(path.join(targetDir, 'badhandv4.pt'), sameSize)
  const sameSizeResult = await browser.installModel({
    comfyRootPath: 'C:/ComfyUI',
    tasks: [{ filename: 'badhandv4.pt', civitai: { versionId: 9, fileId: 10 }, sha256: sha256(payload), sizeBytes: payload.length }],
  })
  assert.equal(sameSizeResult.errors.length, 1)

  // The real file is still skipped as installed.
  fs.writeFileSync(path.join(targetDir, 'badhandv4.pt'), payload)
  const same = await browser.installModel({
    comfyRootPath: 'C:/ComfyUI',
    tasks: [{ filename: 'badhandv4.pt', civitai: { versionId: 9, fileId: 10 }, sha256: sha256(payload), sizeBytes: payload.length }],
  })
  assert.deepEqual(same.errors, [])
  assert.equal(same.results[0].skipped, true)
})

test('an agent-started install reports the same progress the browser sees', async () => {
  const targetDir = tempDir()
  const payload = Buffer.from('p'.repeat(256))
  const { browser } = makeBrowser({ targetDir, fetchImpl: async () => binaryResponse(payload) })
  const seen = []
  const result = await browser.installModel({
    comfyRootPath: 'C:/ComfyUI',
    tasks: [{ filename: 'agent.safetensors', civitai: { versionId: 7, fileId: 8 }, sha256: sha256(payload) }],
    onProgress: (event) => seen.push(event),
  })
  assert.deepEqual(result.errors, [])
  assert.ok(seen.length >= 2, 'start and completion events reach the caller')
  assert.equal(seen[seen.length - 1].overallPercent, 100)
  assert.ok(seen.some((event) => /saved to/.test(String(event.message))), 'the saved path is reported')
  assert.ok(seen.some((event) => event.status === 'active'), 'download progress is reported')
})

test('install refuses descriptors without ids and cleans up file names', async () => {
  const calls = []
  const { browser } = makeBrowser({
    fetchImpl: async (url, init) => {
      calls.push(url)
      return binaryResponse(Buffer.from('e'))
    },
  })

  const missingIds = await browser.installModel({
    comfyRootPath: 'C:/ComfyUI',
    tasks: [{ filename: 'a.safetensors', civitai: {} }],
  })
  assert.match(missingIds.errors[0], /version id/)
  assert.equal(calls.length, 0)

  const traversal = await browser.installModel({
    comfyRootPath: 'C:/ComfyUI',
    tasks: [{ filename: '../../escape.safetensors', civitai: { versionId: 7, fileId: 8 } }],
  })
  assert.deepEqual(traversal.errors, [])
  assert.equal(traversal.results[0].filename, 'escape.safetensors')
})

test('the shared helpers ship inside the packaged app', () => {
  // Main imports src/utils/civitaiModels.mjs at runtime; electron-builder only
  // copies the paths listed in build.files, so a missing entry breaks browse
  // and install in installed builds while every source check still passes.
  const config = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.ok(config.build.files.includes('src/utils/civitaiModels.mjs'))
  assert.ok(config.build.files.includes('src/utils/civitaiImageMeta.mjs'))
})

test('a valid descriptor with a bad token still downloads: downloads carry the Bearer header when present', async () => {
  const payload = Buffer.from('f'.repeat(64))
  const settings = memorySettings({ [CIVITAI_SETTING_KEY]: { tokenEnc: Buffer.from('enc:dl-token', 'utf8').toString('base64') } })
  const calls = []
  const { browser } = makeBrowser({
    settings,
    fetchImpl: async (url, init) => {
      calls.push({ url, init })
      return binaryResponse(payload)
    },
  })
  await browser.installModel({
    comfyRootPath: 'C:/ComfyUI',
    tasks: [{ filename: 'gated.safetensors', civitai: { versionId: 9, fileId: 10 }, sha256: sha256(payload) }],
  })
  assert.equal(calls[0].init.headers.Authorization, 'Bearer dl-token')
  assert.equal(calls[0].init.redirect, 'follow')
})

// Phase 2: example images and their workflows (recorded live responses).
const imageFixtures = JSON.parse(fs.readFileSync(new URL('./fixtures/civitai-images.json', import.meta.url), 'utf8'))

test('example images: one request with withMeta and the creator, graphs left out of the page, cached', async () => {
  const requests = []
  const { browser } = makeBrowser({
    fetchImpl: async (url, init) => {
      requests.push({ url, init })
      return jsonResponse(imageFixtures.list)
    },
    settings: memorySettings({ [CIVITAI_SETTING_KEY]: { tokenEnc: Buffer.from('enc:secret-token').toString('base64') } }),
  })
  const page = await browser.getImageExamples({ versionId: 2883731, username: 'WAI0731', nsfw: false })
  assert.equal(requests.length, 1)
  const url = new URL(requests[0].url)
  assert.equal(url.pathname, '/api/v1/images')
  assert.equal(url.searchParams.get('modelVersionId'), '2883731')
  assert.equal(url.searchParams.get('username'), 'WAI0731')
  assert.equal(url.searchParams.get('withMeta'), 'true')
  assert.equal(url.searchParams.get('nsfw'), 'None')
  assert.equal(requests[0].init.headers.Authorization, undefined, 'public example images must not spend the token')
  assert.deepEqual(page.images.map((image) => image.id), [151414820, 151371439, 151370187, 151557418])
  assert.ok(page.images.every((image) => !('workflow' in image)))

  await browser.getImageExamples({ versionId: 2883731, username: 'WAI0731', nsfw: false })
  assert.equal(requests.length, 1, 'the same page is served from the cache')
  await browser.getImageExamples({ versionId: 2883731, username: 'WAI0731', nsfw: true })
  assert.equal(new URL(requests[1].url).searchParams.get('nsfw'), 'X')

  await assert.rejects(() => browser.getImageExamples({ versionId: 0 }), /version id is required/)
})

test('image workflow: fetched by ?imageId= (the /images/{id} route is a 404) and returned as a UI graph', async () => {
  const requests = []
  const { browser } = makeBrowser({
    fetchImpl: async (url) => {
      requests.push(url)
      return jsonResponse(imageFixtures.single)
    },
  })
  const { image } = await browser.getImageWorkflow({ imageId: 151371439 })
  assert.equal(new URL(requests[0]).searchParams.get('imageId'), '151371439')
  assert.equal(new URL(requests[0]).searchParams.get('withMeta'), 'true')
  assert.ok(Array.isArray(image.workflow.nodes) && image.workflow.nodes.length > 0)

  await assert.rejects(() => browser.getImageWorkflow({ imageId: 'x' }), /image id is required/)
})

test('image workflow: a prompt-only image, a missing image and an API error are refused clearly', async () => {
  const promptOnly = { items: [imageFixtures.list.items.find((item) => item.id === 151414820)], metadata: {} }
  const responses = [
    jsonResponse(promptOnly),
    jsonResponse({ items: [], metadata: {} }),
    jsonResponse({ error: { name: 'ZodError', issues: [{ message: 'Invalid input' }] } }, { status: 400 }),
  ]
  const { browser } = makeBrowser({ fetchImpl: async () => responses.shift() })
  await assert.rejects(() => browser.getImageWorkflow({ imageId: 151414820 }), (error) => error.code === 'CIVITAI_NO_WORKFLOW')
  await assert.rejects(() => browser.getImageWorkflow({ imageId: 5 }), (error) => error.code === 'CIVITAI_IMAGE')
  await assert.rejects(() => browser.getImageWorkflow({ imageId: 6 }), (error) => error.code === 'ZodError' && error.status === 400)
})

// E2E civitai-byok r2: every browse request carried a rejected token, CivitAI
// counted each one as a failed sign-in and then answered 429 "Too many failed
// authentication attempts" for ~30 minutes. The same URL without a token was 200.
test('a rejected saved token does not lock browsing out: public calls go out without it', async () => {
  const settings = memorySettings({ [CIVITAI_SETTING_KEY]: { tokenEnc: Buffer.from('enc:bogus', 'utf8').toString('base64') } })
  const calls = []
  const { browser } = makeBrowser({
    settings,
    fetchImpl: async (url, init) => {
      calls.push({ url, init })
      if (init?.headers?.Authorization) {
        return jsonResponse({ error: { name: 'TOO_MANY_REQUESTS', message: 'Too many failed authentication attempts. Try again later.' } }, { status: 429 })
      }
      if (url.endsWith('/enums')) return jsonResponse({ BaseModel: ['SDXL 1.0'] })
      if (url.includes('/api/v1/images')) return jsonResponse(imageFixtures.list)
      if (/\/models\/\d+$/.test(url)) return jsonResponse({ id: 7, name: 'Detail', type: 'LORA', modelVersions: [] })
      return jsonResponse({ items: [{ id: 7, name: 'Detail', type: 'LORA', modelVersions: [] }] })
    },
  })
  assert.equal((await browser.searchModels({ query: 'detail' })).models[0].id, 7)
  assert.equal((await browser.searchModels({ types: ['lora'], nsfw: true })).models[0].id, 7)
  assert.equal((await browser.getModel(7)).name, 'Detail')
  assert.deepEqual((await browser.getEnums()).baseModels, ['SDXL 1.0'])
  assert.ok((await browser.getImageExamples({ versionId: 2883731 })).images.length > 0)
  assert.equal(calls.some((call) => call.init?.headers?.Authorization), false)
})

test('a lockout caused by the saved token names the token and Settings › CivitAI', async () => {
  const settings = memorySettings({ [CIVITAI_SETTING_KEY]: { tokenEnc: Buffer.from('enc:bogus', 'utf8').toString('base64') } })
  const locked = async () => jsonResponse({ error: { name: 'TOO_MANY_REQUESTS', message: 'Too many failed authentication attempts. Try again later.' } }, { status: 429 })
  const { browser } = makeBrowser({ settings, fetchImpl: locked })

  const tested = await browser.testToken()
  assert.equal(tested.reason, 'locked')
  assert.match(tested.message, /token/i)
  assert.match(tested.message, /Settings › CivitAI/)

  await assert.rejects(
    () => browser.searchModels({ favorites: true }),
    (error) => error.code === 'CIVITAI_TOKEN_REJECTED' && /token/i.test(error.message) && /Settings › CivitAI/.test(error.message),
  )

  const installed = await browser.installModel({
    comfyRootPath: 'C:/ComfyUI',
    tasks: [{ filename: 'gated.safetensors', civitai: { versionId: 9, fileId: 10 }, sha256: 'a'.repeat(64) }],
  })
  assert.equal(installed.errors.length, 1)
  assert.match(installed.errors[0], /token/i)
  assert.match(installed.errors[0], /Settings › CivitAI/)

  // Without a token a 429 is plain rate limiting, not a token problem.
  const anonymous = makeBrowser({ fetchImpl: locked })
  await assert.rejects(() => anonymous.browser.searchModels({ query: 'x' }), (error) => error.code === 'CIVITAI_RATE_LIMIT')
})
