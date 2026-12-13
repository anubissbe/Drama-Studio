// Project templates: the pure part (no file system, no window).
//
// A template is a folder under <userData>/project-templates/<slug>/ holding
// project.json (a cleaned project document) and template.json (name,
// description, created, appVersion, thumbnail?). The services layer
// (src/services/projectTemplates.js) reads and writes those folders; this
// module decides what goes into them and how a new project is made from one.
//
// Rules:
// - A template never stores an absolute path. Project-owned media keeps its
//   project-relative path; anything else is dropped.
// - Without "include media", media assets and the clips that use them are
//   removed. The clips leave gaps on their tracks; text, shapes, adjustment
//   layers, captions, looks, tracks and timelines stay.
//   Caption clips keep their style but lose their text (cues, translations,
//   word timings): that transcript belongs to the footage that was left out.
// - Derived files (proxies, playback caches, sprites, posters, render
//   caches) are never carried: they rebuild on demand in the new project.

export const TEMPLATE_PROJECT_FILENAME = 'project.json'
export const TEMPLATE_META_FILENAME = 'template.json'
export const TEMPLATE_THUMBNAIL_FILENAME = 'project.thumbnail.webp'
export const TEMPLATES_DIRNAME = 'project-templates'
export const TEMPLATE_FORMAT_VERSION = 1
export const MAX_TEMPLATE_NAME_LENGTH = 80
export const MAX_TEMPLATE_DESCRIPTION_LENGTH = 400

const MEDIA_CLIP_TYPES = new Set(['video', 'audio', 'image'])
const MEDIA_ASSET_TYPES = new Set(['video', 'audio', 'image', 'images'])

// Fields on an asset that point at derived files or session URLs.
const DERIVED_ASSET_KEYS = [
  'absolutePath', 'url', 'thumbnailUrl', 'posterUrl', 'coverUrl', 'bgVideoUrl',
  'playbackCachePath', 'playbackCacheUrl', 'playbackCacheStatus', 'playbackCacheVersion',
  'proxyPath', 'proxyUrl', 'proxyStatus', 'sprite', 'poster',
]
// Same reset the timeline store applies when a compound's render cache is
// cleared (timelineStore clearCompoundRenderCache).
const CLIP_CACHE_RESET = Object.freeze({
  cacheStatus: 'none', cacheProgress: 0, cacheUrl: null, cachePath: null, cacheKind: null, cacheSignature: null,
})

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)))
const toSlash = (value) => String(value || '').replace(/\\/g, '/')
const trimSlashes = (value) => toSlash(value).replace(/\/+$/g, '')

/** Windows drive, UNC, or a file-like URL scheme: never portable. */
const isNonPortableString = (value) => typeof value === 'string' && (
  /^[a-zA-Z]:[\\/]/.test(value)
  || /^\\\\/.test(value)
  || /^(file|blob|comfystudio):/i.test(value)
)
// A POSIX absolute path is only treated as one under a path-like key, so
// ordinary text that starts with "/" (notes, prompts) is left alone.
const PATH_KEY = /(path|dir|file|folder|url|src|source|uri)$/i
const isPosixAbsolute = (value) => typeof value === 'string' && /^\/(?!\/)/.test(value)

/**
 * Project-relative form of a path, or null when it is not inside the project.
 * Relative paths ("assets/video/a.mp4") are returned as-is (slash form).
 */
export function toProjectRelativePath(value, projectDir) {
  if (typeof value !== 'string' || !value.trim()) return null
  const normalized = toSlash(value.trim())
  const isAbsolute = /^[a-zA-Z]:\//.test(normalized) || normalized.startsWith('/') || /^\/\//.test(normalized)
  if (!isAbsolute) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(normalized)) return null // a URL, not a path
    const parts = normalized.replace(/^\.\//, '').split('/')
    if (parts.some((part) => part === '..')) return null
    return parts.filter(Boolean).join('/') || null
  }
  const root = trimSlashes(projectDir)
  if (!root) return null
  if (!normalized.toLowerCase().startsWith(`${root.toLowerCase()}/`)) return null
  const rest = normalized.slice(root.length + 1)
  return rest && !rest.split('/').includes('..') ? rest : null
}

export function slugifyTemplateName(name) {
  const slug = String(name || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '')
  return slug || 'template'
}

/** Pick a folder slug that is not taken yet. */
export function uniqueTemplateSlug(name, takenSlugs = []) {
  const taken = new Set([...takenSlugs].map((slug) => String(slug).toLowerCase()))
  const base = slugifyTemplateName(name)
  if (!taken.has(base)) return base
  for (let index = 2; index < 10000; index += 1) {
    const candidate = `${base}-${index}`
    if (!taken.has(candidate)) return candidate
  }
  return `${base}-${Date.now().toString(36)}`
}

export const isValidTemplateSlug = (slug) => typeof slug === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(slug)

// Control characters become spaces (tab and newline too for names).
const replaceControls = (value, keepNewlines) => [...String(value ?? '')]
  .map((char) => {
    const code = char.charCodeAt(0)
    if (code >= 32 && code !== 127) return char
    return keepNewlines && (code === 9 || code === 10) ? char : ' '
  })
  .join('')

export function cleanTemplateName(name) {
  return replaceControls(name, false).replace(/\s+/g, ' ').trim().slice(0, MAX_TEMPLATE_NAME_LENGTH)
}

export function cleanTemplateDescription(description) {
  return replaceControls(description, true).trim().slice(0, MAX_TEMPLATE_DESCRIPTION_LENGTH)
}

/** Same rule as the New Project dialog: no characters a folder name cannot hold. */
export const isValidProjectName = (name) => {
  const value = String(name ?? '').trim()
  return value.length > 0 && !/[<>:"/\\|?*]/.test(value) && !/^\.+$/.test(value)
}

export function buildTemplateMeta({ name, description = '', appVersion = '', created, thumbnail = null, settings = null, includesMedia = false } = {}) {
  const meta = {
    formatVersion: TEMPLATE_FORMAT_VERSION,
    name: cleanTemplateName(name) || 'Untitled template',
    description: cleanTemplateDescription(description),
    created: created || new Date().toISOString(),
    appVersion: String(appVersion || ''),
    includesMedia: includesMedia === true,
  }
  if (thumbnail) meta.thumbnail = thumbnail
  if (isRecord(settings)) {
    const pick = {}
    for (const key of ['width', 'height', 'fps']) {
      const number = Number(settings[key])
      if (Number.isFinite(number) && number > 0) pick[key] = number
    }
    if (Object.keys(pick).length) meta.settings = pick
  }
  return meta
}

/**
 * Read a template.json written by any app version (or none at all). Unknown
 * fields are ignored; missing ones get safe defaults.
 */
export function normalizeTemplateMeta(raw, { id = '', fallbackName = '' } = {}) {
  const source = isRecord(raw) ? raw : {}
  const meta = {
    id,
    name: cleanTemplateName(source.name) || cleanTemplateName(fallbackName) || 'Untitled template',
    description: cleanTemplateDescription(source.description),
    created: typeof source.created === 'string' ? source.created : null,
    appVersion: typeof source.appVersion === 'string' ? source.appVersion : '',
    formatVersion: Number.isFinite(Number(source.formatVersion)) ? Number(source.formatVersion) : 0,
    includesMedia: source.includesMedia === true,
    thumbnail: null,
    settings: null,
  }
  const thumb = toProjectRelativePath(source.thumbnail, '')
  if (thumb) meta.thumbnail = thumb
  if (isRecord(source.settings)) {
    const pick = {}
    for (const key of ['width', 'height', 'fps']) {
      const number = Number(source.settings[key])
      if (Number.isFinite(number) && number > 0) pick[key] = number
    }
    if (Object.keys(pick).length) meta.settings = pick
  }
  return meta
}

const isMediaAsset = (asset) => Boolean(
  MEDIA_ASSET_TYPES.has(asset?.type)
  || asset?.path || asset?.absolutePath || (typeof asset?.url === 'string' && asset.url)
)

const stripDerivedAssetFields = (asset) => {
  const next = { ...asset }
  for (const key of DERIVED_ASSET_KEYS) delete next[key]
  return next
}

const resetClipCaches = (clip) => {
  const next = { ...clip, ...CLIP_CACHE_RESET }
  delete next.opticalFlowCache
  delete next.url
  delete next.thumbnail
  return next
}

// A captions clip without its media keeps its look (preset, workspace style
// snapshot, transform) but not the transcript of the footage that was left
// out: cues, translated versions and word timings are personal content.
const clearCaptionText = (clip) => {
  if (clip.type !== 'captions' || !isRecord(clip.captions)) return clip
  const captions = { ...clip.captions, cues: [] }
  delete captions.versions
  delete captions.activeVersion
  if (isRecord(captions.workspace)) {
    captions.workspace = { ...captions.workspace, words: [] }
    delete captions.workspace.audioDuration
  }
  return { ...clip, captions }
}

/**
 * Drop media clips (and transitions that touched them) from a clip document:
 * a timeline or a compound's embedded document. Recurses into compounds.
 */
const cleanClipDocument = (document, { dropClip, clearCaptions = false }) => {
  if (!isRecord(document)) return { document, dropped: 0 }
  let dropped = 0
  const removedIds = new Set()
  const clips = []
  for (const clip of Array.isArray(document.clips) ? document.clips : []) {
    if (!isRecord(clip)) continue
    if (dropClip(clip)) {
      dropped += 1
      if (clip.id != null) removedIds.add(clip.id)
      continue
    }
    let next = resetClipCaches(clip)
    if (clearCaptions) next = clearCaptionText(next)
    if (clip.type === 'compound' && isRecord(clip.compound?.document)) {
      const inner = cleanClipDocument(clip.compound.document, { dropClip, clearCaptions })
      dropped += inner.dropped
      next = { ...next, compound: { ...clip.compound, document: inner.document } }
    }
    clips.push(next)
  }
  const result = { ...document, clips }
  if (Array.isArray(document.transitions)) {
    result.transitions = document.transitions.filter((transition) => !(
      removedIds.has(transition?.clipAId) || removedIds.has(transition?.clipBId) || removedIds.has(transition?.clipId)
    ))
  }
  if (Array.isArray(document.selectedClipIds)) result.selectedClipIds = []
  return { document: result, dropped }
}

/** Remove references to dropped asset ids from cast, Idea Pad and the like. */
const dropIdReferences = (value, ids) => {
  if (!ids.size) return value
  if (typeof value === 'string') return ids.has(value) ? null : value
  if (Array.isArray(value)) {
    return value
      .filter((item) => !(typeof item === 'string' && ids.has(item)))
      .map((item) => dropIdReferences(item, ids))
  }
  if (isRecord(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, dropIdReferences(item, ids)]))
  }
  return value
}

/**
 * Make every path in the document portable: paths inside the project become
 * project-relative, everything else that is absolute is removed.
 */
export function stripAbsolutePaths(value, projectDir, key = '') {
  if (typeof value === 'string') {
    const absolute = isNonPortableString(value) || (PATH_KEY.test(key) && isPosixAbsolute(value))
    if (!absolute) return value
    if (/^(blob|comfystudio|file):/i.test(value)) return undefined
    return toProjectRelativePath(value, projectDir) || undefined
  }
  if (Array.isArray(value)) {
    return value.map((item) => stripAbsolutePaths(item, projectDir, key)).filter((item) => item !== undefined)
  }
  if (isRecord(value)) {
    const out = {}
    for (const [childKey, item] of Object.entries(value)) {
      const next = stripAbsolutePaths(item, projectDir, childKey)
      if (next !== undefined) out[childKey] = next
    }
    return out
  }
  return value
}

/** True when any string in the value is an absolute path or file URL. */
export function findAbsolutePaths(value, key = '', found = []) {
  if (typeof value === 'string') {
    if (isNonPortableString(value) || (PATH_KEY.test(key) && isPosixAbsolute(value))) found.push(value)
  } else if (Array.isArray(value)) {
    for (const item of value) findAbsolutePaths(item, key, found)
  } else if (isRecord(value)) {
    for (const [childKey, item] of Object.entries(value)) findAbsolutePaths(item, childKey, found)
  }
  return found
}

/**
 * Turn a saved project document into a template document.
 * @param {object} projectData   the project as saved on disk
 * @param {{ projectDir: string, includeMedia?: boolean }} options
 * @returns {{ project: object, mediaFiles: string[], removedAssetIds: string[], droppedClips: number }}
 *   mediaFiles are project-relative paths the caller must copy into the template.
 */
export function buildTemplateProject(projectData, { projectDir = '', includeMedia = false } = {}) {
  const source = clone(isRecord(projectData) ? projectData : {})
  const removedAssetIds = new Set()
  const mediaFiles = new Set()

  const assets = []
  for (const asset of Array.isArray(source.assets) ? source.assets : []) {
    if (!isRecord(asset)) continue
    if (!isMediaAsset(asset)) {
      assets.push(stripDerivedAssetFields(asset))
      continue
    }
    if (!includeMedia) {
      if (asset.id != null) removedAssetIds.add(asset.id)
      continue
    }
    const relativePath = toProjectRelativePath(asset.path, projectDir)
      || toProjectRelativePath(asset.absolutePath, projectDir)
    if (relativePath) {
      mediaFiles.add(relativePath)
      assets.push({ ...stripDerivedAssetFields(asset), path: relativePath, isImported: true })
      continue
    }
    // Media from outside the project (linked, not imported) cannot travel
    // without an absolute path; a web URL (stock, cloud result) can.
    if (typeof asset.url === 'string' && /^https?:\/\//i.test(asset.url)) {
      const kept = stripDerivedAssetFields(asset)
      kept.url = asset.url
      delete kept.path
      assets.push(kept)
      continue
    }
    if (asset.id != null) removedAssetIds.add(asset.id)
  }

  const dropClip = (clip) => (
    (clip.assetId != null && removedAssetIds.has(clip.assetId))
    || (!includeMedia && MEDIA_CLIP_TYPES.has(clip.type))
  )

  let droppedClips = 0
  const cleanTimeline = (timeline) => {
    const { document, dropped } = cleanClipDocument(timeline, { dropClip, clearCaptions: !includeMedia })
    droppedClips += dropped
    return document
  }

  const project = { ...source, assets }
  if (Array.isArray(source.timelines)) project.timelines = source.timelines.filter(isRecord).map(cleanTimeline)
  // Projects from before multi-timeline support keep one `timeline`.
  if (isRecord(source.timeline)) project.timeline = cleanTimeline(source.timeline)

  // Session state that should not leak into a fresh project.
  project.generateWorkspace = null
  if (!includeMedia) project.thumbnail = null
  else project.thumbnail = toProjectRelativePath(source.thumbnail, projectDir) || null

  const ids = new Set([...removedAssetIds].map(String))
  for (const key of ['cast', 'ideaPad', 'flowAi', 'motion']) {
    if (key in project) project[key] = dropIdReferences(project[key], ids)
  }

  return {
    project: stripAbsolutePaths(project, projectDir),
    mediaFiles: [...mediaFiles].sort(),
    removedAssetIds: [...removedAssetIds].map(String),
    droppedClips,
  }
}

const replaceExactStrings = (value, map) => {
  if (typeof value === 'string') return map.has(value) ? map.get(value) : value
  if (Array.isArray(value)) return value.map((item) => replaceExactStrings(item, map))
  if (isRecord(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, replaceExactStrings(item, map)]))
  }
  return value
}

const randomPart = () => Math.random().toString(36).slice(2, 10)

/**
 * Make a new project document from a template document: new name, dates and
 * ids. The template document itself is not changed.
 */
export function instantiateTemplateProject(templateProject, { name, now = new Date(), template = null, makeId } = {}) {
  const stamp = (now instanceof Date ? now : new Date(now)).toISOString()
  const nextId = typeof makeId === 'function'
    ? makeId
    : (prefix, index) => `${prefix}-${Date.now()}-${index}-${randomPart()}`
  const project = clone(isRecord(templateProject) ? templateProject : {})

  // Timeline ids are global strings (timeline-<time>); give each a new one
  // and update every reference (current timeline, nested references).
  const idMap = new Map()
  ;(Array.isArray(project.timelines) ? project.timelines : []).forEach((timeline, index) => {
    if (isRecord(timeline) && typeof timeline.id === 'string' && timeline.id) {
      idMap.set(timeline.id, nextId('timeline', index))
    }
  })
  const remapped = idMap.size ? replaceExactStrings(project, idMap) : project
  if (Array.isArray(remapped.timelines)) {
    remapped.timelines = remapped.timelines.map((timeline) => (
      isRecord(timeline) ? { ...timeline, created: stamp, modified: stamp } : timeline
    ))
  }

  const result = {
    ...remapped,
    id: nextId('project', 0),
    name: String(name || '').trim() || remapped.name || 'Untitled project',
    created: stamp,
    modified: stamp,
  }
  if (template?.id || template?.name) {
    result.createdFromTemplate = { id: String(template.id || ''), name: String(template.name || '') }
  } else {
    delete result.createdFromTemplate
  }
  return result
}
