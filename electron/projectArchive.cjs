'use strict'

// Archive a project into one self-contained folder or .zip.
//
// The project folder is copied as it is, media that lives outside the
// project folder is collected into Media/External/, and the copied project
// file points every collected asset at its project-relative path. The
// original project is only read, never written.
//
// Output is written next to its final name with a ".part" suffix and renamed
// on success; a failure or cancel removes the partial output.

const fs = require('fs')
const fsp = fs.promises
const path = require('path')
const { Transform } = require('stream')
const { pipeline } = require('stream/promises')
const { inspectLocalFilePath, resolveAssetLocalPath } = require('./mediaHealth.cjs')

const PROJECT_FILENAMES = ['project.comfystudio', 'project.storyflow']
// Rebuildable on demand: proxies, playback caches, optical-flow and render
// bakes live in cache/, video posters and filmstrip sprites in thumbnails/.
const CACHE_DIRS = ['cache', 'thumbnails']
const EXTERNAL_DIR = 'Media/External'
// Asset fields that point into the cache folders; dropped when caches stay
// behind so the archived project rebuilds them instead of loading dead paths.
const CACHE_ASSET_FIELDS = [
  'proxyPath', 'proxyStatus', 'proxyUrl',
  'playbackCachePath', 'playbackCacheStatus', 'playbackCacheUrl',
  'sprite', 'poster',
]
// Fields that may hold the asset's own media path (same list the media
// health check reads), rewritten when they name the collected file.
const ASSET_PATH_FIELDS = ['absolutePath', 'filePath', 'sourcePath', 'localPath']
const ASSET_SETTINGS_PATH_FIELDS = ['absolutePath', 'sourcePath', 'path']
// Already-compressed media gains nothing from deflate; store it as is.
const STORED_EXTENSIONS = new Set([
  'mp4', 'mov', 'm4v', 'mkv', 'webm', 'avi', 'mxf', 'gif', 'png', 'jpg', 'jpeg', 'webp', 'avif', 'heic',
  'mp3', 'm4a', 'aac', 'ogg', 'opus', 'flac', 'zip', '7z', 'safetensors',
])
const PROGRESS_INTERVAL_MS = 120

class ProjectArchiveError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'ProjectArchiveError'
    this.code = code
  }
}

const caseInsensitiveFs = (platform = process.platform) => platform === 'win32' || platform === 'darwin'

function pathKey(filePath, platform = process.platform) {
  const resolved = path.resolve(String(filePath || ''))
  return caseInsensitiveFs(platform) ? resolved.toLowerCase() : resolved
}

function isInsideDir(childPath, dirPath, platform = process.platform) {
  const child = pathKey(childPath, platform)
  const dir = pathKey(dirPath, platform)
  if (child === dir) return false
  const prefix = dir.endsWith(path.sep) ? dir : `${dir}${path.sep}`
  return child.startsWith(prefix)
}

const toPortable = (relativePath) => String(relativePath || '').split(path.sep).join('/')
const fromPortable = (root, portable) => path.join(root, ...String(portable || '').split('/').filter(Boolean))

/** Unique file name inside one folder: "clip.mp4", then "clip_1.mp4", "clip_2.mp4"... */
function uniqueFileName(fileName, taken) {
  const name = String(fileName || 'media') || 'media'
  const ext = path.extname(name)
  const base = ext ? name.slice(0, -ext.length) : name
  let candidate = name
  for (let index = 1; taken.has(candidate.toLowerCase()); index += 1) {
    candidate = `${base}_${index}${ext}`
  }
  taken.add(candidate.toLowerCase())
  return candidate
}

/** A folder/file name that every desktop OS accepts. */
function safeArchiveName(value, fallback = 'Project') {
  const cleaned = String(value || '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/[. ]+$/g, '')
    .trim()
  return cleaned || fallback
}

async function readProjectDocument(projectPath) {
  for (const fileName of PROJECT_FILENAMES) {
    let raw
    try {
      raw = await fsp.readFile(path.join(projectPath, fileName), 'utf8')
    } catch {
      continue
    }
    try {
      const project = JSON.parse(raw)
      if (!project || typeof project !== 'object' || Array.isArray(project)) throw new Error('not an object')
      return { fileName, project }
    } catch {
      throw new ProjectArchiveError('INVALID_PROJECT', `The project file (${fileName}) is damaged and cannot be archived.`)
    }
  }
  throw new ProjectArchiveError('NOT_A_PROJECT', 'This folder does not contain a Drama Studio project file.')
}

async function walkProjectFiles(projectRoot, { includeCaches, skipNames }) {
  const files = []
  const skipTopLevel = new Set((includeCaches ? [] : CACHE_DIRS).map((name) => name.toLowerCase()))
  const walk = async (dir, depth) => {
    const entries = await fsp.readdir(dir, { withFileTypes: true })
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name)
      if (depth === 0 && skipTopLevel.has(entry.name.toLowerCase())) continue
      if (depth === 0 && skipNames.has(entry.name.toLowerCase())) continue
      // Links could point anywhere (or loop); only real files and folders travel.
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        await walk(fullPath, depth + 1)
      } else if (entry.isFile()) {
        const stat = await fsp.stat(fullPath)
        files.push({ source: fullPath, rel: toPortable(path.relative(projectRoot, fullPath)), size: stat.size })
      }
    }
  }
  await walk(projectRoot, 0)
  return files
}

/**
 * Work out what an archive of this project contains, without writing
 * anything. Missing media is reported and left as it is.
 */
async function planProjectArchive({ projectPath, collectExternal = true, includeCaches = false, platform = process.platform } = {}) {
  const raw = String(projectPath || '').trim()
  if (!raw || !path.isAbsolute(raw)) throw new ProjectArchiveError('BAD_PROJECT_PATH', 'Choose a project folder to archive.')
  const projectRoot = path.resolve(raw)
  let rootStat = null
  try { rootStat = await fsp.stat(projectRoot) } catch { /* reported below */ }
  if (!rootStat?.isDirectory()) throw new ProjectArchiveError('BAD_PROJECT_PATH', 'The project folder was not found.')

  const { fileName: projectFileName, project } = await readProjectDocument(projectRoot)
  const files = await walkProjectFiles(projectRoot, {
    includeCaches,
    skipNames: new Set([projectFileName.toLowerCase()]),
  })

  const takenExternalNames = new Set(
    files
      .filter((file) => file.rel.toLowerCase().startsWith(`${EXTERNAL_DIR.toLowerCase()}/`) && !file.rel.slice(EXTERNAL_DIR.length + 1).includes('/'))
      .map((file) => file.rel.slice(EXTERNAL_DIR.length + 1).toLowerCase()),
  )
  const assets = Array.isArray(project.assets) ? project.assets : []
  const assetPlans = new Array(assets.length).fill(null)
  const external = []
  const externalByKey = new Map()
  const missing = []
  const notCollected = []

  assets.forEach((asset, index) => {
    if (!asset || typeof asset !== 'object') return
    const localPath = resolveAssetLocalPath(asset, projectRoot)
    if (!localPath) return
    const info = inspectLocalFilePath(localPath)
    const label = { id: asset.id || null, name: asset.name || asset.id || path.basename(localPath), path: localPath }
    if (!info.exists || !info.isFile) {
      missing.push({ ...label, reason: info.exists ? 'notAFile' : (info.missingReason || 'missing') })
      return
    }
    if (isInsideDir(localPath, projectRoot, platform)) {
      assetPlans[index] = { kind: 'project', source: localPath, rel: toPortable(path.relative(projectRoot, localPath)) }
      return
    }
    if (!collectExternal) {
      notCollected.push(label)
      return
    }
    const key = pathKey(localPath, platform)
    let entry = externalByKey.get(key)
    if (!entry) {
      entry = { source: localPath, rel: `${EXTERNAL_DIR}/${uniqueFileName(path.basename(localPath), takenExternalNames)}`, size: info.size, assetIds: [] }
      externalByKey.set(key, entry)
      external.push(entry)
    }
    entry.assetIds.push(asset.id || null)
    assetPlans[index] = { kind: 'external', source: localPath, rel: entry.rel }
  })

  const projectBytes = Buffer.byteLength(JSON.stringify(project, null, 2))
  const totalBytes = files.reduce((sum, file) => sum + file.size, 0)
    + external.reduce((sum, file) => sum + file.size, 0)
    + projectBytes
  return {
    projectRoot,
    projectFileName,
    projectName: String(project.name || '').trim() || path.basename(projectRoot),
    project,
    files,
    external,
    missing,
    notCollected,
    assetPlans,
    collectExternal: Boolean(collectExternal),
    includeCaches: Boolean(includeCaches),
    platform,
    totals: {
      fileCount: files.length + external.length + 1,
      totalBytes,
      externalCount: external.length,
      externalBytes: external.reduce((sum, file) => sum + file.size, 0),
      missingCount: missing.length,
      notCollectedCount: notCollected.length,
    },
  }
}

/** Plan summary safe to hand to the renderer (no project body, short lists). */
function summarizePlan(plan, limit = 50) {
  return {
    projectName: plan.projectName,
    projectPath: plan.projectRoot,
    collectExternal: plan.collectExternal,
    includeCaches: plan.includeCaches,
    ...plan.totals,
    missing: plan.missing.slice(0, limit).map(({ id, name, path: filePath }) => ({ id, name, path: filePath })),
    notCollected: plan.notCollected.slice(0, limit).map(({ id, name, path: filePath }) => ({ id, name, path: filePath })),
  }
}

// Same rule as duplicateProjectFolder: strings that start with the project
// root move to the new root, everything else is left alone.
function remapRootPrefix(value, sourceRoot, targetRoot, platform) {
  if (typeof value === 'string') {
    if (!value) return value
    const source = sourceRoot.replace(/\\/g, '/').replace(/\/+$/g, '')
    const target = targetRoot.replace(/\\/g, '/').replace(/\/+$/g, '')
    const normalized = value.replace(/\\/g, '/')
    const compare = caseInsensitiveFs(platform) ? (text) => text.toLowerCase() : (text) => text
    const normalizedKey = compare(normalized)
    const sourceKey = compare(source)
    if (normalizedKey !== sourceKey && !normalizedKey.startsWith(`${sourceKey}/`)) return value
    const remapped = `${target}${normalized.slice(source.length)}`
    return value.includes('\\') ? remapped.replace(/\//g, '\\') : remapped
  }
  if (Array.isArray(value)) return value.map((item) => remapRootPrefix(item, sourceRoot, targetRoot, platform))
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, remapRootPrefix(item, sourceRoot, targetRoot, platform)]))
  }
  return value
}

function pointsAt(value, sourcePath, projectRoot, platform) {
  if (typeof value !== 'string' || !value.trim()) return false
  const raw = value.trim()
  if (/^(https?|blob|data):/i.test(raw)) return false
  const local = resolveAssetLocalPath({ path: raw }, projectRoot)
  return Boolean(local) && pathKey(local, platform) === pathKey(sourcePath, platform)
}

/**
 * The archived copy of the project document. Collected and in-project media
 * get a project-relative `path`; for a folder archive `absolutePath` names the
 * file in the archive, for a zip (whose location is unknown) it is left out
 * and resolved from `path` when the project opens.
 */
function rewriteProjectForArchive(plan, { archiveRoot = '' } = {}) {
  const platform = plan.platform || process.platform
  let project = JSON.parse(JSON.stringify(plan.project))
  if (archiveRoot) project = remapRootPrefix(project, plan.projectRoot, archiveRoot, platform)
  if (!Array.isArray(project.assets)) return project

  project.assets = project.assets.map((asset, index) => {
    if (!asset || typeof asset !== 'object') return asset
    const next = { ...asset }
    const original = plan.project.assets[index] || {}
    const assetPlan = plan.assetPlans[index]
    if (assetPlan) {
      const archivedPath = archiveRoot ? fromPortable(archiveRoot, assetPlan.rel) : assetPlan.rel
      next.path = assetPlan.rel
      if (archiveRoot) next.absolutePath = archivedPath
      else delete next.absolutePath
      for (const field of ASSET_PATH_FIELDS) {
        if (field === 'absolutePath') continue
        if (pointsAt(original[field], assetPlan.source, plan.projectRoot, platform)) next[field] = archivedPath
      }
      if (original.settings && typeof original.settings === 'object') {
        next.settings = { ...next.settings }
        for (const field of ASSET_SETTINGS_PATH_FIELDS) {
          if (pointsAt(original.settings[field], assetPlan.source, plan.projectRoot, platform)) next.settings[field] = archivedPath
        }
      }
      if (typeof next.url === 'string' && /^file:/i.test(next.url)) next.url = null
    }
    if (!plan.includeCaches) {
      for (const field of CACHE_ASSET_FIELDS) delete next[field]
    }
    return next
  })
  return project
}

async function pathTaken(candidate) {
  try {
    await fsp.lstat(candidate)
    return true
  } catch {
    return false
  }
}

async function chooseOutputPath(destinationDir, baseName, extension) {
  for (let index = 1; index < 1000; index += 1) {
    const name = index === 1 ? `${baseName}${extension}` : `${baseName} (${index})${extension}`
    const finalPath = path.join(destinationDir, name)
    if (!(await pathTaken(finalPath)) && !(await pathTaken(`${finalPath}.part`))) return finalPath
  }
  throw new ProjectArchiveError('NO_FREE_NAME', 'Could not find a free name for the archive in that folder.')
}

function abortError() {
  return new ProjectArchiveError('CANCELED', 'Archiving was canceled.')
}

function createProgressReporter(onProgress, totals) {
  let processedBytes = 0
  let processedFiles = 0
  let lastSent = 0
  const send = (force = false, extra = {}) => {
    if (typeof onProgress !== 'function') return
    const now = Date.now()
    if (!force && now - lastSent < PROGRESS_INTERVAL_MS) return
    // Phase changes do not hold back the first byte count.
    if (!force) lastSent = now
    try {
      onProgress({
        processedBytes: Math.min(processedBytes, totals.totalBytes),
        totalBytes: totals.totalBytes,
        processedFiles,
        totalFiles: totals.fileCount,
        ...extra,
      })
    } catch { /* a progress listener never breaks the archive */ }
  }
  return {
    addBytes(count) { processedBytes += count; send() },
    setBytes(count) { processedBytes = count; send() },
    fileDone(name) { processedFiles += 1; send(false, { currentFile: name }) },
    finish(extra) { send(true, extra) },
  }
}

async function copyFileWithProgress(source, target, { signal, progress }) {
  await fsp.mkdir(path.dirname(target), { recursive: true })
  const reader = fs.createReadStream(source)
  reader.on('data', (chunk) => progress.addBytes(chunk.length))
  await pipeline(reader, fs.createWriteStream(target, { flags: 'wx' }), { signal })
}

async function writeFolderArchive(plan, entries, projectJson, partialPath, { signal, progress }) {
  await fsp.mkdir(partialPath)
  for (const entry of entries) {
    if (signal?.aborted) throw abortError()
    await copyFileWithProgress(entry.source, fromPortable(partialPath, entry.rel), { signal, progress })
    progress.fileDone(path.basename(entry.source))
  }
  if (signal?.aborted) throw abortError()
  await fsp.writeFile(path.join(partialPath, plan.projectFileName), projectJson, { flag: 'wx' })
  progress.addBytes(Buffer.byteLength(projectJson))
  progress.fileDone(plan.projectFileName)
}

async function writeZipArchive(plan, entries, projectJson, partialPath, topFolder, { signal, progress, archiverFactory }) {
  const createArchive = archiverFactory || require('archiver')
  const archive = createArchive('zip', { zlib: { level: 6 }, forceLocalTime: true })
  const output = fs.createWriteStream(partialPath, { flags: 'wx' })
  // archiver reports progress per finished entry; counting the bytes on
  // their way to disk keeps one big clip from looking stuck (and lets a
  // cancel land mid-file). Media is stored, so written ~= read.
  const counter = new Transform({
    transform(chunk, _encoding, callback) {
      progress.addBytes(chunk.length)
      callback(null, chunk)
    },
  })
  const done = new Promise((resolve, reject) => {
    output.on('close', resolve)
    output.on('error', reject)
    counter.on('error', reject)
    archive.on('error', reject)
    // A source file that vanished mid-run would make a silently incomplete
    // archive; treat every warning as a failure.
    archive.on('warning', reject)
  })
  done.catch(() => { /* awaited below; after a cancel nobody listens any more */ })
  const onAbort = () => {
    archive.abort()
    counter.destroy()
    output.destroy()
  }
  signal?.addEventListener('abort', onAbort, { once: true })
  archive.on('entry', (entry) => progress.fileDone(path.posix.basename(entry?.name || '')))
  archive.pipe(counter).pipe(output)
  try {
    for (const entry of entries) {
      const ext = path.extname(entry.source).slice(1).toLowerCase()
      archive.file(entry.source, { name: `${topFolder}/${entry.rel}`, store: STORED_EXTENSIONS.has(ext) })
    }
    archive.append(Buffer.from(projectJson), { name: `${topFolder}/${plan.projectFileName}` })
    archive.finalize().catch(() => { /* surfaced through the error events */ })
    await Promise.race([
      done,
      new Promise((_, reject) => {
        if (signal?.aborted) reject(abortError())
        signal?.addEventListener('abort', () => reject(abortError()), { once: true })
      }),
    ])
  } catch (error) {
    // Windows will not delete the .part file while the handle is still open.
    if (!output.closed) {
      output.destroy()
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 2000)
        output.once('close', () => { clearTimeout(timer); resolve() })
      })
    }
    throw error
  } finally {
    signal?.removeEventListener('abort', onAbort)
  }
  if (signal?.aborted) throw abortError()
}

/**
 * Write the archive described by `plan` into `destinationDir`.
 * @returns {Promise<{ok: true, outputPath: string, format: string, fileCount: number, totalBytes: number, collectedCount: number, missing: object[]}>}
 */
async function runProjectArchive(plan, { format = 'folder', destinationDir, signal, onProgress, archiverFactory } = {}) {
  if (format !== 'folder' && format !== 'zip') throw new ProjectArchiveError('BAD_FORMAT', 'Choose Folder or .zip.')
  const destRaw = String(destinationDir || '').trim()
  if (!destRaw || !path.isAbsolute(destRaw)) throw new ProjectArchiveError('BAD_DESTINATION', 'Choose where to save the archive.')
  const destination = path.resolve(destRaw)
  let destStat = null
  try { destStat = await fsp.stat(destination) } catch { /* reported below */ }
  if (!destStat?.isDirectory()) throw new ProjectArchiveError('BAD_DESTINATION', 'The destination folder was not found.')
  if (pathKey(destination, plan.platform) === pathKey(plan.projectRoot, plan.platform) || isInsideDir(destination, plan.projectRoot, plan.platform)) {
    throw new ProjectArchiveError('BAD_DESTINATION', 'Save the archive outside the project folder.')
  }
  if (signal?.aborted) throw abortError()

  const baseName = safeArchiveName(plan.projectName, safeArchiveName(path.basename(plan.projectRoot)))
  const outputPath = await chooseOutputPath(destination, baseName, format === 'zip' ? '.zip' : '')
  const partialPath = `${outputPath}.part`
  const archiveRoot = format === 'folder' ? outputPath : ''
  const projectJson = JSON.stringify(rewriteProjectForArchive(plan, { archiveRoot }), null, 2)
  const entries = [...plan.files, ...plan.external]
  const totals = {
    fileCount: entries.length + 1,
    totalBytes: entries.reduce((sum, entry) => sum + entry.size, 0) + Buffer.byteLength(projectJson),
  }
  const progress = createProgressReporter(onProgress, totals)
  progress.finish({ phase: 'copying' })

  try {
    if (format === 'folder') {
      await writeFolderArchive(plan, entries, projectJson, partialPath, { signal, progress })
    } else {
      await writeZipArchive(plan, entries, projectJson, partialPath, path.basename(outputPath, '.zip'), { signal, progress, archiverFactory })
    }
    if (signal?.aborted) throw abortError()
    await fsp.rename(partialPath, outputPath)
  } catch (error) {
    await fsp.rm(partialPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {})
    if (signal?.aborted || error?.name === 'AbortError') throw abortError()
    throw error
  }

  progress.setBytes(totals.totalBytes)
  progress.finish({ phase: 'done' })
  return {
    ok: true,
    outputPath,
    format,
    fileCount: totals.fileCount,
    totalBytes: totals.totalBytes,
    collectedCount: plan.external.length,
    missing: summarizePlan(plan).missing,
    missingCount: plan.missing.length,
  }
}

function errorResult(error) {
  if (error instanceof ProjectArchiveError) return { ok: false, code: error.code, error: error.message }
  return { ok: false, code: 'FAILED', error: error?.message || 'Archiving failed.' }
}

function readOptions(input) {
  const options = input && typeof input === 'object' && !Array.isArray(input) ? input : {}
  return {
    collectExternal: options.collectExternal !== false,
    includeCaches: options.includeCaches === true,
  }
}

/**
 * IPC: project:archive:preview, project:archive (one job at a time, progress
 * on project:archive:progress) and project:archive:cancel. Every channel is
 * also covered by the app-wide sender guard (ipcSenderGuard.cjs).
 */
function registerProjectArchiveIpc({ ipcMain, getMainWindow, archiverFactory } = {}) {
  let current = null
  const allowed = (event) => {
    const win = getMainWindow?.()
    return !win || event?.sender === win.webContents
  }
  const denied = { ok: false, code: 'NOT_ALLOWED', error: 'Not allowed.' }

  ipcMain.handle('project:archive:preview', async (event, projectPath, options) => {
    if (!allowed(event)) return denied
    try {
      const plan = await planProjectArchive({ projectPath: String(projectPath || ''), ...readOptions(options) })
      return { ok: true, summary: summarizePlan(plan) }
    } catch (error) {
      return errorResult(error)
    }
  })

  ipcMain.handle('project:archive', async (event, request) => {
    if (!allowed(event)) return denied
    if (current) return { ok: false, code: 'BUSY', error: 'An archive is already being written.' }
    const input = request && typeof request === 'object' && !Array.isArray(request) ? request : {}
    const controller = new AbortController()
    current = { controller }
    const sender = event.sender
    const send = (payload) => {
      try {
        if (!sender.isDestroyed?.()) sender.send('project:archive:progress', payload)
      } catch { /* window went away */ }
    }
    try {
      const plan = await planProjectArchive({ projectPath: String(input.projectPath || ''), ...readOptions(input) })
      return await runProjectArchive(plan, {
        format: String(input.format || ''),
        destinationDir: String(input.destinationDir || ''),
        signal: controller.signal,
        onProgress: send,
        archiverFactory,
      })
    } catch (error) {
      return errorResult(error)
    } finally {
      current = null
    }
  })

  ipcMain.handle('project:archive:cancel', async (event) => {
    if (!allowed(event)) return denied
    if (!current) return { ok: true, canceled: false }
    current.controller.abort()
    return { ok: true, canceled: true }
  })
}

module.exports = {
  CACHE_DIRS,
  EXTERNAL_DIR,
  ProjectArchiveError,
  planProjectArchive,
  registerProjectArchiveIpc,
  rewriteProjectForArchive,
  runProjectArchive,
  safeArchiveName,
  summarizePlan,
  uniqueFileName,
}
