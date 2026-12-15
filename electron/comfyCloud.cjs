/**
 * Comfy Cloud (comfy.org) execution lane — main process only.
 *
 * Everything else in Drama Studio talks to a ComfyUI on this machine
 * (127.0.0.1). This module is the one exception: it submits an API-format
 * workflow to Comfy Cloud, polls the job and downloads the outputs.
 *
 * Contract: Comfy API v2 (https://docs.comfy.org/api-reference/v2/overview),
 *   POST /api/v2/jobs          { workflow, extra_data }  -> 201 Job
 *   GET  /api/v2/jobs/{id}                               -> Job (poll)
 *   POST /api/v2/jobs/{id}/cancel
 *   GET  /api/v2/assets/{id}/content                     -> output bytes
 * Auth is `Authorization: Bearer <api key>`; a Cloud subscription is required
 * for the job itself. The key is stored as `safeStorage` ciphertext in
 * settings.json and never leaves this process.
 */
const fs = require('node:fs/promises')
const path = require('node:path')

const COMFY_CLOUD_SETTING_KEY = 'comfyCloud'
// The Comfy.org partner key (settings › comfyOrg) is the same comfy.org
// credential: it pays for the API nodes inside a local ComfyUI, and it also
// authenticates cloud.comfy.org jobs. When no dedicated Comfy Cloud key is
// stored, the Cloud lane falls back to it instead of reporting "no key".
const COMFY_ORG_FALLBACK_SETTING_KEY = 'comfyOrg'
/** Pre-encryption plain partner key; used as-is when found. */
const LEGACY_COMFY_ORG_SETTING_KEY = 'comfyApiKeyComfyOrg'
const CLOUD_BASE_URL = 'https://cloud.comfy.org'
const TERMINAL_STATUSES = new Set(['succeeded', 'failed', 'canceled', 'expired'])
const POLL_INTERVAL_MS = 2500
const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000
const VIDEO_EXTENSIONS = new Set(['.mp4', '.webm', '.mov', '.mkv', '.m4v'])
const AUDIO_EXTENSIONS = new Set(['.mp3', '.wav', '.flac', '.ogg', '.m4a'])
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'])

const KEY_REJECTED_MESSAGE = 'Comfy Cloud rejected that API key. Check it in Settings › ComfyUI Connection.'
const JOB_CANCELED_MESSAGE = 'Comfy Cloud job cancelled.'

const cloudError = (code, message, status) => {
  const error = new Error(message)
  error.code = code
  if (status) error.status = status
  return error
}

/** `failed`/`expired` carry their reason in `job.error`; flatten it for the UI. */
function describeJobError(job) {
  const status = String(job?.status || '')
  // A cancel is the creator's own choice, not a failure.
  if (status === 'canceled' || status === 'cancelled') return JOB_CANCELED_MESSAGE
  const detail = job?.error
  if (!detail) return status === 'expired' ? 'The Comfy Cloud job expired before it finished.' : 'The job failed.'
  if (typeof detail === 'string') return detail
  const parts = [detail.message, detail.code, detail.node_id ? `node ${detail.node_id}` : '']
    .map((part) => String(part || '').trim())
    .filter(Boolean)
  return parts.length ? parts.join(' · ') : 'The job failed.'
}

/**
 * @param {object} deps
 * @param {(url: string, init?: object) => Promise<any>} deps.fetchImpl Electron `net.fetch`
 * @param {(url: string, init?: object) => Promise<any>} [deps.downloadFetchImpl] a fetch that returns
 *   a 3xx as-is for `redirect: 'manual'` (Node's built-in fetch). Electron's `net.fetch` rejects a
 *   manual redirect with "Redirect was cancelled", so output downloads cannot use it for that step.
 * @param {() => Promise<object>} deps.readSettings
 * @param {(updater: (settings: object) => object) => Promise<void>} deps.writeSettings
 * @param {object} deps.safeStorage Electron `safeStorage`
 * @param {(channel: string, payload: object) => void} deps.emit progress events to the window
 * @param {string} [deps.baseUrl] overrides the Cloud base URL (tests, self-hosted proxy)
 */
function createComfyCloud({
  fetchImpl,
  downloadFetchImpl = null,
  readSettings,
  writeSettings,
  safeStorage,
  emit = () => {},
  baseUrl = CLOUD_BASE_URL,
  now = () => Date.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  pollIntervalMs = POLL_INTERVAL_MS,
} = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('createComfyCloud needs fetchImpl.')
  if (typeof readSettings !== 'function' || typeof writeSettings !== 'function') {
    throw new Error('createComfyCloud needs the settings store.')
  }

  const readCloudSettings = async () => {
    const stored = (await readSettings())?.[COMFY_CLOUD_SETTING_KEY]
    return stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {}
  }

  /**
   * The comfy.org partner key as a fallback credential. Returns
   * { keyEnc, plain } — one of the two is set when a fallback exists.
   */
  const readFallbackKey = async () => {
    let settings = {}
    try {
      settings = (await readSettings()) || {}
    } catch {
      return { keyEnc: '', plain: '' }
    }
    const org = settings[COMFY_ORG_FALLBACK_SETTING_KEY]
    if (org && typeof org === 'object' && org.keyEnc) return { keyEnc: String(org.keyEnc), plain: '' }
    const legacy = settings[LEGACY_COMFY_ORG_SETTING_KEY]
    if (typeof legacy === 'string' && legacy.trim()) return { keyEnc: '', plain: legacy.trim() }
    return { keyEnc: '', plain: '' }
  }

  const encryptionAvailable = () => {
    try {
      return Boolean(safeStorage?.isEncryptionAvailable?.())
    } catch {
      return false
    }
  }

  /** Decrypted API key, or '' when none is stored. Never leaves the main process. */
  const readKey = async () => {
    const stored = await readCloudSettings()
    if (stored.keyEnc && encryptionAvailable()) {
      try {
        return safeStorage.decryptString(Buffer.from(String(stored.keyEnc), 'base64'))
      } catch {
        // Fall through to the partner-key fallback below.
      }
    }
    const fallback = await readFallbackKey()
    if (fallback.plain) return fallback.plain
    if (fallback.keyEnc && encryptionAvailable()) {
      try {
        return safeStorage.decryptString(Buffer.from(String(fallback.keyEnc), 'base64'))
      } catch {
        return ''
      }
    }
    return ''
  }

  const describeSettings = async () => {
    const stored = await readCloudSettings()
    const fallback = await readFallbackKey()
    return {
      hasKey: Boolean(stored.keyEnc || fallback.keyEnc || fallback.plain),
      // Which credential the Cloud lane will use, so Settings can explain it.
      keySource: stored.keyEnc ? 'comfyCloud' : (fallback.keyEnc || fallback.plain) ? 'comfyOrg' : '',
      encryptionAvailable: encryptionAvailable(),
      baseUrl,
    }
  }

  /**
   * Store the key. Unless `verify` is false it is checked first with the same
   * cheap GET as Test key: a key Cloud rejects is not stored, and a key that
   * could not be checked (offline, Cloud down) is stored with a warning.
   */
  const saveKey = async (input = '', { verify = true } = {}) => {
    const key = String(input || '').trim()
    if (!key) return describeSettings()
    if (!encryptionAvailable()) {
      throw cloudError('CLOUD_NO_ENCRYPTION', 'This system cannot encrypt saved keys, so a Comfy Cloud API key cannot be stored here.')
    }
    if (key.length > 500 || /\s/.test(key)) throw cloudError('CLOUD_BAD_KEY', 'That does not look like a Comfy Cloud API key.')
    let verification = null
    if (verify) {
      const result = await testKey(key)
      if (result.status === 401 || result.status === 403) {
        throw cloudError('CLOUD_KEY_REJECTED', 'Comfy Cloud rejected that API key, so it was not saved.', result.status)
      }
      verification = { checked: result.ok === true, message: result.message || '' }
    }
    await writeSettings((settings) => ({
      ...settings,
      [COMFY_CLOUD_SETTING_KEY]: {
        ...(settings?.[COMFY_CLOUD_SETTING_KEY] || {}),
        keyEnc: safeStorage.encryptString(key).toString('base64'),
      },
    }))
    const described = await describeSettings()
    return verification ? { ...described, verification } : described
  }

  const forgetKey = async () => {
    await writeSettings((settings) => {
      const next = { ...(settings?.[COMFY_CLOUD_SETTING_KEY] || {}) }
      delete next.keyEnc
      return { ...settings, [COMFY_CLOUD_SETTING_KEY]: next }
    })
    return describeSettings()
  }

  const request = async (pathname, { method = 'GET', key = '', body = null, redirect = 'follow', timeoutMs = 60000, fetcher = fetchImpl } = {}) => {
    const headers = { Accept: 'application/json' }
    if (key) headers.Authorization = `Bearer ${key}`
    if (body !== null) headers['Content-Type'] = 'application/json'
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      return await fetcher(`${baseUrl}${pathname}`, {
        method,
        headers,
        body: body === null ? undefined : JSON.stringify(body),
        redirect,
        signal: controller.signal,
      })
    } finally {
      clearTimeout(timer)
    }
  }

  /** Cloud answers a JSON body with `error`/`message`; keep it readable. */
  const readErrorBody = async (response) => {
    try {
      const text = await response.text()
      if (!text) return ''
      try {
        const parsed = JSON.parse(text)
        // v2 nests its reason as { error: { message } }; a bare String() of
        // that object reads "[object Object]" in the UI.
        return String(parsed?.message || parsed?.error?.message || parsed?.error || parsed?.code || text).slice(0, 400)
      } catch {
        return text.slice(0, 400)
      }
    } catch {
      return ''
    }
  }

  /** 401/403 on any authenticated route means the stored key is wrong. */
  const throwIfKeyRejected = (response) => {
    if (response?.status === 401 || response?.status === 403) {
      throw cloudError('CLOUD_KEY_REJECTED', KEY_REJECTED_MESSAGE, response.status)
    }
  }

  const requireKey = async () => {
    const key = await readKey()
    if (!key) throw cloudError('CLOUD_NO_KEY', 'Add a Comfy Cloud API key in Settings › ComfyUI Connection first.')
    return key
  }

  /**
   * The key paid partner nodes (Kling, Vidu, Grok, ...) want as
   * `extra_data.api_key_comfy_org` on the job. Same comfy.org credential as
   * the local-ComfyUI lane: prefer the dedicated partner-key setting, fall
   * back to whatever key the Cloud lane resolved.
   */
  const readPartnerNodeKey = async (fallbackKey = '') => {
    const fallback = await readFallbackKey()
    if (fallback.plain) return fallback.plain
    if (fallback.keyEnc && encryptionAvailable()) {
      try {
        return safeStorage.decryptString(Buffer.from(String(fallback.keyEnc), 'base64'))
      } catch {
        // Fall through to the Cloud lane's own key.
      }
    }
    return String(fallbackKey || '')
  }

  /**
   * A wrong key answers 401 on any authenticated route; an unknown job answers
   * 404 with a valid key, which is what makes this a real check.
   */
  const testKey = async (input = '') => {
    const key = String(input || '').trim() || await readKey()
    if (!key) return { ok: false, status: 0, message: 'No Comfy Cloud API key is stored.' }
    try {
      const response = await request('/api/v2/jobs/00000000-0000-0000-0000-000000000000', { key, timeoutMs: 20000 })
      if (response.status === 401 || response.status === 403) {
        return { ok: false, status: response.status, message: 'Comfy Cloud rejected that API key.' }
      }
      if (response.status === 404) return { ok: true, status: 404, message: 'The key works.' }
      const detail = await readErrorBody(response)
      return { ok: false, status: response.status, message: detail || `Comfy Cloud answered ${response.status}.` }
    } catch (error) {
      return { ok: false, status: 0, message: error?.name === 'AbortError' ? 'Comfy Cloud did not answer in time.' : (error?.message || String(error)) }
    }
  }

  /** API-format graph only; Cloud refuses UI JSON with `workflow_format_ui`. */
  const submit = async ({ workflow = null, extraData = null, idempotencyKey = '' } = {}) => {
    if (!workflow || typeof workflow !== 'object' || Array.isArray(workflow)) {
      throw cloudError('CLOUD_BAD_WORKFLOW', 'This workflow has no API-format graph to submit.')
    }
    if (Array.isArray(workflow.nodes)) {
      throw cloudError('CLOUD_UI_WORKFLOW', 'Comfy Cloud needs the API-format graph, not the UI workflow. Convert it in ComfyUI first.')
    }
    const key = await requireKey()
    const payload = { workflow }
    // Paid partner nodes in the graph (Kling, Vidu, Grok, ...) authenticate
    // against the user's comfy.org account through extra_data; without it the
    // node answers "Unauthorized: Please login first to use this node."
    const extra = { ...(extraData && typeof extraData === 'object' ? extraData : {}) }
    if (!extra.api_key_comfy_org) {
      const partnerKey = await readPartnerNodeKey(key)
      if (partnerKey) extra.api_key_comfy_org = partnerKey
    }
    if (Object.keys(extra).length) payload.extra_data = extra
    const headers = { 'Content-Type': 'application/json' }
    const response = await request('/api/v2/jobs', { method: 'POST', key, body: payload })
    throwIfKeyRejected(response)
    if (response.status === 402) {
      throw cloudError('CLOUD_NO_CREDITS', 'Comfy Cloud says this workspace has no credits left for that job.')
    }
    if (response.status === 422) {
      const detail = await readErrorBody(response)
      throw cloudError('CLOUD_INVALID_WORKFLOW', detail || 'Comfy Cloud refused the workflow.', response.status)
    }
    if (!response.ok) {
      const detail = await readErrorBody(response)
      throw cloudError('CLOUD_SUBMIT_FAILED', detail || `Comfy Cloud answered ${response.status}.`, response.status)
    }
    const job = await response.json()
    return { jobId: String(job?.id || ''), job }
  }

  const getJob = async (jobId = '') => {
    const id = String(jobId || '').trim()
    if (!id) throw cloudError('CLOUD_NO_JOB', 'Which job?')
    const key = await requireKey()
    const response = await request(`/api/v2/jobs/${encodeURIComponent(id)}`, { key })
    throwIfKeyRejected(response)
    if (!response.ok) {
      const detail = await readErrorBody(response)
      throw cloudError('CLOUD_JOB_FAILED', detail || `Comfy Cloud answered ${response.status}.`, response.status)
    }
    return response.json()
  }

  /**
   * The model names Cloud knows for a loader input, so a graph can point at a
   * model the account imported (Model Library) instead of only the stock ones.
   */
  const objectInfo = async (nodeClass = '', inputName = '') => {
    const cls = String(nodeClass || '').trim()
    if (!cls) throw cloudError('CLOUD_NO_NODE', 'Which node?')
    const key = await requireKey()
    // Cloud serves the whole map only; the single-node route answers
    // "not available on Comfy Cloud".
    const response = await request('/api/object_info', { key, timeoutMs: 45000 })
    throwIfKeyRejected(response)
    if (!response.ok) {
      const detail = await readErrorBody(response)
      throw cloudError('CLOUD_NODE_INFO_FAILED', detail || `Comfy Cloud answered ${response.status}.`, response.status)
    }
    const payload = await response.json().catch(() => null)
    const spec = payload?.[cls]?.input?.required?.[String(inputName || '')]
    const options = Array.isArray(spec?.[0]) ? spec[0] : []
    return { options: options.filter((option) => typeof option === 'string').sort() }
  }

  const cancel = async (jobId = '') => {
    const id = String(jobId || '').trim()
    if (!id) throw cloudError('CLOUD_NO_JOB', 'Which job?')
    const key = await requireKey()
    const response = await request(`/api/v2/jobs/${encodeURIComponent(id)}/cancel`, { method: 'POST', key, body: {} })
    throwIfKeyRejected(response)
    return { ok: response.ok, status: response.status }
  }

  /**
   * Output bytes. The asset content route needs the key, and its redirect goes
   * to a signed storage URL that must be fetched without it.
   */
  /**
   * The API labels every output "image" on some graphs (SaveVideo included),
   * so the file name decides when the label is vague. A wrongly typed video
   * would land in the image slots and the caller would drop it.
   */
  const mediaType = (output, name) => {
    const declared = String(output?.type || '').toLowerCase()
    const contentType = String(output?.content_type || '').toLowerCase()
    const ext = path.extname(String(name || '')).toLowerCase()
    if (/^video\//.test(contentType) || VIDEO_EXTENSIONS.has(ext)) return 'video'
    if (/^audio\//.test(contentType) || AUDIO_EXTENSIONS.has(ext)) return 'audio'
    if (declared === 'video' || declared === 'audio') return declared
    // A graph may also label a picture "text" or leave the type out; an image
    // extension still counts, anything else is not downloaded.
    if (declared === 'image' || IMAGE_EXTENSIONS.has(ext)) return 'image'
    return ''
  }

  const downloadOutput = async ({ output, dir }) => {
    const assetId = String(output?.id || '').trim()
    const name = path.basename(String(output?.name || `output-${Date.now()}`))
    if (!assetId) throw cloudError('CLOUD_NO_ASSET', 'That output has no asset id.')
    if (!dir) throw cloudError('CLOUD_NO_DIR', 'Where should the output go?')
    const key = await requireKey()
    const contentPath = `/api/v2/assets/${encodeURIComponent(assetId)}/content`
    const manualFetch = downloadFetchImpl || fetchImpl
    let response = null
    try {
      response = await request(contentPath, { key, redirect: 'manual', timeoutMs: 120000, fetcher: manualFetch })
    } catch (error) {
      // Electron's net.fetch cannot hand back a manual redirect ("Redirect was
      // cancelled"). Follow it instead: Chromium drops Authorization on the
      // cross-origin hop to the signed storage URL, as the fetch spec requires.
      if (!/redirect/i.test(String(error?.message || ''))) throw error
      response = await request(contentPath, { key, redirect: 'follow', timeoutMs: 120000 })
    }
    throwIfKeyRejected(response)
    let bytesResponse = response
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers?.get?.('location') || ''
      if (!location) throw cloudError('CLOUD_DOWNLOAD_FAILED', 'Comfy Cloud did not return a download link.')
      bytesResponse = await manualFetch(location, { redirect: 'follow' })
    }
    if (!bytesResponse.ok) {
      throw cloudError('CLOUD_DOWNLOAD_FAILED', `Downloading ${name} failed (${bytesResponse.status}).`, bytesResponse.status)
    }
    const buffer = Buffer.from(await bytesResponse.arrayBuffer())
    await fs.mkdir(dir, { recursive: true })
    const targetPath = path.join(dir, name)
    await fs.writeFile(targetPath, buffer)
    return { name, path: targetPath, type: mediaType(output, name), contentType: String(output?.content_type || ''), sizeBytes: buffer.length }
  }

  /**
   * Upload one input file (ComfyUI's own `POST /upload/image`, which Comfy
   * Cloud serves so a LoadImage widget lands in the enum it validates
   * against). The key stays here; the window only sends bytes.
   */
  const uploadFile = async ({ filename = '', dataBase64 = '', contentType = '' } = {}) => {
    const name = path.basename(String(filename || '').trim()) || `input_${Date.now()}.png`
    const bytes = Buffer.from(String(dataBase64 || ''), 'base64')
    if (!bytes.length) throw cloudError('CLOUD_NO_UPLOAD', 'There is nothing to upload to Comfy Cloud.')
    const key = await requireKey()
    const form = new FormData()
    form.append('image', new Blob([bytes], { type: String(contentType || 'application/octet-stream') }), name)
    form.append('type', 'input')
    form.append('overwrite', 'true')
    let response = null
    try {
      response = await fetchImpl(`${baseUrl}/api/upload/image`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}` },
        body: form,
      })
    } catch (error) {
      throw cloudError('CLOUD_UPLOAD_FAILED', `Uploading ${name} to Comfy Cloud failed: ${error?.message || error}`)
    }
    throwIfKeyRejected(response)
    if (!response.ok) {
      const detail = await readErrorBody(response)
      throw cloudError('CLOUD_UPLOAD_FAILED', detail || `Comfy Cloud refused ${name} (${response.status}).`, response.status)
    }
    let payload = null
    try {
      payload = await response.json()
    } catch {
      payload = null
    }
    const uploadedName = String(payload?.name || name)
    const subfolder = String(payload?.subfolder || '').trim()
    return {
      name: uploadedName,
      subfolder,
      // What a LoadImage node has to reference: ComfyUI nests subfolders.
      reference: subfolder ? `${subfolder}/${uploadedName}` : uploadedName,
      sizeBytes: bytes.length,
    }
  }
  /**
   * Submit, poll until a terminal status, then download every output. This is
   * the whole lane the renderer needs; progress goes back over `emit`.
   */
  const run = async ({ workflow = null, extraData = null, outputDir = '', timeoutMs = DEFAULT_TIMEOUT_MS, meta = {} } = {}) => {
    const { jobId, job } = await submit({ workflow, extraData })
    emit('comfyCloud:progress', { phase: 'queued', jobId, status: String(job?.status || 'queued'), ...meta })
    const startedAt = now()
    let current = job
    while (true) {
      const status = String(current?.status || '')
      if (TERMINAL_STATUSES.has(status)) break
      if (now() - startedAt > timeoutMs) {
        await cancel(jobId).catch(() => {})
        throw cloudError('CLOUD_TIMEOUT', 'Comfy Cloud did not finish that job in time.')
      }
      await sleep(pollIntervalMs)
      current = await getJob(jobId)
      emit('comfyCloud:progress', {
        phase: 'running',
        jobId,
        status: String(current?.status || ''),
        queuePosition: current?.queue_position ?? null,
        progress: current?.progress || null,
        ...meta,
      })
    }
    const finalStatus = String(current?.status || '')
    if (finalStatus === 'canceled' || finalStatus === 'cancelled') {
      emit('comfyCloud:progress', { phase: 'canceled', jobId, status: 'canceled', ...meta })
      throw cloudError('CLOUD_JOB_CANCELED', JOB_CANCELED_MESSAGE, 0)
    }
    if (finalStatus !== 'succeeded') {
      throw cloudError('CLOUD_JOB_UNSUCCESSFUL', describeJobError(current), 0)
    }
    const outputs = []
    for (const output of Array.isArray(current?.outputs) ? current.outputs : []) {
      if (!['image', 'video', 'audio'].includes(mediaType(output, output?.name))) continue
      try {
        outputs.push(await downloadOutput({ output, dir: outputDir }))
      } catch (error) {
        // The job ran and was paid for: name it so the result can be found again.
        const failure = cloudError(
          'CLOUD_DOWNLOAD_FAILED',
          `Comfy Cloud finished the job, but downloading ${output?.name || 'its output'} failed: ${error?.message || error} (job ${jobId}).`,
          error?.status,
        )
        failure.jobId = jobId
        throw failure
      }
    }
    emit('comfyCloud:progress', { phase: 'done', jobId, status: 'succeeded', outputCount: outputs.length, ...meta })
    return { jobId, outputs, job: current }
  }

  return {
    describeSettings,
    objectInfo,
    saveKey,
    forgetKey,
    readKey,
    testKey,
    submit,
    getJob,
    cancel,
    downloadOutput,
    uploadFile,
    run,
  }
}

module.exports = {
  CLOUD_BASE_URL,
  COMFY_CLOUD_SETTING_KEY,
  JOB_CANCELED_MESSAGE,
  KEY_REJECTED_MESSAGE,
  createComfyCloud,
  describeJobError,
}
