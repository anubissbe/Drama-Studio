/**
 * Mature content is one opt-in preference for the whole app.
 *
 * It gates three things that share the same intent: mature results in the
 * CivitAI browser (and the assistant's CivitAI tools), the adult recipe in
 * Motion Studio, and mature themes in Idea Pad's AI suggestions. Generate uses
 * it only to badge and explain mature-capable local workflows.
 *
 * The stored key stays `civitaiNsfw` because that preference already existed;
 * one value means the browser, the tools and the editors can never disagree.
 * Turning it on asks for an 18+ confirmation once per machine.
 */

export const MATURE_CONTENT_SETTING_KEY = 'civitaiNsfw'
export const MATURE_CONTENT_ACK_STORAGE_KEY = 'drama-studio-civitai-nsfw-confirmed'
export const MATURE_CONTENT_CHANGED_EVENT = 'drama-studio-mature-content-changed'

const settingsApi = () => (typeof window !== 'undefined' ? window.electronAPI || null : null)

/** Settings round-trip a boolean; older files may hold the string. */
export function normalizeMatureContentValue(value) {
  return value === true || value === 'true'
}

export async function readMatureContentEnabled() {
  try {
    return normalizeMatureContentValue(await settingsApi()?.getSetting?.(MATURE_CONTENT_SETTING_KEY))
  } catch {
    return false
  }
}

/** Saves the preference and tells every open surface to re-read it. */
export async function writeMatureContentEnabled(enabled) {
  const next = enabled === true
  const api = settingsApi()
  if (!api?.setSetting) return false
  try {
    await api.setSetting(MATURE_CONTENT_SETTING_KEY, next)
  } catch {
    return false
  }
  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(new CustomEvent(MATURE_CONTENT_CHANGED_EVENT, { detail: { enabled: next } }))
    } catch {
      // Not needed for the write itself.
    }
  }
  return next
}

/** One 18+ confirmation per machine; forgetting it is the user's business. */
export function hasAcknowledgedMatureContent() {
  try {
    return localStorage.getItem(MATURE_CONTENT_ACK_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

export function acknowledgeMatureContent() {
  try {
    localStorage.setItem(MATURE_CONTENT_ACK_STORAGE_KEY, '1')
  } catch {
    // The confirmation still applied to this session.
  }
}
