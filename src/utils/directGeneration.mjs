/**
 * Direct provider generation ("bring your own key"), pure helpers.
 *
 * The main process (electron/providerGateway.cjs) owns keys, requests and
 * downloads. These helpers decide what the renderer shows and where results
 * land: monitor status per progress phase, the Assets › Generated › <type> ›
 * <model> folder path, asset names, price text and the defaults per model.
 */

export const DIRECT_ROUTE_ID = 'direct'

/** window event: { detail: { section } } opens Settings on that section (App.jsx). */
export const OPEN_SETTINGS_EVENT = 'drama-studio-open-settings'

/** window event: a provider key was saved or removed (Settings › Cloud providers). */
export const PROVIDER_KEYS_CHANGED_EVENT = 'drama-studio-provider-keys-changed'

/** Progress phase from main -> generation monitor status. */
const PHASE_TO_STATUS = Object.freeze({
  submitting: 'uploading',
  queued: 'queued',
  running: 'running',
  downloading: 'saving',
  importing: 'saving',
  done: 'done',
  failed: 'error',
  canceled: 'error',
})

export function monitorStatusForPhase(phase) {
  return PHASE_TO_STATUS[String(phase || '')] || 'running'
}

/** A rough progress bar: providers rarely report percentages. */
export function monitorProgressForPhase(phase) {
  switch (String(phase || '')) {
    case 'submitting': return 5
    case 'queued': return 10
    case 'running': return 40
    case 'downloading': return 85
    case 'importing': return 95
    case 'done': return 100
    default: return 0
  }
}

export function sanitizeFolderSegment(value, fallback = 'Model') {
  const cleaned = String(value || '')
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned || fallback
}

/** Assets › Generated › Images|Videos › <model name>, like the Local/Cloud routes. */
export function directGeneratedFolderPath(kind, modelLabel) {
  const typeFolder = kind === 'video' ? 'Videos' : kind === 'audio' ? 'Audio' : 'Images'
  // Labels read "Model — what it does"; the folder keeps the model part.
  const modelName = String(modelLabel || '').split(' — ')[0]
  return ['Generated', typeFolder, sanitizeFolderSegment(modelName)]
}

/** fileSystem.importAsset category for an output type. */
export function importCategoryForOutput(type) {
  if (type === 'video') return 'video'
  if (type === 'audio') return 'audio'
  return 'images'
}

export function buildDirectAssetName(prompt, index = 0, total = 1) {
  const words = String(prompt || '').trim().split(/\s+/).filter(Boolean).slice(0, 6).join(' ')
  const base = sanitizeFolderSegment(words, 'Direct generation').slice(0, 48)
  return total > 1 ? `${base} (${index + 1})` : base
}

/** "$0.25", "$3.20", or "under $0.01". */
export function formatUsd(usd) {
  const value = Number(usd)
  if (!Number.isFinite(value) || value <= 0) return '$0.00'
  if (value < 0.01) return 'under $0.01'
  return `$${value.toFixed(2)}`
}

/**
 * A price estimate in running text: "about $0.25", or "under $0.01" (never
 * "about under $0.01").
 */
export function formatUsdEstimate(usd) {
  const text = formatUsd(usd)
  return text.startsWith('under ') ? text : `about ${text}`
}

/**
 * "fal.ai API key", "Google Gemini API key": a provider whose name already
 * ends in "API" does not get a second one. Mirrors electron/providerGateway.cjs.
 */
export function providerKeyName(label) {
  const name = String(label || '').trim() || 'provider'
  return /\bAPI$/i.test(name) ? `${name} key` : `${name} API key`
}

/**
 * What Settings › Cloud providers says after Save, which checks the key with
 * the same cheap probe as Test: a wrong key is caught here, not at Generate.
 * `result` is testDirectProviderKey's `{ ok, message }`.
 */
export function savedKeyCheckNotice(result) {
  const detail = keyCheckDetail(result?.message)
  const keyState = providerKeyState(result)
  if (result?.ok === true) {
    return { tone: 'ok', keyState, text: detail && detail !== 'The key works.' ? `Key saved and checked. ${detail}` : 'Key saved and checked: it works.' }
  }
  if (keyState === 'rejected') {
    // One instruction, not "go to Settings" on the Settings page.
    return { tone: 'error', keyState, text: `Key saved, but it does not work${detail ? `: ${detail}` : '.'} Paste the right key and save again.` }
  }
  return {
    tone: 'error',
    keyState,
    text: `Key saved, but it could not be checked${detail ? `: ${detail}` : '.'} Use Test once the provider answers again.`,
  }
}

/**
 * Provider messages end with "Paste a new key in Settings › Cloud providers."
 * for Generate › Direct; on that Settings page the pointer is noise.
 */
export function keyCheckDetail(message) {
  return String(message || '')
    .replace(/\s*Paste a new key in Settings › Cloud providers\.?/g, '')
    .trim()
}

/**
 * The key badge after Save or Test: `'ok'` (works), `'rejected'` (the
 * provider refused the key itself) or `'unchecked'` (outage, network).
 */
export function providerKeyState(result) {
  if (result?.ok === true) return 'ok'
  return result?.rejected === true ? 'rejected' : 'unchecked'
}

/** Sensible starting values for a model's fields. */
export function defaultsForModel(model) {
  const durations = Array.isArray(model?.durations) ? model.durations : []
  const ratios = Array.isArray(model?.aspectRatios) ? model.aspectRatios : []
  return {
    durationSeconds: durations.length ? durations[0] : null,
    aspectRatio: ratios.includes('16:9') ? '16:9' : (ratios[0] || '16:9'),
    count: 1,
  }
}

/** Every model across providers, tagged with its provider, keyed for a <select>. */
export function flattenProviderModels(providers = []) {
  const options = []
  for (const provider of Array.isArray(providers) ? providers : []) {
    for (const model of Array.isArray(provider?.models) ? provider.models : []) {
      options.push({
        key: `${provider.id}::${model.id}`,
        providerId: provider.id,
        providerLabel: provider.label,
        hasKey: Boolean(provider.hasKey),
        ...model,
      })
    }
  }
  return options
}

export function parseModelKey(key) {
  const [providerId, ...rest] = String(key || '').split('::')
  return { providerId, modelId: rest.join('::') }
}

/**
 * What blocks the Generate button, in plain words, or '' when ready. The
 * confirm-before-spending step comes after this.
 */
export function directRunBlocker({ model, hasKey, prompt, hasImage, estimate }) {
  if (!model) return 'Choose a model.'
  if (!hasKey) return `Add your ${providerKeyName(model.providerLabel)} in Settings › Cloud providers.`
  if (!String(prompt || '').trim()) return 'Write a prompt.'
  if (model.needsImage && !hasImage) return 'Choose a reference image.'
  if (!estimate || !Number.isFinite(Number(estimate.usd))) return 'Waiting for the price estimate.'
  return ''
}

/**
 * The provenance record kept on the asset itself (project file), from the
 * sidecar main wrote next to the download.
 */
export function assetProvenanceFromOutput(output = {}, result = {}) {
  const sidecar = output?.provenance && typeof output.provenance === 'object' ? output.provenance : {}
  return {
    source: 'direct-provider',
    provider: String(sidecar.provider || result.providerId || ''),
    model: String(sidecar.model || result.modelId || ''),
    modelLabel: String(sidecar.modelLabel || result.modelLabel || ''),
    prompt: String(sidecar.prompt || ''),
    seed: sidecar.seed ?? result.seed ?? null,
    estimatedCostUsd: Number(sidecar?.cost?.estimatedUsd ?? result.estimatedUsd) || 0,
    requestId: String(sidecar.requestId || result.requestId || ''),
    jobId: String(sidecar.jobId || result.jobId || ''),
    createdAt: String(sidecar.createdAt || new Date().toISOString()),
  }
}

export function newDirectJobId() {
  const random = Math.random().toString(36).slice(2, 10)
  return `direct_${Date.now().toString(36)}_${random}`
}
