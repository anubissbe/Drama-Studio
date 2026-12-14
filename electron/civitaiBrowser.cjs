'use strict'

/**
 * CivitAI client and installer (main process only).
 *
 * Responsibilities:
 *  - browse endpoints (`/api/v1/models`, `/api/v1/models/{id}`, `/api/v1/enums`)
 *    through `net.fetch`, without the token (a rejected token would get the
 *    browser locked out; see requestJson); account favorites carry it;
 *  - the token itself: stored in `settings.json` as `safeStorage` ciphertext
 *    under the main-only `civitai` key, never sent back to the renderer;
 *  - downloads: the URL is rebuilt here from `{versionId, fileId}` so the
 *    renderer never supplies it, then the file is fetched with progress,
 *    Range resume, a size check and the SHA-256 the API published.
 *
 * See docs/CIVITAI_INTEGRATION.md for the verified API contract. The pure
 * parts (query building, error bodies, normalizers, folder mapping) live in
 * src/utils/civitaiModels.mjs and are shared with the renderer.
 */

const crypto = require('crypto')
const fs = require('fs/promises')
const fsSync = require('fs')
const path = require('path')
const { Readable } = require('stream')

const CIVITAI_SETTING_KEY = 'civitai'
const CIVITAI_API_ORIGIN = 'https://civitai.com'
/** The one auth-required call we know: 200 with a valid token, 401 without. */
const CIVITAI_TOKEN_PROBE_URL = `${CIVITAI_API_ORIGIN}/api/v1/models?favorites=true&limit=1`

const ENUMS_TTL_MS = 30 * 60 * 1000
const PAGE_TTL_MS = 60 * 1000
const MODEL_TTL_MS = 5 * 60 * 1000
const CACHE_LIMIT = 40
const MIN_REQUEST_GAP_MS = 400
const MAX_JSON_BYTES = 4 * 1024 * 1024

/** Answers to a request that carried the saved token and point at the token. */
const TOKEN_PROBLEM_STATUSES = new Set([401, 403, 429])

/**
 * CivitAI answers 401/403 for a bad token and, after a few of those, 429
 * "Too many failed authentication attempts" for about 30 minutes. Either way
 * the saved token is the cause, so say so and point at where to fix it.
 */
const civitaiTokenProblemMessage = (status) => (Number(status) === 429
  ? 'CivitAI paused sign-ins with the API token saved in Settings › CivitAI after too many failed attempts. Replace or remove the token there; browsing works without one.'
  : 'CivitAI rejected your token. Replace or remove it in Settings › CivitAI; browsing works without one.')

let sharedHelpers = null
const loadHelpers = () => {
  if (!sharedHelpers) sharedHelpers = import('../src/utils/civitaiModels.mjs')
  return sharedHelpers
}

let imageHelpers = null
const loadImageHelpers = () => {
  if (!imageHelpers) imageHelpers = import('../src/utils/civitaiImageMeta.mjs')
  return imageHelpers
}

const httpError = (name, message, status) => {
  const error = new Error(message)
  error.code = name || 'CIVITAI_ERROR'
  if (status) error.status = status
  return error
}

/**
 * @param {object} deps
 * @param {(url: string, init?: object) => Promise<any>} deps.fetchImpl Electron `net.fetch`
 * @param {() => Promise<object>} deps.readSettings
 * @param {(updater: (settings: object) => object) => Promise<void>} deps.writeSettings
 * @param {object} deps.safeStorage Electron `safeStorage`
 * @param {(channel: string, payload: object) => void} deps.emit renderer progress events
 * @param {(input: { comfyRootPath: string, task: object }) => Promise<string>} deps.resolveTargetFolder absolute folder per install task
 */
function createCivitaiBrowser({
  fetchImpl,
  readSettings,
  writeSettings,
  safeStorage,
  emit = () => {},
  resolveTargetFolder,
  now = () => Date.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  minRequestGapMs = MIN_REQUEST_GAP_MS,
} = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('createCivitaiBrowser needs fetchImpl.')
  if (typeof readSettings !== 'function' || typeof writeSettings !== 'function') {
    throw new Error('createCivitaiBrowser needs the settings store.')
  }
  if (typeof resolveTargetFolder !== 'function') throw new Error('createCivitaiBrowser needs resolveTargetFolder.')

  const cache = new Map()
  let lastRequestAt = 0
  let installing = false

  const cacheGet = (key, ttlMs) => {
    const hit = cache.get(key)
    if (!hit) return null
    if (now() - hit.at > ttlMs) {
      cache.delete(key)
      return null
    }
    return hit.value
  }

  const cacheSet = (key, value) => {
    if (cache.size >= CACHE_LIMIT && !cache.has(key)) {
      const oldest = cache.keys().next().value
      cache.delete(oldest)
    }
    cache.set(key, { at: now(), value })
  }

  const clearCache = () => cache.clear()

  const readCivitaiSettings = async () => {
    const stored = (await readSettings())?.[CIVITAI_SETTING_KEY]
    return stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {}
  }

  const encryptionAvailable = () => {
    try {
      return Boolean(safeStorage?.isEncryptionAvailable?.())
    } catch {
      return false
    }
  }

  /** Decrypted token, or '' when none is stored. Never leaves the main process. */
  const readToken = async () => {
    const stored = await readCivitaiSettings()
    if (!stored.tokenEnc || !encryptionAvailable()) return ''
    try {
      return safeStorage.decryptString(Buffer.from(String(stored.tokenEnc), 'base64'))
    } catch {
      return ''
    }
  }

  const describeSettings = async () => {
    const stored = await readCivitaiSettings()
    return { hasToken: Boolean(stored.tokenEnc), encryptionAvailable: encryptionAvailable() }
  }

  const saveSettings = async (input = {}) => {
    const token = String(input?.token || '').trim()
    if (!token) return describeSettings()
    if (!encryptionAvailable()) {
      throw new Error('This system cannot encrypt saved keys, so the CivitAI token cannot be stored.')
    }
    if (token.length > 500 || /\s/.test(token)) throw new Error('That does not look like a CivitAI API token.')
    await writeSettings((settings) => ({
      ...settings,
      [CIVITAI_SETTING_KEY]: {
        ...(settings?.[CIVITAI_SETTING_KEY] || {}),
        tokenEnc: safeStorage.encryptString(token).toString('base64'),
      },
    }))
    clearCache()
    return describeSettings()
  }

  const forgetToken = async () => {
    await writeSettings((settings) => {
      const next = { ...(settings?.[CIVITAI_SETTING_KEY] || {}) }
      delete next.tokenEnc
      return { ...settings, [CIVITAI_SETTING_KEY]: next }
    })
    clearCache()
    return describeSettings()
  }

  const throttle = async (gapMs = minRequestGapMs) => {
    if (!gapMs) return
    const waitMs = gapMs - (now() - lastRequestAt)
    if (waitMs > 0) await sleep(waitMs)
    lastRequestAt = now()
  }

  /**
   * One API call with the host allowlist, the optional Bearer token and
   * CivitAI's own error body surfaced (`ZodError`, `Unauthorized`, …).
   *
   * Public calls (search, detail, enums, example images) go out WITHOUT the
   * token: CivitAI counts every request with a rejected token as a failed
   * sign-in and, after a few, answers 429 for ~30 minutes, which would lock
   * the whole browser out although browsing needs no account. Only calls that
   * need the account (favorites) pass `authenticated: true`.
   */
  const requestJson = async (url, { authenticated = false } = {}) => {
    const helpers = await loadHelpers()
    if (!helpers.isAllowedCivitaiUrl(url)) throw httpError('CIVITAI_URL', 'CivitAI requests are limited to civitai.com.')
    await throttle()
    const token = authenticated ? await readToken() : ''
    const headers = { Accept: 'application/json' }
    if (token) headers.Authorization = `Bearer ${token}`

    let response = null
    try {
      response = await fetchImpl(url, { headers, redirect: 'follow' })
    } catch (error) {
      throw httpError('CIVITAI_NETWORK', `Could not reach civitai.com: ${error?.message || String(error)}`)
    }

    const text = await response.text()
    if (String(text || '').length > MAX_JSON_BYTES) {
      throw httpError('CIVITAI_RESPONSE', 'CivitAI returned a response that was too large to read.')
    }
    let payload = null
    if (text) {
      try {
        payload = JSON.parse(text)
      } catch {
        payload = null
      }
    }
    if (!response.ok) {
      // A bare "Unauthorized" tells a creator nothing, and Try again cannot
      // fix it: say it is the token, as Test token does.
      if (token && TOKEN_PROBLEM_STATUSES.has(response.status)) {
        throw httpError('CIVITAI_TOKEN_REJECTED', civitaiTokenProblemMessage(response.status), response.status)
      }
      if (response.status === 401 || response.status === 403) {
        throw httpError('CIVITAI_TOKEN_REJECTED', 'CivitAI needs an API token for this. Save one in Settings › CivitAI.', response.status)
      }
      if (response.status === 429) {
        throw httpError('CIVITAI_RATE_LIMIT', 'CivitAI is limiting requests right now. Wait a minute, then try again.', 429)
      }
      const error = helpers.readCivitaiError(payload, response.status)
      throw httpError(error?.name, error?.message || `CivitAI refused the request (HTTP ${response.status}).`, response.status)
    }
    return payload
  }

  const searchModels = async (params = {}) => {
    const helpers = await loadHelpers()
    const safeParams = params && typeof params === 'object' ? params : {}
    // Account favorites are personal: they need the token and are never cached,
    // so a removed token or a changed favorite shows up on the next request.
    const favorites = safeParams.favorites === true
    if (favorites && !(await readToken())) {
      throw httpError('CIVITAI_TOKEN', 'Save a CivitAI API token in Settings › CivitAI to see your account favorites.')
    }
    const url = helpers.civitaiModelsUrl(safeParams)
    const cached = favorites ? null : cacheGet(url, PAGE_TTL_MS)
    if (cached) return cached
    const payload = await requestJson(url, { authenticated: favorites })
    const page = helpers.normalizeCivitaiModelPage(payload)
    if (!favorites) cacheSet(url, page)
    return page
  }

  const getModel = async (id) => {
    const helpers = await loadHelpers()
    const modelId = Number(id)
    if (!Number.isInteger(modelId) || modelId <= 0) throw new Error('A CivitAI model id is required.')
    const url = `${CIVITAI_API_ORIGIN}/api/v1/models/${modelId}`
    const cached = cacheGet(url, MODEL_TTL_MS)
    if (cached) return cached
    const payload = await requestJson(url)
    const model = helpers.normalizeCivitaiModel(payload)
    if (!model.id) throw httpError('CIVITAI_MODEL', 'CivitAI did not return that model.')
    cacheSet(url, model)
    return model
  }

  const getEnums = async () => {
    const helpers = await loadHelpers()
    const url = `${CIVITAI_API_ORIGIN}/api/v1/enums`
    const cached = cacheGet(url, ENUMS_TTL_MS)
    if (cached) return cached
    try {
      const payload = await requestJson(url)
      const options = helpers.civitaiEnumOptions(payload)
      cacheSet(url, options)
      return options
    } catch (error) {
      // Filter dropdowns must still work offline; the fallback list is built in.
      const options = { ...helpers.civitaiEnumOptions(null), error: error?.message || String(error) }
      return options
    }
  }

  /**
   * Phase 2: the examples behind a version's showcase, with their generation
   * data (prompt, settings, whether a ComfyUI workflow is attached). Workflow
   * graphs stay out of the page; `getImageWorkflow` fetches one on demand.
   */
  const getImageExamples = async (input = {}) => {
    const helpers = await loadImageHelpers()
    const url = helpers.civitaiImagesUrl({
      modelVersionId: input?.versionId,
      username: input?.username,
      nsfw: input?.nsfw === true,
      cursor: input?.cursor,
    })
    if (!url) throw new Error('A CivitAI model version id is required.')
    const cached = cacheGet(url, PAGE_TTL_MS)
    if (cached) return cached
    const page = helpers.normalizeCivitaiImagePage(await requestJson(url))
    cacheSet(url, page)
    return page
  }

  /** The ComfyUI workflow saved with one example image (UI format, ready to import). */
  const getImageWorkflow = async (input = {}) => {
    const helpers = await loadImageHelpers()
    const imageId = Number(input?.imageId)
    if (!Number.isInteger(imageId) || imageId <= 0) throw new Error('A CivitAI image id is required.')
    const url = helpers.civitaiImagesUrl({ imageId, nsfw: input?.nsfw === true })
    const page = helpers.normalizeCivitaiImagePage(await requestJson(url), { includeWorkflow: true })
    const image = page.images.find((entry) => entry.id === imageId) || null
    if (!image) throw httpError('CIVITAI_IMAGE', 'CivitAI did not return that image.')
    if (!image.workflow) throw httpError('CIVITAI_NO_WORKFLOW', 'That image has no ComfyUI workflow attached.')
    return { image }
  }

  /** Test button: CivitAI has no whoami endpoint, so probe the auth-gated list. */
  const testToken = async () => {
    const token = await readToken()
    if (!token) return { ok: false, reason: 'missing', message: 'Save a CivitAI API token first.' }
    await throttle()
    let response = null
    try {
      response = await fetchImpl(CIVITAI_TOKEN_PROBE_URL, {
        headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
        redirect: 'follow',
      })
    } catch (error) {
      return { ok: false, reason: 'network', message: `Could not reach civitai.com: ${error?.message || String(error)}` }
    }
    if (response.ok) return { ok: true, reason: 'valid', message: 'Your CivitAI token works.' }
    if (response.status === 401 || response.status === 403) {
      return { ok: false, reason: 'rejected', message: 'CivitAI rejected this token.' }
    }
    if (response.status === 429) {
      return { ok: false, reason: 'locked', message: civitaiTokenProblemMessage(429) }
    }
    return {
      ok: false,
      reason: 'unexpected',
      message: `CivitAI answered HTTP ${response.status}. Try again in a moment.`,
    }
  }

  /**
   * Progress goes to the open browser window and, when an agent started the
   * install, to that caller as well — it has no window to watch.
   */
  const emitProgress = (payload, onProgress = null) => {
    try {
      emit('civitai:progress', payload)
    } catch {
      // A closed window must not fail an install.
    }
    if (typeof onProgress !== 'function') return
    try {
      onProgress(payload)
    } catch {
      // A listener must not fail an install.
    }
  }

  const overallPercent = (completedTasks, totalTasks, taskPercent) => {
    if (!totalTasks) return 0
    const fraction = Number.isFinite(taskPercent) ? Math.max(0, Math.min(100, taskPercent)) / 100 : 0
    return Math.max(0, Math.min(100, Math.round(((completedTasks + fraction) / totalTasks) * 100)))
  }

  const hashFile = (filePath) => new Promise((resolve, reject) => {
    const digest = crypto.createHash('sha256')
    const stream = fsSync.createReadStream(filePath)
    stream.on('data', (chunk) => digest.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(digest.digest('hex')))
  })

  const fileSize = async (filePath) => {
    try {
      return (await fs.stat(filePath)).size
    } catch {
      return -1
    }
  }

  const discardFile = async (filePath) => {
    try {
      await fs.unlink(filePath)
    } catch {
      // Already gone.
    }
  }

  /** Parse `Content-Range: bytes 100-999/1000` → total size. */
  const totalFromContentRange = (value) => {
    const match = String(value || '').match(/\/(\d+)\s*$/)
    return match ? Number(match[1]) : 0
  }

  /**
   * Download one task into `targetPath` with progress, Range resume and the
   * published SHA-256. A partial `.part` file is kept after a network failure
   * so the next attempt resumes; it is deleted when the bytes do not verify.
   */
  const downloadTask = async (task, targetPath, { currentTaskIndex, totalTasks, completedTasks, onProgress = null }) => {
    const helpers = await loadHelpers()
    const report = (payload) => emitProgress(payload, onProgress)
    const url = helpers.civitaiDownloadUrl(task.civitai?.versionId, task.civitai?.fileId)
    const partialPath = `${targetPath}.part`
    const currentLabel = task.displayName || task.filename
    await fs.mkdir(path.dirname(targetPath), { recursive: true })

    const existingBytes = Math.max(0, await fileSize(partialPath))
    const token = await readToken()
    const headers = {}
    if (token) headers.Authorization = `Bearer ${token}`
    if (existingBytes > 0) headers.Range = `bytes=${existingBytes}-`

    report({
      stage: 'download', status: 'active', currentLabel, currentTaskIndex, totalTasks, completedTasks,
      taskPercent: existingBytes > 0 ? null : 0, bytesDownloaded: existingBytes, totalBytes: Number(task.sizeBytes) || 0,
      overallPercent: overallPercent(completedTasks, totalTasks, 0),
      message: existingBytes > 0 ? `Resuming ${task.filename}...` : `Downloading ${task.filename}...`,
    })

    let response = null
    try {
      response = await fetchImpl(url, { headers, redirect: 'follow' })
    } catch (error) {
      throw httpError('CIVITAI_NETWORK', `Could not reach civitai.com: ${error?.message || String(error)}`)
    }

    if (response.status === 416 && existingBytes > 0) {
      // The partial file no longer matches what the server serves.
      await discardFile(partialPath)
      return downloadTask(task, targetPath, { currentTaskIndex, totalTasks, completedTasks })
    }
    if (!response.ok) {
      if (headers.Authorization && TOKEN_PROBLEM_STATUSES.has(response.status)) {
        throw httpError('CIVITAI_TOKEN_REJECTED', `Download failed for ${task.filename}. ${civitaiTokenProblemMessage(response.status)}`, response.status)
      }
      throw httpError(
        `HTTP_${response.status}`,
        `Download failed for ${task.filename} (HTTP ${response.status}).`,
        response.status,
      )
    }

    const resumed = response.status === 206 && existingBytes > 0
    const totalBytes = resumed
      ? totalFromContentRange(response.headers.get('content-range')) || Number(task.sizeBytes) || 0
      : Number(response.headers.get('content-length')) || Number(task.sizeBytes) || 0

    let bytesDownloaded = resumed ? existingBytes : 0
    let lastProgressAt = 0
    let activeFileStream = null
    const startedAt = now()

    try {
      if (!response.body) {
        const buffer = Buffer.from(await response.arrayBuffer())
        if (resumed) await fs.appendFile(partialPath, buffer)
        else await fs.writeFile(partialPath, buffer)
        bytesDownloaded += buffer.length
      } else {
        await new Promise((resolve, reject) => {
          const fileStream = fsSync.createWriteStream(partialPath, { flags: resumed ? 'a' : 'w' })
          activeFileStream = fileStream
          const sourceStream = Readable.fromWeb(response.body)

          sourceStream.on('data', (chunk) => {
            bytesDownloaded += chunk.length
            const at = now()
            if (at - lastProgressAt < 500 && (!totalBytes || bytesDownloaded < totalBytes)) return
            lastProgressAt = at
            const percent = totalBytes > 0 ? Math.min(100, Math.round((bytesDownloaded / totalBytes) * 100)) : null
            report({
              stage: 'download', status: 'active', currentLabel, currentTaskIndex, totalTasks, completedTasks,
              taskPercent: percent,
              bytesDownloaded, totalBytes,
              overallPercent: overallPercent(completedTasks, totalTasks, percent),
              message: percent === null
                ? `Downloading ${task.filename}: ${helpers.formatCivitaiSize(bytesDownloaded)}`
                : `Downloading ${task.filename}: ${percent}%`,
            })
          })

          sourceStream.on('error', reject)
          fileStream.on('error', reject)
          fileStream.on('finish', resolve)
          sourceStream.pipe(fileStream)
        })
      }

      const writtenBytes = await fileSize(partialPath)
      if (totalBytes > 0 && writtenBytes !== totalBytes) {
        throw httpError(
          'CIVITAI_INCOMPLETE',
          `${task.filename} stopped at ${helpers.formatCivitaiSize(writtenBytes)} of ${helpers.formatCivitaiSize(totalBytes)}. Install it again to resume.`,
        )
      }

      if (task.sha256) {
        const actual = await hashFile(partialPath)
        if (actual !== String(task.sha256).trim().toLowerCase()) {
          await discardFile(partialPath)
          throw httpError(
            'CIVITAI_CHECKSUM',
            `Checksum mismatch for ${task.filename}. Expected ${task.sha256}, got ${actual}.`,
          )
        }
      }

      await fs.rename(partialPath, targetPath)
      report({
        stage: 'download', status: 'complete', level: 'success', currentLabel, currentTaskIndex, totalTasks,
        completedTasks: completedTasks + 1, taskPercent: 100, bytesDownloaded: writtenBytes, totalBytes: writtenBytes,
        overallPercent: overallPercent(completedTasks + 1, totalTasks, 100),
        message: `${task.filename}: saved to ${targetPath}`,
      })
      return {
        filename: task.filename, targetPath, skipped: false, bytesDownloaded: writtenBytes,
        durationMs: Math.max(0, now() - startedAt),
        sha256: task.sha256 || '',
      }
    } catch (error) {
      // Windows keeps an open handle on the partial file; close it before any
      // unlink so a failed attempt does not leak a locked file.
      if (activeFileStream && !activeFileStream.closed) {
        await new Promise((resolve) => {
          activeFileStream.on('close', resolve)
          activeFileStream.destroy()
          setTimeout(resolve, 1000)
        })
      }
      throw error
    }
  }

  /**
   * True when the file already at `targetPath` is the CivitAI file: same
   * SHA-256 when CivitAI publishes one (big files: same size, as the
   * installed check does), otherwise the same size, or just the name when
   * CivitAI gives no size.
   */
  const existingTargetIsThisFile = async (helpers, task, targetPath) => {
    let stat = null
    try {
      stat = await fs.stat(targetPath)
    } catch {
      return false
    }
    if (!stat.isFile()) return false
    const entry = { name: task.filename, path: targetPath, size: stat.size }
    let match = helpers.matchCivitaiInstalledFile(task, [entry])
    if (match.state === 'hash-needed') {
      try {
        entry.sha256 = await hashFile(targetPath)
      } catch {
        return false
      }
      match = helpers.matchCivitaiInstalledFile(task, [entry])
    }
    return match.installed === true
  }

  /**
   * Install one model's files: `{ comfyRootPath, tasks: [descriptor] }`.
   * Targets come from the injected folder resolver, i.e. the same
   * extra_model_paths-aware logic workflow setup uses.
   */
  const installModel = async ({ comfyRootPath = '', tasks = [], onProgress = null } = {}) => {
    if (installing) throw new Error('Wait for the current CivitAI download to finish first.')
    // An agent-started install has no open browser window to read the progress
    // events, so the caller tracks the same payloads through onProgress.
    const reportProgress = (payload) => emitProgress(payload, onProgress)
    const list = (Array.isArray(tasks) ? tasks : []).filter((task) => task && typeof task === 'object')
    if (!list.length) throw new Error('Nothing to install.')
    if (list.length > 20) throw new Error('Install at most 20 files at a time.')

    // Claim the installer before the first await, so a second click is refused.
    installing = true
    const results = []
    const errors = []
    try {
      const helpers = await loadHelpers()
      const totalTasks = list.length
      reportProgress({
        stage: 'install', status: 'active', totalTasks, completedTasks: 0, overallPercent: 0,
        message: 'Starting CivitAI download...',
      })

      for (const [index, task] of list.entries()) {
        const currentTaskIndex = index + 1
        const currentLabel = task.displayName || task.filename || 'CivitAI file'
        try {
          const versionId = Number(task.civitai?.versionId)
          const fileId = Number(task.civitai?.fileId)
          if (!Number.isInteger(versionId) || versionId <= 0) throw new Error('A CivitAI model version id is required.')
          if (!Number.isInteger(fileId) || fileId <= 0) throw new Error('A CivitAI file id is required.')
          const filename = helpers.safeCivitaiFilename(task.filename, '')
          if (!filename) throw new Error('That CivitAI file has no usable file name.')

          const folder = await resolveTargetFolder({ comfyRootPath, task })
          if (!folder) throw new Error('Could not work out where to save this file.')
          const targetPath = path.join(folder, filename)

          const normalizedTask = {
            ...task,
            filename,
            sizeBytes: Number(task.sizeBytes) > 0 ? Math.round(Number(task.sizeBytes)) : 0,
            sha256: String(task.sha256 || '').trim().toLowerCase(),
            civitai: { versionId, fileId },
          }

          if (fsSync.existsSync(targetPath)) {
            // Never overwrite the user's file, and never call a different
            // file with the same name "already installed".
            if (!(await existingTargetIsThisFile(helpers, normalizedTask, targetPath))) {
              throw new Error(
                `A different file named ${filename} is already in ${folder}. Nothing was downloaded and that file was left alone. `
                + 'Rename or move it and install again, or use "Install into a folder you pick".',
              )
            }
            reportProgress({
              stage: 'download', status: 'complete', level: 'success', currentLabel, currentTaskIndex, totalTasks,
              completedTasks: currentTaskIndex, taskPercent: 100, overallPercent: overallPercent(currentTaskIndex, totalTasks, 100),
              message: `${filename}: already exists, skipping.`,
            })
            results.push({ filename, targetPath, skipped: true, bytesDownloaded: 0, sha256: '' })
            continue
          }

          results.push(await downloadTask(normalizedTask, targetPath, {
            currentTaskIndex, totalTasks, completedTasks: index, onProgress,
          }))
        } catch (error) {
          errors.push(error?.message || `Failed to install ${currentLabel}.`)
          reportProgress({
            stage: 'download', status: 'complete', level: 'error', currentLabel, currentTaskIndex, totalTasks,
            completedTasks: currentTaskIndex, taskPercent: null, overallPercent: overallPercent(currentTaskIndex, totalTasks, 0),
            message: error?.message || `Failed to install ${currentLabel}.`,
          })
        }
      }

      reportProgress({
        stage: 'install', status: 'finished', level: errors.length ? 'warning' : 'success',
        totalTasks, completedTasks: totalTasks, overallPercent: 100,
        message: errors.length ? 'CivitAI install finished with errors.' : 'CivitAI install finished.',
      })
      return { results, errors }
    } finally {
      installing = false
    }
  }

  return {
    describeSettings,
    forgetToken,
    getEnums,
    getImageExamples,
    getImageWorkflow,
    getModel,
    installModel,
    isInstalling: () => installing,
    readToken,
    saveSettings,
    searchModels,
    testToken,
  }
}

module.exports = { CIVITAI_SETTING_KEY, createCivitaiBrowser }
