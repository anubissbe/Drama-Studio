'use strict'

/**
 * fal.ai adapter (main process only).
 *
 * Contract: fal's queue API (https://docs.fal.ai/model-endpoints/queue)
 *   POST https://queue.fal.run/{model}                 -> { request_id, status_url, response_url, cancel_url }
 *   GET  {status_url}                                  -> { status: IN_QUEUE | IN_PROGRESS | COMPLETED, queue_position }
 *   GET  {response_url}                                -> the model's output ({ images: [...] } or { video: {...} })
 *   PUT  {cancel_url}                                  -> 202 { status: CANCELLATION_REQUESTED }
 * Auth is `Authorization: Key <key>`. File inputs may be base64 data URIs, so
 * a reference image travels inside the request and needs no upload step.
 * Output files sit on fal's public CDN and are downloaded without the key.
 *
 * Prices are fal's published list prices when this was written. They are an
 * estimate shown before spending; fal bills the real amount.
 */
const { PROVIDER_ERROR_CODES: CODES, providerError, readBody } = require('./providerErrors.cjs')

const FAL_QUEUE_BASE = 'https://queue.fal.run'
const PRICES_CHECKED = '2026-12'
const PROBE_REQUEST_ID = '00000000-0000-0000-0000-000000000000'

const IMAGE_SIZES = Object.freeze({
  '16:9': { preset: 'landscape_16_9', width: 1024, height: 576 },
  '9:16': { preset: 'portrait_16_9', width: 576, height: 1024 },
  '1:1': { preset: 'square_hd', width: 1024, height: 1024 },
})

const roundUsd = (value) => Math.round(Number(value || 0) * 10000) / 10000

function pickDuration(model, requested) {
  const options = model.durations || []
  if (!options.length) return null
  const wanted = Number(requested)
  if (!Number.isFinite(wanted) || wanted <= 0) return options[0]
  return options.reduce((closest, option) => (Math.abs(option - wanted) < Math.abs(closest - wanted) ? option : closest), options[0])
}

function clampCount(value, max = 4) {
  const count = Math.round(Number(value) || 1)
  return Math.max(1, Math.min(max, count))
}

/** fal bills FLUX per megapixel (1024×1024), each image rounded up to a whole one. */
function fluxModel({ id, label, usdPerMegapixel, steps }) {
  return {
    id,
    label,
    kind: 'image',
    needsImage: false,
    acceptsImage: false,
    aspectRatios: Object.keys(IMAGE_SIZES),
    maxCount: 4,
    pricing: { unit: 'megapixel', usd: usdPerMegapixel, checked: PRICES_CHECKED },
    estimate(request) {
      const size = IMAGE_SIZES[request.aspectRatio] || IMAGE_SIZES['16:9']
      const count = clampCount(request.count, this.maxCount)
      const megapixels = Math.max(1, Math.ceil((size.width * size.height) / (1024 * 1024)))
      return {
        usd: roundUsd(usdPerMegapixel * megapixels * count),
        breakdown: `${count} × ${megapixels} MP × $${usdPerMegapixel}/MP`,
      }
    },
    buildInput(request) {
      const size = IMAGE_SIZES[request.aspectRatio] || IMAGE_SIZES['16:9']
      const input = {
        prompt: request.prompt,
        image_size: size.preset,
        num_images: clampCount(request.count, this.maxCount),
        enable_safety_checker: true,
      }
      if (steps) input.num_inference_steps = steps
      if (Number.isInteger(request.seed) && request.seed >= 0) input.seed = request.seed
      return input
    },
  }
}

const MODELS = Object.freeze([
  fluxModel({ id: 'fal-ai/flux/schnell', label: 'FLUX.1 [schnell] — fast stills', usdPerMegapixel: 0.003, steps: 4 }),
  fluxModel({ id: 'fal-ai/flux/dev', label: 'FLUX.1 [dev] — detailed stills', usdPerMegapixel: 0.025 }),
  {
    id: 'fal-ai/kling-video/v2.1/standard/image-to-video',
    label: 'Kling 2.1 Standard — image to video',
    kind: 'video',
    needsImage: true,
    acceptsImage: true,
    durations: [5, 10],
    aspectRatios: [],
    maxCount: 1,
    pricing: { unit: 'clip', usd: 0.25, baseSeconds: 5, perExtraSecond: 0.05, checked: PRICES_CHECKED },
    estimate(request) {
      const seconds = pickDuration(this, request.durationSeconds)
      const usd = 0.25 + Math.max(0, seconds - 5) * 0.05
      return { usd: roundUsd(usd), breakdown: `${seconds}s clip: $0.25 for 5s + $0.05 per extra second` }
    },
    buildInput(request) {
      const input = {
        prompt: request.prompt,
        image_url: `data:${request.image.mimeType};base64,${request.image.base64}`,
        duration: String(pickDuration(this, request.durationSeconds)),
      }
      if (request.negativePrompt) input.negative_prompt = request.negativePrompt
      return input
    },
  },
  {
    id: 'fal-ai/minimax/hailuo-02/standard/text-to-video',
    label: 'Hailuo 02 Standard — text to video',
    kind: 'video',
    needsImage: false,
    acceptsImage: false,
    durations: [6, 10],
    aspectRatios: [],
    maxCount: 1,
    pricing: { unit: 'second', usd: 0.045, checked: PRICES_CHECKED },
    estimate(request) {
      const seconds = pickDuration(this, request.durationSeconds)
      return { usd: roundUsd(seconds * 0.045), breakdown: `${seconds}s × $0.045/s` }
    },
    buildInput(request) {
      return {
        prompt: request.prompt,
        duration: String(pickDuration(this, request.durationSeconds)),
        prompt_optimizer: true,
      }
    },
  },
])

const findModel = (modelId) => MODELS.find((model) => model.id === modelId) || null

/** Only fal's own queue host may receive the key. */
function isFalQueueUrl(value) {
  try {
    const url = new URL(String(value || ''))
    return url.protocol === 'https:' && url.host === 'queue.fal.run'
  } catch {
    return false
  }
}

/** fal's status/result routes live under the app id: the first two path segments. */
function appBase(modelId) {
  return `${FAL_QUEUE_BASE}/${String(modelId).split('/').slice(0, 2).join('/')}`
}

function describeDetail(json, text) {
  const detail = json?.detail
  if (typeof detail === 'string') return detail
  if (Array.isArray(detail) && detail.length) {
    return detail.map((entry) => entry?.msg || entry?.message || entry?.type || '').filter(Boolean).join('; ')
  }
  return String(json?.message || json?.error || text || '').trim()
}

function isModerationDetail(json, text) {
  const haystack = `${JSON.stringify(json?.detail || '')} ${text || ''}`.toLowerCase()
  return /content_policy|content policy|nsfw|safety checker|flagged/.test(haystack)
}

/** fal answer -> plain-words provider error. */
async function falError(response, fallback = 'fal.ai could not run that request.') {
  const { json, text } = await readBody(response)
  const status = response.status
  const detail = describeDetail(json, text)
  if (status === 401) return providerError(CODES.badKey, 'fal.ai rejected the API key. Paste a new key in Settings › Cloud providers.', status)
  if (status === 402 || (status === 403 && /balance|locked|billing|credit/i.test(detail))) {
    return providerError(CODES.noCredit, 'Your fal.ai balance is empty. Add credit at fal.ai/dashboard/billing and try again.', status)
  }
  if (status === 403) return providerError(CODES.badKey, 'fal.ai refused that key for this model. Check the key permissions on fal.ai.', status)
  if (status === 429) return providerError(CODES.rateLimit, 'fal.ai is busy or you hit a rate limit. Wait a minute and try again.', status)
  if (isModerationDetail(json, text)) {
    return providerError(CODES.moderation, 'fal.ai blocked this prompt or image under its content policy. Change the wording or the image and try again.', status)
  }
  if (status === 400 || status === 422) {
    return providerError(CODES.invalidInput, `fal.ai did not accept these settings${detail ? `: ${detail}` : '.'}`, status)
  }
  return providerError(CODES.failed, detail ? `fal.ai: ${detail}` : fallback, status)
}

function normalizeOutputs(model, result) {
  const outputs = []
  const images = Array.isArray(result?.images) ? result.images : (result?.image ? [result.image] : [])
  for (const image of images) {
    if (image?.url) outputs.push({ type: 'image', url: String(image.url), contentType: String(image.content_type || 'image/jpeg') })
  }
  if (result?.video?.url) {
    outputs.push({ type: 'video', url: String(result.video.url), contentType: String(result.video.content_type || 'video/mp4') })
  }
  if (model.kind === 'image' && result?.has_nsfw_concepts?.some?.(Boolean) && outputs.length === 0) {
    throw providerError(CODES.moderation, 'fal.ai withheld the image under its content policy. Change the prompt and try again.')
  }
  return outputs
}

function createFalAdapter() {
  const authHeaders = (key) => ({ Authorization: `Key ${key}`, Accept: 'application/json' })

  return {
    id: 'fal',
    label: 'fal.ai',
    keyUrl: 'https://fal.ai/dashboard/keys',
    billingUrl: 'https://fal.ai/dashboard/billing',
    balanceSupported: false,
    listModels: () => MODELS.map(({ id, label, kind, needsImage, acceptsImage, durations, aspectRatios, maxCount, pricing }) => ({
      id, label, kind, needsImage, acceptsImage, durations: durations || [], aspectRatios: aspectRatios || [], maxCount, pricing,
    })),
    findModel,

    estimateCost(request) {
      const model = findModel(request.modelId)
      if (!model) throw providerError(CODES.invalidInput, 'That fal.ai model is not available here.')
      const { usd, breakdown } = model.estimate(request)
      return { usd, currency: 'USD', breakdown, approximate: true, pricesChecked: model.pricing.checked }
    },

    /** A wrong key answers 401; an unknown request id answers 404 with a good one. */
    async testKey({ key, http }) {
      const response = await http(`${appBase('fal-ai/flux')}/requests/${PROBE_REQUEST_ID}/status`, { headers: authHeaders(key), timeoutMs: 20000 })
      if (response.status === 401) return { ok: false, status: 401, message: 'fal.ai rejected that API key.', rejected: true }
      if (response.status === 403) {
        const { json, text } = await readBody(response)
        const detail = describeDetail(json, text)
        if (/balance|locked|billing|credit/i.test(detail)) {
          return { ok: true, status: 403, message: 'The key works, but your fal.ai balance is empty. Add credit before generating.' }
        }
        return { ok: false, status: 403, message: 'fal.ai refused that key.', rejected: true }
      }
      if (response.status >= 500) return { ok: false, status: response.status, message: `fal.ai answered ${response.status}. Try again in a minute.` }
      return { ok: true, status: response.status, message: 'The key works.', balance: null }
    },

    async submit({ key, http, request }) {
      const model = findModel(request.modelId)
      if (!model) throw providerError(CODES.invalidInput, 'That fal.ai model is not available here.')
      const response = await http(`${FAL_QUEUE_BASE}/${model.id}`, {
        method: 'POST',
        headers: { ...authHeaders(key), 'Content-Type': 'application/json' },
        body: JSON.stringify(model.buildInput(request)),
        timeoutMs: 120000,
      })
      if (!response.ok) throw await falError(response, 'fal.ai did not accept the request.')
      const job = await response.json()
      const requestId = String(job?.request_id || '').trim()
      if (!requestId) throw providerError(CODES.failed, 'fal.ai did not return a request id.')
      const base = `${appBase(model.id)}/requests/${encodeURIComponent(requestId)}`
      return {
        requestId,
        statusUrl: isFalQueueUrl(job.status_url) ? job.status_url : `${base}/status`,
        responseUrl: isFalQueueUrl(job.response_url) ? job.response_url : base,
        cancelUrl: isFalQueueUrl(job.cancel_url) ? job.cancel_url : `${base}/cancel`,
      }
    },

    async poll({ key, http, request, handle }) {
      const model = findModel(request.modelId)
      const response = await http(handle.statusUrl, { headers: authHeaders(key) })
      if (!response.ok) throw await falError(response, 'fal.ai could not report the job status.')
      const status = await response.json()
      const state = String(status?.status || '').toUpperCase()
      if (state === 'IN_QUEUE') return { status: 'queued', queuePosition: Number.isFinite(status?.queue_position) ? status.queue_position : null }
      if (state === 'IN_PROGRESS') return { status: 'running' }
      if (state !== 'COMPLETED') return { status: 'running' }
      // COMPLETED covers failures too; the result route carries the reason.
      const result = await http(handle.responseUrl, { headers: authHeaders(key), timeoutMs: 60000 })
      if (!result.ok) throw await falError(result, 'fal.ai finished, but the job failed.')
      const payload = await result.json()
      const outputs = normalizeOutputs(model, payload)
      if (!outputs.length) throw providerError(CODES.failed, 'fal.ai finished without a picture or video.')
      return { status: 'succeeded', outputs, seed: Number.isFinite(payload?.seed) ? payload.seed : null }
    },

    async cancel({ key, http, handle }) {
      if (!handle?.cancelUrl) return { ok: false }
      const response = await http(handle.cancelUrl, { method: 'PUT', headers: authHeaders(key) })
      return { ok: response.ok || response.status === 202, status: response.status }
    },

    /** Output files are public CDN links; the key is not sent with them. */
    async download({ http, output }) {
      const url = String(output?.url || '')
      if (!/^https:\/\//i.test(url)) throw providerError(CODES.failed, 'fal.ai returned an output link Drama Studio will not open.')
      const response = await http(url, { timeoutMs: 300000 })
      if (!response.ok) throw providerError(CODES.failed, `Downloading the result from fal.ai failed (${response.status}).`, response.status)
      return Buffer.from(await response.arrayBuffer())
    },
  }
}

module.exports = {
  FAL_QUEUE_BASE,
  FAL_MODELS: MODELS,
  createFalAdapter,
  isFalQueueUrl,
}
