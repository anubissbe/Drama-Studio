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
