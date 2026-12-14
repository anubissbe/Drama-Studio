'use strict'

/**
 * Project backups and sync between PCs (main process).
 *
 * Two features, no hosted service:
 *
 * 1. Restore from the automatic backups that saveProject writes into
 *    <project>/autosave (src/services/fileSystem.js). A restore either opens the
 *    backup as a copy beside the project, or replaces the project file after the
 *    current one is kept as a new backup first (the checkpoint).
 *
 * 2. A sync folder the user picks (OneDrive, Dropbox, a USB stick...). "Send"
 *    copies the project folder (without cache/autosave) to
 *    <sync>/Drama Studio Sync/<name>-<id>/project plus a manifest
 *    { projectId, name, modified, machine, contentHash }. "Get" imports it.
 *    Each machine remembers what it last sent or got per projectId, so it can
 *    tell "only they changed" (take theirs) from "both changed" (a conflict the
 *    user resolves: keep mine / take theirs / keep both). Nothing is ever
 *    overwritten without that answer.
 *
 * "Changed" compares the project JSON without the fields every save touches
 * (modified, thumbnail): the 5-minute autosave backstop rewrites `modified` on
 * an untouched project, which must not count as an edit.
 */

const crypto = require('crypto')
const fs = require('fs/promises')
const os = require('os')
const path = require('path')

const PROJECT_FILENAME = 'project.comfystudio'
const PROJECT_FILENAME_LEGACY = 'project.storyflow'
const AUTOSAVE_DIRNAME = 'autosave'
const MAX_BACKUPS = 10
const SYNC_ROOT_DIRNAME = 'Drama Studio Sync'
const SYNC_PROJECT_DIRNAME = 'project'
const MANIFEST_FILENAME = 'drama-sync.json'
const MANIFEST_FORMAT = 1
// Not sent: rebuildable caches and this machine's backups.
const SKIPPED_DIRS = new Set(['cache', AUTOSAVE_DIRNAME])
const BACKUP_NAME_PATTERN = /^project-[0-9-]+\.comfystudio$/
const VOLATILE_KEYS = new Set(['modified', 'thumbnail'])
// projectIds come from files other PCs wrote: keep them to plain ids (they key
// the sync state object and name folders).
const PROJECT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/
const isProjectId = (value) => typeof value === 'string' && PROJECT_ID_PATTERN.test(value)

class ProjectSyncError extends Error {
  constructor(code, message, details = {}) {
    super(message)
    this.code = code
    Object.assign(this, details)
  }
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue)
  if (value && typeof value === 'object') {
    const out = {}
    for (const key of Object.keys(value).sort()) {
      if (VOLATILE_KEYS.has(key)) continue
      out[key] = stableValue(value[key])
    }
    return out
  }
  return value
}

/**
 * Hash of the project's content, ignoring what every save rewrites and where
 * the project folder is (paths inside projectRoot count as the same file).
 */
function projectContentHash(projectData, projectRoot = '') {
  const portable = projectRoot ? remapProjectPaths(projectData || {}, projectRoot, '@project') : (projectData || {})
  return crypto.createHash('sha256').update(JSON.stringify(stableValue(portable))).digest('hex')
}

function timeOf(value) {
  const at = Date.parse(value || '')
  return Number.isFinite(at) ? at : 0
}

/**
 * Decide what a send or get may do.
 * local / remote: { modified, contentHash } or null. last: what this machine
 * last sent or got for the project ({ modified, contentHash }) or null.
 * Returns 'local-only' | 'remote-only' | 'in-sync' | 'local-newer' |
 * 'remote-newer' | 'conflict'.
 */
function classifySync({ local = null, remote = null, last = null } = {}) {
  if (!local && !remote) return 'in-sync'
  if (!remote) return 'local-only'
  if (!local) return 'remote-only'
  const same = (a, b) => Boolean(a && b) && (
    (a.contentHash && b.contentHash) ? a.contentHash === b.contentHash : a.modified === b.modified
  )
  if (same(local, remote)) return 'in-sync'
  // Never synced on this machine but both exist and differ: ask.
  if (!last) return 'conflict'
  const localChanged = !same(local, last)
  const remoteChanged = !same(remote, last)
  if (localChanged && remoteChanged) return 'conflict'
  if (remoteChanged) return 'remote-newer'
  if (localChanged) return 'local-newer'
  return 'in-sync'
}

function safeFolderName(name, fallback = 'Project') {
  const cleaned = String(name || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '')
  return (cleaned || fallback).slice(0, 80)
}

function syncFolderNameFor(manifest) {
  return `${safeFolderName(manifest.name)}-${String(manifest.projectId).replace(/[^a-zA-Z0-9]/g, '').slice(0, 8)}`
}

const FILE_URL_PATTERN = /^file:\/\/(?:localhost)?(\/[^?#]*)([?#].*)?$/i

/**
 * The slash-form path of a file:// URL (file:///C:/a%20b/x.jpg -> C:/a b/x.jpg),
 * or null. Works the same on every OS: sync moves projects between PCs.
 */
function fileUrlToSlashPath(value) {
  const match = FILE_URL_PATTERN.exec(value)
  if (!match) return null
  let decoded
  try { decoded = decodeURIComponent(match[1]) } catch { return null }
  return { path: /^\/[A-Za-z]:(\/|$)/.test(decoded) ? decoded.slice(1) : decoded, suffix: match[2] || '' }
}

/** file:// URL for a slash-form path (C:/a b/x.jpg -> file:///C:/a%20b/x.jpg). */
function slashPathToFileUrl(slashPath, suffix = '') {
  const encoded = slashPath.split('/').map((segment, index) => (
    index === 0 && /^[A-Za-z]:$/.test(segment) ? segment : encodeURIComponent(segment)
  )).join('/')
  return `file://${encoded.startsWith('/') ? '' : '/'}${encoded}${suffix}`
}

/**
 * Point absolute paths that lived inside sourceRoot at targetRoot instead.
 * file:// URLs (video posters, thumbnails) are remapped too, so a project that
 * moved to another PC does not keep URLs into the first PC's folder.
 */
function remapProjectPaths(value, sourceRoot, targetRoot) {
  const source = String(sourceRoot || '').replace(/\\/g, '/').replace(/\/+$/g, '')
  const target = String(targetRoot || '').replace(/\\/g, '/').replace(/\/+$/g, '')
  if (!source || !target || source.toLowerCase() === target.toLowerCase()) return value
  const sourceLower = source.toLowerCase()
  const targetUsesBackslash = String(targetRoot).includes('\\')
  const inside = (normalized) => {
    const lower = normalized.toLowerCase()
    return lower === sourceLower || lower.startsWith(`${sourceLower}/`)
  }
  const visit = (item) => {
    if (typeof item === 'string') {
      const fileUrl = /^file:/i.test(item) ? fileUrlToSlashPath(item) : null
      if (fileUrl) {
        if (!inside(fileUrl.path)) return item
        return slashPathToFileUrl(`${target}${fileUrl.path.slice(source.length)}`, fileUrl.suffix)
      }
      const normalized = item.replace(/\\/g, '/')
      if (!inside(normalized)) return item
      const remapped = `${target}${normalized.slice(source.length)}`
      return targetUsesBackslash ? remapped.replace(/\//g, '\\') : remapped
    }
    if (Array.isArray(item)) return item.map(visit)
    if (item && typeof item === 'object') {
      return Object.fromEntries(Object.entries(item).map(([key, child]) => [key, visit(child)]))
    }
    return item
  }
  return visit(value)
}

function backupFilename(date) {
  const pad = (value, length = 2) => String(value).padStart(length, '0')
  return [
    'project-', date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate()), '-',
    pad(date.getHours()), pad(date.getMinutes()), pad(date.getSeconds()), '-',
    pad(date.getMilliseconds(), 3), '.comfystudio',
  ].join('')
}

// ---------------------------------------------------------------------------
// Filesystem helpers
// ---------------------------------------------------------------------------

async function exists(target) {
  try { await fs.access(target); return true } catch { return false }
}

async function isDirectory(target) {
  try { return (await fs.stat(target)).isDirectory() } catch { return false }
}

async function projectFilePath(projectDir) {
  const primary = path.join(projectDir, PROJECT_FILENAME)
  if (await exists(primary)) return primary
  const legacy = path.join(projectDir, PROJECT_FILENAME_LEGACY)
  if (await exists(legacy)) return legacy
  return null
}

async function readJson(filePath) {
  try {
    const text = (await fs.readFile(filePath, 'utf8')).trim()
    return text ? JSON.parse(text) : null
  } catch {
    return null
  }
}

async function readProject(projectDir) {
  const filePath = await projectFilePath(projectDir)
  if (!filePath) return null
  return readJson(filePath)
}

async function writeProjectFile(projectDir, projectData) {
  await fs.writeFile(path.join(projectDir, PROJECT_FILENAME), JSON.stringify(projectData, null, 2), 'utf8')
}

async function copyTree(source, target, { skipTopLevel = new Set() } = {}) {
  await fs.mkdir(target, { recursive: true })
  const entries = await fs.readdir(source, { withFileTypes: true })
  for (const entry of entries) {
    if (skipTopLevel.has(entry.name)) continue
    const from = path.join(source, entry.name)
    const to = path.join(target, entry.name)
    if (entry.isDirectory()) await copyTree(from, to)
    else if (entry.isFile()) await fs.copyFile(from, to)
  }
}

async function uniqueChildPath(parentDir, baseName) {
  let candidate = path.join(parentDir, baseName)
  for (let index = 2; await exists(candidate); index += 1) {
    candidate = path.join(parentDir, `${baseName} (${index})`)
  }
  return candidate
}

function requireDir(value, label) {
  const dir = typeof value === 'string' && value.trim() ? path.resolve(value) : ''
  if (!dir) throw new ProjectSyncError('BAD_INPUT', `${label} is required.`)
  return dir
}

// ---------------------------------------------------------------------------
// Backups
// ---------------------------------------------------------------------------

async function listBackups(projectDir) {
  const dir = requireDir(projectDir, 'Project folder')
  const autosaveDir = path.join(dir, AUTOSAVE_DIRNAME)
  let entries = []
  try {
    entries = await fs.readdir(autosaveDir, { withFileTypes: true })
  } catch {
    return []
  }
  const backups = []
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.comfystudio')) continue
    try {
      const stat = await fs.stat(path.join(autosaveDir, entry.name))
      backups.push({ name: entry.name, modified: stat.mtime.toISOString(), size: stat.size })
    } catch { /* vanished */ }
  }
  backups.sort((a, b) => (timeOf(b.modified) - timeOf(a.modified)) || b.name.localeCompare(a.name))
  return backups
}

/** Keep the current project file as a new backup (the restore checkpoint). */
async function checkpointProject(projectDir, now = new Date()) {
  const current = await projectFilePath(projectDir)
  if (!current) return null
  const autosaveDir = path.join(projectDir, AUTOSAVE_DIRNAME)
  await fs.mkdir(autosaveDir, { recursive: true })
  let at = now.getTime()
  let name = backupFilename(new Date(at))
  while (await exists(path.join(autosaveDir, name))) {
    at += 1
    name = backupFilename(new Date(at))
  }
  await fs.copyFile(current, path.join(autosaveDir, name))
  // Same cap as the autosave writer, but never drop the checkpoint just made.
  const backups = await listBackups(projectDir)
  const stale = backups.filter((backup) => backup.name !== name).slice(MAX_BACKUPS - 1)
  await Promise.all(stale.map((backup) => fs.rm(path.join(autosaveDir, backup.name), { force: true })))
  return name
}

async function restoreBackup({ projectDir, backupName, mode = 'copy', now = new Date() } = {}) {
  const dir = requireDir(projectDir, 'Project folder')
  const name = path.basename(String(backupName || ''))
  if (!BACKUP_NAME_PATTERN.test(name) || name !== backupName) {
    throw new ProjectSyncError('BAD_INPUT', 'That is not one of this project\'s backups.')
  }
  const backupPath = path.join(dir, AUTOSAVE_DIRNAME, name)
  const backupData = await readJson(backupPath)
  if (!backupData) throw new ProjectSyncError('BAD_BACKUP', 'This backup could not be read.')

  if (mode === 'replace') {
    const checkpoint = await checkpointProject(dir, now)
    await writeProjectFile(dir, { ...backupData, modified: now.toISOString() })
    return { path: dir, name: backupData.name || path.basename(dir), checkpoint }
  }
  if (mode !== 'copy') throw new ProjectSyncError('BAD_INPUT', 'Unknown restore mode.')

  const current = (await readProject(dir)) || backupData
  const stamp = new Date(timeOf(backupData.modified) || now.getTime())
  const pad = (value) => String(value).padStart(2, '0')
  const label = `${stamp.getFullYear()}-${pad(stamp.getMonth() + 1)}-${pad(stamp.getDate())} ${pad(stamp.getHours())}.${pad(stamp.getMinutes())}`
  const baseName = safeFolderName(`${current.name || path.basename(dir)} (backup ${label})`)
  const target = await uniqueChildPath(path.dirname(dir), baseName)
  await copyTree(dir, target, { skipTopLevel: new Set(['cache']) })
  const restored = remapProjectPaths(backupData, dir, target)
  delete restored.projectId // a copy is a separate project for sync
  const created = now.toISOString()
  await writeProjectFile(target, { ...restored, name: path.basename(target), created, modified: created })
  return { path: target, name: path.basename(target) }
}

// ---------------------------------------------------------------------------
// Sync folder
// ---------------------------------------------------------------------------

function createProjectSync({
  stateFile,
  machineName = os.hostname(),
  now = () => new Date(),
} = {}) {
  if (!stateFile) throw new Error('createProjectSync needs a stateFile')

  const readState = async () => {
    const state = await readJson(stateFile)
    return {
      syncDir: typeof state?.syncDir === 'string' ? state.syncDir : '',
      projects: state?.projects && typeof state.projects === 'object' ? state.projects : {},
    }
  }
  const writeState = async (state) => {
    await fs.mkdir(path.dirname(stateFile), { recursive: true })
    await fs.writeFile(stateFile, JSON.stringify(state, null, 2), 'utf8')
  }
  const remember = async (projectId, record) => {
    const state = await readState()
    state.projects[projectId] = { ...(state.projects[projectId] || {}), ...record, at: now().toISOString() }
    await writeState(state)
  }

  const syncRoot = async () => {
    const { syncDir } = await readState()
    if (!syncDir) throw new ProjectSyncError('NO_SYNC_FOLDER', 'Choose a sync folder first.')
    if (!(await isDirectory(syncDir))) {
      throw new ProjectSyncError('NO_SYNC_FOLDER', 'The sync folder is not available. Is the drive connected?')
    }
    return path.join(syncDir, SYNC_ROOT_DIRNAME)
  }

  const localSide = (projectData, projectDir) => (projectData ? {
    modified: projectData.modified || '',
    contentHash: projectContentHash(projectData, projectDir),
  } : null)

  const remoteSide = (manifest) => (manifest ? {
    modified: manifest.modified || '',
    contentHash: manifest.contentHash || '',
  } : null)

  async function readManifests(root) {
    let entries = []
    try { entries = await fs.readdir(root, { withFileTypes: true }) } catch { return [] }
    const manifests = []
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const manifest = await readJson(path.join(root, entry.name, MANIFEST_FILENAME))
      if (!isProjectId(manifest?.projectId) || manifest.format !== MANIFEST_FORMAT) continue
      if (!(await isDirectory(path.join(root, entry.name, SYNC_PROJECT_DIRNAME)))) continue
      manifests.push({ ...manifest, folder: entry.name })
    }
    return manifests
  }

  /** The local folder of a projectId: the remembered one, else a scan of projectsDir. */
  async function findLocalProject(projectId, projectsDir) {
    const state = await readState()
    const remembered = state.projects[projectId]?.localPath
    if (remembered) {
      const data = await readProject(remembered)
      if (data?.projectId === projectId) return { path: remembered, data }
    }
    if (!projectsDir) return null
    let entries = []
    try { entries = await fs.readdir(projectsDir, { withFileTypes: true }) } catch { return null }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const candidate = path.join(projectsDir, entry.name)
      const data = await readProject(candidate)
      if (data?.projectId === projectId) return { path: candidate, data }
    }
    return null
  }

  async function getSyncFolder() {
    return (await readState()).syncDir || ''
  }

  async function setSyncFolder(dir) {
    const resolved = requireDir(dir, 'Sync folder')
    if (!(await isDirectory(resolved))) throw new ProjectSyncError('NO_SYNC_FOLDER', 'That folder does not exist.')
    const state = await readState()
    state.syncDir = resolved
    await writeState(state)
    return resolved
  }

  async function writeToSyncFolder(root, projectDir, projectData) {
    const manifest = {
      format: MANIFEST_FORMAT,
      projectId: projectData.projectId,
      name: projectData.name || path.basename(projectDir),
      modified: projectData.modified || now().toISOString(),
      contentHash: projectContentHash(projectData, projectDir),
      machine: machineName,
      sourceRoot: projectDir,
      sentAt: now().toISOString(),
    }
    const existing = (await readManifests(root)).find((item) => item.projectId === manifest.projectId)
    const folder = path.join(root, existing?.folder || syncFolderNameFor(manifest))
    const staging = path.join(folder, `${SYNC_PROJECT_DIRNAME}.incoming-${Date.now()}`)
    try {
      await copyTree(projectDir, staging, { skipTopLevel: SKIPPED_DIRS })
    } catch (error) {
      await fs.rm(staging, { recursive: true, force: true }).catch(() => {})
      throw error
    }
    // Swap in the new copy; the manifest goes last so a half-written send is
    // never listed as complete.
    await fs.rm(path.join(folder, MANIFEST_FILENAME), { force: true })
    await fs.rm(path.join(folder, SYNC_PROJECT_DIRNAME), { recursive: true, force: true })
    await fs.rename(staging, path.join(folder, SYNC_PROJECT_DIRNAME))
    await fs.writeFile(path.join(folder, MANIFEST_FILENAME), JSON.stringify(manifest, null, 2), 'utf8')
    await remember(manifest.projectId, { ...localSide(projectData, projectDir), localPath: projectDir })
    return manifest
  }

  /** Copy the remote project into targetDir (merging over what is there). */
  async function importInto(root, manifest, targetDir, { name, projectId } = {}) {
    const source = path.join(root, manifest.folder, SYNC_PROJECT_DIRNAME)
    const remoteData = await readProject(source)
    if (!remoteData) throw new ProjectSyncError('BAD_REMOTE', 'The project in the sync folder could not be read.')
    await copyTree(source, targetDir)
    const data = remapProjectPaths(remoteData, manifest.sourceRoot, targetDir)
    if (name) data.name = name
    if (projectId !== undefined) data.projectId = projectId
    if (!data.projectId) delete data.projectId
    await writeProjectFile(targetDir, data)
    await fs.mkdir(path.join(targetDir, 'cache'), { recursive: true })
    await fs.mkdir(path.join(targetDir, AUTOSAVE_DIRNAME), { recursive: true })
    return data
  }

  async function keepBothCopy(root, manifest, projectsDir) {
    const name = safeFolderName(`${manifest.name} (from ${manifest.machine || 'other PC'})`)
    const target = await uniqueChildPath(projectsDir, name)
    const data = await importInto(root, manifest, target, { name: path.basename(target), projectId: crypto.randomUUID() })
    return { path: target, name: data.name }
  }

  async function sendProject({ projectDir, projectsDir, resolution = null } = {}) {
    const dir = requireDir(projectDir, 'Project folder')
    const projectData = await readProject(dir)
    if (!projectData) throw new ProjectSyncError('NO_PROJECT', 'The project file could not be read.')
    if (!projectData.projectId) throw new ProjectSyncError('NO_PROJECT_ID', 'Save the project once before sending it.')
    if (!isProjectId(projectData.projectId)) throw new ProjectSyncError('NO_PROJECT_ID', 'This project has an id the sync folder cannot use.')
    const root = await syncRoot()
    await fs.mkdir(root, { recursive: true })
    const manifest = (await readManifests(root)).find((item) => item.projectId === projectData.projectId) || null
    const state = await readState()
    const status = classifySync({
      local: localSide(projectData, dir),
      remote: remoteSide(manifest),
      last: state.projects[projectData.projectId] || null,
    })

    if (status === 'in-sync') {
      await remember(projectData.projectId, { ...localSide(projectData, dir), localPath: dir })
      return { action: 'up-to-date', status }
    }
    if (status === 'remote-newer' || status === 'conflict') {
      if (!resolution) {
        throw new ProjectSyncError('CONFLICT', status === 'conflict'
          ? 'This project changed here and in the sync folder since the last sync.'
          : 'The sync folder has a newer version of this project.', { status, remote: publicManifest(manifest) })
      }
      if (resolution === 'take-theirs') {
        // Replace this project folder, even when it lives outside projectsDir
        // and this PC never synced it (no remembered path to find it by).
        return getProject({ folder: manifest.folder, projectsDir, resolution: 'take-theirs', localDir: dir })
      }
      let copy = null
      if (resolution === 'keep-both') copy = await keepBothCopy(root, manifest, requireDir(projectsDir || path.dirname(dir), 'Projects folder'))
      else if (resolution !== 'keep-mine') throw new ProjectSyncError('BAD_INPUT', 'Unknown choice.')
      await writeToSyncFolder(root, dir, projectData)
      return { action: 'sent', status, copy }
    }
    await writeToSyncFolder(root, dir, projectData)
    return { action: 'sent', status }
  }

  function publicManifest(manifest) {
    if (!manifest) return null
    return {
      folder: manifest.folder,
      projectId: manifest.projectId,
      name: manifest.name,
      modified: manifest.modified,
      machine: manifest.machine,
    }
  }

  async function listSyncFolder({ projectsDir } = {}) {
    const root = await syncRoot()
    const state = await readState()
    const manifests = await readManifests(root)
    const projects = []
    for (const manifest of manifests) {
      const local = await findLocalProject(manifest.projectId, projectsDir ? path.resolve(projectsDir) : null)
      projects.push({
        ...publicManifest(manifest),
        localPath: local?.path || null,
        localModified: local?.data?.modified || null,
        status: classifySync({
          local: localSide(local?.data, local?.path),
          remote: remoteSide(manifest),
          last: state.projects[manifest.projectId] || null,
        }),
      })
    }
    projects.sort((a, b) => timeOf(b.modified) - timeOf(a.modified))
    return projects
  }

  // localDir is internal (send > take theirs); the IPC handler never passes it.
  async function getProject({ folder, projectsDir, resolution = null, localDir = null } = {}) {
    const root = await syncRoot()
    const manifest = (await readManifests(root)).find((item) => item.folder === folder)
    if (!manifest) throw new ProjectSyncError('NOT_FOUND', 'That project is no longer in the sync folder.')
    const projectsRoot = projectsDir ? path.resolve(projectsDir) : ''
    let local = null
    if (localDir) {
      const data = await readProject(localDir)
      if (data?.projectId === manifest.projectId) local = { path: localDir, data }
    }
    if (!local) local = await findLocalProject(manifest.projectId, projectsRoot || null)
    const state = await readState()
    const status = classifySync({
      local: localSide(local?.data, local?.path),
      remote: remoteSide(manifest),
      last: state.projects[manifest.projectId] || null,
    })
    const record = () => remember(manifest.projectId, { ...remoteSide(manifest), localPath: local?.path })

    if (status === 'remote-only') {
      const target = await uniqueChildPath(requireDir(projectsRoot, 'Projects folder'), safeFolderName(manifest.name))
      const data = await importInto(root, manifest, target)
      await remember(manifest.projectId, { ...remoteSide(manifest), localPath: target })
      return { action: 'imported', status, path: target, name: data.name }
    }
    if (status === 'in-sync') {
      await record()
      return { action: 'up-to-date', status, path: local.path, name: local.data.name }
    }
    if (status === 'local-newer') {
      return { action: 'up-to-date', status, path: local.path, name: local.data.name }
    }
    if (status === 'conflict' && !resolution) {
      throw new ProjectSyncError('CONFLICT', 'This project changed here and in the sync folder since the last sync.', {
        status, remote: publicManifest(manifest), localPath: local.path,
      })
    }
    const choice = status === 'remote-newer' && !resolution ? 'take-theirs' : resolution
    if (choice === 'keep-mine') {
      // Mine wins: forget their version so the next send may replace it.
      await record()
      return { action: 'kept-mine', status, path: local.path, name: local.data.name }
    }
    if (choice === 'keep-both') {
      const copy = await keepBothCopy(root, manifest, requireDir(projectsRoot || path.dirname(local.path), 'Projects folder'))
      await record()
      return { action: 'kept-both', status, path: local.path, name: local.data.name, copy }
    }
    if (choice !== 'take-theirs') throw new ProjectSyncError('BAD_INPUT', 'Unknown choice.')
    const checkpoint = await checkpointProject(local.path, now())
    const data = await importInto(root, manifest, local.path)
    await remember(manifest.projectId, { ...remoteSide(manifest), localPath: local.path })
    return { action: 'replaced', status, path: local.path, name: data.name, checkpoint }
  }

  return {
    getSyncFolder,
    setSyncFolder,
    sendProject,
    listSyncFolder,
    getProject,
    listBackups,
    restoreBackup: (options) => restoreBackup({ ...options, now: options?.now || now() }),
  }
}

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------

function toResult(promise) {
  return Promise.resolve(promise)
    .then((value) => ({ ok: true, ...((value && typeof value === 'object' && !Array.isArray(value)) ? value : { value }) }))
    .catch((error) => {
      const { code = 'FAILED', message, ...details } = error || {}
      delete details.stack
      return { ok: false, code, error: message || 'Something went wrong.', ...details }
    })
}

function registerProjectSyncIpc({ ipcMain, dialog, getMainWindow, sync }) {
  const allowed = (event) => {
    const win = getMainWindow?.()
    return !win || event.sender === win.webContents
  }
  const denied = { ok: false, code: 'NOT_ALLOWED', error: 'Not allowed.' }
  const plain = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {})
  const handle = (channel, run) => {
    ipcMain.handle(channel, (event, options) => (allowed(event) ? toResult(run(plain(options))) : denied))
  }

  handle('projectBackups:list', ({ projectDir }) => sync.listBackups(projectDir).then((backups) => ({ backups })))
  handle('projectBackups:restore', ({ projectDir, backupName, mode }) => sync.restoreBackup({ projectDir, backupName, mode }))
  handle('projectSync:getFolder', () => sync.getSyncFolder().then((folder) => ({ folder })))
  handle('projectSync:chooseFolder', async () => {
    const win = getMainWindow?.()
    const current = await sync.getSyncFolder()
    const options = {
      title: 'Choose a sync folder',
      properties: ['openDirectory', 'createDirectory'],
      ...(current ? { defaultPath: current } : {}),
    }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    if (result.canceled || !result.filePaths.length) return { canceled: true, folder: current }
    return { folder: await sync.setSyncFolder(result.filePaths[0]) }
  })
  handle('projectSync:send', ({ projectDir, projectsDir, resolution }) => sync.sendProject({ projectDir, projectsDir, resolution }))
  handle('projectSync:list', ({ projectsDir }) => sync.listSyncFolder({ projectsDir }).then((projects) => ({ projects })))
  handle('projectSync:get', ({ folder, projectsDir, resolution }) => sync.getProject({ folder, projectsDir, resolution }))
}

module.exports = {
  MANIFEST_FILENAME,
  SYNC_ROOT_DIRNAME,
  ProjectSyncError,
  checkpointProject,
  classifySync,
  createProjectSync,
  listBackups,
  projectContentHash,
  registerProjectSyncIpc,
  remapProjectPaths,
  restoreBackup,
}
