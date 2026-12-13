'use strict'

/**
 * MCP `queue_prompt_generation_batch` with `route: "direct"` (main process).
 *
 * Plans a batch for the direct cloud providers (your own fal.ai / Gemini API
 * keys) and prices every job with the gateway's estimate. The approval rule is
 * the same as for every other queue tool, plus a spending check:
 *   - previewOnly (the default) returns the plan and the total price only;
 *   - applying needs previewOnly: false AND confirmedCostUsd of at least that
 *     total, i.e. the agent showed the person the price and they said yes.
 * Runs happen in the window (src/services/directGeneration.js) so results
 * import into the open project; the key never leaves the main process.
 */
const MAX_DIRECT_JOBS = 8
const COST_TOLERANCE_USD = 0.00001

const asText = (value) => String(value ?? '').trim()

function promptEntries(args) {
  const entries = []
  if (Array.isArray(args.jobs) && args.jobs.length) {
    for (const job of args.jobs) entries.push({ ...(job && typeof job === 'object' ? job : {}) })
    return entries
  }
  const prompts = Array.isArray(args.prompts) && args.prompts.length ? args.prompts : (args.prompt ? [args.prompt] : [])
  for (const item of prompts) {
    if (typeof item === 'string') entries.push({ prompt: item })
    else if (item && typeof item === 'object') entries.push({ prompt: item.prompt || item.text, negativePrompt: item.negativePrompt, label: item.label })
  }
  return entries
}

/**
 * @param {object} snapshot MCP project snapshot (assets are checked here)
 * @param {object} args tool arguments
 * @param {{ describe: () => Promise<object>, estimate: (input: object) => Promise<object> }} providers
 * @returns {Promise<{ error?: string, jobs?: object[], totalEstimatedUsd?: number, missingKeys?: string[] }>}
 */
async function resolveDirectGenerationBatchPlan(snapshot, args = {}, providers) {
  if (!providers?.describe || !providers?.estimate) {
    return { error: 'Direct cloud providers are not available in this build of Drama Studio.' }
  }
  const catalog = await providers.describe()
  const known = new Map()
  for (const provider of catalog?.providers || []) {
    for (const model of provider.models || []) known.set(`${provider.id}::${model.id}`, { provider, model })
  }
  const entries = promptEntries(args)
  if (!entries.length) return { error: 'Give a prompt (prompt, prompts or jobs[].prompt) for the direct generation.' }
  if (entries.length > MAX_DIRECT_JOBS) return { error: `Plan at most ${MAX_DIRECT_JOBS} direct jobs at once.` }

  const assets = Array.isArray(snapshot?.assets) ? snapshot.assets : []
  const jobs = []
  const missingKeys = new Set()
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]
    const providerId = asText(entry.providerId || args.providerId)
    const modelId = asText(entry.modelId || args.modelId)
    const match = known.get(`${providerId}::${modelId}`)
    if (!match) {
      const options = [...known.keys()].map((key) => key.replace('::', ' / ')).join(', ')
      return { error: `Job ${index + 1}: choose providerId and modelId from: ${options}.` }
    }
    const prompt = asText(entry.prompt || entry.text)
    if (!prompt) return { error: `Job ${index + 1} has no prompt.` }
    const imageAssetId = asText(entry.imageAssetId || entry.assetFieldIds?.image || args.imageAssetId)
    if (imageAssetId) {
      const asset = assets.find((candidate) => candidate?.id === imageAssetId)
      if (!asset || asset.type !== 'image') return { error: `Job ${index + 1}: "${imageAssetId}" is not an image asset in this project.` }
      if (!match.model.acceptsImage) return { error: `Job ${index + 1}: ${match.model.label} does not take a reference image.` }
    } else if (match.model.needsImage) {
      return { error: `Job ${index + 1}: ${match.model.label} needs a reference image. Pass imageAssetId with an image asset id.` }
    }
    if (!match.provider.hasKey) missingKeys.add(match.provider.label)
    const request = {
      providerId,
      modelId,
      durationSeconds: Number(entry.durationSeconds ?? entry.duration ?? args.durationSeconds ?? args.duration) || null,
      aspectRatio: asText(entry.aspectRatio || args.aspectRatio) || '16:9',
      count: Number(entry.count ?? args.count) || 1,
    }
    const estimate = await providers.estimate(request)
    jobs.push({
      ...request,
      modelLabel: match.model.label,
      kind: match.model.kind,
      providerLabel: match.provider.label,
      prompt,
      negativePrompt: asText(entry.negativePrompt || args.negativePrompt),
      imageAssetId: imageAssetId || null,
      seed: Number.isInteger(entry.seed) ? entry.seed : null,
      folderId: asText(entry.folderId || args.folderId || args.outputFolderId) || null,
      estimatedUsd: Number(estimate?.usd) || 0,
      estimateBreakdown: asText(estimate?.breakdown),
    })
  }
  const totalEstimatedUsd = Math.round(jobs.reduce((sum, job) => sum + job.estimatedUsd, 0) * 10000) / 10000
  return { jobs, totalEstimatedUsd, missingKeys: [...missingKeys] }
}

/** Has the caller confirmed at least the planned total? */
function isDirectSpendConfirmed(args, totalEstimatedUsd) {
  const confirmed = Number(args?.confirmedCostUsd)
  return Number.isFinite(confirmed) && confirmed + COST_TOLERANCE_USD >= Number(totalEstimatedUsd || 0)
}

module.exports = {
  MAX_DIRECT_JOBS,
  isDirectSpendConfirmed,
  resolveDirectGenerationBatchPlan,
}
