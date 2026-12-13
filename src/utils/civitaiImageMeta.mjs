/**
 * CivitAI example images: the generation data behind a model's showcase
 * (docs/CIVITAI_INTEGRATION.md §9 Phase 2). Shared by the renderer and the
 * Electron main process (electron/civitaiBrowser.cjs).
 *
 * Pure: no DOM, no Node, no network. The API facts below were probed live on
 * 2026-12-13 and are the contract the tests pin with recorded fixtures:
 *
 *  - `GET /api/v1/images/{id}` is a 404 — there is no single-image route.
 *    One image is `GET /api/v1/images?imageId={id}`.
 *  - `meta` is `null` on every item unless `withMeta=true` is sent.
 *  - The meta comes in two shapes: flat (`meta.prompt`, list queries) and
 *    nested (`meta.meta.prompt` with `meta.id`, the `imageId` query).
 *  - Images made in ComfyUI carry `meta.comfy`: a JSON *string* with
 *    `{ prompt: <API graph>, workflow: <UI graph> }` (sometimes only one).
 *    `meta.workflow` is something else — CivitAI's own generator writes
 *    `"txt2img"` there — so it is never read as a ComfyUI graph.
 *  - Version images inside `/api/v1/models/{id}` carry `hasMeta` but no `id`;
 *    the creator's showcase comes back with ids and meta from
 *    `/api/v1/images?modelVersionId={v}&username={creator}&withMeta=true`,
 *    and the two match on the GUID in the image URL.
 *  - `nsfw` takes a level (`None` … `X`); `nsfwLevel` on items is a string.
 */

import { CIVITAI_API_BASE, readCivitaiError } from './civitaiModels.mjs'

export const CIVITAI_IMAGES_PAGE_LIMIT = 24
const MAX_PROMPT_TEXT = 20000
const NSFW_LEVELS = new Set(['None', 'Soft', 'Mature', 'X'])
const IMAGE_GUID_PATTERN = /\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\//i

const cleanString = (value, maxLength = 2000) => String(value === undefined || value === null ? '' : value).trim().slice(0, maxLength)

const positiveId = (value) => {
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 0
}

const finiteNumber = (value) => {
  const parsed = Number(value)
  return value !== null && value !== '' && Number.isFinite(parsed) ? parsed : null
}

const isPlainObject = (value) => Boolean(value && typeof value === 'object' && !Array.isArray(value))

/** The GUID CivitAI uses in every image URL; '' when the URL has none. */
export function civitaiImageGuid(url) {
  const match = IMAGE_GUID_PATTERN.exec(String(url || ''))
  return match ? match[1].toLowerCase() : ''
}

/**
 * `GET /api/v1/images` with the meta switched on. Either one image
 * (`imageId`) or a version's examples (`modelVersionId`, optionally only the
 * creator's own showcase through `username`). Returns '' when neither id is valid.
 */
export function civitaiImagesUrl({ imageId = 0, modelVersionId = 0, username = '', nsfw = false, limit = CIVITAI_IMAGES_PAGE_LIMIT, cursor = '' } = {}) {
  const search = new URLSearchParams()
  const image = positiveId(imageId)
  const version = positiveId(modelVersionId)
  if (image) {
    search.set('imageId', String(image))
  } else if (version) {
    search.set('modelVersionId', String(version))
    const user = cleanString(username, 100)
    if (user) search.set('username', user)
    const size = Math.min(100, Math.max(1, Math.trunc(Number(limit)) || CIVITAI_IMAGES_PAGE_LIMIT))
    search.set('limit', String(size))
    const next = cleanString(cursor, 500)
    if (next) search.set('cursor', next)
  } else {
    return ''
  }
  search.set('withMeta', 'true')
  search.set('nsfw', nsfw === true ? 'X' : 'None')
  return `${CIVITAI_API_BASE}/images?${search.toString()}`
}

/** The generation data of one `/images` item, whichever shape it came in; null when none. */
export function readCivitaiImageMeta(item) {
  const meta = isPlainObject(item) ? item.meta : null
  if (!isPlainObject(meta)) return null
  if (isPlainObject(meta.meta)) return meta.meta
  return Object.keys(meta).length ? meta : null
}

/** A ComfyUI UI-format graph (what "Save" writes and ComfyUI loads). */
export function isComfyUiGraph(value) {
  return isPlainObject(value) && Array.isArray(value.nodes) && value.nodes.length > 0
}

/** A ComfyUI API-format graph (`{ "3": { class_type, inputs } }`). */
export function isComfyApiGraph(value) {
  if (!isPlainObject(value)) return false
  const entries = Object.values(value)
  return entries.length > 0 && entries.some((entry) => isPlainObject(entry) && typeof entry.class_type === 'string')
}

/**
 * `meta.comfy` → `{ workflow, apiPrompt }`, each null when missing or broken.
 * The field is a JSON string on live data; an object is accepted too.
 */
export function parseCivitaiComfyMeta(meta) {
  const empty = { workflow: null, apiPrompt: null }
  const raw = isPlainObject(meta) ? meta.comfy : null
  if (!raw) return empty
  let parsed = raw
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw)
    } catch {
      return empty
    }
  }
  if (!isPlainObject(parsed)) return empty
  return {
    workflow: isComfyUiGraph(parsed.workflow) ? parsed.workflow : null,
    apiPrompt: isComfyApiGraph(parsed.prompt) ? parsed.prompt : null,
  }
}

const PROMPT_INPUT_KEYS = ['text', 'prompt', 'text_g', 'text_l', 'string', 'value']
const MAX_PROMPT_HOPS = 4

/**
 * The positive prompt of an API graph, for ComfyUI images that did not also
 * write `meta.prompt`. Only what the graph proves is read: from a sampler's
 * `positive` input, follow links (a few hops, through primitive/text nodes) to
 * the first literal text. A prompt loaded from a file, built by a custom node
 * or shared with the negative side gives '' — no guessing, since a wrong
 * "prompt" (often the negative one) is worse than none.
 */
export function civitaiPromptFromApiGraph(apiPrompt) {
  if (!isPlainObject(apiPrompt)) return ''
  const nodes = Object.entries(apiPrompt).filter(([, node]) => isPlainObject(node) && isPlainObject(node.inputs))
  const linkTarget = (value) => (Array.isArray(value) && value.length >= 1 ? String(value[0]) : '')
  const negativeIds = new Set(nodes.map(([, node]) => linkTarget(node.inputs.negative)).filter(Boolean))

  const literalText = (startId) => {
    let id = startId
    for (let hop = 0; hop < MAX_PROMPT_HOPS && id; hop += 1) {
      if (negativeIds.has(id)) return ''
      const node = apiPrompt[id]
      if (!isPlainObject(node) || !isPlainObject(node.inputs)) return ''
      let next = ''
      for (const key of PROMPT_INPUT_KEYS) {
        const value = node.inputs[key]
        if (typeof value === 'string' && value.trim()) return value.trim()
        if (!next) next = linkTarget(value)
      }
      id = next
    }
    return ''
  }

  for (const [, node] of nodes) {
    if (!/sampler/i.test(String(node.class_type || ''))) continue
    const positive = linkTarget(node.inputs.positive)
    const text = positive ? literalText(positive) : ''
    if (text) return text.slice(0, MAX_PROMPT_TEXT)
  }
  return ''
}

/**
 * One `/images` item → what the browser shows and reuses. The full workflow
 * graph is only kept with `includeWorkflow` (the one-image call); list pages
 * carry `hasWorkflow` so a page of examples never ships megabytes of graphs.
 */
export function normalizeCivitaiImageMeta(item, { includeWorkflow = false } = {}) {
  const raw = isPlainObject(item) ? item : {}
  const meta = readCivitaiImageMeta(raw) || {}
  const comfy = parseCivitaiComfyMeta(meta)
  const promptText = cleanString(meta.prompt, MAX_PROMPT_TEXT) || civitaiPromptFromApiGraph(comfy.apiPrompt)
  const nsfwLevel = cleanString(raw.nsfwLevel, 20)
  const image = {
    id: positiveId(raw.id),
    guid: civitaiImageGuid(raw.url),
    url: cleanString(raw.url, 1000),
    type: cleanString(raw.type, 20) || 'image',
    width: positiveId(raw.width),
    height: positiveId(raw.height),
    nsfwLevel: NSFW_LEVELS.has(nsfwLevel) ? nsfwLevel : (raw.nsfw === true ? 'Mature' : 'None'),
    username: cleanString(raw.username, 100),
    baseModel: cleanString(raw.baseModel, 80),
    prompt: promptText,
    negativePrompt: cleanString(meta.negativePrompt, MAX_PROMPT_TEXT),
    seed: finiteNumber(meta.seed),
    steps: finiteNumber(meta.steps),
    cfgScale: finiteNumber(meta.cfgScale),
    sampler: cleanString(meta.sampler, 60),
    model: cleanString(meta.Model, 200),
    hasPrompt: Boolean(promptText),
    hasWorkflow: Boolean(comfy.workflow),
  }
  if (includeWorkflow) image.workflow = comfy.workflow
  return image
}

/**
 * One page of `/images` → `{ images, nextCursor }`. Items with nothing to
 * reuse (no prompt, no workflow) are dropped. Throws CivitAI's own error.
 */
export function normalizeCivitaiImagePage(payload, { includeWorkflow = false } = {}) {
  const error = readCivitaiError(payload, 200)
  if (error) {
    const thrown = new Error(error.message)
    thrown.code = error.name
    throw thrown
  }
  const items = Array.isArray(payload?.items) ? payload.items : []
  return {
    images: items
      .map((item) => normalizeCivitaiImageMeta(item, { includeWorkflow }))
      .filter((image) => image.id && image.url && (image.hasPrompt || image.hasWorkflow)),
    nextCursor: cleanString(payload?.metadata?.nextCursor, 500),
  }
}

/** Whether a version's showcase has any image with generation data to reuse. */
export function civitaiVersionHasMeta(version) {
  return Array.isArray(version?.images) && version.images.some((image) => image?.hasMeta === true)
}

/**
 * Keep the examples that belong to the version's own showcase when they can be
 * matched by URL GUID; when none match (a renamed creator, an empty showcase)
 * the creator's examples are still the best data we have, so all are kept.
 */
export function matchCivitaiShowcase(versionImages, examples) {
  const list = Array.isArray(examples) ? examples : []
  const guids = new Set((Array.isArray(versionImages) ? versionImages : []).map((image) => civitaiImageGuid(image?.url)).filter(Boolean))
  if (!guids.size) return list
  const matched = list.filter((image) => guids.has(image.guid))
  return matched.length ? matched : list
}

/** The prompt-library draft for "Use prompt": the user still reviews and saves it. */
export function civitaiPromptDraft(image) {
  const text = cleanString(image?.prompt, MAX_PROMPT_TEXT)
  if (!text) return null
  return { draftText: text, draftCategory: 'shot' }
}

/** Name and title for an imported example workflow (`buildMcpImportTemplate` input). */
export function civitaiWorkflowImportNames({ image = {}, modelName = '' } = {}) {
  const id = positiveId(image?.id)
  const model = cleanString(modelName, 80)
  return {
    name: `civitai-image-${id || 'workflow'}`,
    title: model ? `${model} (example ${id || ''})`.replace(' )', ')') : `CivitAI example ${id || ''}`.trim(),
    sourceUrl: id ? `https://civitai.com/images/${id}` : '',
  }
}
