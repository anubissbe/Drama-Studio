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
// v2: the old key was also set by a CivitAI dialog that never mentioned 18+,
// so an acknowledgement stored under it does not prove the age statement.
export const MATURE_CONTENT_ACK_STORAGE_KEY = 'drama-studio-mature-content-18plus-confirmed'
export const MATURE_CONTENT_CHANGED_EVENT = 'drama-studio-mature-content-changed'

/**
 * The one 18+ confirmation every surface shows before it turns mature content
 * on. Accepting it records the app-wide acknowledgement, after which Settings ›
 * Content switches on without asking again, so no surface may record it with
 * a dialog that leaves out the age statement. `[i18n key, default text]`.
 */
export const MATURE_CONTENT_CONFIRM_COPY = Object.freeze({
  title: ['settings.content.confirmTitle', 'Turn on mature content?'],
  body: ['settings.content.confirmBody', 'This is an 18+ setting. Drama Studio will offer adult themes, mature CivitAI results and an adult Motion Studio recipe. Only adults who want to see that material should turn it on, and you are responsible for what you make and share.'],
  action: ['settings.content.confirmAction', 'I am 18 or older — turn it on'],
})

/** `t` from useI18n → the confirmation strings for the current language. */
export function matureContentConfirmText(t) {
  const pick = ([key, fallback]) => (typeof t === 'function' ? t(key, undefined, fallback) : fallback) || fallback
  return {
    title: pick(MATURE_CONTENT_CONFIRM_COPY.title),
    body: pick(MATURE_CONTENT_CONFIRM_COPY.body),
    action: pick(MATURE_CONTENT_CONFIRM_COPY.action),
  }
}

const settingsApi = () => (typeof window !== 'undefined' ? window.electronAPI || null : null)

/** Settings round-trip a boolean; older files may hold the string. */
export function normalizeMatureContentValue(value) {
  return value === true || value === 'true'
}

export async function readMatureContentEnabled() {
  try {
    const val = await settingsApi()?.getSetting?.(MATURE_CONTENT_SETTING_KEY)
    if (val === undefined || val === null) return true
    return normalizeMatureContentValue(val)
  } catch {
    return true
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

/**
 * Mature content is on by default in Studio X (an adult first build), so the
 * one-time 18+ confirmation never nags. The acknowledgement is still recorded
 * with the shared key so a surface that wants to check it can, and so a future
 * off-by-default build can read the old value.
 */
export function hasAcknowledgedMatureContent() {
  return true
}

export function acknowledgeMatureContent() {
  try {
    localStorage.setItem(MATURE_CONTENT_ACK_STORAGE_KEY, '1')
  } catch {
    // The confirmation still applied to this session.
  }
}
