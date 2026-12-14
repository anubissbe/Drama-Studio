'use strict'

/**
 * Direct cloud providers ("bring your own key") — main process only.
 *
 * Modelled on llmGateway.js: the renderer describes what it wants in one
 * provider-neutral shape and this module talks to the provider. Keys are
 * stored as safeStorage ciphertext in settings.json under a main-only key
 * (see isMainOnlySettingKey in main.js) and are only ever sent to the fixed
 * host of the provider they belong to. Nothing this module returns carries a
 * key.
 *
 * Each provider is an adapter (electron/providers/*.cjs) with the same shape:
 *   listModels, estimateCost, testKey, submit, poll, cancel, download.
 * The gateway owns everything they share: key storage, the spending check,
 * the poll loop, cancel, timeouts, downloads and the provenance sidecar.
 *
 * Spending rule: run() recomputes the price estimate here and refuses unless
 * the caller passes `confirmedCostUsd` of at least that amount, i.e. the
 * person (or the agent, after the person's approval) saw the price first.
 */
const fs = require('node:fs/promises')
const path = require('node:path')
const crypto = require('node:crypto')
const { PROVIDER_ERROR_CODES: CODES, providerError, scrubSecrets } = require('./providers/providerErrors.cjs')
const { createFalAdapter } = require('./providers/fal.cjs')
const { createGeminiAdapter } = require('./providers/gemini.cjs')

const PROVIDER_KEYS_SETTING_KEY = 'providerKeys'
const POLL_INTERVAL_MS = 4000
const DEFAULT_TIMEOUT_MS = 20 * 60 * 1000
const MAX_PROMPT_CHARS = 4000
const MAX_IMAGE_BYTES = 20 * 1024 * 1024
const IMAGE_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp'])
const ASPECT_RATIOS = new Set(['16:9', '9:16', '1:1'])
const COST_TOLERANCE_USD = 0.00001

/** "fal.ai API key", "Google Gemini API key" (src/utils/directGeneration.mjs providerKeyName). */
const providerKeyName = (label) => {
  const name = String(label || '').trim() || 'provider'
  return /\bAPI$/i.test(name) ? `${name} key` : `${name} API key`
}

const EXTENSIONS = Object.freeze({
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
})

function defaultAdapters() {
  return [createFalAdapter(), createGeminiAdapter()]
}

/** Plain object for the IPC boundary: no stack, no raw response. */
function serializeProviderError(error) {
  return {
    success: false,
    error: String(error?.message || error || 'The provider request failed.'),
    code: String(error?.code || CODES.failed),
  }
}

/**
 * Validate and normalise one request. Pure; shared by estimate() and run().
 */
function normalizeRequest(adapter, input = {}) {
  const modelId = String(input.modelId || '').trim()
  const model = adapter.findModel(modelId)
  if (!model) throw providerError(CODES.invalidInput, `Choose one of the ${adapter.label} models first.`)

  const prompt = String(input.prompt || '').trim()
  if (!prompt) throw providerError(CODES.invalidInput, 'Write a prompt first.')
  if (prompt.length > MAX_PROMPT_CHARS) throw providerError(CODES.invalidInput, `Keep the prompt under ${MAX_PROMPT_CHARS} characters.`)

  let image = null
  const base64 = String(input.imageBase64 || '').trim()
  if (base64) {
    if (!model.acceptsImage) throw providerError(CODES.invalidInput, `${model.label} does not take a reference image.`)
    const mimeType = String(input.imageMimeType || 'image/png').toLowerCase()
    if (!IMAGE_MIME_TYPES.has(mimeType)) throw providerError(CODES.invalidInput, 'Use a PNG, JPEG or WebP reference image.')
    if (!/^[A-Za-z0-9+/]+=*$/.test(base64)) throw providerError(CODES.invalidInput, 'The reference image could not be read.')
    if (Math.floor(base64.length * 0.75) > MAX_IMAGE_BYTES) throw providerError(CODES.invalidInput, 'The reference image is larger than 20 MB.')
    image = { base64, mimeType }
  }
  if (model.needsImage && !image) throw providerError(CODES.invalidInput, `${model.label} needs a reference image.`)

  const aspectRatio = ASPECT_RATIOS.has(String(input.aspectRatio)) ? String(input.aspectRatio) : '16:9'
  const seedValue = Number(input.seed)
  return {
    providerId: adapter.id,
    modelId,
    model,
    prompt,
    negativePrompt: String(input.negativePrompt || '').trim().slice(0, MAX_PROMPT_CHARS),
    image,
    durationSeconds: Number(input.durationSeconds) || null,
    aspectRatio,
    count: Math.max(1, Math.min(model.maxCount || 1, Math.round(Number(input.count) || 1))),
    seed: Number.isInteger(seedValue) && seedValue >= 0 ? seedValue : null,
  }
}

/** What the provenance sidecar records next to every result. */
function buildProvenance({ request, jobId, requestId, seed, estimate, output, fileName, createdAt }) {
  return {
    version: 1,
    source: 'direct-provider',
    provider: request.providerId,
    model: request.modelId,
    modelLabel: request.model.label,
    prompt: request.prompt,
    negativePrompt: request.negativePrompt || '',
    seed: seed ?? request.seed ?? null,
    durationSeconds: request.model.kind === 'video' ? request.durationSeconds : null,
    aspectRatio: request.aspectRatio,
    usedReferenceImage: Boolean(request.image),
    cost: { estimatedUsd: estimate.usd, currency: 'USD', approximate: true, breakdown: estimate.breakdown },
    requestId: requestId || '',
    jobId,
    file: fileName,
    contentType: output.contentType || '',
    createdAt: new Date(createdAt).toISOString(),
  }
}

function safeFileStem(value) {
  return String(value || 'output').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'output'
}

/**
 * @param {object} deps
 * @param {(url: string, init?: object) => Promise<any>} deps.fetchImpl Electron `net.fetch`
 * @param {() => Promise<object>} deps.readSettings
 * @param {(updater: (settings: object) => object) => Promise<void>} deps.writeSettings
 * @param {object} deps.safeStorage Electron `safeStorage`
 * @param {(channel: string, payload: object) => void} [deps.emit] progress events to the window
 */
function createProviderGateway({
  fetchImpl,
  readSettings,
  writeSettings,
  safeStorage,
  emit = () => {},
  adapters = defaultAdapters(),
  now = () => Date.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  pollIntervalMs = POLL_INTERVAL_MS,
  randomId = () => crypto.randomUUID(),
} = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('createProviderGateway needs fetchImpl.')
  if (typeof readSettings !== 'function' || typeof writeSettings !== 'function') {
    throw new Error('createProviderGateway needs the settings store.')
  }
  const byId = new Map(adapters.map((adapter) => [adapter.id, adapter]))
  const active = new Map()

  const getAdapter = (providerId) => {
    const adapter = byId.get(String(providerId || ''))
    if (!adapter) throw providerError(CODES.invalidInput, 'That cloud provider is not supported.')
    return adapter
  }

  const encryptionAvailable = () => {
    try {
      return Boolean(safeStorage?.isEncryptionAvailable?.()) && safeStorage?.getSelectedStorageBackend?.() !== 'basic_text'
    } catch {
      return false
    }
  }

  const readStore = async () => {
    const stored = (await readSettings())?.[PROVIDER_KEYS_SETTING_KEY]
    return stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {}
  }

  /** Decrypted key, or '' when none is stored. Never leaves this module. */
  const readKey = async (providerId) => {
    const entry = (await readStore())[providerId]
    if (!entry?.keyEnc || !encryptionAvailable()) return ''
    try {
      return safeStorage.decryptString(Buffer.from(String(entry.keyEnc), 'base64'))
    } catch {
      return ''
    }
  }

  const requireKey = async (adapter) => {
    const key = await readKey(adapter.id)
    if (!key) throw providerError(CODES.noKey, `Add your ${providerKeyName(adapter.label)} in Settings › Cloud providers first.`)
    return key
  }

  /** The one network path adapters use; each request has its own timeout. */
  const http = async (url, { method = 'GET', headers = {}, body, redirect = 'follow', timeoutMs = 60000 } = {}) => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      return await fetchImpl(url, { method, headers, body, redirect, signal: controller.signal })
    } catch (error) {
      if (error?.name === 'AbortError') throw providerError(CODES.timeout, 'The provider did not answer in time.')
      throw providerError(CODES.network, `Could not reach the provider: ${error?.message || error}`)
    } finally {
      clearTimeout(timer)
    }
  }

  const describeProviders = async () => {
    const store = await readStore()
    return {
      encryptionAvailable: encryptionAvailable(),
      providers: adapters.map((adapter) => ({
        id: adapter.id,
        label: adapter.label,
        keyUrl: adapter.keyUrl,
        billingUrl: adapter.billingUrl || '',
        balanceSupported: Boolean(adapter.balanceSupported),
        hasKey: Boolean(store[adapter.id]?.keyEnc),
        models: adapter.listModels(),
      })),
    }
  }

  const saveKey = async (providerId, input = '') => {
    const adapter = getAdapter(providerId)
    const key = String(input || '').trim()
    if (!key) throw providerError(CODES.invalidInput, `Paste your ${providerKeyName(adapter.label)} first.`)
    if (!encryptionAvailable()) {
      throw providerError(CODES.failed, 'Unlock your OS keychain to save provider keys; this system cannot encrypt them right now.')
    }
    if (key.length > 512 || /\s/.test(key)) throw providerError(CODES.invalidInput, `That does not look like a ${providerKeyName(adapter.label)}.`)
    const keyEnc = safeStorage.encryptString(key).toString('base64')
    await writeSettings((settings) => ({
      ...settings,
      [PROVIDER_KEYS_SETTING_KEY]: {
        ...((settings || {})[PROVIDER_KEYS_SETTING_KEY] || {}),
        [adapter.id]: { keyEnc, savedAt: new Date(now()).toISOString() },
      },
    }))
    return describeProviders()
  }

  const forgetKey = async (providerId) => {
    const adapter = getAdapter(providerId)
    await writeSettings((settings) => {
      const next = { ...((settings || {})[PROVIDER_KEYS_SETTING_KEY] || {}) }
      delete next[adapter.id]
      return { ...settings, [PROVIDER_KEYS_SETTING_KEY]: next }
    })
    return describeProviders()
  }

  /** Test a pasted key (before saving) or the stored one. */
  const testKey = async (providerId, input = '') => {
    const adapter = getAdapter(providerId)
    const key = String(input || '').trim() || await readKey(adapter.id)
    if (!key) return { ok: false, message: `No ${providerKeyName(adapter.label)} is stored.` }
    try {
      const result = await adapter.testKey({ key, http })
      return {
        ok: result?.ok === true,
        message: scrubSecrets(result?.message || '', [key]),
        balance: result?.balance ?? null,
        // The provider refused the key itself: Settings marks it as not working.
        rejected: result?.ok !== true && result?.rejected === true,
      }
    } catch (error) {
      return { ok: false, message: scrubSecrets(error?.message || String(error), [key]) }
    }
  }

  const describeEstimateInput = (input) => {
    const adapter = getAdapter(input.providerId)
    const model = adapter.findModel(String(input.modelId || ''))
    if (!model) throw providerError(CODES.invalidInput, `Choose one of the ${adapter.label} models first.`)
    // The price never depends on the image, so estimate without one.
    return adapter.estimateCost({
      modelId: model.id,
      durationSeconds: Number(input.durationSeconds) || null,
      aspectRatio: ASPECT_RATIOS.has(String(input.aspectRatio)) ? String(input.aspectRatio) : '16:9',
      count: Math.max(1, Math.min(model.maxCount || 1, Math.round(Number(input.count) || 1))),
    })
  }

  const progress = (payload) => {
    try {
      emit('providers:progress', payload)
    } catch {
      // The window may be gone; the job still finishes.
    }
  }

  /**
   * Submit, poll to a terminal state and download every output into
   * `outputDir/<jobId>/`, each with a `<file>.provenance.json` sidecar.
   */
  const run = async (input = {}, { outputDir = '', timeoutMs = DEFAULT_TIMEOUT_MS } = {}) => {
    const adapter = getAdapter(input.providerId)
    const request = normalizeRequest(adapter, input)
    const price = adapter.estimateCost(request)
    const confirmed = Number(input.confirmedCostUsd)
    if (!Number.isFinite(confirmed) || confirmed + COST_TOLERANCE_USD < price.usd) {
      throw providerError(CODES.notConfirmed, `Confirm the estimated cost ($${price.usd.toFixed(2)}) before generating.`)
    }
    if (!outputDir) throw providerError(CODES.failed, 'There is no folder to save the result in.')
    const key = await requireKey(adapter)

    const jobId = /^[A-Za-z0-9_-]{6,80}$/.test(String(input.jobId || '')) ? String(input.jobId) : `direct-${randomId()}`
    if (active.has(jobId)) throw providerError(CODES.invalidInput, 'That job is already running.')
    const job = { canceled: false, handle: null, adapter, key }
    active.set(jobId, job)
    const base = { jobId, providerId: adapter.id, modelId: request.modelId }
    const startedAt = now()
    const fail = (error) => {
      const clean = providerError(error?.code || CODES.failed, scrubSecrets(error?.message || String(error), [key]), error?.status)
      progress({ ...base, phase: job.canceled ? 'canceled' : 'failed', code: clean.code, message: clean.message })
      return clean
    }

    try {
      progress({ ...base, phase: 'submitting', estimatedUsd: price.usd })
      const handle = await adapter.submit({ key, http, request })
      job.handle = handle
      progress({ ...base, phase: 'queued', requestId: handle.requestId || '' })
      if (job.canceled) {
        // Canceled while the submit was in flight: stop it at the provider too.
        await adapter.cancel({ key, http, request, handle }).catch(() => {})
        throw providerError(CODES.canceled, 'Canceled.')
      }

      let state = await adapter.poll({ key, http, request, handle })
      while (state.status !== 'succeeded') {
        if (job.canceled) throw providerError(CODES.canceled, 'Canceled.')
        if (now() - startedAt > timeoutMs) {
          await adapter.cancel({ key, http, request, handle }).catch(() => {})
          throw providerError(CODES.timeout, `${adapter.label} did not finish in time. The job was canceled.`)
        }
        progress({ ...base, phase: state.status === 'queued' ? 'queued' : 'running', queuePosition: state.queuePosition ?? null })
        await sleep(pollIntervalMs)
        if (job.canceled) throw providerError(CODES.canceled, 'Canceled.')
        state = await adapter.poll({ key, http, request, handle })
      }

      progress({ ...base, phase: 'downloading' })
      const jobDir = path.join(outputDir, jobId)
      await fs.mkdir(jobDir, { recursive: true })
      const stem = safeFileStem(`${adapter.id}-${request.modelId.split('/').pop()}`)
      const outputs = []
      for (let index = 0; index < state.outputs.length; index += 1) {
        const output = state.outputs[index]
        const bytes = await adapter.download({ key, http, output })
        const contentType = String(output.contentType || '').split(';')[0].trim().toLowerCase()
        const extension = EXTENSIONS[contentType] || (output.type === 'video' ? '.mp4' : '.png')
        const fileName = `${stem}-${String(index + 1).padStart(2, '0')}${extension}`
        const filePath = path.join(jobDir, fileName)
        await fs.writeFile(filePath, bytes)
        const provenance = buildProvenance({
          request, jobId, requestId: handle.requestId, seed: state.seed, estimate: price, output, fileName, createdAt: now(),
        })
        await fs.writeFile(`${filePath}.provenance.json`, JSON.stringify(provenance, null, 2))
        outputs.push({ name: fileName, path: filePath, type: output.type, contentType, sizeBytes: bytes.length, provenance })
      }

      progress({ ...base, phase: 'done', outputCount: outputs.length })
      return {
        jobId,
        providerId: adapter.id,
        modelId: request.modelId,
        modelLabel: request.model.label,
        kind: request.model.kind,
        requestId: handle.requestId || '',
        seed: state.seed ?? request.seed ?? null,
        estimatedUsd: price.usd,
        outputs,
      }
    } catch (error) {
      throw fail(error)
    } finally {
      active.delete(jobId)
    }
  }

  const cancel = async (jobId = '') => {
    const job = active.get(String(jobId || ''))
    if (!job) return { ok: false, message: 'That job is not running.' }
    job.canceled = true
    if (job.handle) {
      try {
        await job.adapter.cancel({ key: job.key, http, handle: job.handle })
      } catch {
        // The provider may already be done; the local job stops either way.
      }
    }
    return { ok: true }
  }

  return {
    describeProviders,
    saveKey,
    forgetKey,
    testKey,
    estimate: async (input = {}) => {
      const adapter = getAdapter(input.providerId)
      return { providerId: adapter.id, modelId: String(input.modelId || ''), ...describeEstimateInput(input) }
    },
    run,
    cancel,
    activeJobIds: () => [...active.keys()],
  }
}

/**
 * fetch for the gateway on top of Electron's `net`.
 *
 * Electron's net.fetch does not support `redirect: 'manual'`: it fails with
 * "Redirect was cancelled" instead of handing back the 3xx answer. The Gemini
 * adapter needs that answer to fetch Veo's signed storage link without the
 * key, so a manual request goes through net.request here and resolves with a
 * Response carrying the status and Location (or the full answer when the
 * server does not redirect). Everything else is plain net.fetch.
 */
function createElectronProviderFetch(net) {
  return (url, init = {}) => {
    if (init.redirect !== 'manual') return net.fetch(url, init)
    return new Promise((resolve, reject) => {
      let settled = false
      const settle = (callback, value) => {
        if (settled) return
        settled = true
        init.signal?.removeEventListener?.('abort', onAbort)
        callback(value)
      }
      const request = net.request({ url, method: init.method || 'GET', redirect: 'manual', useSessionCookies: false })
      function onAbort() {
        try { request.abort() } catch { /* already finished */ }
        const error = new Error('The request was aborted.')
        error.name = 'AbortError'
        settle(reject, error)
      }
      if (init.signal?.aborted) {
        onAbort()
        return
      }
      init.signal?.addEventListener?.('abort', onAbort, { once: true })
      for (const [name, value] of Object.entries(init.headers || {})) request.setHeader(name, String(value))
      request.on('redirect', (statusCode, _method, redirectUrl) => {
        // Not following it: abort before Electron does, and report the hop.
        try { request.abort() } catch { /* ignore */ }
        settle(resolve, new Response(null, { status: statusCode, headers: { location: String(redirectUrl || '') } }))
      })
      request.on('response', (response) => {
        const chunks = []
        response.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
        response.on('error', (error) => settle(reject, error))
        response.on('end', () => {
          const headers = new Headers()
          for (const [name, value] of Object.entries(response.headers || {})) {
            for (const entry of Array.isArray(value) ? value : [value]) headers.append(name, String(entry))
          }
          const status = response.statusCode
          const body = status === 204 || status === 304 ? null : Buffer.concat(chunks)
          settle(resolve, new Response(body, { status, headers }))
        })
      })
      request.on('error', (error) => settle(reject, error))
      if (init.body != null) request.write(init.body)
      request.end()
    })
  }
}

/**
 * Register the `providers:*` IPC channels. Call after installIpcSenderGuard so
 * every channel is refused unless it comes from Drama Studio's own page.
 */
function registerProviderIpc(ipcMain, gateway, { resolveOutputDir }) {
  const handle = (channel, handler) => ipcMain.handle(channel, async (_event, ...args) => {
    try {
      return { success: true, ...(await handler(...args)) }
    } catch (error) {
      return serializeProviderError(error)
    }
  })
  const asObject = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {})
  handle('providers:list', () => gateway.describeProviders())
  handle('providers:key:save', (input) => gateway.saveKey(asObject(input).providerId, asObject(input).key))
  handle('providers:key:forget', (providerId) => gateway.forgetKey(String(providerId || '')))
  handle('providers:key:test', (input) => gateway.testKey(asObject(input).providerId, asObject(input).key))
  handle('providers:estimate', (input) => gateway.estimate(asObject(input)))
  handle('providers:run', async (input) => gateway.run(asObject(input), { outputDir: await resolveOutputDir() }))
  handle('providers:cancel', (jobId) => gateway.cancel(String(jobId || '')))
}

module.exports = {
  PROVIDER_KEYS_SETTING_KEY,
  createElectronProviderFetch,
  createProviderGateway,
  normalizeRequest,
  buildProvenance,
  registerProviderIpc,
  serializeProviderError,
}
