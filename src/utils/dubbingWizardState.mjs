/**
 * Small pieces of Dub This Video's wizard state that outlive the dialog.
 *
 * - A translation made in the wizard is kept for this session per captions
 *   clip, so closing the wizard after a setup error does not throw it away.
 *   It is reused only while the original captions are unchanged.
 * - The Translate button label: one batch reports progress only at the end,
 *   so "0%" is replaced by a plain "Translating N lines…".
 */

const translations = new Map()

export function captionCuesFingerprint(cues = []) {
  return (Array.isArray(cues) ? cues : [])
    .map((cue) => `${Number(cue?.start) || 0}|${Number(cue?.end) || 0}|${String(cue?.text || '')}`)
    .join('\n')
}

export function rememberDubTranslation(clipId, sourceCues, translation) {
  if (!clipId || !translation?.code || !Array.isArray(translation.cues) || !translation.cues.length) return
  translations.set(clipId, { fingerprint: captionCuesFingerprint(sourceCues), translation })
}

export function recallDubTranslation(clipId, sourceCues) {
  const entry = translations.get(clipId)
  if (!entry) return null
  if (entry.fingerprint !== captionCuesFingerprint(sourceCues)) {
    translations.delete(clipId)
    return null
  }
  return entry.translation
}

export function forgetDubTranslations() {
  translations.clear()
}

export function translateButtonLabel({ translating = false, done = 0, total = 0 } = {}) {
  if (!translating) return 'Translate'
  if (total > 0 && done > 0) return `Translating… ${Math.round((Math.min(done, total) / total) * 100)}%`
  return total > 0 ? `Translating ${total} line${total === 1 ? '' : 's'}…` : 'Translating…'
}
