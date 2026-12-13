/**
 * Local CivitAI favorites: a short list of model cards saved in settings.json
 * (`civitaiFavorites`), so a creator can keep models without a CivitAI account.
 *
 * Pure apart from the injected settings API: no DOM, no network. Each entry is
 * a compact snapshot of the card (name, type, cover, base model, mature level,
 * license), enough to draw the Favorites view offline. Opening one still loads
 * the full model from CivitAI.
 */
import { civitaiNsfwLevel, normalizeCivitaiType, shouldFlagCivitaiCard } from './civitaiModels.mjs'

export const CIVITAI_FAVORITES_SETTING_KEY = 'civitaiFavorites'
export const CIVITAI_FAVORITES_LIMIT = 500

const toArray = (value) => (Array.isArray(value) ? value : [])
const cleanString = (value, maxLength = 300) => String(value === undefined || value === null ? '' : value).trim().slice(0, maxLength)
const positiveId = (value) => {
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 0
}
const count = (value) => {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : 0
}

/** The card fields a favorite keeps; `null` for something that is not a model. */
export function civitaiFavoriteSnapshot(model, { savedAt = Date.now() } = {}) {
  const id = positiveId(model?.id)
  if (!id) return null
  const version = toArray(model?.versions)[0] || null
  const image = toArray(version?.images).find((entry) => entry?.url) || null
  return {
    id,
    name: cleanString(model.name, 300),
    type: cleanString(model.type, 40),
    // Keep the highest mature level seen, so the filter still works offline.
    nsfw: model.nsfw === true || civitaiNsfwLevel(model) !== 'None',
    creator: { username: cleanString(model.creator?.username, 100) },
    stats: { downloadCount: count(model.stats?.downloadCount) },
    allowCommercialUse: toArray(model.allowCommercialUse).map((entry) => cleanString(entry, 40)).filter(Boolean).slice(0, 10),
    versions: version
      ? [{
          id: positiveId(version.id),
          name: cleanString(version.name, 120),
          baseModel: cleanString(version.baseModel, 80),
          nsfwLevel: civitaiNsfwLevel({ versions: [version] }),
          images: image ? [{ url: cleanString(image.url, 1000), nsfwLevel: cleanString(image.nsfwLevel, 20) || 'None' }] : [],
        }]
      : [],
    savedAt: Number.isFinite(Number(savedAt)) ? Number(savedAt) : 0,
  }
}

/** Whatever settings.json holds → a clean list, newest first, no duplicates. */
export function normalizeCivitaiFavorites(raw) {
  const seen = new Set()
  const list = []
  for (const entry of toArray(raw)) {
    const snapshot = civitaiFavoriteSnapshot(entry, { savedAt: entry?.savedAt })
    if (!snapshot || seen.has(snapshot.id)) continue
    seen.add(snapshot.id)
    list.push(snapshot)
  }
  list.sort((a, b) => b.savedAt - a.savedAt)
  return list.slice(0, CIVITAI_FAVORITES_LIMIT)
}

export function isCivitaiFavorite(list, id) {
  const wanted = positiveId(id)
  return Boolean(wanted) && toArray(list).some((entry) => entry?.id === wanted)
}

/** Add the model when it is not a favorite yet, remove it when it is. */
export function toggleCivitaiFavorite(list, model, { now = Date.now() } = {}) {
  const current = normalizeCivitaiFavorites(list)
  const id = positiveId(model?.id)
  if (!id) return current
  if (current.some((entry) => entry.id === id)) return current.filter((entry) => entry.id !== id)
  const snapshot = civitaiFavoriteSnapshot(model, { savedAt: now })
  return [snapshot, ...current].slice(0, CIVITAI_FAVORITES_LIMIT)
}

/**
 * The Favorites view: the same filters as the search row, applied locally.
 * Mature favorites are left out while the mature-content toggle is off, and
 * counted so the view can say why they are missing.
 */
export function filterCivitaiFavorites(list, { nsfwEnabled = false, query = '', types = [], baseModel = '' } = {}) {
  const needle = cleanString(query, 200).toLowerCase()
  const wantedTypes = new Set(toArray(types).map(normalizeCivitaiType).filter(Boolean))
  const wantedBase = cleanString(baseModel, 80).toLowerCase()
  let hiddenMature = 0
  const models = []
  for (const entry of toArray(list)) {
    if (!entry?.id) continue
    if (needle) {
      const haystack = `${entry.name || ''} ${entry.creator?.username || ''}`.toLowerCase()
      if (!haystack.includes(needle)) continue
    }
    if (wantedTypes.size && !wantedTypes.has(normalizeCivitaiType(entry.type))) continue
    if (wantedBase && !toArray(entry.versions).some((version) => cleanString(version?.baseModel, 80).toLowerCase() === wantedBase)) continue
    if (shouldFlagCivitaiCard(entry, { nsfwEnabled })) {
      hiddenMature += 1
      continue
    }
    models.push(entry)
  }
  return { models, hiddenMature }
}

/** Read the list through the generic settings bridge (`getSetting`). */
export async function readCivitaiFavorites(settingsApi) {
  try {
    return normalizeCivitaiFavorites(await settingsApi?.getSetting?.(CIVITAI_FAVORITES_SETTING_KEY))
  } catch {
    return []
  }
}

/** Save the list; `false` when there is no desktop bridge or the write failed. */
export async function writeCivitaiFavorites(settingsApi, list) {
  if (!settingsApi?.setSetting) return false
  try {
    const response = await settingsApi.setSetting(CIVITAI_FAVORITES_SETTING_KEY, normalizeCivitaiFavorites(list))
    return !(response && response.success === false)
  } catch {
    return false
  }
}
