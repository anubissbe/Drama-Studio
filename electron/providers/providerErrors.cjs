'use strict'

/**
 * Shared error shape for the direct cloud providers (main process).
 *
 * Every adapter turns a provider's own answer into one of these codes with a
 * message a creator can act on. The renderer only ever sees `code` and
 * `message`, never the raw response or the key.
 */
const PROVIDER_ERROR_CODES = Object.freeze({
  noKey: 'PROVIDER_NO_KEY',
  badKey: 'PROVIDER_BAD_KEY',
  noCredit: 'PROVIDER_NO_CREDIT',
  moderation: 'PROVIDER_MODERATION',
  rateLimit: 'PROVIDER_RATE_LIMIT',
  invalidInput: 'PROVIDER_INVALID_INPUT',
  notConfirmed: 'PROVIDER_NOT_CONFIRMED',
  timeout: 'PROVIDER_TIMEOUT',
  canceled: 'PROVIDER_CANCELED',
  network: 'PROVIDER_NETWORK',
  failed: 'PROVIDER_FAILED',
})

function providerError(code, message, status = 0) {
  const error = new Error(message)
  error.code = code
  if (status) error.status = status
  return error
}

/** Read a JSON (or text) error body without ever throwing. */
async function readBody(response) {
  try {
    const text = await response.text()
    if (!text) return { text: '', json: null }
    try {
      return { text, json: JSON.parse(text) }
    } catch {
      return { text, json: null }
    }
  } catch {
    return { text: '', json: null }
  }
}

/** Never let a key (or anything that looks like one) slip into a message. */
function scrubSecrets(message, secrets = []) {
  let text = String(message || '')
  for (const secret of secrets) {
    const value = String(secret || '')
    if (value.length >= 6) text = text.split(value).join('[key]')
  }
  return text.slice(0, 400)
}

module.exports = {
  PROVIDER_ERROR_CODES,
  providerError,
  readBody,
  scrubSecrets,
}
