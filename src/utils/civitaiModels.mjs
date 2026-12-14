/**
 * CivitAI browse and install helpers, shared by the renderer (browser modal)
 * and the Electron main process (electron/civitaiBrowser.cjs).
 *
 * Pure: no DOM, no Node, no network. Everything here mirrors the API contract
 * verified live in docs/CIVITAI_INTEGRATION.md §2: `types` is case-sensitive
 * and uppercase, error bodies are JSON with HTTP 400, `sort` only accepts the
 * listed values, search uses an opaque `metadata.nextCursor`, and the download
 * path segment is the model VERSION id with `?fileId=` spelled out.
 */

export const CIVITAI_WEB_ORIGIN = 'https://civitai.com'
export const CIVITAI_API_BASE = `${CIVITAI_WEB_ORIGIN}/api/v1`
export const CIVITAI_DOWNLOAD_PATH = '/api/download/models'
export const CIVITAI_IMAGE_HOST = 'image.civitai.com'

/** Every value `GET /api/v1/models?types=` accepts (from /api/v1/enums). */
export const CIVITAI_MODEL_TYPES = Object.freeze([
  'Checkpoint', 'TextualInversion', 'Hypernetwork', 'AestheticGradient', 'LORA', 'LoCon', 'DoRA',
  'Controlnet', 'Upscaler', 'MotionModule', 'VAE', 'TextEncoder', 'UNet', 'CLIPVision', 'Poses',
  'Wildcards', 'Workflows', 'ComfyWorkflows', 'Detection', 'VisionLanguage', 'CLIP', 'LLM', 'Other',
])

export const CIVITAI_SORT_VALUES = Object.freeze([
  'Highest Rated', 'Most Downloaded', 'Most Liked', 'Most Discussed', 'Most Collected', 'Most Images',
  'Newest', 'Oldest',
])

export const CIVITAI_PERIOD_VALUES = Object.freeze(['AllTime', 'Year', 'Month', 'Week', 'Day'])

/** Model types that carry a ComfyUI workflow instead of weights. */
export const CIVITAI_WORKFLOW_TYPES = Object.freeze(['Workflows', 'ComfyWorkflows'])

/**
 * ComfyUI keeps imported workflows outside the models tree:
 * `<comfyRoot>/user/default/workflows`. The installer joins this itself; the
 * renderer only shows it.
 */
export const CIVITAI_WORKFLOWS_SUBDIR = 'user/default/workflows'

/**
 * CivitAI model type → ComfyUI models subfolder. Types without a natural home
 * return '' (the models root) and the user can pick a folder per install.
 */
export const CIVITAI_TARGET_SUBDIRS = Object.freeze({
  Checkpoint: 'checkpoints',
  LORA: 'loras',
  LoCon: 'loras',
  DoRA: 'loras',
  TextualInversion: 'embeddings',
  VAE: 'vae',
  Controlnet: 'controlnet',
  Upscaler: 'ESRGAN',
})

/** Curated filter chips: a dozen families instead of the whole enum. */
export const CIVITAI_TYPE_CHIPS = Object.freeze([
  { id: 'Checkpoint', label: 'Checkpoints', types: ['Checkpoint'] },
  { id: 'LORA', label: 'LoRAs', types: ['LORA', 'LoCon', 'DoRA'] },
  { id: 'Workflows', label: 'Workflows', types: ['Workflows', 'ComfyWorkflows'] },
  { id: 'VAE', label: 'VAE', types: ['VAE'] },
  { id: 'Controlnet', label: 'ControlNet', types: ['Controlnet'] },
  { id: 'Upscaler', label: 'Upscalers', types: ['Upscaler'] },
  { id: 'TextualInversion', label: 'Embeddings', types: ['TextualInversion'] },
])

/** Used when /api/v1/enums cannot be reached (offline, region block). */
export const CIVITAI_FALLBACK_BASE_MODELS = Object.freeze([
  'Illustrious', 'NoobAI', 'Pony', 'SD 1.4', 'SD 1.5', 'SD 2.0', 'SD 2.1', 'SDXL 0.9', 'SDXL 1.0',
  'SD 3', 'SD 3.5', 'SD 3.5 Large', 'SD 3.5 Medium', 'Flux.1 D', 'Flux.1 S', 'Flux.1 Krea',
  'Wan Video', 'Hunyuan Video', 'HiDream', 'Chroma', 'Qwen Image', 'Other',
])

const NSFW_LEVEL_ORDER = ['None', 'Soft', 'Mature', 'X']

const toArray = (value) => (Array.isArray(value) ? value : value === undefined || value === null || value === '' ? [] : [value])

const cleanString = (value, maxLength = 2000) => String(value === undefined || value === null ? '' : value).trim().slice(0, maxLength)

/** Canonical model type for a user- or API-supplied value, or '' when unknown. */
export function normalizeCivitaiType(value) {
  const raw = cleanString(value, 64)
  if (!raw) return ''
  if (CIVITAI_MODEL_TYPES.includes(raw)) return raw
  const lowered = raw.toLowerCase()
  return CIVITAI_MODEL_TYPES.find((type) => type.toLowerCase() === lowered) || ''
}

export function isCivitaiWorkflowType(type) {
  return CIVITAI_WORKFLOW_TYPES.includes(normalizeCivitaiType(type))
}

/** Models subfolder for a CivitAI type; '' means the models root. */
export function civitaiTargetSubdir(type) {
  return CIVITAI_TARGET_SUBDIRS[normalizeCivitaiType(type)] || ''
}

const clampInt = (value, fallback, min, max) => {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(parsed)))
}

/**
 * Query string for `GET /api/v1/models`. Unknown sort/period/type values are
 * dropped instead of sent: the API answers 400 for `sort=Top Rated`, and a
 * dropped filter still returns a usable page.
 */
export function buildCivitaiModelsQuery(params = {}) {
  const search = new URLSearchParams()
  for (const type of toArray(params.types).map(normalizeCivitaiType)) {
    if (type) search.append('types', type)
  }
  for (const baseModel of toArray(params.baseModels).map((value) => cleanString(value, 80))) {
    if (baseModel) search.append('baseModels', baseModel)
  }

  const query = cleanString(params.query, 200)
  if (query) search.set('query', query)

  const sort = cleanString(params.sort, 40)
  search.set('sort', CIVITAI_SORT_VALUES.includes(sort) ? sort : CIVITAI_SORT_VALUES[0])

  const period = cleanString(params.period, 20)
  if (CIVITAI_PERIOD_VALUES.includes(period)) search.set('period', period)

  if (params.nsfw === true) search.set('nsfw', 'true')
  // The signed-in user's own CivitAI favorites; main only answers it with a token.
  if (params.favorites === true) search.set('favorites', 'true')

  // `query=` requires cursor pagination; a page number would be ignored.
  const cursor = cleanString(params.cursor, 500)
  if (cursor) {
    search.set('cursor', cursor)
  } else if (!query) {
    const page = clampInt(params.page, 0, 0, 1000)
    if (page > 0) search.set('page', String(page))
  }

  const limit = Number(params.limit)
  search.set('limit', String(Number.isFinite(limit) && limit > 0 ? Math.min(100, Math.trunc(limit)) : 24))
  if (params.primaryFileOnly !== false) search.set('primaryFileOnly', 'true')
  return search.toString()
}

/** Absolute models list URL for a parameter object. */
export function civitaiModelsUrl(params = {}) {
  return `${CIVITAI_API_BASE}/models?${buildCivitaiModelsQuery(params)}`
}

/**
 * Detect CivitAI's JSON error body. A bad request arrives as HTTP 400 with
 * `{ error: { name: 'ZodError', … } }`; reading it as an empty page is what the
 * design doc warns about.
 */
export function readCivitaiError(payload, status = 0) {
  const status_ = Number(status) || 0
  const fallback = `CivitAI refused the request (HTTP ${status_}).`
  const error = payload && typeof payload === 'object' ? payload.error : null
  if (error && typeof error === 'object') {
    const name = cleanString(error.name, 80) || 'Error'
    const issues = Array.isArray(error.issues) ? error.issues : []
    const issue = cleanString(issues.find((entry) => entry && typeof entry.message === 'string')?.message, 300)
    // Zod's `message` is a JSON dump of the failing schema; anything that long
    // or multi-line is useless in the UI, so keep the error name and say nothing else.
    const raw = cleanString(error.message, 300).replace(/\s+/g, ' ')
    const message = issue || (raw && raw.length <= 160 ? raw : '') || fallback
    return { name, message }
  }
  if (typeof error === 'string' && error.trim()) return { name: 'Error', message: cleanString(error, 300) }
  if (status_ >= 400) return { name: `HTTP ${status_}`, message: fallback }
  return null
}

const positiveId = (value) => {
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 0
}

/** Real kilobytes → bytes, the unit `files[].sizeKB` uses. */
export function civitaiSizeBytes(sizeKB) {
  const parsed = Number(sizeKB)
  if (!Number.isFinite(parsed) || parsed <= 0) return 0
  return Math.round(parsed * 1024)
}

export function formatCivitaiSize(bytes) {
  const value = Number(bytes)
  if (!Number.isFinite(value) || value <= 0) return ''
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let size = value
  let unit = 0
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024
    unit += 1
  }
  return `${size >= 100 || unit === 0 ? Math.round(size) : size.toFixed(1)} ${units[unit]}`
}

/** The URL the installer must build itself: version id in the path, file id in the query. */
export function civitaiDownloadUrl(versionId, fileId) {
  const version = positiveId(versionId)
  const file = positiveId(fileId)
  if (!version) throw new Error('A CivitAI model version id is required for the download link.')
  const query = file ? `?fileId=${file}` : ''
  return `${CIVITAI_WEB_ORIGIN}${CIVITAI_DOWNLOAD_PATH}/${version}${query}`
}

/** Parse a CivitAI download link back into ids, or null when it is not one. */
export function parseCivitaiDownloadUrl(url) {
  let parsed = null
  try {
    parsed = new URL(String(url || '').trim())
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:') return null
  if (parsed.hostname.toLowerCase() !== 'civitai.com') return null
  const match = parsed.pathname.match(/^\/api\/download\/models\/(\d+)\/?$/)
  if (!match) return null
  const versionId = positiveId(match[1])
  if (!versionId) return null
  return { versionId, fileId: positiveId(parsed.searchParams.get('fileId')) }
}

/**
 * Host allowlist for every CivitAI request. API and downloads live on
 * civitai.com; cover images come from image.civitai.com.
 */
export function isAllowedCivitaiUrl(url, { allowImageHost = false } = {}) {
  let parsed = null
  try {
    parsed = new URL(String(url || '').trim())
  } catch {
    return false
  }
  if (parsed.protocol !== 'https:') return false
  const hostname = parsed.hostname.toLowerCase()
  if (hostname === 'civitai.com') return true
  return allowImageHost && hostname === CIVITAI_IMAGE_HOST
}

const normalizeImage = (raw = {}) => ({
  url: cleanString(raw.url, 1000),
  nsfwLevel: cleanString(raw.nsfwLevel, 20) || 'None',
  width: clampInt(raw.width, 0, 0, 100000),
  height: clampInt(raw.height, 0, 0, 100000),
  hasMeta: raw.hasMeta === true,
  type: cleanString(raw.type, 20),
})

const normalizeFile = (raw = {}) => ({
  id: positiveId(raw.id),
  name: cleanString(raw.overrideName || raw.name, 300),
  sizeKB: Number(raw.sizeKB) > 0 ? Number(raw.sizeKB) : 0,
  type: cleanString(raw.type, 40),
  primary: raw.primary === true,
  format: cleanString(raw.metadata?.format, 20),
  fp: cleanString(raw.metadata?.fp, 20),
  isRequired: raw.metadata?.isRequired === true,
  sha256: cleanString(raw.hashes?.SHA256, 80).toLowerCase(),
  virusScan: cleanString(raw.virusScanResult, 20),
  pickleScan: cleanString(raw.pickleScanResult, 20),
  downloadUrl: cleanString(raw.downloadUrl, 1000),
})

const normalizeVersion = (raw = {}) => ({
  id: positiveId(raw.id),
  name: cleanString(raw.name, 200),
  baseModel: cleanString(raw.baseModel, 80),
  nsfwLevel: cleanString(raw.nsfwLevel, 20) || 'None',
  description: cleanString(raw.description, 4000),
  trainedWords: toArray(raw.trainedWords).map((word) => cleanString(word, 120)).filter(Boolean).slice(0, 50),
  stats: {
    downloadCount: clampInt(raw.stats?.downloadCount, 0, 0, Number.MAX_SAFE_INTEGER),
    thumbsUpCount: clampInt(raw.stats?.thumbsUpCount, 0, 0, Number.MAX_SAFE_INTEGER),
  },
  files: toArray(raw.files).map(normalizeFile),
  images: toArray(raw.images).map(normalizeImage).filter((image) => image.url),
})

/** UI-facing model shape. Keeps every field the browser renders, nothing more. */
export function normalizeCivitaiModel(raw = {}) {
  const versions = toArray(raw.modelVersions).map(normalizeVersion).filter((version) => version.id)
  return {
    id: positiveId(raw.id),
    name: cleanString(raw.name, 300),
    type: cleanString(raw.type, 40),
    nsfw: raw.nsfw === true,
    description: cleanString(raw.description, 20000),
    creator: {
      username: cleanString(raw.creator?.username, 100),
      image: cleanString(raw.creator?.image, 1000),
    },
    tags: toArray(raw.tags).map((tag) => cleanString(tag, 60)).filter(Boolean).slice(0, 40),
    stats: {
      downloadCount: clampInt(raw.stats?.downloadCount, 0, 0, Number.MAX_SAFE_INTEGER),
      thumbsUpCount: clampInt(raw.stats?.thumbsUpCount, 0, 0, Number.MAX_SAFE_INTEGER),
      commentCount: clampInt(raw.stats?.commentCount, 0, 0, Number.MAX_SAFE_INTEGER),
    },
    allowCommercialUse: normalizeCivitaiCommercialUseField(raw.allowCommercialUse),
    allowNoCredit: raw.allowNoCredit === true,
    versions,
  }
}

/**
 * One page of `GET /api/v1/models` → `{ models, nextCursor }`, or a thrown
 * error carrying CivitAI's own error name (§2.2.2).
 */
export function normalizeCivitaiModelPage(payload) {
  const error = readCivitaiError(payload, 200)
  if (error) {
    const thrown = new Error(error.message)
    thrown.code = error.name
    throw thrown
  }
  const items = Array.isArray(payload?.items) ? payload.items : []
  return {
    models: items.map(normalizeCivitaiModel).filter((model) => model.id),
    nextCursor: cleanString(payload?.metadata?.nextCursor, 500),
  }
}

/** Highest NSFW level across a model's versions and their images. */
export function civitaiNsfwLevel(model = {}) {
  let level = model.nsfw === true ? 'Mature' : 'None'
  const bump = (value) => {
    const next = cleanString(value, 20) || 'None'
    if (NSFW_LEVEL_ORDER.indexOf(next) > NSFW_LEVEL_ORDER.indexOf(level)) level = next
  }
  for (const version of toArray(model.versions)) {
    bump(version?.nsfwLevel)
    for (const image of toArray(version?.images)) bump(image?.nsfwLevel)
  }
  return level
}

/**
 * CivitAI's `allowCommercialUse` values (an array on current models, a single
 * string on older payloads). Anything but `None` permits some commercial use.
 * Current models send an empty array, not `['None']`, when the creator
 * unticked every commercial permission.
 */
export const CIVITAI_COMMERCIAL_USE_VALUES = Object.freeze(['None', 'Image', 'RentCivit', 'Rent', 'Sell'])

/**
 * Compact license summary for a card badge:
 * `{ status: 'allowed' | 'not-allowed' | 'unknown', uses }`. `uses` keeps the
 * permitted values (without `None`) for a tooltip. A model that says nothing
 * is `unknown`, never "allowed": the badge must not promise more than CivitAI.
 */
export function civitaiCommercialUse(model = {}) {
  const values = normalizeCivitaiCommercialUseField(model?.allowCommercialUse)
  // Absent: CivitAI said nothing. Present but empty: no commercial use at all.
  if (values === null) return { status: 'unknown', uses: [] }
  const uses = [...new Set(values.filter((value) => value.toLowerCase() !== 'none'))]
  return { status: uses.length ? 'allowed' : 'not-allowed', uses }
}

/**
 * CivitAI's raw permission ids in plain words, for the detail pane and the
 * badge tooltip. An id this table does not know is split into words rather
 * than shown as `SellMerge`.
 */
export const CIVITAI_COMMERCIAL_USE_LABELS = Object.freeze({
  Image: 'sell images you make with it',
  RentCivit: 'use it on CivitAI\'s paid generator',
  Rent: 'run it on paid generation services',
  Sell: 'sell the model itself',
  SellMerge: 'sell merges made with it',
})

export function civitaiCommercialUseLabel(value) {
  const id = cleanString(value, 40)
  if (!id) return ''
  if (Object.prototype.hasOwnProperty.call(CIVITAI_COMMERCIAL_USE_LABELS, id)) return CIVITAI_COMMERCIAL_USE_LABELS[id]
  return id.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()
}

/**
 * The detail pane's license line, the same verdict as the card badge:
 * `{ status, text }` in plain words, never CivitAI's raw ids.
 */
export function civitaiLicenseSummary(model = {}) {
  const license = civitaiCommercialUse(model)
  if (license.status === 'not-allowed') {
    return { status: license.status, text: 'No commercial use: the creator does not allow commercial use.' }
  }
  if (license.status === 'allowed') {
    const uses = license.uses.map(civitaiCommercialUseLabel).filter(Boolean)
    return { status: license.status, text: `Commercial use allowed: ${uses.join('; ')}. Check the model page for the full terms.` }
  }
  return { status: 'unknown', text: 'Check the model page for license terms before commercial use.' }
}

/**
 * The `allowCommercialUse` field as a clean list, or `null` when the payload
 * does not carry it (so "said nothing" stays apart from "allows nothing").
 */
export function normalizeCivitaiCommercialUseField(value) {
  if (Array.isArray(value)) {
    return value.map((entry) => cleanString(entry, 40)).filter(Boolean).slice(0, 10)
  }
  const single = typeof value === 'string' ? cleanString(value, 40) : ''
  return single ? [single] : null
}

/** Cards are blurred/badged while the NSFW toggle is off (§7). */
export function shouldFlagCivitaiCard(model, { nsfwEnabled = false } = {}) {
  if (nsfwEnabled) return false
  if (model?.nsfw === true) return true
  return civitaiNsfwLevel(model) !== 'None'
}

export function civitaiVersionOf(model = {}, versionId = 0) {
  const versions = toArray(model.versions)
  const wanted = positiveId(versionId)
  if (wanted) return versions.find((version) => version.id === wanted) || versions[0] || null
  return versions[0] || null
}

/** The file a plain Install should fetch: primary first, then the first file. */
export function primaryCivitaiFile(version = {}) {
  const files = toArray(version?.files)
  return files.find((file) => file.primary) || files.find((file) => file.type === 'Model') || files[0] || null
}

/** Card cover: the first image of the first version. */
export function civitaiCoverImage(model = {}) {
  for (const version of toArray(model.versions)) {
    const image = toArray(version?.images)[0]
    if (image?.url) return image.url
  }
  return ''
}

const UNSAFE_FILENAME_CHARS = /[\\/:*?"<>|\u0000-\u001f]/g

/** Final file name for an install; never a path. */
export function safeCivitaiFilename(value, fallback = 'civitai-model.safetensors') {
  const base = String(value || '')
    .replace(/^.*[\\/]/, '')
    .replace(UNSAFE_FILENAME_CHARS, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 180)
  return base || fallback
}

/**
 * Renderer-side install descriptor (§5.2). Main rebuilds the download URL from
 * `civitai`, re-checks the host allowlist and verifies the hash itself.
 */
export function buildCivitaiInstallTask({ model = {}, version = {}, file = {}, targetSubdir = '', absoluteTargetDir = '' } = {}) {
  const versionId = positiveId(version.id || file.versionId)
  if (!versionId) throw new Error('Pick a CivitAI model version first.')
  const fileId = positiveId(file.id)
  if (!fileId) throw new Error('Pick a CivitAI file first.')
  const fallbackName = `${cleanString(model.name, 120) || 'civitai-model'}.safetensors`
  return {
    displayName: [cleanString(model.name, 160), cleanString(version.name, 80)].filter(Boolean).join(' — '),
    filename: safeCivitaiFilename(file.name, fallbackName),
    targetSubdir: absoluteTargetDir ? '' : cleanString(targetSubdir, 200),
    absoluteTargetDir: cleanString(absoluteTargetDir, 1000),
    civitai: { versionId, fileId },
    sha256: cleanString(file.sha256, 80).toLowerCase(),
    sizeBytes: civitaiSizeBytes(file.sizeKB),
    modelType: cleanString(model.type, 40),
    nsfw: model.nsfw === true,
  }
}

/**
 * CivitAI descriptions are HTML. The browser shows them as plain text: no
 * markup reaches the renderer, so nothing has to be trusted or sanitized.
 */
export function civitaiHtmlToText(html) {
  const raw = String(html || '')
  if (!raw.trim()) return ''
  return raw
    .replace(/<\s*(script|style)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, ' ')
    .replace(/<\s*br\s*\/?\s*>/gi, '\n')
    .replace(/<\s*\/\s*(p|div|li|h[1-6]|tr)\s*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, '&')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .trim()
}

/**
 * Base-model and type options for the filters. Accepts the raw `/api/v1/enums`
 * body (`BaseModel`) and the shape the main process hands back after mapping it
 * (`baseModels`), so neither side has to convert twice.
 */
export function civitaiEnumOptions(payload) {
  const baseModels = toArray(payload?.BaseModel ?? payload?.baseModels)
    .map((entry) => (typeof entry === 'string' ? entry : cleanString(entry?.name, 80)))
    .filter(Boolean)
  return {
    baseModels: baseModels.length ? baseModels : [...CIVITAI_FALLBACK_BASE_MODELS],
    types: [...CIVITAI_MODEL_TYPES],
  }
}

// ---------------------------------------------------------------------------
// Installed-file detection (§9 Phase 3). Main lists the target folder and
// hashes lazily; these rules decide what counts as "already installed".
// ---------------------------------------------------------------------------

/**
 * `sizeKB` is a float in real kilobytes; rounding it to bytes can be off by a
 * little, so sizes within this many bytes count as equal.
 */
export const CIVITAI_SIZE_TOLERANCE_BYTES = 1024

/** At most this many same-size files are hashed for one CivitAI file. */
export const CIVITAI_MAX_HASH_CANDIDATES = 8

/**
 * A same-name, same-size file up to this size is hashed before it counts as
 * installed when CivitAI publishes a SHA-256 (embeddings, most LoRAs: cheap,
 * and cached). Bigger files (checkpoints, video models) keep the name + size
 * pre-check, so opening a 20 GB model never reads 20 GB.
 */
export const CIVITAI_NAME_SIZE_HASH_LIMIT_BYTES = 512 * 1024 * 1024

const SHA256_PATTERN = /^[0-9a-f]{64}$/

export function normalizeCivitaiSha256(value) {
  const text = cleanString(value, 80).toLowerCase()
  return SHA256_PATTERN.test(text) ? text : ''
}

/** True when an on-disk size matches the size CivitAI reports for a file. */
export function civitaiSizesMatch(expectedBytes, actualBytes) {
  const expected = Number(expectedBytes)
  const actual = Number(actualBytes)
  if (!Number.isFinite(expected) || expected <= 0 || !Number.isFinite(actual) || actual < 0) return false
  return Math.abs(expected - actual) <= CIVITAI_SIZE_TOLERANCE_BYTES
}

/**
 * Decide whether one CivitAI file is already in a folder listing.
 *
 * `file` is `{ filename, sizeBytes, sha256 }` (what buildCivitaiInstallTask
 * produces); `entries` are `{ name, path, size, sha256? }` for the files on
 * disk, `sha256` filled in once main has hashed them. The answer is one of:
 *  - `installed`: same SHA-256, or the same name with the same size (the cheap
 *    pre-check — no hashing — for files over `nameSizeHashLimit` or without
 *    a published hash), or the same name when CivitAI gives no size;
 *  - `hash-needed`: not decided yet, `hashCandidates` are same-size files whose
 *    hash is still unknown (only a same-size file can have the same hash);
 *  - `missing`: nothing matches. `nameTaken` flags a different file that
 *    already uses this name, which the installer would refuse to overwrite.
 */
export function matchCivitaiInstalledFile(file = {}, entries = [], {
  nameSizeHashLimit = CIVITAI_NAME_SIZE_HASH_LIMIT_BYTES,
} = {}) {
  const list = toArray(entries).filter((entry) => entry && typeof entry === 'object' && entry.name)
  const wantedName = safeCivitaiFilename(file.filename || file.name, '').toLowerCase()
  const wantedSha = normalizeCivitaiSha256(file.sha256)
  const wantedSize = Number(file.sizeBytes) > 0 ? Number(file.sizeBytes) : 0

  if (wantedSha) {
    const bySha = list.find((entry) => normalizeCivitaiSha256(entry.sha256) === wantedSha)
    if (bySha) return { state: 'installed', installed: true, matchedBy: 'sha256', entry: bySha, nameTaken: false, hashCandidates: [] }
  }

  const byName = wantedName ? list.find((entry) => String(entry.name).toLowerCase() === wantedName) : null
  if (byName) {
    const entrySha = normalizeCivitaiSha256(byName.sha256)
    const shaDiffers = Boolean(wantedSha && entrySha && entrySha !== wantedSha)
    const sizeMatches = !wantedSize || civitaiSizesMatch(wantedSize, byName.size)
    // A small file with the right name and size can still be the wrong file
    // (a corrupt or unrelated download); hash it first when CivitAI says what
    // the hash should be.
    const mustHash = Boolean(wantedSha && !entrySha && wantedSize && sizeMatches && wantedSize <= nameSizeHashLimit)
    if (!shaDiffers && sizeMatches && !mustHash) {
      return {
        state: 'installed',
        installed: true,
        matchedBy: wantedSize ? 'name-size' : 'name',
        entry: byName,
        nameTaken: false,
        hashCandidates: [],
      }
    }
  }
  const hashCandidates = wantedSha && wantedSize
    ? list
      .filter((entry) => !normalizeCivitaiSha256(entry.sha256) && civitaiSizesMatch(wantedSize, entry.size))
      // The same-name file first, so it is always among the hashed ones.
      .sort((a, b) => Number(b === byName) - Number(a === byName))
      .slice(0, CIVITAI_MAX_HASH_CANDIDATES)
    : []
  // Until a same-name, same-size file is hashed it is not known to be different.
  const nameTaken = Boolean(byName) && !hashCandidates.includes(byName)
  if (hashCandidates.length) {
    return { state: 'hash-needed', installed: false, matchedBy: '', entry: null, nameTaken, hashCandidates }
  }
  return { state: 'missing', installed: false, matchedBy: '', entry: null, nameTaken, hashCandidates: [] }
}
