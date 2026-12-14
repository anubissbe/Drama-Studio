import { mergeTimeRanges, getClipTimeScale } from './transcriptCut.mjs'

// Find the parts of a dialogue clip worth cutting: filler words ("um", "uh")
// from the caption word timings, and silences either from the audio level
// (FFmpeg silencedetect, see electron/silenceDetect.cjs) or from the gaps
// between transcribed words. Everything here is pure: ranges are timeline
// seconds, and a small handle is always kept around real speech.

export const DEFAULT_HANDLE_SECONDS = 0.08
export const DEFAULT_SILENCE_THRESHOLD_DB = -40
export const DEFAULT_MIN_SILENCE_SECONDS = 0.6
const MIN_CUT_SECONDS = 0.05
const MAX_PHRASE_WORDS = 6

export const FILLER_LANGUAGES = Object.freeze([
  { code: 'en', label: 'English' },
  { code: 'ja', label: 'Japanese' },
])

// Default lists per language. `optional` phrases are real words in other
// contexts, so they start switched off and the creator opts in.
export const DEFAULT_FILLERS = Object.freeze({
  en: Object.freeze({ words: ['um', 'uh', 'erm', 'er', 'uhm', 'hmm', 'mm', 'ah'], optional: ['you know', 'i mean'] }),
  ja: Object.freeze({ words: ['えー', 'えーと', 'えっと', 'ええと', 'あの', 'あのー', 'うーん', 'んー', 'まあ'], optional: ['なんか', 'その'] }),
})

/** The editable list for a language, one phrase per entry. */
export function defaultFillerList(language = 'en', { includeOptional = false } = {}) {
  const entry = DEFAULT_FILLERS[language] || DEFAULT_FILLERS.en
  return [...entry.words, ...(includeOptional ? entry.optional : [])]
}

/** Parse a comma/newline separated list typed by the creator. */
export function parseFillerList(text) {
  const raw = Array.isArray(text) ? text : String(text ?? '').split(/[,\n、，;]+/)
  const seen = new Set()
  const out = []
  for (const item of raw) {
    const phrase = String(item ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
    if (!phrase || seen.has(phrase)) continue
    seen.add(phrase)
    out.push(phrase)
  }
  return out
}

/**
 * Lowercase, strip punctuation and spaces, and collapse repeated letters so
 * "Ummm," matches "um", "Hmm..." matches "hmm" and "えーー" matches "えー".
 */
export function normalizeFillerToken(text) {
  return String(text ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\p{S}\s]+/gu, '')
    .replace(/(.)\1+/gu, '$1')
}

const wordText = word => String(word?.text ?? word?.word ?? '')
const isTimed = word => Number.isFinite(Number(word?.start)) && Number.isFinite(Number(word?.end)) && Number(word.end) >= Number(word.start)

/** Timed words inside [start, end], sorted. */
export function wordsInSpan(words, start, end) {
  return (Array.isArray(words) ? words : [])
    .filter(isTimed)
    .map(word => ({ ...word, start: Number(word.start), end: Number(word.end), text: wordText(word) }))
    .filter(word => word.end > start && word.start < end && normalizeFillerToken(word.text))
    .sort((a, b) => a.start - b.start)
}

/**
 * Word timings for the timeline from the live captions clip: the shown
 * cues' words, else the caption workspace's word list. Timeline seconds.
 */
export function collectCaptionWords(captionsClip) {
  const captions = captionsClip?.captions
  if (!captions) return []
  const offset = Number(captionsClip.startTime) || 0
  const fromCues = (Array.isArray(captions.cues) ? captions.cues : []).flatMap(cue => (Array.isArray(cue?.words) ? cue.words : []))
  const words = fromCues.length ? fromCues : (Array.isArray(captions.workspace?.words) ? captions.workspace.words : [])
  return words.filter(isTimed).map(word => ({ text: wordText(word), start: Number(word.start) + offset, end: Number(word.end) + offset }))
}

/**
 * Match filler phrases against words. A phrase matches one or more
 * consecutive words whose joined, normalized text equals the phrase's (so
 * multi-word phrases and Japanese split into several tokens both work).
 * Returns [{ startIndex, endIndex, phrase }] without overlaps.
 */
export function matchFillerWords(words, fillers) {
  const phrases = parseFillerList(fillers)
    .map(phrase => ({ phrase, key: normalizeFillerToken(phrase) }))
    .filter(item => item.key)
    .sort((a, b) => b.key.length - a.key.length)
  const tokens = words.map(word => normalizeFillerToken(wordText(word)))
  const matches = []
  for (let i = 0; i < tokens.length; i += 1) {
    if (!tokens[i]) continue
    let best = null
    let joined = ''
    for (let j = i; j < Math.min(tokens.length, i + MAX_PHRASE_WORDS); j += 1) {
      joined = normalizeFillerToken(joined + tokens[j])
      const hit = phrases.find(item => item.key === joined)
      if (hit) best = { startIndex: i, endIndex: j, phrase: hit.phrase }
      if (!phrases.some(item => item.key.startsWith(joined))) break
    }
    if (best) {
      matches.push(best)
      i = best.endIndex
    }
  }
  return matches
}

/**
 * Filler cut ranges. The cut runs from just after the previous real word to
 * just before the next one (keeping `handleSeconds` of air on each side),
 * so "I, um, went" becomes "I went" without a hole where the filler was.
 */
export function detectFillerRanges({ words, fillers, clipStart = 0, clipEnd = Infinity, handleSeconds = DEFAULT_HANDLE_SECONDS } = {}) {
  const list = wordsInSpan(words, clipStart, clipEnd)
  if (!list.length) return []
  const matches = matchFillerWords(list, fillers)
  if (!matches.length) return []
  const isFiller = new Array(list.length).fill(false)
  for (const match of matches) for (let k = match.startIndex; k <= match.endIndex; k += 1) isFiller[k] = true
  const handle = Math.max(0, Number(handleSeconds) || 0)
  const ranges = []
  for (const match of matches) {
    let prev = null
    for (let k = match.startIndex - 1; k >= 0; k -= 1) if (!isFiller[k]) { prev = list[k]; break }
    let next = null
    for (let k = match.endIndex + 1; k < list.length; k += 1) if (!isFiller[k]) { next = list[k]; break }
    const first = list[match.startIndex], last = list[match.endIndex]
    const start = Math.max(clipStart, prev ? prev.end + handle : first.start)
    const end = Math.min(clipEnd, next ? next.start - handle : last.end)
    if (end - start < MIN_CUT_SECONDS) continue
    // fillerWords: where the filler words themselves are. The cut keeps a
    // handle of air on each side, so it can cover less than half of a long
    // "uh"; the caption shift drops these words by their own timing.
    ranges.push({ start, end, kind: 'filler', text: list.slice(match.startIndex, match.endIndex + 1).map(word => word.text.trim()).join(' '),
      fillerWords: list.slice(match.startIndex, match.endIndex + 1).map(word => ({ start: word.start, end: word.end })) })
  }
  return mergeLabeledRanges(ranges)
}

/** Silences from the gaps between transcribed words (and the clip edges). */
export function detectWordGapSilences({ words, clipStart = 0, clipEnd, minSilenceSeconds = DEFAULT_MIN_SILENCE_SECONDS, handleSeconds = DEFAULT_HANDLE_SECONDS } = {}) {
  const list = wordsInSpan(words, clipStart, Number.isFinite(clipEnd) ? clipEnd : Infinity)
  if (!list.length) return []
  const handle = Math.max(0, Number(handleSeconds) || 0)
  const min = Math.max(0, Number(minSilenceSeconds) || 0)
  const edges = [{ end: clipStart, edge: true }, ...list, ...(Number.isFinite(clipEnd) ? [{ start: clipEnd, edge: true }] : [])]
  const ranges = []
  for (let i = 1; i < edges.length; i += 1) {
    const prevEnd = edges[i - 1].end, nextStart = edges[i].start
    if (!(nextStart - prevEnd >= min)) continue
    const start = edges[i - 1].edge ? prevEnd : prevEnd + handle
    const end = edges[i].edge ? nextStart : nextStart - handle
    if (end - start >= MIN_CUT_SECONDS) ranges.push({ start, end, kind: 'silence' })
  }
  return ranges
}

/**
 * Turn silencedetect spans (source seconds relative to the analysed range,
 * which starts at the clip's trimStart) into timeline ranges inside the clip,
 * shrunk by the handle where they border speech.
 */
export function silencesToTimelineRanges(silences, clip, { handleSeconds = DEFAULT_HANDLE_SECONDS, minSilenceSeconds = 0 } = {}) {
  if (!clip || !Array.isArray(silences)) return []
  const scale = getClipTimeScale(clip)
  const clipStart = Number(clip.startTime) || 0
  const clipEnd = clipStart + (Number(clip.duration) || 0)
  const handle = Math.max(0, Number(handleSeconds) || 0)
  const ranges = []
  for (const silence of silences) {
    const s = Number(silence?.start), e = Number(silence?.end)
    if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) continue
    let start = clipStart + s / scale
    let end = clipStart + e / scale
    if (end - start < (Number(minSilenceSeconds) || 0)) continue
    start = start <= clipStart + 1e-3 ? clipStart : start + handle
    end = end >= clipEnd - 1e-3 ? clipEnd : end - handle
    start = Math.max(clipStart, start)
    end = Math.min(clipEnd, end)
    if (end - start >= MIN_CUT_SECONDS) ranges.push({ start, end, kind: 'silence' })
  }
  return ranges
}

/** Merge overlapping ranges, keeping what kinds and words each one covers. */
export function mergeLabeledRanges(ranges = []) {
  const sorted = (Array.isArray(ranges) ? ranges : [])
    .filter(range => Number.isFinite(range?.start) && Number.isFinite(range?.end) && range.end > range.start)
    .sort((a, b) => a.start - b.start)
  const out = []
  for (const range of sorted) {
    const last = out[out.length - 1]
    if (last && range.start <= last.end + 1e-6) {
      last.end = Math.max(last.end, range.end)
      if (!last.kinds.includes(range.kind)) last.kinds.push(range.kind)
      if (range.text) last.text = last.text ? `${last.text} ${range.text}` : range.text
      if (Array.isArray(range.fillerWords)) last.fillerWords = [...(last.fillerWords || []), ...range.fillerWords]
    } else {
      out.push({ start: range.start, end: range.end, kinds: [range.kind || 'cut'], ...(range.text ? { text: range.text } : {}),
        ...(Array.isArray(range.fillerWords) ? { fillerWords: [...range.fillerWords] } : {}) })
    }
  }
  return out.map((range, index) => ({
    id: `r${index + 1}`,
    start: round3(range.start),
    end: round3(range.end),
    duration: round3(range.end - range.start),
    kind: range.kinds.length > 1 ? 'filler+silence' : range.kinds[0],
    ...(range.text ? { text: range.text } : {}),
    ...(range.fillerWords?.length ? { fillerWords: range.fillerWords.map(word => ({ start: round3(word.start), end: round3(word.end) })) } : {}),
  }))
}

const round3 = value => Math.round(value * 1000) / 1000

/**
 * Everything the dialog and the assistant tool need: the merged, numbered
 * cut list for one clip plus the total time saved.
 */
export function planFillerRemoval({
  clip, words = [], fillers = defaultFillerList('en'), removeFillers = true,
  removeSilences = true, silenceSource = 'audio', audioSilences = null,
  minSilenceSeconds = DEFAULT_MIN_SILENCE_SECONDS, handleSeconds = DEFAULT_HANDLE_SECONDS,
} = {}) {
  if (!clip) return { ok: false, reason: 'Select a dialogue clip first.', ranges: [], totalSeconds: 0 }
  const clipStart = Number(clip.startTime) || 0
  const clipEnd = clipStart + (Number(clip.duration) || 0)
  const clipWords = wordsInSpan(words, clipStart, clipEnd)
  const found = []
  const notes = []
  if (removeFillers) {
    if (!clipWords.length) notes.push('No transcript covers this clip, so filler words cannot be found. Add captions first.')
    else found.push(...detectFillerRanges({ words: clipWords, fillers, clipStart, clipEnd, handleSeconds }))
  }
  if (removeSilences) {
    if (silenceSource === 'words') {
      if (!clipWords.length) notes.push('No transcript covers this clip; use the audio level to find silences instead.')
      else found.push(...detectWordGapSilences({ words: clipWords, clipStart, clipEnd, minSilenceSeconds, handleSeconds }))
    } else if (Array.isArray(audioSilences)) {
      found.push(...silencesToTimelineRanges(audioSilences, clip, { handleSeconds, minSilenceSeconds }))
    }
  }
  const ranges = mergeLabeledRanges(found.map(range => ({ ...range, kind: range.kind || (range.kinds?.[0]) })))
  return {
    ok: true,
    ranges,
    totalSeconds: summarizeRanges(ranges),
    wordCount: clipWords.length,
    notes,
  }
}

/** Total seconds of the given (already merged) ranges. */
export function summarizeRanges(ranges = [], selectedIds = null) {
  const pick = selectedIds ? new Set(selectedIds) : null
  const chosen = (Array.isArray(ranges) ? ranges : []).filter(range => !pick || pick.has(range.id))
  return round3(mergeTimeRanges(chosen).reduce((sum, range) => sum + range.end - range.start, 0))
}
