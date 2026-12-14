'use strict'

/**
 * "Is this CivitAI file already installed?" (main process).
 *
 * Lists the folder an install would use (and its subfolders, two levels down,
 * because people sort LoRAs into folders), then applies the shared rules in
 * src/utils/civitaiModels.mjs: same name and size counts without hashing for
 * big files (small ones are hashed first when CivitAI publishes a SHA-256),
 * and otherwise only files of the same size are hashed. Hashes are cached by
 * path + mtime + size, so reopening a model costs one directory listing.
 *
 * The renderer never hashes: it asks over `civitai:installed` and gets back
 * per-file answers with the matching path.
 */

const crypto = require('crypto')
const fsSync = require('fs')
const fsPromises = require('fs/promises')
const path = require('path')

const DEFAULT_MAX_DEPTH = 2
const DEFAULT_MAX_ENTRIES = 4000
const DEFAULT_CACHE_LIMIT = 2000

let sharedHelpers = null
const loadHelpers = () => {
  if (!sharedHelpers) sharedHelpers = import('../src/utils/civitaiModels.mjs')
  return sharedHelpers
}

const streamSha256 = (filePath) => new Promise((resolve, reject) => {
  const digest = crypto.createHash('sha256')
  const stream = fsSync.createReadStream(filePath)
  stream.on('data', (chunk) => digest.update(chunk))
  stream.on('error', reject)
  stream.on('end', () => resolve(digest.digest('hex')))
})

/**
 * @param {object} [deps]
 * @param {typeof import('fs/promises')} [deps.fs]
 * @param {(filePath: string) => Promise<string>} [deps.hashFile]
 * @param {number} [deps.maxDepth]
 * @param {number} [deps.maxEntries]
 * @param {number} [deps.cacheLimit]
 * @param {number} [deps.nameSizeHashLimit] same-name, same-size files up to this size are hashed
 */
function createCivitaiInstalledChecker({
  fs = fsPromises,
  hashFile = streamSha256,
  maxDepth = DEFAULT_MAX_DEPTH,
  maxEntries = DEFAULT_MAX_ENTRIES,
  cacheLimit = DEFAULT_CACHE_LIMIT,
  nameSizeHashLimit = undefined,
} = {}) {
  // key → Promise<string>; a Map keeps insertion order, so the oldest goes first.
  const hashCache = new Map()
  let hashRuns = 0

  const cacheKey = (filePath, stat) => `${path.normalize(filePath)}|${Math.trunc(Number(stat.mtimeMs) || 0)}|${Number(stat.size) || 0}`

  /** SHA-256 of a file, computed once per path + mtime + size. */
  const hashOf = (filePath, stat) => {
    const key = cacheKey(filePath, stat)
    const cached = hashCache.get(key)
    if (cached) {
      hashCache.delete(key)
      hashCache.set(key, cached)
      return cached
    }
    hashRuns += 1
    const pending = Promise.resolve()
      .then(() => hashFile(filePath))
      .then((digest) => String(digest || '').toLowerCase())
    pending.catch(() => hashCache.delete(key))
    hashCache.set(key, pending)
    while (hashCache.size > cacheLimit) hashCache.delete(hashCache.keys().next().value)
    return pending
  }

  /** Files under `folder` as `{ name, path, size, mtimeMs }`; [] when the folder is missing. */
  const listFolder = async (folder) => {
    const entries = []
    const walk = async (dir, depth) => {
      if (entries.length >= maxEntries) return
      let dirents = []
      try {
        dirents = await fs.readdir(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const dirent of dirents) {
        if (entries.length >= maxEntries) return
        const fullPath = path.join(dir, dirent.name)
        if (dirent.isDirectory()) {
          if (depth < maxDepth) await walk(fullPath, depth + 1)
          continue
        }
        if (!dirent.isFile()) continue
        // Half-finished downloads are not installs.
        if (/\.part$/i.test(dirent.name)) continue
        try {
          const stat = await fs.stat(fullPath)
          entries.push({ name: dirent.name, path: fullPath, size: stat.size, mtimeMs: stat.mtimeMs })
        } catch {
          // Vanished between readdir and stat.
        }
      }
    }
    await walk(folder, 0)
    return entries
  }

  /**
   * Check CivitAI files (`{ fileId, filename, sizeBytes, sha256 }`) against
   * one folder. Returns one answer per file, in order.
   */
  const checkFiles = async ({ folder, files = [] } = {}) => {
    const helpers = await loadHelpers()
    const wanted = Array.isArray(files) ? files : []
    const root = String(folder || '').trim()
    if (!root || !wanted.length) {
      return wanted.map((file) => ({ fileId: Number(file?.fileId) || 0, installed: false, matchedBy: '', path: '', nameTaken: false }))
    }
    const entries = await listFolder(root)
    const results = []
    for (const file of wanted) {
      const matchOptions = nameSizeHashLimit === undefined ? {} : { nameSizeHashLimit }
      let match = helpers.matchCivitaiInstalledFile(file, entries, matchOptions)
      if (match.state === 'hash-needed') {
        for (const candidate of match.hashCandidates) {
          try {
            candidate.sha256 = await hashOf(candidate.path, candidate)
          } catch {
            candidate.sha256 = 'unreadable'
          }
        }
        match = helpers.matchCivitaiInstalledFile(file, entries, matchOptions)
      }
      results.push({
        fileId: Number(file?.fileId) || 0,
        installed: match.installed === true,
        matchedBy: match.installed ? match.matchedBy : '',
        path: match.installed && match.entry ? match.entry.path : '',
        nameTaken: match.nameTaken === true,
      })
    }
    return results
  }

  return {
    checkFiles,
    hashOf,
    listFolder,
    stats: () => ({ cachedHashes: hashCache.size, hashRuns }),
  }
}

module.exports = { createCivitaiInstalledChecker }
