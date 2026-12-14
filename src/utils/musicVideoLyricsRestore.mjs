// Restore the Music Video lyric fields from a saved Generate state.
//
// Saves write three fields: yoloMusicLyrics (the timed SRT/LRC output),
// yoloMusicProvidedLyrics (the plain lyrics the creator pasted for "Align My
// Lyrics") and yoloMusicAlignProvidedLyrics. When they are present they are
// restored as saved. Older saves only had yoloMusicLyrics (and, briefly,
// yoloMusicLyricsSrt): those keep the original one-time migration.

function isTimed(detectFormat, text) {
  const format = detectFormat(text)
  return format === 'srt' || format === 'lrc'
}

/**
 * @param {object|null} persisted       saved Generate state
 * @param {(text: string) => string} detectFormat  detectTimedLyricsFormat
 * @returns {{ lyrics: string, providedLyrics: string, alignProvidedLyrics: boolean }}
 */
export function restoreMusicVideoLyrics(persisted, detectFormat) {
  const plain = String(persisted?.yoloMusicLyrics || '')
  const legacySrt = String(persisted?.yoloMusicLyricsSrt || '')
  const plainIsTimed = isTimed(detectFormat, plain)

  const legacyLyrics = plainIsTimed ? plain : (legacySrt.trim() ? legacySrt : '')
  const legacyProvided = plainIsTimed ? '' : plain
  const legacyAlign = plainIsTimed

  const hasSavedProvided = typeof persisted?.yoloMusicProvidedLyrics === 'string'
  if (!hasSavedProvided) {
    return { lyrics: legacyLyrics, providedLyrics: legacyProvided, alignProvidedLyrics: legacyAlign }
  }
  return {
    lyrics: plain,
    providedLyrics: persisted.yoloMusicProvidedLyrics,
    alignProvidedLyrics: typeof persisted?.yoloMusicAlignProvidedLyrics === 'boolean'
      ? persisted.yoloMusicAlignProvidedLyrics
      : legacyAlign,
  }
}
