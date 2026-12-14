'use strict'

/**
 * Gemini API adapter (main process only): Nano Banana stills and Veo video.
 *
 * Contract: https://ai.google.dev/gemini-api/docs
 *   Nano Banana  POST /v1beta/models/{model}:generateContent
 *                { contents: [{ parts: [{ text }, { inline_data }] }],
 *                  generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio } } }
 *                -> candidates[0].content.parts[].inlineData { mimeType, data }   (synchronous)
 *   Veo          POST /v1beta/models/{model}:predictLongRunning
 *                { instances: [{ prompt, image? }], parameters: { aspectRatio, negativePrompt? } }
 *                -> { name: 'models/{model}/operations/{id}' }
 *                GET  /v1beta/{name} -> { done, response.generateVideoResponse.generatedSamples[].video.uri, error }
 * Auth is the `x-goog-api-key` header, sent only to generativelanguage.googleapis.com.
 * Veo needs a Google Cloud project with billing on.
 *
 * Prices are Google's published list prices when this was written. They are
 * an estimate shown before spending; Google bills the real amount.
 */
const { PROVIDER_ERROR_CODES: CODES, providerError, readBody } = require('./providerErrors.cjs')

const GEMINI_API_HOST = 'generativelanguage.googleapis.com'
const GEMINI_BASE = `https://${GEMINI_API_HOST}/v1beta`
const PRICES_CHECKED = '2026-12'
const OPERATION_NAME = /^models\/[A-Za-z0-9.-]+\/operations\/[A-Za-z0-9_-]+$/
const BLOCK_FINISH_REASONS = new Set(['SAFETY', 'PROHIBITED_CONTENT', 'IMAGE_SAFETY', 'BLOCKLIST', 'SPII', 'RECITATION'])

const roundUsd = (value) => Math.round(Number(value || 0) * 10000) / 10000

function clampCount(value, max) {
  const count = Math.round(Number(value) || 1)
  return Math.max(1, Math.min(max, count))
}

function pickDuration(model, requested) {
  const options = model.durations || []
  if (!options.length) return null
  const wanted = Number(requested)
  if (!Number.isFinite(wanted) || wanted <= 0) return options[options.length - 1]
  return options.reduce((closest, option) => (Math.abs(option - wanted) < Math.abs(closest - wanted) ? option : closest), options[0])
}

function veoModel({ id, label, usdPerSecond }) {
  return {
    id,
    label,
    kind: 'video',
    api: 'veo',
    needsImage: false,
    acceptsImage: true,
    durations: [8],
    aspectRatios: ['16:9', '9:16'],
    maxCount: 1,
    pricing: { unit: 'second', usd: usdPerSecond, checked: PRICES_CHECKED },
    estimate(request) {
      const seconds = pickDuration(this, request.durationSeconds)
      return { usd: roundUsd(seconds * usdPerSecond), breakdown: `${seconds}s × $${usdPerSecond}/s (with sound)` }
    },
  }
}

const MODELS = Object.freeze([
  {
    id: 'gemini-2.5-flash-image',
    label: 'Nano Banana (Gemini 2.5 Flash Image)',
    kind: 'image',
    api: 'image',
    needsImage: false,
    acceptsImage: true,
    durations: [],
    aspectRatios: ['16:9', '9:16', '1:1'],
    maxCount: 1,
    pricing: { unit: 'image', usd: 0.039, checked: PRICES_CHECKED },
    estimate(request) {
      const count = clampCount(request.count, this.maxCount)
      return { usd: roundUsd(count * 0.039), breakdown: `${count} image${count === 1 ? '' : 's'} × $0.039` }
    },
  },
  veoModel({ id: 'veo-3.0-fast-generate-001', label: 'Veo 3 Fast — video with sound', usdPerSecond: 0.15 }),
  veoModel({ id: 'veo-3.0-generate-001', label: 'Veo 3 — video with sound', usdPerSecond: 0.4 }),
])

const findModel = (modelId) => MODELS.find((model) => model.id === modelId) || null

function isGeminiApiUrl(value) {
  try {
    const url = new URL(String(value || ''))
    return url.protocol === 'https:' && url.host === GEMINI_API_HOST
  } catch {
    return false
  }
}

/** Google answers { error: { code, message, status, details[].reason } }. */
async function geminiError(response, fallback = 'The Gemini API could not run that request.') {
  const { json, text } = await readBody(response)
  const status = response.status
  const error = json?.error || {}
  const message = String(error.message || text || '').trim()
  const reasons = (Array.isArray(error.details) ? error.details : []).map((detail) => String(detail?.reason || '')).join(' ')
  const haystack = `${message} ${reasons} ${error.status || ''}`
  if (/API_KEY_INVALID|API key not valid|API_KEY_EXPIRED|expired/i.test(haystack) || status === 401) {
    return providerError(CODES.badKey, 'Google rejected the Gemini API key. Paste a new key in Settings › Cloud providers.', status)
  }
  if (status === 429) return providerError(CODES.rateLimit, 'You reached a Gemini API quota or rate limit. Wait a minute, or check your plan and billing in Google AI Studio.', status)
  if (/billing|paid tier|free tier|prepay|credits/i.test(haystack)) {
    return providerError(CODES.noCredit, 'This model needs billing on your Google Cloud project, or your prepaid credit is used up. Check billing in Google AI Studio.', status)
  }
  if (status === 403) return providerError(CODES.badKey, 'Google refused that key for this model. Check the key in Google AI Studio.', status)
  if (/safety|blocked|prohibited|responsible ai|usage guidelines/i.test(haystack)) {
    return providerError(CODES.moderation, 'Google blocked this prompt or image under its usage policy. Change the wording or the image and try again.', status)
  }
  if (status === 400) return providerError(CODES.invalidInput, `The Gemini API did not accept these settings${message ? `: ${message}` : '.'}`, status)
  return providerError(CODES.failed, message ? `Gemini API: ${message}` : fallback, status)
}

function readInlineImages(payload) {
  const outputs = []
  for (const candidate of Array.isArray(payload?.candidates) ? payload.candidates : []) {
    for (const part of Array.isArray(candidate?.content?.parts) ? candidate.content.parts : []) {
      const inline = part?.inlineData || part?.inline_data
      if (inline?.data) {
        outputs.push({ type: 'image', base64: String(inline.data), contentType: String(inline.mimeType || inline.mime_type || 'image/png') })
      }
    }
  }
  return outputs
}

function imageResult(payload) {
  if (payload?.promptFeedback?.blockReason) {
    throw providerError(CODES.moderation, 'Google blocked this prompt under its usage policy. Change the wording and try again.')
  }
  const outputs = readInlineImages(payload)
  if (outputs.length) return outputs
  const finish = String(payload?.candidates?.[0]?.finishReason || '')
  if (BLOCK_FINISH_REASONS.has(finish)) {
    throw providerError(CODES.moderation, 'Google withheld the image under its usage policy. Change the prompt or the reference image and try again.')
  }
  const said = (payload?.candidates?.[0]?.content?.parts || []).map((part) => part?.text || '').join(' ').trim()
  throw providerError(CODES.failed, said ? `Nano Banana answered with text instead of an image: ${said.slice(0, 200)}` : 'Nano Banana did not return an image.')
}

function createGeminiAdapter() {
  const headers = (key, json = false) => ({
    'x-goog-api-key': key,
    Accept: 'application/json',
    ...(json ? { 'Content-Type': 'application/json' } : {}),
  })

  return {
    id: 'gemini',
    label: 'Google Gemini API',
    keyUrl: 'https://aistudio.google.com/apikey',
    billingUrl: 'https://aistudio.google.com/usage',
    balanceSupported: false,
    listModels: () => MODELS.map(({ id, label, kind, needsImage, acceptsImage, durations, aspectRatios, maxCount, pricing }) => ({
      id, label, kind, needsImage, acceptsImage, durations, aspectRatios, maxCount, pricing,
    })),
    findModel,

    estimateCost(request) {
      const model = findModel(request.modelId)
      if (!model) throw providerError(CODES.invalidInput, 'That Gemini model is not available here.')
      const { usd, breakdown } = model.estimate(request)
      return { usd, currency: 'USD', breakdown, approximate: true, pricesChecked: model.pricing.checked }
    },

    async testKey({ key, http }) {
      const response = await http(`${GEMINI_BASE}/models?pageSize=1`, { headers: headers(key), timeoutMs: 20000 })
      if (response.ok) return { ok: true, status: response.status, message: 'The key works.', balance: null }
      const error = await geminiError(response)
      // `rejected`: the key itself is wrong (not a quota, outage or network fault).
      return { ok: false, status: response.status, message: error.message, rejected: error.code === CODES.badKey }
    },

    async submit({ key, http, request }) {
      const model = findModel(request.modelId)
      if (!model) throw providerError(CODES.invalidInput, 'That Gemini model is not available here.')

      if (model.api === 'image') {
        const parts = [{ text: request.prompt }]
        if (request.image) parts.push({ inline_data: { mime_type: request.image.mimeType, data: request.image.base64 } })
        const response = await http(`${GEMINI_BASE}/models/${model.id}:generateContent`, {
          method: 'POST',
          headers: headers(key, true),
          body: JSON.stringify({
            contents: [{ parts }],
            generationConfig: {
              responseModalities: ['IMAGE'],
              imageConfig: { aspectRatio: model.aspectRatios.includes(request.aspectRatio) ? request.aspectRatio : '16:9' },
            },
          }),
          timeoutMs: 180000,
        })
        if (!response.ok) throw await geminiError(response, 'Nano Banana did not accept the request.')
        const payload = await response.json()
        // Synchronous: the answer is the result; poll() hands it back.
        return { requestId: String(payload?.responseId || ''), outputs: imageResult(payload) }
      }

      const instance = { prompt: request.prompt }
      if (request.image) instance.image = { bytesBase64Encoded: request.image.base64, mimeType: request.image.mimeType }
      const parameters = { aspectRatio: model.aspectRatios.includes(request.aspectRatio) ? request.aspectRatio : '16:9' }
      if (request.negativePrompt) parameters.negativePrompt = request.negativePrompt
      const response = await http(`${GEMINI_BASE}/models/${model.id}:predictLongRunning`, {
        method: 'POST',
        headers: headers(key, true),
        body: JSON.stringify({ instances: [instance], parameters }),
        timeoutMs: 120000,
      })
      if (!response.ok) throw await geminiError(response, 'Veo did not accept the request.')
      const operation = await response.json()
      const name = String(operation?.name || '')
      if (!OPERATION_NAME.test(name)) throw providerError(CODES.failed, 'Veo did not return a job id.')
      return { requestId: name, operationName: name }
    },

    async poll({ key, http, handle }) {
      if (Array.isArray(handle?.outputs)) return { status: 'succeeded', outputs: handle.outputs, seed: null }
      if (!OPERATION_NAME.test(String(handle?.operationName || ''))) throw providerError(CODES.failed, 'That Veo job id is not valid.')
      const response = await http(`${GEMINI_BASE}/${handle.operationName}`, { headers: headers(key) })
      if (!response.ok) throw await geminiError(response, 'Veo could not report the job status.')
      const operation = await response.json()
      if (!operation?.done) return { status: 'running' }
      if (operation.error) {
        const message = String(operation.error.message || '')
        if (/safety|blocked|prohibited|responsible|guidelines/i.test(message)) {
          throw providerError(CODES.moderation, 'Google blocked this video under its usage policy. Change the prompt or the image and try again.')
        }
        throw providerError(CODES.failed, message ? `Veo: ${message}` : 'Veo could not make that video.')
      }
      const result = operation.response?.generateVideoResponse || {}
      const outputs = (Array.isArray(result.generatedSamples) ? result.generatedSamples : [])
        .map((sample) => sample?.video?.uri)
        .filter(Boolean)
        .map((uri) => ({ type: 'video', url: String(uri), contentType: 'video/mp4' }))
      if (!outputs.length) {
        if (Number(result.raiMediaFilteredCount) > 0) {
          const reason = (result.raiMediaFilteredReasons || []).join(' ').trim()
          throw providerError(CODES.moderation, `Google filtered the video under its usage policy${reason ? `: ${reason}` : '.'} Change the prompt or the image and try again.`)
        }
        throw providerError(CODES.failed, 'Veo finished without a video.')
      }
      return { status: 'succeeded', outputs, seed: null }
    },

    async cancel({ key, http, handle }) {
      if (!OPERATION_NAME.test(String(handle?.operationName || ''))) return { ok: false }
      const response = await http(`${GEMINI_BASE}/${handle.operationName}:cancel`, { method: 'POST', headers: headers(key, true), body: '{}' })
      return { ok: response.ok, status: response.status }
    },

    /**
     * Veo files are served by the API host and need the key; that route
     * redirects to signed storage, which is fetched without it.
     */
    async download({ key, http, output }) {
      if (output?.base64) return Buffer.from(String(output.base64), 'base64')
      const url = String(output?.url || '')
      if (!isGeminiApiUrl(url)) throw providerError(CODES.failed, 'The Gemini API returned an output link Drama Studio will not open.')
      let response = await http(url, { headers: { 'x-goog-api-key': key }, redirect: 'manual', timeoutMs: 300000 })
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers?.get?.('location') || ''
        if (!/^https:\/\//i.test(location)) throw providerError(CODES.failed, 'The Gemini API did not return a download link.')
        response = await http(location, { timeoutMs: 300000 })
      }
      if (!response.ok) throw providerError(CODES.failed, `Downloading the video from Google failed (${response.status}).`, response.status)
      return Buffer.from(await response.arrayBuffer())
    },
  }
}

module.exports = {
  GEMINI_BASE,
  GEMINI_MODELS: MODELS,
  createGeminiAdapter,
  isGeminiApiUrl,
}
