'use strict'
/**
 * Comfy.org partner API key — main process only.
 *
 * Paid API nodes in a local ComfyUI (Kling, Grok, Nano Banana, ...) need the
 * user's Comfy.org key as `extra_data.api_key_comfy_org` on `POST /prompt`.
 * The key used to sit in settings.json as plain text (`comfyApiKeyComfyOrg`)
 * and the window read it back. It now follows the Comfy Cloud / CivitAI
 * pattern: `safeStorage` ciphertext under a main-only setting, the window only
 * learns `{ hasKey }`, and the key is added to the prompt here, on its way to
 * a ComfyUI on this machine.
 */

const COMFY_ORG_SETTING_KEY = 'comfyOrg'
/** Pre-encryption plain value. Migrated (and removed) on startup. */
const LEGACY_COMFY_ORG_SETTING_KEY = 'comfyApiKeyComfyOrg'
const COMFY_ORG_BALANCE_URL = 'https://api.comfy.org/customers/balance'

const keyError = (code, message, status) => {
  const error = new Error(message)
  error.code = code
  if (status) error.status = status
  return error
}

/**
 * The prompt goes to a ComfyUI on this machine only. A window that could pick
 * any URL could otherwise ship the key anywhere.
 */
function normalizeLoopbackHttpBase(value) {
  let url
  try {
    url = new URL(String(value || '').trim())
  } catch {
    return ''
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return ''
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') return ''
  if (url.username || url.password) return ''
  return `${url.protocol}//${url.host}`
}

/**
 * @param {object} deps
 * @param {(url: string, init?: object) => Promise<any>} deps.fetchImpl
 * @param {() => Promise<object>} deps.readSettings
 * @param {(updater: (settings: object) => object) => Promise<void>} deps.writeSettings
 * @param {object} deps.safeStorage Electron `safeStorage`
 */
function createComfyOrgKey({ fetchImpl, readSettings, writeSettings, safeStorage } = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('createComfyOrgKey needs fetchImpl.')
  if (typeof readSettings !== 'function' || typeof writeSettings !== 'function') {
    throw new Error('createComfyOrgKey needs the settings store.')
  }

  const encryptionAvailable = () => {
    try {
      return Boolean(safeStorage?.isEncryptionAvailable?.())
    } catch {
      return false
    }
  }

  const readStored = async () => {
    const settings = (await readSettings()) || {}
    const stored = settings[COMFY_ORG_SETTING_KEY]
    return {
      keyEnc: stored && typeof stored === 'object' && !Array.isArray(stored) ? String(stored.keyEnc || '') : '',
      legacy: typeof settings[LEGACY_COMFY_ORG_SETTING_KEY] === 'string' ? settings[LEGACY_COMFY_ORG_SETTING_KEY].trim() : '',
    }
  }

  /**
   * One-time move of a plain `comfyApiKeyComfyOrg` into ciphertext. Without
   * OS encryption the plain value stays (still hidden from the window) so the
   * key keeps working; the next start with encryption migrates it.
   */
  const migrate = async () => {
    const settings = (await readSettings()) || {}
    if (!Object.prototype.hasOwnProperty.call(settings, LEGACY_COMFY_ORG_SETTING_KEY)) return { migrated: false }
    const { keyEnc, legacy } = await readStored()
    if (!legacy) {
      // An empty legacy entry: just drop it.
      await writeSettings((settings) => {
        const next = { ...settings }
        delete next[LEGACY_COMFY_ORG_SETTING_KEY]
        return next
      })
      return { migrated: false }
    }
    if (!encryptionAvailable()) return { migrated: false, reason: 'no-encryption' }
    const encrypted = keyEnc || safeStorage.encryptString(legacy).toString('base64')
    await writeSettings((settings) => {
      const next = { ...settings }
      delete next[LEGACY_COMFY_ORG_SETTING_KEY]
      next[COMFY_ORG_SETTING_KEY] = { ...(settings?.[COMFY_ORG_SETTING_KEY] || {}), keyEnc: encrypted }
      return next
    })
    return { migrated: true }
  }

  /** Decrypted key, or '' when none is stored. Never leaves the main process. */
  const readKey = async () => {
    const { keyEnc, legacy } = await readStored()
    if (keyEnc && encryptionAvailable()) {
      try {
        const value = String(safeStorage.decryptString(Buffer.from(keyEnc, 'base64')) || '').trim()
        if (value) return value
      } catch {
        // Fall through to a legacy value, if any.
      }
    }
    return legacy
  }

  const describeSettings = async () => {
    const { keyEnc, legacy } = await readStored()
    return { hasKey: Boolean(keyEnc || legacy), encryptionAvailable: encryptionAvailable() }
  }

  const saveKey = async (input = '') => {
    const key = String(input || '').trim()
    if (!key) return forgetKey()
    if (key.length > 500 || /\s/.test(key)) throw keyError('COMFY_ORG_BAD_KEY', 'That does not look like a Comfy.org API key.')
    if (!encryptionAvailable()) {
      throw keyError('COMFY_ORG_NO_ENCRYPTION', 'This system cannot encrypt saved keys, so a Comfy.org API key cannot be stored here.')
    }
    const keyEnc = safeStorage.encryptString(key).toString('base64')
    await writeSettings((settings) => {
      const next = { ...settings }
      delete next[LEGACY_COMFY_ORG_SETTING_KEY]
      next[COMFY_ORG_SETTING_KEY] = { ...(settings?.[COMFY_ORG_SETTING_KEY] || {}), keyEnc }
      return next
    })
    return describeSettings()
  }

  const forgetKey = async () => {
    await writeSettings((settings) => {
      const next = { ...settings }
      delete next[LEGACY_COMFY_ORG_SETTING_KEY]
      const stored = { ...(settings?.[COMFY_ORG_SETTING_KEY] || {}) }
      delete stored.keyEnc
      if (Object.keys(stored).length) next[COMFY_ORG_SETTING_KEY] = stored
      else delete next[COMFY_ORG_SETTING_KEY]
      return next
    })
    return describeSettings()
  }

  const fetchWithTimeout = async (url, init = {}, timeoutMs = 8000) => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      return await fetchImpl(url, { ...init, signal: controller.signal })
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * The stored key's balance from Comfy.org. `/customers/balance` accepts API
   * keys: 200 for a valid key, 401 otherwise. The window parses the payload.
   */
  const getBalance = async () => {
    const key = await readKey()
    if (!key) return { hasKey: false, ok: false, status: 0, payload: null, error: 'Comfy Partner API key not configured.' }
    try {
      const response = await fetchWithTimeout(COMFY_ORG_BALANCE_URL, {
        method: 'GET',
        headers: { Accept: 'application/json', Authorization: `Bearer ${key}` },
      }, 8000)
      let payload = null
      if (response.ok) {
        try { payload = await response.json() } catch { payload = null }
      }
      return { hasKey: true, ok: Boolean(response.ok), status: response.status, payload, error: response.ok ? '' : String(response.status) }
    } catch (error) {
      return { hasKey: true, ok: false, status: 0, payload: null, error: error?.name === 'AbortError' ? 'Comfy.org did not answer in time.' : (error?.message || String(error)) }
    }
  }

  /** Same contract as the window's draft-key check, for the stored key. */
  const testKey = async () => {
    const result = await getBalance()
    if (!result.hasKey) return { status: 'invalid', message: 'No Comfy.org API key is stored.' }
    if (result.ok) return { status: 'valid' }
    if (result.status === 401 || result.status === 403) {
      return { status: 'invalid', message: 'Comfy.org rejected that key.' }
    }
    return { status: 'unknown', message: result.error || `Comfy.org answered ${result.status}.` }
  }

  /**
   * POST an API-format prompt to the local ComfyUI with the key added to
   * `extra_data`. The window gets the status and body back, never the key.
   */
  const queuePrompt = async ({ httpBase = '', payload = null } = {}) => {
    const base = normalizeLoopbackHttpBase(httpBase)
    if (!base) throw keyError('COMFY_ORG_BAD_TARGET', 'Prompts with the Comfy.org key only go to a ComfyUI on this computer.')
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw keyError('COMFY_ORG_BAD_PAYLOAD', 'There is no prompt to queue.')
    }
    const body = { ...payload }
    const key = await readKey()
    const extra = body.extra_data && typeof body.extra_data === 'object' && !Array.isArray(body.extra_data)
      ? { ...body.extra_data }
      : {}
    delete extra.api_key_comfy_org
    if (key) extra.api_key_comfy_org = key
    if (Object.keys(extra).length) body.extra_data = extra
    else delete body.extra_data
    const response = await fetchWithTimeout(`${base}/prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }, 120000)
    let text = ''
    try { text = await response.text() } catch { text = '' }
    return { ok: Boolean(response.ok), status: response.status, body: text, keyAdded: Boolean(key) }
  }

  return { describeSettings, saveKey, forgetKey, readKey, migrate, getBalance, testKey, queuePrompt }
}

module.exports = {
  COMFY_ORG_BALANCE_URL,
  COMFY_ORG_SETTING_KEY,
  LEGACY_COMFY_ORG_SETTING_KEY,
  createComfyOrgKey,
  normalizeLoopbackHttpBase,
}
