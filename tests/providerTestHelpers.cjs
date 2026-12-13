'use strict'
// Shared fakes for the direct-provider tests: a scripted fetch, recorded
// fixtures and an in-memory safeStorage. No network, no Electron.
const fs = require('node:fs')
const path = require('node:path')

const fixture = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'providers', `${name}.json`), 'utf8'))

/**
 * routes: array of [matcher, responder]. matcher is (url, init) => boolean or a
 * string the URL must contain (and optional method prefix "PUT "). responder
 * returns { status, json, bytes, headers }.
 */
function scriptedFetch(routes) {
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    const method = String(init.method || 'GET').toUpperCase()
    calls.push({ url: String(url), method, headers: { ...(init.headers || {}) }, body: init.body })
    const route = routes.find(([matcher]) => {
      if (typeof matcher === 'function') return matcher(String(url), init)
      const [maybeMethod, ...rest] = matcher.split(' ')
      if (rest.length && /^[A-Z]+$/.test(maybeMethod)) return method === maybeMethod && String(url).includes(rest.join(' '))
      return String(url).includes(matcher)
    })
    if (!route) throw new Error(`Unexpected request: ${method} ${url}`)
    const { status = 200, json, bytes, headers = {} } = await route[1](String(url), init)
    const text = json === undefined ? '' : JSON.stringify(json)
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (name) => headers[String(name).toLowerCase()] ?? null },
      text: async () => text,
      json: async () => JSON.parse(text),
      arrayBuffer: async () => {
        const buffer = Buffer.from(bytes || 'bytes')
        return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength)
      },
    }
  }
  return { fetchImpl, calls }
}

/** Reversible "encryption" so tests can see the stored value is not the key. */
function fakeSafeStorage({ available = true } = {}) {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (value) => Buffer.from(`enc:${Buffer.from(value).toString('hex')}`),
    decryptString: (buffer) => Buffer.from(String(buffer).slice(4), 'hex').toString(),
  }
}

function memorySettings(initial = {}) {
  let settings = { ...initial }
  return {
    readSettings: async () => JSON.parse(JSON.stringify(settings)),
    writeSettings: async (mutator) => { settings = mutator(JSON.parse(JSON.stringify(settings))) },
    current: () => settings,
  }
}

/** The http() helper the gateway hands to adapters, minus timeouts. */
function plainHttp(fetchImpl) {
  return (url, init = {}) => fetchImpl(url, init)
}

module.exports = { fixture, scriptedFetch, fakeSafeStorage, memorySettings, plainHttp }
