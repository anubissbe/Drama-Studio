import test from 'node:test'
import assert from 'node:assert/strict'
import { validateComfyPartnerApiKey } from './comfyPartnerAuth.js'

function stubFetch(handler) {
  const calls = []
  const original = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return handler(String(url), init)
  }
  return { calls, restore: () => { globalThis.fetch = original } }
}

const respond = (status, body = {}) => new Response(JSON.stringify(body), { status })

test('a key accepted by /customers/balance is valid', async () => {
  const stub = stubFetch((url) => (url.endsWith('/customers/balance')
    ? respond(200, { amount_micros: 1 })
    : respond(401, { message: 'authentication required' })))
  try {
    const result = await validateComfyPartnerApiKey(' comfyui-abc ')
    assert.equal(result.status, 'valid')
    assert.equal(stub.calls[0].url, 'https://api.comfy.org/customers/balance')
    assert.equal(stub.calls[0].init.headers.Authorization, 'Bearer comfyui-abc')
  } finally {
    stub.restore()
  }
})

test('session-only endpoints are not used to judge an API key', async () => {
  const stub = stubFetch(() => respond(200, {}))
  try {
    await validateComfyPartnerApiKey('comfyui-abc')
    assert.ok(stub.calls.every(({ url }) => !/\/api\/user$|\/v1\/account$/.test(url)))
  } finally {
    stub.restore()
  }
})

test('a 401 from /customers/balance means the key is invalid', async () => {
  const stub = stubFetch(() => respond(401, { message: 'Invalid Comfy API key' }))
  try {
    assert.equal((await validateComfyPartnerApiKey('comfyui-wrong')).status, 'invalid')
  } finally {
    stub.restore()
  }
})

test('network failure is unknown, not invalid', async () => {
  const stub = stubFetch(() => { throw new Error('offline') })
  try {
    assert.equal((await validateComfyPartnerApiKey('comfyui-abc')).status, 'unknown')
  } finally {
    stub.restore()
  }
})

test('an empty key is invalid without a request', async () => {
  const stub = stubFetch(() => respond(200))
  try {
    assert.equal((await validateComfyPartnerApiKey('  ')).status, 'invalid')
    assert.equal(stub.calls.length, 0)
  } finally {
    stub.restore()
  }
})

// Desktop bridge: the window only ever learns { hasKey }; an old plain copy in
// localStorage is handed to the main process once and removed.
function installBridge({ hasKey = false, local = null } = {}) {
  const store = new Map(local === null ? [] : [['comfystudio-comfy-api-key', local]])
  const saved = []
  let mainHasKey = hasKey
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  }
  globalThis.window = {
    dispatchEvent: () => true,
    electronAPI: {
      comfyOrg: {
        getSettings: async () => ({ success: true, hasKey: mainHasKey, encryptionAvailable: true }),
        saveKey: async (key) => { saved.push(key); mainHasKey = true; return { success: true, hasKey: true } },
        forgetKey: async () => { mainHasKey = false; return { success: true, hasKey: false } },
      },
    },
  }
  if (typeof globalThis.CustomEvent === 'undefined') {
    globalThis.CustomEvent = class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail } }
  }
  return { store, saved, restore: () => { delete globalThis.window; delete globalThis.localStorage } }
}

test('desktop: a legacy localStorage key moves to main once and is removed', async () => {
  const env = installBridge({ local: 'comfyui-legacy' })
  try {
    const auth = await import(`./comfyPartnerAuth.js?bridge=${Date.now()}`)
    assert.deepEqual(await auth.getComfyPartnerKeyStatus(), { hasKey: true, encryptionAvailable: true })
    assert.deepEqual(env.saved, ['comfyui-legacy'])
    assert.equal(env.store.has('comfystudio-comfy-api-key'), false)
    assert.equal(auth.getComfyPartnerApiKeyForWebPreview(), '')
    assert.equal(await auth.hasComfyPartnerApiKey(), true)
    assert.equal(env.saved.length, 1)
  } finally {
    env.restore()
  }
})

test('desktop: saving goes to main and never to localStorage', async () => {
  const env = installBridge()
  try {
    const auth = await import(`./comfyPartnerAuth.js?save=${Date.now()}`)
    assert.equal(await auth.hasComfyPartnerApiKey(), false)
    assert.deepEqual(await auth.saveComfyPartnerApiKey(' comfyui-new '), { success: true, hasKey: true })
    assert.deepEqual(env.saved, ['comfyui-new'])
    assert.equal(env.store.size, 0)
    assert.deepEqual(await auth.clearComfyPartnerApiKey(), { success: true, hasKey: false })
  } finally {
    env.restore()
  }
})
