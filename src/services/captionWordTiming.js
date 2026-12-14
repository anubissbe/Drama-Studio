// Repair whisper's smeared boundary-word timings.
//
// Whisper never leaves gaps inside a decoded region: when an utterance is
// preceded or followed by non-speech (music, laughter, silence), the first
// and last words absorb it — "Can" spanning three seconds of intro music —
// so captions appear long before anyone speaks and linger long after.
// Real words run ~0.1–0.5s; smeared boundary words run seconds. This pass
// re-lays implausibly long words at utterance edges tight against the first
// (or last) trustworthy word. Interior words are never touched, so accurate
// timings pass through byte-identical. Worst case for a genuinely drawn-out
// boundary word is a caption that lands a beat late — for captions, late by
// a hair beats early by seconds.

const DEFAULT_PLAUSIBLE_FLOOR_SECONDS = 0.9
const DEFAULT_PLAUSIBLE_CEILING_SECONDS = 3.0
const DEFAULT_PLAUSIBLE_MEDIAN_FACTOR = 2.5
// Trailing repairs demand much stronger evidence than leading ones: a held
// sung note at a phrase END is normal (observed real holds up to ~2.1s),
// while trailing smears run 2.8s+. A lingering caption is also the milder
// bug — a caption arriving before speech looks broken; one letting go late
// just reads as style.
const DEFAULT_TRAILING_FLOOR_SECONDS = 2.5
const DEFAULT_RELAID_SECONDS = 0.45
const DEFAULT_MAX_UTTERANCE_GAP_SECONDS = 0.6
// When at least this fraction of an utterance's words already overlap audible
// spans, whisper's interior wall-clock timing is trustworthy and only the
// edge words that claim speech in generated silence get moved. Below it, the
// utterance was spread across silence and is re-laid proportionally instead.
const DEFAULT_IN_SPAN_TRUST_FRACTION = 0.5

const round2 = (value) => Math.round(value * 100) / 100

/**
 * Whisper emits bracketed marker tokens for non-speech regions —
 * [BLANK_AUDIO], [MUSIC], (applause), ♪ — which should never become
 * caption text.
 */
export function isNonSpeechMarker(text) {
  const raw = String(text || '').trim()
  if (!raw) return true
  if (/^[[(].*[\])]$/.test(raw)) return true
  if (/^[♪♫\s]+$/.test(raw)) return true
  return false
}

// Smear is a RELATIVE judgement: spoken words run ~0.1-0.5s, but sung held
// notes legitimately run 1-2s+ — a fixed cutoff squashes real singing. A
// word only counts as smeared when it towers over its own utterance's
// (lower) median duration, clamped so plain speech keeps a sane floor and
// nothing under the ceiling is ever repaired in an utterance of uniformly
// long words, while a lone multi-second vocalization still gets caught.
const plausibleCapForUtterance = (utterance, floor, ceiling, factor) => {
  const durations = utterance.map((w) => w.end - w.start).sort((a, b) => a - b)
  const median = durations[Math.floor((durations.length - 1) / 2)] || 0
  return Math.min(Math.max(median * factor, floor), ceiling)
}

/**
 * Snap transcribed words into the timeline regions that actually contain
 * audio clips ("audible spans", from the caption mixer's own clip list).
 *
 * Whisper anchors utterances at the start of a decoded window and will
 * spread words uniformly across leading silence — a smear that duration
 * statistics cannot distinguish from slow singing. But the timeline knows
 * structurally where sound exists: generated silence cannot contain words.
 * Utterances that lie entirely inside the spans are never touched (which is
 * what keeps this safe for held sung notes and slow speech alike). For an
 * utterance that starts or ends in generated silence, the correction depends
 * on how much of it the spans vouch for: when most of its words already sit
 * in audible spans (a long program transcript whose interior tracks the real
 * clips — only the head/tail smeared into silence), only those edge words
 * are squeezed into the span boundary and every interior word passes through
 * byte-identical. A whole-utterance linear rescale here would shift minutes
 * of accurate words by the length of the leading silence — that was the
 * planets-project bug, where all 123 words came back up to 7s late. When
 * most of its words lie in silence (a short phrase spread across a mostly
 * silent timeline), whisper's wall-clock claims are globally wrong and the
 * utterance is linearly rescaled into the portion of its span it overlaps,
 * preserving word order and relative pacing. Utterances with NO span
 * overlap at all are dropped:
 * there is nothing there to transcribe, so whatever whisper produced is a
 * hallucination — prompt echo of the vocabulary hint, phantom phrases over
 * silence, non-speech markers. (When no spans are provided at all, words
 * pass through untouched — absence of information never deletes captions.)
 *
 * @param {Array<{start:number,end:number,text:string}>} words
 * @param {Array<{start:number,end:number}>} spans - Timeline ranges covered
 *   by audible audio clips. Unsorted/overlapping input is normalized.
 * @returns {Array} New array; the input word objects are not mutated.
 */
export function snapWordsToAudibleSpans(words, spans, {
  maxUtteranceGapSeconds = DEFAULT_MAX_UTTERANCE_GAP_SECONDS,
  inSpanTrustFraction = DEFAULT_IN_SPAN_TRUST_FRACTION,
} = {}) {
  const source = (Array.isArray(words) ? words : [])
    .filter((w) => w && Number.isFinite(Number(w.start)) && Number.isFinite(Number(w.end)))
    .map((w) => ({ ...w, start: Number(w.start), end: Number(w.end) }))
  if (source.length === 0) return source

  const normalizedSpans = (Array.isArray(spans) ? spans : [])
    .map((s) => ({ start: Number(s?.start), end: Number(s?.end) }))
    .filter((s) => Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start)
    .sort((a, b) => a.start - b.start)
  const merged = []
  for (const span of normalizedSpans) {
    const last = merged[merged.length - 1]
    if (last && span.start <= last.end) {
      last.end = Math.max(last.end, span.end)
    } else {
      merged.push({ ...span })
    }
  }
  if (merged.length === 0) return source

  const utterances = []
  let current = [source[0]]
  for (let i = 1; i < source.length; i += 1) {
    if (source[i].start - source[i - 1].end > maxUtteranceGapSeconds) {
      utterances.push(current)
      current = [source[i]]
    } else {
      current.push(source[i])
    }
  }
  utterances.push(current)

  const kept = []
  for (const utterance of utterances) {
    const uStart = utterance[0].start
    const uEnd = utterance[utterance.length - 1].end
    const overlapping = merged.filter((s) => s.end > uStart && s.start < uEnd)
    if (overlapping.length === 0) continue // hallucination in generated silence
    kept.push(utterance)

    const tStart = Math.max(uStart, overlapping[0].start)
    const tEnd = Math.min(uEnd, overlapping[overlapping.length - 1].end)
    if (tStart <= uStart + 0.001 && tEnd >= uEnd - 0.001) continue // already inside

    const uLength = uEnd - uStart
    const tLength = tEnd - tStart
    if (uLength <= 0.001 || tLength <= 0.001) continue

    const inSpanCount = utterance.filter(
      (w) => merged.some((s) => w.end > s.start && w.start < s.end)
    ).length
    // The edge fix needs trustworthy interior anchors: the first word whose
    // start the spans can vouch for, and the last word whose end they can.
    const firstAnchor = utterance.findIndex((w) => w.start >= tStart - 0.001)
    let lastAnchor = -1
    for (let i = utterance.length - 1; i >= 0; i -= 1) {
      if (utterance[i].end <= tEnd + 0.001) { lastAnchor = i; break }
    }

    if (
      inSpanCount / utterance.length >= inSpanTrustFraction
      && firstAnchor !== -1 && lastAnchor !== -1 && firstAnchor <= lastAnchor
    ) {
      // Mostly in-span: whisper's interior words already track the real
      // clips in wall time, so they must not move. Only the edge words that
      // structurally sit in generated silence are squeezed into the gap
      // between the span boundary and their anchor, keeping their relative
      // pacing inside that window.
      const anchorStart = utterance[firstAnchor].start
      if (firstAnchor > 0 && anchorStart > uStart + 0.001) {
        const scale = Math.max(0, (anchorStart - tStart) / (anchorStart - uStart))
        for (let i = 0; i < firstAnchor; i += 1) {
          const w = utterance[i]
          w.start = round2(tStart + (w.start - uStart) * scale)
          w.end = round2(tStart + (w.end - uStart) * scale)
          if (w.end <= w.start) w.end = round2(w.start + 0.05)
        }
      }
      const anchorEnd = utterance[lastAnchor].end
      if (lastAnchor < utterance.length - 1 && uEnd > anchorEnd + 0.001) {
        const scale = Math.max(0, (tEnd - anchorEnd) / (uEnd - anchorEnd))
        for (let i = lastAnchor + 1; i < utterance.length; i += 1) {
          const w = utterance[i]
          w.start = round2(anchorEnd + (w.start - anchorEnd) * scale)
          w.end = round2(anchorEnd + (w.end - anchorEnd) * scale)
          if (w.end <= w.start) w.end = round2(w.start + 0.05)
        }
      }
      continue
    }

    // Mostly in silence: the utterance was spread across the quiet timeline,
    // so its wall-clock claims carry no trustworthy anchors — re-lay the
    // whole thing proportionally into the audible window.
    const scale = tLength / uLength
    for (const w of utterance) {
      w.start = round2(tStart + (w.start - uStart) * scale)
      w.end = round2(tStart + (w.end - uStart) * scale)
      if (w.end <= w.start) w.end = round2(w.start + 0.05)
    }
  }

  return kept.flat()
}

/**
 * @param {Array<{start:number,end:number,text:string}>} words - Ordered word
 *   timings from the engine.
 * @returns {Array} New array; the input word objects are not mutated.
 */
export function repairSmearedWordTimings(words, {
  plausibleFloorSeconds = DEFAULT_PLAUSIBLE_FLOOR_SECONDS,
  plausibleCeilingSeconds = DEFAULT_PLAUSIBLE_CEILING_SECONDS,
  plausibleMedianFactor = DEFAULT_PLAUSIBLE_MEDIAN_FACTOR,
  trailingFloorSeconds = DEFAULT_TRAILING_FLOOR_SECONDS,
  relaidSeconds = DEFAULT_RELAID_SECONDS,
  maxUtteranceGapSeconds = DEFAULT_MAX_UTTERANCE_GAP_SECONDS,
} = {}) {
  const source = (Array.isArray(words) ? words : [])
    .filter((w) => w && Number.isFinite(Number(w.start)) && Number.isFinite(Number(w.end)))
    .map((w) => ({ ...w, start: Number(w.start), end: Number(w.end) }))
  if (source.length === 0) return source

  // Group contiguous words into utterances: a gap wider than the threshold
  // starts a new one.
  const utterances = []
  let current = [source[0]]
  for (let i = 1; i < source.length; i += 1) {
    const gap = source[i].start - source[i - 1].end
    if (gap > maxUtteranceGapSeconds) {
      utterances.push(current)
      current = [source[i]]
    } else {
      current.push(source[i])
    }
  }
  utterances.push(current)

  let previousUtteranceEnd = -Infinity
  for (const utterance of utterances) {
    const cap = plausibleCapForUtterance(
      utterance,
      plausibleFloorSeconds,
      plausibleCeilingSeconds,
      plausibleMedianFactor
    )
    const isPlausible = (w) => (w.end - w.start) <= cap
    const firstPlausible = utterance.findIndex(isPlausible)

    if (firstPlausible === -1) {
      // Entirely implausible (e.g. a lone transcribed "laughter" spanning the
      // outro): keep the anchor start, give each word a short duration.
      let cursor = Math.max(utterance[0].start, previousUtteranceEnd)
      for (const w of utterance) {
        w.start = round2(cursor)
        w.end = round2(cursor + Math.min(w.end - w.start, relaidSeconds))
        if (w.end <= w.start) w.end = round2(w.start + relaidSeconds)
        cursor = w.end
      }
      previousUtteranceEnd = utterance[utterance.length - 1].end
      continue
    }

    // Leading edge: walk backward from the first trustworthy word, laying
    // each smeared word tight against its successor.
    for (let i = firstPlausible - 1; i >= 0; i -= 1) {
      const w = utterance[i]
      const successorStart = utterance[i + 1].start
      const duration = Math.min(w.end - w.start, relaidSeconds)
      w.end = round2(successorStart)
      w.start = round2(Math.max(successorStart - duration, previousUtteranceEnd))
      if (w.start >= w.end) w.start = round2(Math.max(w.end - 0.05, 0))
    }

    // Trailing edge: mirror image after the last trustworthy word, but with
    // the raised trailing bar so held sung notes at phrase ends survive.
    const trailingCap = Math.max(cap, trailingFloorSeconds)
    const isTrailingPlausible = (w) => (w.end - w.start) <= trailingCap
    let lastPlausible = -1
    for (let i = utterance.length - 1; i >= 0; i -= 1) {
      if (isTrailingPlausible(utterance[i])) { lastPlausible = i; break }
    }
    for (let i = lastPlausible + 1; i < utterance.length; i += 1) {
      const w = utterance[i]
      const predecessorEnd = utterance[i - 1].end
      const duration = Math.min(w.end - w.start, relaidSeconds)
      w.start = round2(predecessorEnd)
      w.end = round2(predecessorEnd + duration)
      if (w.end <= w.start) w.end = round2(w.start + 0.05)
    }

    previousUtteranceEnd = utterance[utterance.length - 1].end
  }

  return utterances.flat()
}

/**
 * Make sure no cue starts before the previous one ends. Whisper word timings
 * overlap a little, and a short last word gets a 0.4 s minimum, so a grouped
 * cue can run past the next cue's start ("pause." 21.68–22.08 against
 * 21.95). The caption editor refuses overlapping cues, so they are trimmed
 * here: the earlier cue ends where the next begins. When that would leave
 * the earlier cue shorter than minDuration, the next cue starts later instead.
 */
export function separateOverlappingCues(cues, { minDuration = 0.2 } = {}) {
  const round = (value) => Math.round(value * 100) / 100
  const ordered = (Array.isArray(cues) ? cues : [])
    .map((cue) => ({ ...cue }))
    .sort((a, b) => a.start - b.start)
  for (let index = 0; index < ordered.length - 1; index += 1) {
    const cue = ordered[index]
    const next = ordered[index + 1]
    if (!(cue.end > next.start)) continue
    if (next.start - cue.start >= minDuration) {
      cue.end = round(next.start)
    } else {
      cue.end = round(Math.max(cue.end, cue.start + minDuration))
      next.start = cue.end
      next.end = round(Math.max(next.end, next.start + minDuration))
    }
  }
  return ordered
}

/**
 * No cue may run past the end of the media it captions (a minimum cue length
 * or a lagging word can push the last one past it). Cues that would start at
 * the end are pulled inside it with the minimum length.
 */
export function clampCuesToDuration(cues, duration, { minDuration = 0.2 } = {}) {
  const end = Number(duration)
  const list = Array.isArray(cues) ? cues.map((cue) => ({ ...cue })) : []
  if (!Number.isFinite(end) || end <= 0) return list
  const round = (value) => Math.round(value * 100) / 100
  // Backwards: each cue ends by the next one's (possibly moved) start.
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const cue = list[index]
    const limit = index < list.length - 1 ? Math.min(end, list[index + 1].start) : end
    if (cue.end > limit) cue.end = round(limit)
    if (cue.end - cue.start < minDuration) cue.start = round(Math.max(0, cue.end - minDuration))
  }
  return list.filter((cue) => cue.end > cue.start)
}

const SENTENCE_END = /[.!?…]["')\]]?$/
const DEFAULT_MIN_SILENCE_SECONDS = 0.45
const DEFAULT_MIN_RELAID_WORD_SECONDS = 0.12

// Lay words [from..to] out across [tStart, tEnd] in order, keeping their
// relative lengths.
function relayWords(words, from, to, tStart, tEnd, minWeight = 0.05) {
  const slice = words.slice(from, to + 1)
  const weights = slice.map((w) => Math.max(minWeight, w.end - w.start))
  const total = weights.reduce((sum, value) => sum + value, 0)
  let cursor = tStart
  slice.forEach((w, index) => {
    const duration = ((tEnd - tStart) * weights[index]) / total
    w.start = round2(cursor)
    cursor += duration
    w.end = round2(Math.max(cursor, w.start + 0.01))
  })
}

const MAX_CARRIED_WORDS = 2
const CARRY_LAG_SECONDS = 0.25
const SENTENCE_JOIN_SECONDS = 0.15
const STARTS_SENTENCE = /^["'(\[]?\p{Lu}/u

// The lag case of moveWordsOutOfSilences: no word starts inside the silence,
// but the word before it was stretched over all of it (whisper glued it to
// the next word) and did not end a sentence, while the one or two words right
// after the silence finish that sentence and the next sentence follows them
// without any pause. Those words were spoken before the silence: lay them out
// between the word before it and the silence, and the next sentence's words
// from the silence end up to the next silence (or the end of that sentence).
function carrySentenceEndBeforeGap(source, beforeIndex, beforeRawEnd, gap, nextGap, minRelaidWordSeconds) {
  const before = source[beforeIndex]
  if (!before || SENTENCE_END.test(String(before.text || '').trim())) return
  if (beforeRawEnd < gap.end - 0.05) return
  const first = source[beforeIndex + 1]
  if (!first || first.start - gap.end > CARRY_LAG_SECONDS) return

  let sentenceEnd = -1
  for (let k = beforeIndex + 1; k <= Math.min(beforeIndex + MAX_CARRIED_WORDS, source.length - 1); k += 1) {
    if (SENTENCE_END.test(String(source[k].text || '').trim())) { sentenceEnd = k; break }
  }
  if (sentenceEnd === -1) return
  const next = source[sentenceEnd + 1]
  const limit = nextGap ? nextGap.start : Infinity
  if (!next || next.start >= limit) return
  if (next.start - source[sentenceEnd].end > SENTENCE_JOIN_SECONDS) return
  if (!STARTS_SENTENCE.test(String(next.text || '').trim())) return
  const carried = sentenceEnd - beforeIndex + 1
  if (gap.start - before.start < carried * 0.05) return

  // The next sentence: its words that start before the next silence, up to
  // its own sentence end.
  let followEnd = sentenceEnd + 1
  while (
    followEnd + 1 < source.length
    && source[followEnd + 1].start < limit
    && !SENTENCE_END.test(String(source[followEnd].text || '').trim())
  ) followEnd += 1
  const windowEnd = Math.min(source[followEnd].end, limit)
  const followers = followEnd - sentenceEnd
  if (windowEnd - gap.end < followers * minRelaidWordSeconds) return

  relayWords(source, beforeIndex, sentenceEnd, before.start, gap.start)
  relayWords(source, sentenceEnd + 1, followEnd, gap.end, windowEnd, minRelaidWordSeconds)
}

const TRAILING_SILENCE_SLACK_SECONDS = 0.1
const MIN_PULLED_WORD_SECONDS = 0.25

// Whisper's lag across a pause can push the last words past the final
// silence, or past the end of the audio ("Thanks for watching." 28.49-29.25
// in a 27.9 s clip). Moving them after that silence (the rule for inner
// silences) puts captions after the media. Lay them out before it instead,
// together with the words before them back to the previous silence when they
// need the room. Returns the silences the regular pass still handles (the
// trailing one is left out: nothing can be moved after it).
function pullLaggedWordsBeforeEnd(source, gaps, audioEnd, minRelaidWordSeconds) {
  const last = gaps[gaps.length - 1]
  const trailing = last && last.end >= audioEnd - TRAILING_SILENCE_SLACK_SECONDS ? last : null
  const tailStart = trailing ? trailing.start : audioEnd
  const inner = trailing ? gaps.slice(0, -1) : gaps
  const first = source.findIndex((w) => w.start >= tailStart - 0.001)
  if (first === -1) {
    // Only a word that runs on past the end: end it there.
    for (const w of source) if (w.end > tailStart && w.start < tailStart) w.end = round2(tailStart)
    return inner
  }
  const previousGap = [...inner].reverse().find((gap) => gap.end <= tailStart)
  const floor = previousGap ? previousGap.end : 0
  const lastIndex = source.length - 1
  let from = first
  while (
    from > 0
    && tailStart - source[from].start < (lastIndex - from + 1) * MIN_PULLED_WORD_SECONDS
    && source[from - 1].start >= floor - 0.001
  ) from -= 1
  const windowStart = Math.min(source[from].start, tailStart - (lastIndex - from + 1) * Math.max(0.05, minRelaidWordSeconds / 2))
  relayWords(source, from, lastIndex, Math.max(floor, windowStart), tailStart)
  return inner
}

/**
 * Move words out of silences measured in the audio itself.
 *
 * Whisper never leaves a gap between words: across a pause inside a clip,
 * the last word before it is stretched over the silence and the next line's
 * words are spread across it, so captions show the next line seconds before
 * it is spoken (audible spans cannot help — the clip covers the pause). The
 * silences come from FFmpeg silencedetect on the transcribed WAV.
 *
 * - A word that starts before a silence ends where the silence starts.
 * - Words that start inside a silence are re-laid after it, between the
 *   silence end and the next word. When the word before the silence did not
 *   end a sentence and the words in the silence finish it, those words belong
 *   before the pause instead and are squeezed in ahead of it.
 * - Whisper also lags across a pause: the word before it is stretched over
 *   the whole silence and the last word or two of the sentence are placed
 *   just after it, glued to the next sentence ("finished" 26.38-27.65,
 *   "video." 27.65-28.02, "Thanks" 28.02). A pause inside a sentence with no
 *   pause at all between two sentences is the wrong way round, so those
 *   words move before the silence and the next sentence starts at its end.
 * - Nothing is spoken in the silence that runs to the end of the audio
 *   (audioDuration known): words whisper put there or past the end are laid
 *   out before it.
 * No silences (browser build, detection failed) means no change.
 *
 * @param {Array<{start:number,end:number,text:string}>} words
 * @param {Array<{start:number,end:number}>|null} silences - seconds, same
 *   time base as the words.
 * @returns {Array} New array; the input word objects are not mutated.
 */
export function moveWordsOutOfSilences(words, silences, {
  minSilenceSeconds = DEFAULT_MIN_SILENCE_SECONDS,
  minRelaidWordSeconds = DEFAULT_MIN_RELAID_WORD_SECONDS,
  relaidSeconds = DEFAULT_RELAID_SECONDS,
  audioDuration = null,
} = {}) {
  const source = (Array.isArray(words) ? words : [])
    .filter((w) => w && Number.isFinite(Number(w.start)) && Number.isFinite(Number(w.end)))
    .map((w) => ({ ...w, start: Number(w.start), end: Number(w.end) }))
    .sort((a, b) => a.start - b.start)
  if (source.length === 0) return source

  const allGaps = (Array.isArray(silences) ? silences : [])
    .map((s) => ({ start: Number(s?.start), end: Number(s?.end) }))
    .filter((s) => Number.isFinite(s.start) && Number.isFinite(s.end) && s.end - s.start >= minSilenceSeconds)
    .sort((a, b) => a.start - b.start)

  // The silence that runs to the end of the audio has nothing after it:
  // words whisper placed in it (or past the end) were spoken before it.
  const audioEnd = Number(audioDuration)
  const gaps = Number.isFinite(audioEnd) && audioEnd > 0
    ? pullLaggedWordsBeforeEnd(source, allGaps, audioEnd, minRelaidWordSeconds)
    : allGaps

  for (let g = 0; g < gaps.length; g += 1) {
    const gap = gaps[g]
    let firstIn = -1
    let lastIn = -1
    let beforeIndex = -1
    let beforeRawEnd = -Infinity
    for (let i = 0; i < source.length; i += 1) {
      const w = source[i]
      if (w.start < gap.start) {
        beforeIndex = i
        beforeRawEnd = w.end
        if (w.end > gap.start) w.end = round2(Math.max(gap.start, w.start + 0.05))
      } else if (w.start < gap.end) {
        if (firstIn === -1) firstIn = i
        lastIn = i
      }
    }
    if (firstIn === -1) {
      carrySentenceEndBeforeGap(source, beforeIndex, beforeRawEnd, gap, gaps[g + 1], minRelaidWordSeconds)
      continue
    }

    let moveFrom = firstIn
    const before = source[firstIn - 1]
    if (before && !SENTENCE_END.test(String(before.text || '').trim())) {
      for (let k = firstIn; k <= lastIn; k += 1) {
        if (!SENTENCE_END.test(String(source[k].text || '').trim())) continue
        const count = k - firstIn + 2
        if (gap.start - before.start >= count * 0.05) {
          relayWords(source, firstIn - 1, k, before.start, gap.start)
          moveFrom = k + 1
        }
        break
      }
    }
    if (moveFrom > lastIn) continue

    // Room after the silence: up to the next word, pulling that word into
    // the re-laid group when the window is too tight to read.
    let groupEnd = lastIn
    let windowEnd
    for (;;) {
      const count = groupEnd - moveFrom + 1
      const next = source[groupEnd + 1]
      if (!next) {
        windowEnd = Math.max(source[groupEnd].end, gap.end + count * relaidSeconds)
        break
      }
      if (next.start - gap.end >= count * minRelaidWordSeconds) {
        windowEnd = next.start
        break
      }
      groupEnd += 1
    }
    relayWords(source, moveFrom, groupEnd, gap.end, windowEnd)
  }

  return source
}

/**
 * Group word-level timings into subtitle-style cues.
 *
 * Break rules, in priority order: sentence-ending punctuation, a silence gap,
 * the character budget of a readable subtitle line, and a hard cue-duration
 * cap. Whisper's word timings can overlap ("long" 22.43-22.51 next to
 * "pause." 22.43-23.29), so a cue never runs into the next one: its end is
 * clamped to the next cue's start, which keeps the result valid for
 * validateCaptionCues. Pure function — exercised directly by tests.
 */
export function groupWordsIntoCues(words, {
  maxChars = 42,
  maxGapSeconds = 0.8,
  maxCueSeconds = 7,
  minCueSeconds = 0.4,
} = {}) {
  const groups = []
  let current = null

  const flush = () => {
    if (!current || current.words.length === 0) return
    const text = current.words.map((w) => w.text).join(' ').replace(/\s+/g, ' ').trim()
    if (text) groups.push({ start: current.start, end: current.end, text })
    current = null
  }

  for (const word of Array.isArray(words) ? words : []) {
    const text = String(word?.text || '').trim()
    const start = Number(word?.start)
    const end = Number(word?.end)
    if (!text || !Number.isFinite(start) || !Number.isFinite(end)) continue

    if (current) {
      const gap = start - current.end
      const nextLength = current.chars + 1 + text.length
      const nextDuration = end - current.start
      if (gap >= maxGapSeconds || nextLength > maxChars || nextDuration > maxCueSeconds) {
        flush()
      }
    }

    if (!current) {
      current = { start, end, chars: text.length, words: [{ ...word, text }] }
    } else {
      current.words.push({ ...word, text })
      current.chars += 1 + text.length
      current.end = Math.max(current.end, end)
    }

    if (SENTENCE_END.test(text)) {
      flush()
    }
  }
  flush()

  const cues = []
  for (let i = 0; i < groups.length; i += 1) {
    const group = groups[i]
    const previous = cues[cues.length - 1]
    const start = round2(Math.max(group.start, previous ? previous.end : -Infinity))
    let end = Math.max(group.end, start + minCueSeconds)
    const next = groups[i + 1]
    if (next) end = Math.min(end, next.start)
    end = round2(Math.max(end, start + 0.05))
    cues.push({ id: `cue-${cues.length + 1}`, start, end, text: group.text, words: [] })
  }
  // Safety net for very short windows: never hand overlapping cues to the editor.
  return separateOverlappingCues(cues)
}
