'use strict'

/**
 * Lists the model files ComfyUI would offer in a loader dropdown, for the
 * "Advanced: models" overrides of bundled local workflows
 * (docs/CIVITAI_INTEGRATION.md §10.2). Part of workflowSetup:checkFiles.
 *
 * Only a fixed set of model folders can be listed, the walk is bounded the
 * same way checkFiles bounds it (two levels deep, 5000 entries), and only
 * relative names come back — the names ComfyUI itself uses (`WAN\x.safetensors`
 * on Windows), never absolute paths.
 */

const path = require('path')

const LISTABLE_MODEL_FOLDERS = Object.freeze({
  checkpoints: Object.freeze(['checkpoints']),
  diffusion_models: Object.freeze(['diffusion_models', 'unet']),
  loras: Object.freeze(['loras']),
  text_encoders: Object.freeze(['text_encoders', 'clip']),
})

const MODEL_FILE_PATTERN = /\.(safetensors|sft|ckpt|pt|pth|bin|gguf)$/i
const DEFAULT_MAX_DEPTH = 2
const DEFAULT_MAX_ENTRIES = 5000
const DEFAULT_MAX_FILES_PER_FOLDER = 2000

function normalizeKey(value) {
  return String(value || '').trim().replace(/\\/g, '/').replace(/\/+$/g, '').toLowerCase()
}

async function walkModelDir(readdir, absoluteDir, { maxDepth, maxEntries }) {
  const files = []
  let visited = 0
  const walk = async (dir, relPrefix, depth) => {
    if (depth > maxDepth || visited >= maxEntries) return
    let entries = []
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    const subdirs = []
    for (const entry of entries) {
      if (visited >= maxEntries) break
      visited += 1
      const name = String(entry?.name || '')
      if (!name || name.startsWith('.')) continue
      if (entry.isDirectory()) {
        subdirs.push(name)
        continue
      }
      if (MODEL_FILE_PATTERN.test(name)) files.push(relPrefix ? path.join(relPrefix, name) : name)
    }
    for (const subdir of subdirs) {
      await walk(path.join(dir, subdir), relPrefix ? path.join(relPrefix, subdir) : subdir, depth + 1)
    }
  }
  await walk(absoluteDir, '', 0)
  return files
}

/**
 * @param {object} options
 * @param {string} options.modelsPath        <comfyRoot>/models
 * @param {string[]} options.subdirs         requested folders (unknown ones are ignored)
 * @param {Map<string,string[]>} [options.extraPathsByKey] extra_model_paths folders by normalized key
 * @param {Function} options.readdir         fs.promises.readdir
 * @returns {Promise<Record<string,string[]>>}
 */
async function listModelFolderFiles({
  modelsPath,
  subdirs,
  extraPathsByKey = new Map(),
  readdir,
  maxDepth = DEFAULT_MAX_DEPTH,
  maxEntries = DEFAULT_MAX_ENTRIES,
  maxFilesPerFolder = DEFAULT_MAX_FILES_PER_FOLDER,
} = {}) {
  const listings = {}
  if (!modelsPath || typeof readdir !== 'function') return listings
  const requested = (Array.isArray(subdirs) ? subdirs : [])
    .map(normalizeKey)
    .filter((key, index, all) => LISTABLE_MODEL_FOLDERS[key] && all.indexOf(key) === index)

  for (const subdir of requested) {
    const dirs = []
    const seenDirs = new Set()
    const addDir = (dir) => {
      const normalized = path.normalize(String(dir || '').trim())
      if (!normalized || normalized === '.') return
      const key = normalized.toLowerCase()
      if (seenDirs.has(key)) return
      seenDirs.add(key)
      dirs.push(normalized)
    }
    for (const alias of LISTABLE_MODEL_FOLDERS[subdir]) {
      addDir(path.join(modelsPath, alias))
      const extras = extraPathsByKey?.get?.(normalizeKey(alias)) || []
      for (const extraDir of extras) addDir(extraDir)
    }

    const seenNames = new Set()
    const names = []
    for (const dir of dirs) {
      const files = await walkModelDir(readdir, dir, { maxDepth, maxEntries })
      for (const file of files) {
        const lower = file.toLowerCase()
        if (seenNames.has(lower)) continue
        seenNames.add(lower)
        names.push(file)
        if (names.length >= maxFilesPerFolder) break
      }
      if (names.length >= maxFilesPerFolder) break
    }
    names.sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base', numeric: true }))
    listings[subdir] = names
  }
  return listings
}

module.exports = {
  LISTABLE_MODEL_FOLDERS,
  listModelFolderFiles,
}
