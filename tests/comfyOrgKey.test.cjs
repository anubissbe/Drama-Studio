'use strict'
// Comfy.org partner key (electron/comfyOrgKey.cjs): safeStorage storage, the
// one-time migration of the old plain `comfyApiKeyComfyOrg` value, and the
// main-side /prompt that adds the key so the window never holds it.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const { createComfyOrgKey, normalizeLoopbackHttpBase } = require('../electron/comfyOrgKey.cjs')

const memorySettings = (initial = {}) => {
  let store = JSON.parse(JSON.stringify(initial))
  return {
    read: async () => store,
    write: async (updater) => { store = updater(store) },
    dump: () => store,
  }
}

const fakeSafeStorage = (available = true) => ({
  isEncryptionAvailable: () => available,
  encryptString: (value) => Buffer.from(`enc:${value}`, 'utf8'),
  decryptString: (buffer) => String(buffer.toString('utf8')).replace(/^enc:/, ''),
})

const response = (status, body = '') => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  json: async () => (typeof body === 'string' ? JSON.parse(body) : body),
})

const build = ({ settings = memorySettings(), available = true, respond = () => response(200, { prompt_id: 'p1' }) } = {}) => {
  const calls = []
  const store = createComfyOrgKey({
    fetchImpl: async (url, init = {}) => {
      calls.push({ url, method: init.method || 'GET', headers: init.headers || {}, body: init.body ? JSON.parse(init.body) : null })
      return respond(url, init)
    },
    readSettings: settings.read,
    writeSettings: settings.write,
    safeStorage: fakeSafeStorage(available),
  })
  return { store, settings, calls }
}

test('migrate encrypts a legacy plain key and deletes the plain value', async () => {
  const { store, settings } = build({ settings: memorySettings({ theme: 'dark', comfyApiKeyComfyOrg: ' comfyui-abc ' }) })
  assert.deepEqual(await store.migrate(), { migrated: true })
  const saved = settings.dump()
  assert.equal(saved.comfyApiKeyComfyOrg, undefined)
  assert.equal(Buffer.from(saved.comfyOrg.keyEnc, 'base64').toString('utf8'), 'enc:comfyui-abc')
  assert.equal(saved.theme, 'dark')
  assert.equal(JSON.stringify(saved).includes('"comfyui-abc"'), false)
  assert.equal(await store.readKey(), 'comfyui-abc')
  assert.deepEqual(await store.describeSettings(), { hasKey: true, encryptionAvailable: true })
  // A second run is a no-op.
  assert.deepEqual(await store.migrate(), { migrated: false })
})

test('migrate keeps an existing encrypted key and only drops the legacy copy', async () => {
  const existing = Buffer.from('enc:comfyui-new').toString('base64')
  const { store, settings } = build({ settings: memorySettings({ comfyOrg: { keyEnc: existing }, comfyApiKeyComfyOrg: 'comfyui-old' }) })
  await store.migrate()
  assert.deepEqual(settings.dump(), { comfyOrg: { keyEnc: existing } })
  assert.equal(await store.readKey(), 'comfyui-new')
})

test('migrate removes an empty legacy entry', async () => {
  const { store, settings } = build({ settings: memorySettings({ comfyApiKeyComfyOrg: '' }) })
  await store.migrate()
  assert.deepEqual(settings.dump(), {})
  assert.equal((await store.describeSettings()).hasKey, false)
})

test('without OS encryption the legacy key stays usable (and is not lost)', async () => {
  const { store, settings } = build({ available: false, settings: memorySettings({ comfyApiKeyComfyOrg: 'comfyui-abc' }) })
  assert.deepEqual(await store.migrate(), { migrated: false, reason: 'no-encryption' })
  assert.equal(settings.dump().comfyApiKeyComfyOrg, 'comfyui-abc')
  assert.equal(await store.readKey(), 'comfyui-abc')
  assert.equal((await store.describeSettings()).hasKey, true)
  await assert.rejects(store.saveKey('comfyui-xyz'), /cannot encrypt/)
})

test('saveKey stores ciphertext, describeSettings never returns the key, forgetKey clears it', async () => {
  const { store, settings } = build()
  const described = await store.saveKey('  comfyui-secret  ')
  assert.deepEqual(described, { hasKey: true, encryptionAvailable: true })
  assert.equal(JSON.stringify(described).includes('comfyui-secret'), false)
  assert.equal(JSON.stringify(settings.dump()).includes('comfyui-secret'), false)
  assert.equal(await store.readKey(), 'comfyui-secret')
  await assert.rejects(store.saveKey('has space'), /does not look like/)
  assert.deepEqual(await store.forgetKey(), { hasKey: false, encryptionAvailable: true })
  assert.deepEqual(settings.dump(), {})
  // Saving an empty key forgets it too.
  await store.saveKey('comfyui-secret')
  assert.equal((await store.saveKey('')).hasKey, false)
})

test('queuePrompt adds the key as extra_data on the way to the local ComfyUI', async () => {
  const { store, calls } = build()
  await store.saveKey('comfyui-secret')
  const result = await store.queuePrompt({
    httpBase: 'http://127.0.0.1:8188',
    payload: { prompt: { 1: { class_type: 'X', inputs: {} } }, client_id: 'c1', extra_data: { api_key_comfy_org: 'spoofed', other: 1 } },
  })
  assert.deepEqual(result, { ok: true, status: 200, body: JSON.stringify({ prompt_id: 'p1' }), keyAdded: true })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'http://127.0.0.1:8188/prompt')
  assert.equal(calls[0].method, 'POST')
  assert.deepEqual(calls[0].body.extra_data, { other: 1, api_key_comfy_org: 'comfyui-secret' })
  assert.equal(calls[0].body.client_id, 'c1')
  assert.equal(JSON.stringify(result).includes('comfyui-secret'), false)
})

test('queuePrompt without a stored key sends no key (and strips a window-supplied one)', async () => {
  const { store, calls } = build()
  await store.queuePrompt({ httpBase: 'http://localhost:8000/', payload: { prompt: {}, extra_data: { api_key_comfy_org: 'x' } } })
  assert.equal(calls[0].url, 'http://localhost:8000/prompt')
  assert.equal(calls[0].body.extra_data, undefined)
})

test('queuePrompt refuses anything but a ComfyUI on this computer', async () => {
  const { store, calls } = build()
  await store.saveKey('comfyui-secret')
  for (const httpBase of ['https://evil.example', 'http://192.168.1.5:8188', 'http://user:pw@127.0.0.1:8188', 'file:///c:/x', 'http://127.0.0.1.evil.example', '']) {
    await assert.rejects(store.queuePrompt({ httpBase, payload: { prompt: {} } }), /this computer/, httpBase)
  }
  assert.equal(calls.length, 0)
  assert.equal(normalizeLoopbackHttpBase('http://[::1]:8188/x'), 'http://[::1]:8188')
})

test('queuePrompt passes ComfyUI errors back as status and body', async () => {
  const { store } = build({ respond: () => response(400, { error: { message: 'Prompt outputs failed validation' } }) })
  const result = await store.queuePrompt({ httpBase: 'http://127.0.0.1:8188', payload: { prompt: {} } })
  assert.equal(result.ok, false)
  assert.equal(result.status, 400)
  assert.match(result.body, /failed validation/)
})

test('getBalance and testKey ask Comfy.org with the stored key', async () => {
  let status = 200
  const { store, calls } = build({ respond: () => response(status, { amount_micros: 5 }) })
  assert.deepEqual(await store.getBalance(), { hasKey: false, ok: false, status: 0, payload: null, error: 'Comfy Partner API key not configured.' })
  assert.equal(calls.length, 0)
  await store.saveKey('comfyui-secret')
  const balance = await store.getBalance()
  assert.equal(balance.ok, true)
  assert.deepEqual(balance.payload, { amount_micros: 5 })
  assert.equal(calls[0].url, 'https://api.comfy.org/customers/balance')
  assert.equal(calls[0].headers.Authorization, 'Bearer comfyui-secret')
  assert.deepEqual(await store.testKey(), { status: 'valid' })
  status = 401
  assert.equal((await store.testKey()).status, 'invalid')
  status = 503
  assert.equal((await store.testKey()).status, 'unknown')
})

test('main.js wires the store, its migration and shields both setting names', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8')
  assert.match(main, /require\('\.\/comfyOrgKey\.cjs'\)/)
  assert.match(main, /key === COMFY_ORG_SETTING_KEY \|\| key === LEGACY_COMFY_ORG_SETTING_KEY/)
  assert.match(main, /await comfyOrgKey\.migrate\(\)/)
  for (const channel of ['comfy-org:settings:get', 'comfy-org:settings:save', 'comfy-org:key:forget', 'comfy-org:key:test', 'comfy-org:balance', 'comfy-org:queue-prompt']) {
    assert.ok(main.includes(`'${channel}'`), channel)
  }
  const preload = fs.readFileSync(path.join(__dirname, '..', 'electron', 'preload.js'), 'utf8')
  assert.match(preload, /comfyOrg: \{/)
  // The window has no way to read the key back.
  const renderer = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'comfyPartnerAuth.js'), 'utf8')
  assert.equal(renderer.includes("getSetting('comfyApiKeyComfyOrg')"), false)
  assert.equal(renderer.includes('comfyApiKeyComfyOrg'), false)
})
