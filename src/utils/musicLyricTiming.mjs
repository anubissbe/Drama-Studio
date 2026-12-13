// Music Video lyric timing: align provided plain lyrics to ASR timings, pick
// the audio the timing pass listens to, and snap director-script shot starts
// to real lyric line starts. Pure functions; no React, no ComfyUI client.

import {
  VOCAL_EXTRACT_WORKFLOW_ID,
  detectTimedLyricsFormat,
  formatSecondsAsMMSS,
  parseLyricLines,
  parseLyricsWithTags,
  parseTimeSpecToSeconds,
} from '../config/musicVideoShotConfig.js'
import { formatCaptionCuesAsSrt } from './captionSrtFormat.mjs'

export function getPlainMusicLyricLines(rawLyrics = '') {
  const format = detectTimedLyricsFormat(rawLyrics)
  if (format === 'srt' || format === 'lrc' || format === 'empty') return []
  const taggedLines = parseLyricsWithTags(rawLyrics)
    .map((entry) => String(entry?.text || '').trim())
    .filter(Boolean)
  const lines = taggedLines.length > 0 ? taggedLines : parseLyricLines(rawLyrics)
  return lines
    .map((line) => String(line || '').trim())
    .filter((line) => line && !line.startsWith('#'))
}

function interpolateCueBoundary(cues = [], position = 0) {
  if (!Array.isArray(cues) || cues.length === 0) return 0
  const sorted = cues
    .map((cue) => ({
      start: Number(cue?.start) || 0,
      end: Number(cue?.end) || 0,
    }))
    .filter((cue) => cue.end > cue.start)
    .sort((a, b) => a.start - b.start)
  if (sorted.length === 0) return 0

  const clamped = Math.max(0, Math.min(sorted.length, Number(position) || 0))
  const lower = Math.floor(clamped)
  const fraction = clamped - lower
  if (lower <= 0) {
    return sorted[0].start + (sorted[0].end - sorted[0].start) * fraction
  }
  if (lower >= sorted.length) return sorted[sorted.length - 1].end
  const prevEnd = sorted[lower - 1].end
  const nextStart = sorted[lower].start
  return prevEnd + (nextStart - prevEnd) * fraction
}

export function tokenizeLyricsForTiming(value = '') {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((token) => token.length > 1)
}

function levenshteinDistance(a = '', b = '') {
  const left = String(a || '')
  const right = String(b || '')
  if (left === right) return 0
  if (!left) return right.length
  if (!right) return left.length

  const prev = Array.from({ length: right.length + 1 }, (_, index) => index)
  const curr = Array(right.length + 1).fill(0)
  for (let i = 1; i <= left.length; i += 1) {
    curr[0] = i
    for (let j = 1; j <= right.length; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1
      curr[j] = Math.min(
        prev[j] + 1,
        curr[j - 1] + 1,
        prev[j - 1] + cost
      )
    }
    for (let j = 0; j <= right.length; j += 1) prev[j] = curr[j]
  }
  return prev[right.length]
}

function tokenSimilarity(a = '', b = '') {
  const left = String(a || '')
  const right = String(b || '')
  if (!left || !right) return 0
  if (left === right) return 1
  const maxLen = Math.max(left.length, right.length)
  if (maxLen <= 2) return left === right ? 1 : 0
  return 1 - (levenshteinDistance(left, right) / maxLen)
}

export function tokensMatchForTiming(lyricToken = '', asrToken = '') {
  const left = String(lyricToken || '')
  const right = String(asrToken || '')
  if (!left || !right) return false
  if (left === right) return true
  if (left.length <= 2 || right.length <= 2) return false
  return tokenSimilarity(left, right) >= 0.78
}
function scoreCueTextMatch(lyricText = '', cueTexts = []) {
  const lyricTokens = tokenizeLyricsForTiming(lyricText)
  if (lyricTokens.length === 0) return 0
  const cueTokenSet = new Set(tokenizeLyricsForTiming(cueTexts.join(' ')))
  if (cueTokenSet.size === 0) return 0
  let hits = 0
  for (const token of lyricTokens) {
    if (cueTokenSet.has(token)) hits += 1
  }
  return hits / lyricTokens.length
}

function findBestCueSpanForLyric(line = '', cues = [], cursor = 0, expectedPosition = 0, expectedSpan = 1) {
  const cueCount = Array.isArray(cues) ? cues.length : 0
  if (cueCount === 0) return null
  const spanHint = Math.max(1, Math.round(expectedSpan) || 1)
  const minStart = Math.max(cursor, Math.floor(expectedPosition) - 2)
  const maxStart = Math.min(cueCount - 1, Math.ceil(expectedPosition) + 4)
  let best = null
  for (let start = minStart; start <= maxStart; start += 1) {
    const minSpan = Math.max(1, spanHint - 1)
    const maxSpan = Math.max(minSpan, spanHint + 2)
    for (let span = minSpan; span <= maxSpan; span += 1) {
      const end = Math.min(cueCount - 1, start + span - 1)
      const cueTexts = cues.slice(start, end + 1).map((cue) => cue?.text || '')
      const score = scoreCueTextMatch(line, cueTexts)
      if (!best || score > best.score) {
        best = { startIndex: start, endIndex: end, score }
      }
    }
  }
  return best && best.score >= 0.25 ? best : null
}

export function normalizeAsrWordsForLyricTiming(asrWords = []) {
  return (Array.isArray(asrWords) ? asrWords : [])
    .map((word, index) => {
      const text = String(word?.text || '').trim()
      const tokens = tokenizeLyricsForTiming(text)
      const start = Number(word?.start)
      const end = Number(word?.end)
      if (!text || tokens.length === 0 || !Number.isFinite(start) || !Number.isFinite(end)) return null
      return {
        index,
        text,
        tokens,
        start,
        end: end > start ? end : start + 0.08,
      }
    })
    .filter(Boolean)
    .sort((a, b) => a.start - b.start)
}

function median(values = []) {
  const nums = values
    .map((value) => Number(value))
    .filter((value) => Number.isFinite(value))
    .sort((a, b) => a - b)
  if (nums.length === 0) return null
  const mid = Math.floor(nums.length / 2)
  return nums.length % 2 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2
}

function estimatePrefixStartFromLookbehind(words = [], firstWordIndex = 0, lyricTokens = [], firstTokenIndex = 0, typicalWordDuration = 0.45, cursor = 0) {
  const firstWord = words[firstWordIndex]
  if (!firstWord || firstTokenIndex <= 0) return firstWord?.start ?? 0

  const skippedLyricTokens = lyricTokens.slice(0, firstTokenIndex)
  const prefixDuration = Math.max(0.7, skippedLyricTokens.length * Math.max(0.65, typicalWordDuration))
  const baselineStart = Math.max(0, firstWord.start - prefixDuration)
  const joinedSkippedLyrics = skippedLyricTokens.join('')
  const lookbehindStart = Math.max(cursor, firstWordIndex - Math.max(5, skippedLyricTokens.length + 3))
  let best = null

  for (let i = lookbehindStart; i < firstWordIndex; i += 1) {
    const word = words[i]
    if (!word) continue
    const gap = firstWord.start - word.end
    if (gap < -0.05 || gap > 1.6) continue

    const duration = Math.max(0, word.end - word.start)
    const tokenSimilarityScore = Math.max(
      0,
      ...word.tokens.flatMap((asrToken) => (
        skippedLyricTokens.map((lyricToken) => tokenSimilarity(lyricToken, asrToken))
      )),
      ...word.tokens.map((asrToken) => tokenSimilarity(joinedSkippedLyrics, asrToken))
    )
    const durationScore = duration >= 0.18
      ? Math.min(1, duration / Math.max(0.5, prefixDuration))
      : 0
    const proximityScore = Math.max(0, 1 - (gap / 1.6))
    const indexDistancePenalty = (firstWordIndex - i - 1) * 0.05
    const score = tokenSimilarityScore * 0.55 + durationScore * 0.3 + proximityScore * 0.15 - indexDistancePenalty

    if (!best || score > best.score) {
      best = { word, duration, gap, tokenSimilarityScore, score }
    }
  }

  if (!best || best.score < 0.4) return baselineStart

  // Sung or hummed lead-ins are often collapsed into one long, wrong ASR token.
  // Use the tail of that token for the missing lyric prefix instead of pulling
  // the cue all the way back to the start of the vocalisation.
  const fromPreviousTail = Math.max(best.word.start, best.word.end - prefixDuration)
  if (best.tokenSimilarityScore >= 0.45 || best.duration >= 1.25) {
    return Math.min(baselineStart, fromPreviousTail)
  }

  return baselineStart
}

export function findBestWordSpanForLyric(line = '', asrWords = [], cursor = 0) {
  const lyricTokens = tokenizeLyricsForTiming(line)
  const words = normalizeAsrWordsForLyricTiming(asrWords)
  if (lyricTokens.length === 0 || words.length === 0) return null

  const startLimit = Math.min(words.length, Math.max(0, cursor) + 80)
  let best = null

  for (let skip = 0; skip <= Math.min(3, lyricTokens.length - 1); skip += 1) {
    for (let startWordIndex = Math.max(0, cursor); startWordIndex < startLimit; startWordIndex += 1) {
      let wordIndex = startWordIndex
      const matches = []

      for (let tokenIndex = skip; tokenIndex < lyricTokens.length; tokenIndex += 1) {
        let foundIndex = -1
        const searchLimit = Math.min(words.length, wordIndex + 28)
        for (let i = wordIndex; i < searchLimit; i += 1) {
          if (words[i].tokens.some((asrToken) => tokensMatchForTiming(lyricTokens[tokenIndex], asrToken))) {
            foundIndex = i
            break
          }
        }
        if (foundIndex < 0) continue
        matches.push({ tokenIndex, wordIndex: foundIndex })
        wordIndex = foundIndex + 1
      }

      if (matches.length === 0) continue
      const first = matches[0]
      const last = matches[matches.length - 1]
      const matchedRatio = matches.length / lyricTokens.length
      const spanWordCount = Math.max(1, last.wordIndex - first.wordIndex + 1)
      const density = matches.length / spanWordCount
      const skippedPrefixPenalty = first.tokenIndex * 0.08
      const distancePenalty = Math.max(0, first.wordIndex - cursor) * 0.003
      const score = matchedRatio * 0.75 + density * 0.25 - skippedPrefixPenalty - distancePenalty

      if (!best || score > best.score) {
        best = { score, first, last, matches, words, lyricTokens }
      }
    }
  }

  if (!best || best.score < 0.38 || (best.matches.length < 2 && best.lyricTokens.length > 2)) return null

  const firstWord = best.words[best.first.wordIndex]
  const lastWord = best.words[best.last.wordIndex]
  const matchedDurations = best.matches
    .map(({ wordIndex }) => best.words[wordIndex].end - best.words[wordIndex].start)
    .map((duration) => Math.min(0.75, Math.max(0.18, duration)))
  const typicalWordDuration = median(matchedDurations) || 0.45
  const missingPrefixTokens = best.first.tokenIndex
  const missingSuffixTokens = Math.max(0, best.lyricTokens.length - best.last.tokenIndex - 1)

  let start = firstWord.start
  if (missingPrefixTokens > 0) {
    start = estimatePrefixStartFromLookbehind(
      best.words,
      best.first.wordIndex,
      best.lyricTokens,
      best.first.tokenIndex,
      typicalWordDuration,
      cursor
    )
  }

  let end = lastWord.end
  if (missingSuffixTokens > 0) {
    end += missingSuffixTokens * typicalWordDuration
  }
  if (end <= start) end = start + 0.4

  return {
    startIndex: best.first.wordIndex,
    endIndex: best.last.wordIndex,
    start,
    end,
    score: best.score,
  }
}

export function buildSrtFromProvidedLyricsAndAsrTiming(rawLyrics = '', asrCues = [], asrWords = []) {
  const lyricLines = getPlainMusicLyricLines(rawLyrics)
  const normalizedWords = normalizeAsrWordsForLyricTiming(asrWords)
  if (lyricLines.length > 0 && normalizedWords.length > 0) {
    let wordCursor = 0
    const timedCues = lyricLines.map((line, index) => {
      const matchedSpan = findBestWordSpanForLyric(line, normalizedWords, wordCursor)
      if (matchedSpan) {
        wordCursor = Math.min(normalizedWords.length, matchedSpan.endIndex + 1)
        return {
          id: `lyrics-timing-${index + 1}`,
          start: matchedSpan.start,
          end: matchedSpan.end,
          text: line,
          words: [],
        }
      }
      const fallbackStart = wordCursor < normalizedWords.length ? normalizedWords[wordCursor].start : 0
      return {
        id: `lyrics-timing-${index + 1}`,
        start: fallbackStart,
        end: fallbackStart + 1.5,
        text: line,
        words: [],
      }
    })

    return {
      srt: formatCaptionCuesAsSrt(timedCues),
      cues: timedCues,
      firstStart: timedCues.length > 0 ? timedCues[0].start : null,
      lyricLineCount: lyricLines.length,
      cueCount: normalizedWords.length,
      timingSource: 'asr-word-alignment',
    }
  }

  const sortedCues = (Array.isArray(asrCues) ? asrCues : [])
    .map((cue) => ({
      ...cue,
      start: Number(cue?.start) || 0,
      end: Number(cue?.end) || 0,
      text: String(cue?.text || '').trim(),
    }))
    .filter((cue) => cue.end > cue.start)
    .sort((a, b) => a.start - b.start)
  const cueCount = sortedCues.length
  if (lyricLines.length === 0 || cueCount === 0) {
    return { srt: '', lyricLineCount: lyricLines.length, cueCount }
  }

  const wordWeights = lyricLines.map((line) => Math.max(1, line.split(/\s+/).filter(Boolean).length))
  const totalWeight = wordWeights.reduce((sum, weight) => sum + weight, 0) || lyricLines.length
  let cumulativeWeight = 0
  let cueCursor = 0
  const timedCues = lyricLines.map((line, index) => {
    const startPosition = (cumulativeWeight / totalWeight) * cueCount
    cumulativeWeight += wordWeights[index]
    const endPosition = (cumulativeWeight / totalWeight) * cueCount
    const matchedSpan = findBestCueSpanForLyric(line, sortedCues, cueCursor, startPosition, endPosition - startPosition)
    const start = matchedSpan
      ? sortedCues[matchedSpan.startIndex].start
      : interpolateCueBoundary(sortedCues, startPosition)
    const endRaw = matchedSpan
      ? sortedCues[matchedSpan.endIndex].end
      : interpolateCueBoundary(sortedCues, endPosition)
    const end = endRaw > start ? endRaw : start + 0.4
    if (matchedSpan) cueCursor = Math.min(cueCount, matchedSpan.endIndex + 1)
    return {
      id: `lyrics-timing-${index + 1}`,
      start,
      end,
      text: line,
      words: [],
    }
  })

  return {
    srt: formatCaptionCuesAsSrt(timedCues),
    cues: timedCues,
    firstStart: timedCues.length > 0 ? timedCues[0].start : null,
    lyricLineCount: lyricLines.length,
    cueCount,
    timingSource: 'asr-cue-alignment',
  }
}

// ---------------------------------------------------------------------------
// Which audio the timing pass listens to
// ---------------------------------------------------------------------------

function cleanId(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function isAudioAsset(asset) {
  return Boolean(asset && typeof asset === 'object' && asset.type === 'audio' && cleanId(asset.id))
}

function assetCreatedAtMs(asset) {
  const ms = Date.parse(asset?.createdAt || asset?.importedAt || '')
  return Number.isFinite(ms) ? ms : 0
}

/** True when `stem` is a Vocal Extract output made from `songId`. */
function isVocalStemOfSong(stem, songId) {
  if (!isAudioAsset(stem) || !songId || stem.id === songId) return false
  if (cleanId(stem.settings?.vocalStemOf) === songId || cleanId(stem.vocalStemOf) === songId) return true
  const generation = stem.settings?.generation
  if (!generation || typeof generation !== 'object') return false
  if (cleanId(generation.workflowId) !== VOCAL_EXTRACT_WORKFLOW_ID) return false
  if (cleanId(generation.inputAssetId) === songId) return true
  const fieldIds = generation.assetFieldIds && typeof generation.assetFieldIds === 'object'
    ? Object.values(generation.assetFieldIds)
    : []
  return fieldIds.some((id) => cleanId(id) === songId)
}

/**
 * Pick the audio the lyric timing pass should transcribe.
 *
 * ASR on an isolated vocal is far more reliable than on the full mix, so a
 * separated vocal stem wins whenever one exists:
 *   1. the song itself, when the creator marked it as a vocal stem;
 *   2. an explicit stem id (project state or the song asset's own link);
 *   3. the newest Vocal Extract output made from this song.
 * Otherwise the song is used as-is.
 *
 * Returns { asset, source: 'song' | 'song-is-vocal-stem' | 'vocal-stem' } or
 * null when there is no song.
 */
export function resolveLyricTimingAudioAsset({ songAsset = null, audioKind = '', vocalStemAssetId = '', assets = [] } = {}) {
  if (!songAsset || typeof songAsset !== 'object') return null
  if (audioKind === 'vocal_stem') return { asset: songAsset, source: 'song-is-vocal-stem' }
  const songId = cleanId(songAsset.id)
  const audioAssets = (Array.isArray(assets) ? assets : []).filter(isAudioAsset)

  const explicitIds = [
    cleanId(vocalStemAssetId),
    cleanId(songAsset.settings?.vocalStemAssetId),
    cleanId(songAsset.vocalStemAssetId),
  ].filter(Boolean)
  for (const id of explicitIds) {
    const stem = audioAssets.find((asset) => asset.id === id && asset.id !== songId)
    if (stem) return { asset: stem, source: 'vocal-stem' }
  }

  const linkedStems = audioAssets
    .filter((asset) => isVocalStemOfSong(asset, songId))
    .sort((a, b) => assetCreatedAtMs(b) - assetCreatedAtMs(a))
  if (linkedStems.length > 0) return { asset: linkedStems[0], source: 'vocal-stem' }

  return { asset: songAsset, source: 'song' }
}

// ---------------------------------------------------------------------------
// Snap director-script shot starts to lyric line starts
// ---------------------------------------------------------------------------

export const LYRIC_SNAP_TOLERANCE_SEC = 0.75

const SHOT_HEADING_RE = /^\s*(?:shot\s+(\d+)|sh\s*(\d+))\b\s*[:-]?\s*(.*)$/i
// Mirrors the `startAt` field pattern in src/utils/yoloPlanning.js.
const START_AT_RE = /^(\s*(?:start\s*at|audio\s*start|start)\s*:\s*)(.*?)(\s*)$/i
// Anything under a centisecond is already "on" the line start.
const SNAP_EPSILON_SEC = 0.01

function nearestLineStart(timeSec, lineStarts, toleranceSec) {
  let best = null
  for (const line of lineStarts) {
    const distance = Math.abs(line.startSec - timeSec)
    if (distance > toleranceSec + 1e-9) continue
    if (!best || distance < best.distance) best = { ...line, distance }
  }
  return best
}

/**
 * Move every shot's `Start at:` to the nearest lyric line start within
 * ±toleranceSec. Only the Start at value changes; every other line of the
 * script is left byte-for-byte alone.
 *
 * Two shots never end up on the same lyric line start: when several Start at
 * values are near one line, the closest one takes it, and a line start that
 * another shot already sits on is never taken. Those shots stay where they
 * were and are reported in `conflicts`.
 *
 * timedLines: [{ startSec, text }] as produced by parseTimedLyrics.
 * Returns { script, changes: [{ shotNumber, shotLabel, fromSec, toSec, lyric }],
 *           conflicts: [same shape], startCount } where startCount is the
 * number of Start at lines seen.
 */
export function snapScriptStartsToLyricLines(script = '', timedLines = [], { toleranceSec = LYRIC_SNAP_TOLERANCE_SEC } = {}) {
  const source = String(script || '')
  const tolerance = Number.isFinite(Number(toleranceSec)) && Number(toleranceSec) >= 0
    ? Number(toleranceSec)
    : LYRIC_SNAP_TOLERANCE_SEC
  const lineStarts = (Array.isArray(timedLines) ? timedLines : [])
    .map((line) => ({ startSec: Number(line?.startSec), text: String(line?.text || '').trim() }))
    .filter((line) => Number.isFinite(line.startSec) && line.startSec >= 0)
  if (!source.trim() || lineStarts.length === 0) return { script: source, changes: [], conflicts: [], startCount: 0 }

  const eol = source.includes('\r\n') ? '\r\n' : '\n'
  const lines = source.split(/\r?\n/)
  let shotNumber = 0
  let shotLabel = ''
  let startSeenInShot = false
  // Every Start at line, in script order.
  const starts = []

  lines.forEach((line, lineIndex) => {
    const heading = line.match(SHOT_HEADING_RE)
    if (heading) {
      shotNumber = Number(heading[1] || heading[2]) || shotNumber + 1
      shotLabel = String(heading[3] || '').trim()
      startSeenInShot = false
      return
    }
    const startMatch = line.match(START_AT_RE)
    if (!startMatch) return
    // A script without Shot headings still gets one number per Start at.
    if (startSeenInShot || shotNumber === 0) {
      shotNumber += 1
      shotLabel = ''
    }
    startSeenInShot = true
    const fromSec = parseTimeSpecToSeconds(startMatch[2])
    const valid = fromSec !== null && Number.isFinite(fromSec)
    starts.push({
      lineIndex,
      startMatch,
      shotNumber,
      shotLabel,
      fromSec: valid ? fromSec : null,
      target: valid ? nearestLineStart(fromSec, lineStarts, tolerance) : null,
    })
  })

  const keyOf = (sec) => Math.round(sec * 100)
  // Line starts some shot already sits on are taken.
  const claimed = new Set(
    starts
      .filter((entry) => entry.target && entry.target.distance < SNAP_EPSILON_SEC)
      .map((entry) => keyOf(entry.target.startSec))
  )
  const candidates = starts
    .filter((entry) => entry.target && entry.target.distance >= SNAP_EPSILON_SEC)
    .sort((a, b) => a.target.distance - b.target.distance || a.lineIndex - b.lineIndex)
  const changes = []
  const conflicts = []
  const out = [...lines]
  for (const entry of candidates) {
    const toSec = Math.round(entry.target.startSec * 100) / 100
    const record = {
      shotNumber: entry.shotNumber,
      shotLabel: entry.shotLabel,
      fromSec: entry.fromSec,
      toSec,
      lyric: entry.target.text,
    }
    const key = keyOf(entry.target.startSec)
    if (claimed.has(key)) {
      conflicts.push(record)
      continue
    }
    claimed.add(key)
    changes.push({ ...record, lineIndex: entry.lineIndex })
    out[entry.lineIndex] = `${entry.startMatch[1]}${formatSecondsAsMMSS(toSec)}${entry.startMatch[3]}`
  }
  changes.sort((a, b) => a.lineIndex - b.lineIndex)
  const orderedChanges = changes.map((change) => ({
    shotNumber: change.shotNumber,
    shotLabel: change.shotLabel,
    fromSec: change.fromSec,
    toSec: change.toSec,
    lyric: change.lyric,
  }))

  return {
    script: orderedChanges.length > 0 ? out.join(eol) : source,
    changes: orderedChanges,
    conflicts,
    startCount: starts.length,
  }
}

/** One plain-language line per snapped shot, for the warnings banner. */
export function describeLyricSnapChange(change) {
  const label = change?.shotLabel ? ` (${change.shotLabel})` : ''
  const lyric = change?.lyric ? ` to "${change.lyric}"` : ''
  return `Shot ${change?.shotNumber}${label}: ${formatSecondsAsMMSS(change?.fromSec)} -> ${formatSecondsAsMMSS(change?.toSec)}${lyric}`
}
