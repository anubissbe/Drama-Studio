/**
 * One-click dubbing (timeline › captions clip › "Dub this video…").
 *
 * Pure planning rules: which caption lines to speak and where, which speaker
 * says each line, how a spoken take is fitted into its caption slot, what the
 * new "Dub (<language>)" track looks like, what happens to the original
 * dialogue, and which parts of the dub feed a lip-sync job. Nothing here
 * talks to ComfyUI, the stores or the file system; services/dubbing.js and
 * services/dubbingRun.mjs do that.
 */

import { ORIGINAL_VERSION_KEY, getCaptionVersions } from './subtitles.mjs'
import { buildDuckingEnvelope } from './audioDucking.mjs'

// A take is sped up or slowed down by at most this much (FFmpeg atempo on
// export, a pitch-preserving playback rate in the preview).
export const DUB_TEMPO_MIN = 0.8
export const DUB_TEMPO_MAX = 1.25
// Takes within 3% of their slot play at normal speed.
export const DUB_TEMPO_TOLERANCE = 0.03
// A line may run on into the silence after its caption by up to this much.
export const DUB_MAX_OVERHANG_SECONDS = 0.6
// Short fade on a take that has to be cut, so it does not click.
export const DUB_TRIM_FADE_SECONDS = 0.08
export const DUB_MIN_CUE_SECONDS = 0.2
// Voice clone reference: Qwen3-TTS wants 3 to 30 seconds of clean speech.
export const DUB_REFERENCE_MIN_SECONDS = 3
export const DUB_REFERENCE_MAX_SECONDS = 15
export const DUB_DUCKING_SETTINGS = Object.freeze({ reductionDb: 18, fadeSeconds: 0.2, thresholdDb: -35 })
export const DUB_BACKGROUND_MODES = Object.freeze(['duck', 'mute', 'instrumental'])
export const DUB_SINGLE_SPEAKER_ID = 'all'

const EPS = 1e-6
const finite = (value) => typeof value === 'number' && Number.isFinite(value)
const round = (value, digits = 3) => Math.round(value * 10 ** digits) / 10 ** digits
const locked = (value) => Boolean(value?.locked || value?.syncLocked || value?.lockMode === 'sync' || value?.syncLock?.mode === 'sync')
const clipRate = (clip) => {
  const speed = Number(clip?.speed)
  return Number.isFinite(speed) && speed > 0 ? speed : 1
}
const formatSeconds = (value) => `${Number(value.toFixed(1))} s`

// ---------------------------------------------------------------- speakers

// "ANNA: Hello", "Dr. Ruiz: hi", ">> MARK: ok", "[Anna] Hello". Up to three
// words, so "Note: the door" style sentences are rarely mistaken for a name.
const NAME = "[\\p{Lu}\\p{Lo}][\\p{L}\\p{M}'.\\-]*(?: [\\p{L}\\p{M}'.\\-]+){0,2}"
const COLON_SPEAKER_RE = new RegExp(`^\\s*(?:>>\\s*)?(${NAME})\\s*:\\s+(\\S[\\s\\S]*)$`, 'u')
const BRACKET_SPEAKER_RE = new RegExp(`^\\s*\\[(${NAME})\\]\\s*:?\\s+(\\S[\\s\\S]*)$`, 'u')
// Bracket tags that are sound notes, not speakers.
const SOUND_TAGS = new Set(['music', 'laughs', 'laughter', 'applause', 'silence', 'inaudible', 'noise', 'sighs', 'crosstalk', 'singing'])

export function speakerIdFor(name) {
  return String(name || '').trim().toLowerCase().replace(/\s+/g, ' ')
}

/** Speaker named on a cue (cue.speaker, "NAME: text" or "[Name] text"). */
export function parseCueSpeaker(cue) {
  const text = String(cue?.text ?? '')
  const explicit = typeof cue?.speaker === 'string' ? cue.speaker.trim() : ''
  if (explicit) return { speaker: explicit, text: text.trim() }
  const match = text.match(BRACKET_SPEAKER_RE) || text.match(COLON_SPEAKER_RE)
  if (match && !SOUND_TAGS.has(speakerIdFor(match[1]))) return { speaker: match[1].trim(), text: match[2].trim() }
  return { speaker: null, text: text.trim() }
}

/** Text a voice should say: no speaker label, no [sound] tags, no line breaks. */
export function cleanDubText(text) {
  return String(text ?? '')
    .replace(/\[[^\]\n]*\]/g, ' ')
    .replace(/\([^)\n]*\)/g, (part) => (/^\((?:music|laughs?|sighs?|applause|inaudible)\)$/i.test(part) ? ' ' : part))
    .replace(/[♪♫]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Speakers across the cues. When no line names a speaker, everything is one
 * group so the wizard offers a single voice.
 * @returns {Array<{ id, label, cueIndexes: number[], seconds: number }>}
 */
export function groupCuesBySpeaker(cues = []) {
  const groups = new Map()
  cues.forEach((cue, index) => {
    const id = cue?.speakerId || null
    if (!id) return
    if (!groups.has(id)) groups.set(id, { id, label: cue.speakerLabel || id, cueIndexes: [], seconds: 0 })
    const group = groups.get(id)
    group.cueIndexes.push(index)
    group.seconds += Math.max(0, (Number(cue.end) || 0) - (Number(cue.start) || 0))
  })
  const unnamed = cues.map((cue, index) => (cue?.speakerId ? null : index)).filter((index) => index !== null)
  if (!groups.size) {
    return [{
      id: DUB_SINGLE_SPEAKER_ID,
      label: 'Everyone',
      cueIndexes: cues.map((_, index) => index),
      seconds: cues.reduce((sum, cue) => sum + Math.max(0, (Number(cue?.end) || 0) - (Number(cue?.start) || 0)), 0),
    }]
  }
  const list = [...groups.values()].sort((a, b) => b.seconds - a.seconds)
  // Unlabelled lines go with whoever speaks most.
  if (unnamed.length) {
    list[0].cueIndexes = [...list[0].cueIndexes, ...unnamed].sort((a, b) => a - b)
    for (const index of unnamed) list[0].seconds += Math.max(0, (Number(cues[index]?.end) || 0) - (Number(cues[index]?.start) || 0))
  }
  return list.map((group) => ({ ...group, seconds: round(group.seconds, 2) }))
}

// ---------------------------------------------------------------- cues

/** Caption versions a dub can be voiced from (translated ones first). */
export function listDubSourceVersions(captionsClip) {
  const { versions } = getCaptionVersions(captionsClip?.captions)
  return versions
    .filter((version) => Array.isArray(version.cues) && version.cues.length)
    .map((version) => ({ key: version.key, label: version.label, cueCount: version.cues.length, isTranslation: version.key !== ORIGINAL_VERSION_KEY, isActive: version.isActive }))
    .sort((a, b) => Number(b.isTranslation) - Number(a.isTranslation))
}

/**
 * The lines to dub, in timeline time.
 * @param {object} options
 * @param {object} options.captionsClip  live captions clip
 * @param {Array} options.targetCues     cues in the dub language (clip source time)
 * @param {Array} [options.sourceCues]   the original-language cues, same order;
 *   speaker names and clone reference text come from them
 * @returns {Array<{ index, start, end, slotEnd, text, sourceText, speakerId, speakerLabel }>}
 */
export function buildDubCues({ captionsClip, targetCues = [], sourceCues = null } = {}) {
  if (!captionsClip) return []
  const rate = clipRate(captionsClip)
  const trimStart = Number(captionsClip.trimStart) || 0
  const clipStart = Number(captionsClip.startTime) || 0
  const visibleEnd = trimStart + Math.max(0, Number(captionsClip.duration) || 0) * rate
  const sameShape = Array.isArray(sourceCues) && sourceCues.length === targetCues.length
  const out = []
  targetCues.forEach((cue, cueIndex) => {
    const from = Math.max(Number(cue?.start) || 0, trimStart)
    const to = Math.min(Number(cue?.end) || 0, visibleEnd)
    if (to - from < DUB_MIN_CUE_SECONDS) return
    const target = parseCueSpeaker(cue)
    const source = sameShape ? parseCueSpeaker(sourceCues[cueIndex]) : null
    const speaker = source?.speaker || target.speaker
    const text = cleanDubText(target.text)
    if (!text || !/[\p{L}\p{N}]/u.test(text)) return
    out.push({
      cueIndex,
      start: round(clipStart + (from - trimStart) / rate, 4),
      end: round(clipStart + (to - trimStart) / rate, 4),
      text,
      sourceText: source ? cleanDubText(source.text) : '',
      speakerId: speaker ? speakerIdFor(speaker) : null,
      speakerLabel: speaker || null,
    })
  })
  out.sort((a, b) => a.start - b.start)
  // A line may run on into the gap before the next one, a little.
  return out.map((cue, index) => {
    const next = out[index + 1]
    const limit = cue.end + DUB_MAX_OVERHANG_SECONDS
    const slotEnd = next ? Math.max(cue.end, Math.min(limit, next.start)) : limit
    return { ...cue, index, slotEnd: round(slotEnd, 4) }
  })
}

// ---------------------------------------------------------------- fit

/**
 * Fit a spoken take into its caption slot.
 * The tempo makes the take as long as the caption (clamped to 0.8–1.25×).
 * A take that is still too long is cut at `cue.slotEnd` (the caption end plus
 * any free time before the next line) with a short fade; a short one is
 * padded with silence.
 *
 * @param {{ start: number, end: number, slotEnd?: number }} cue
 * @param {number} audioDuration  seconds of the spoken take
 * @returns {{ ok: false, reason: string } | {
 *   ok: true, tempo, neededTempo, slotSeconds, roomSeconds, audioSeconds, fittedSeconds,
 *   clipDuration, sourceSeconds, padSeconds, trimSeconds, fadeOutSeconds,
 *   warning: null | { kind: 'too-long'|'too-short', message: string } }}
 */
export function fitDubCueToSlot(cue, audioDuration, { minTempo = DUB_TEMPO_MIN, maxTempo = DUB_TEMPO_MAX, tolerance = DUB_TEMPO_TOLERANCE } = {}) {
  const start = Number(cue?.start)
  const end = Number(cue?.end)
  const audio = Number(audioDuration)
  if (!finite(start) || !finite(end) || end - start < EPS) return { ok: false, reason: 'This line has no time on the timeline.' }
  if (!finite(audio) || audio <= EPS) return { ok: false, reason: 'The spoken take is empty.' }
  const slotSeconds = end - start
  const slotEnd = finite(Number(cue?.slotEnd)) ? Math.max(end, Number(cue.slotEnd)) : end
  const roomSeconds = slotEnd - start
  const neededTempo = audio / slotSeconds
  let tempo = Math.min(maxTempo, Math.max(minTempo, neededTempo))
  if (Math.abs(tempo - 1) <= tolerance) tempo = 1
  const fittedSeconds = audio / tempo
  const clipDuration = Math.min(fittedSeconds, roomSeconds)
  const trimSeconds = Math.max(0, fittedSeconds - roomSeconds)
  const padSeconds = Math.max(0, slotSeconds - fittedSeconds)
  let warning = null
  if (trimSeconds > 0.01) {
    warning = { kind: 'too-long', message: `Runs ${formatSeconds(trimSeconds)} past its caption even at ${maxTempo}× speed; the end is cut. Shorten the line or give it more time.` }
  } else if (neededTempo < minTempo - EPS && padSeconds > 0.25) {
    warning = { kind: 'too-short', message: `Ends ${formatSeconds(padSeconds)} before its caption even at ${minTempo}× speed.` }
  }
  return {
    ok: true,
    tempo: round(tempo, 4),
    neededTempo: round(neededTempo, 4),
    slotSeconds: round(slotSeconds, 4),
    roomSeconds: round(roomSeconds, 4),
    audioSeconds: round(audio, 4),
    fittedSeconds: round(fittedSeconds, 4),
    clipDuration: round(clipDuration, 4),
    // Seconds of the take that play (source time).
    sourceSeconds: round(Math.min(audio, clipDuration * tempo), 4),
    padSeconds: round(padSeconds, 4),
    trimSeconds: round(trimSeconds, 4),
    fadeOutSeconds: trimSeconds > 0.01 ? round(Math.min(DUB_TRIM_FADE_SECONDS, clipDuration / 4), 4) : 0,
    warning,
  }
}

// ---------------------------------------------------------------- track

export function dubTrackName(languageLabel) {
  const label = String(languageLabel || '').trim()
  return label ? `Dub (${label})` : 'Dub'
}

/**
 * The new audio track: one clip per spoken line.
 * @param {object} options
 * @param {Array} options.cues   from buildDubCues
 * @param {Array} options.takes  [{ lineIndex (position in cues), takeId, durationSeconds }]
 * @param {string} options.languageLabel
 * @param {Array<{ lineIndex, message }>} [options.failedLines]  lines with no usable take
 * @returns {{ trackName, clips: Array, warnings: Array<{ lineIndex, text, message, kind? }>, skipped: number }}
 */
export function buildDubTrackPlan({ cues = [], takes = [], languageLabel = '', failedLines = [] } = {}) {
  const byLine = new Map(takes.map((take) => [take.lineIndex, take]))
  const failedByLine = new Map((failedLines || []).map((failure) => [failure.lineIndex, failure]))
  const clips = []
  const warnings = []
  let skipped = 0
  cues.forEach((cue, index) => {
    const take = byLine.get(index)
    if (!take) {
      skipped += 1
      // A line whose takes all failed is named in the review, not dropped silently.
      const failure = failedByLine.get(index)
      if (failure) warnings.push({ lineIndex: index, text: cue.text, message: failure.message, kind: 'failed' })
      return
    }
    const fit = fitDubCueToSlot(cue, take.durationSeconds)
    if (!fit.ok) {
      skipped += 1
      warnings.push({ lineIndex: index, text: cue.text, message: fit.reason })
      return
    }
    if (fit.warning) warnings.push({ lineIndex: index, text: cue.text, message: fit.warning.message, kind: fit.warning.kind })
    clips.push({
      lineIndex: index,
      takeId: take.takeId,
      name: cue.text.length > 40 ? `${cue.text.slice(0, 39)}…` : cue.text,
      startTime: cue.start,
      duration: fit.clipDuration,
      trimStart: 0,
      trimEnd: fit.sourceSeconds,
      speed: fit.tempo,
      fadeOut: fit.fadeOutSeconds,
      speakerId: cue.speakerId || DUB_SINGLE_SPEAKER_ID,
      fit,
    })
  })
  return { trackName: dubTrackName(languageLabel), clips, warnings, skipped }
}

// ---------------------------------------------------------------- original dialogue

/**
 * Audio clips that carry the original dialogue under the captions: clips on
 * tracks marked as dialogue when there are any, otherwise every audible audio
 * clip that overlaps a line (music and effects tracks and earlier dubs are left alone).
 */
export function findOriginalDialogueClips({ clips = [], tracks = [], cues = [] } = {}) {
  if (!cues.length) return []
  const audioTracks = tracks.filter((track) => track?.type === 'audio' && !track.muted && !track.dubLanguage)
  const dialogueTracks = audioTracks.filter((track) => track.mixRole === 'dialogue')
  const pool = (dialogueTracks.length ? dialogueTracks : audioTracks.filter((track) => !['bgm', 'sfx'].includes(track.mixRole)))
  const trackIds = new Set(pool.map((track) => track.id))
  return clips.filter((clip) => {
    if (!clip || clip.type !== 'audio' || !trackIds.has(clip.trackId) || clip.enabled === false) return false
    if (!finite(clip.startTime) || !finite(clip.duration)) return false
    const end = clip.startTime + clip.duration
    return cues.some((cue) => Math.min(end, cue.end) - Math.max(clip.startTime, cue.start) > 0.05)
  })
}

/** Timeline time → source seconds of a real-time clip (null when outside it). */
function sourceTimeAt(clip, time) {
  if (time < clip.startTime - EPS || time > clip.startTime + clip.duration + EPS) return null
  return (Number(clip.trimStart) || 0) + (time - clip.startTime) * clipRate(clip)
}

/**
 * A stretch of a speaker's own lines to clone their voice from: the longest
 * run of consecutive lines (up to 15 s) inside one original dialogue clip.
 * @returns {{ ok: true, clipId, assetId, startSeconds, durationSeconds, text } | { ok: false, reason }}
 */
export function pickSpeakerReference({ cues = [], cueIndexes = [], dialogueClips = [] } = {}) {
  let best = null
  const wanted = [...cueIndexes].sort((a, b) => a - b)
  for (const clip of dialogueClips) {
    if (!clip?.assetId || Math.abs(clipRate(clip) - 1) > 1e-3 || clip.reverse) continue
    let run = []
    const flush = () => {
      if (!run.length) return
      const start = run[0].start
      // The clone transcript must say exactly what the audio says (a
      // mismatch makes Qwen3-TTS babble): the window ends with the last whole
      // line that fits, never in the middle of one.
      const whole = run.filter((cue) => cue.end <= start + DUB_REFERENCE_MAX_SECONDS + EPS)
      const end = whole.length ? whole[whole.length - 1].end : start + DUB_REFERENCE_MAX_SECONDS
      const seconds = end - start
      if (!best || seconds > best.durationSeconds) {
        best = {
          ok: true,
          clipId: clip.id,
          assetId: clip.assetId,
          startSeconds: round(sourceTimeAt(clip, start), 4),
          durationSeconds: round(seconds, 4),
          // One line longer than the window: no transcript, so the engine
          // clones from the voice alone (x-vector mode).
          text: whole.map((cue) => cue.sourceText || cue.text).join(' ').trim(),
        }
      }
      run = []
    }
    for (const index of wanted) {
      const cue = cues[index]
      if (!cue) continue
      const inside = sourceTimeAt(clip, cue.start) !== null && sourceTimeAt(clip, cue.end) !== null
      const previous = run[run.length - 1]
      const contiguous = previous && cue.start - previous.end < 1.5 && cue.end - run[0].start <= DUB_REFERENCE_MAX_SECONDS + 5
      if (!inside) { flush(); continue }
      if (previous && !contiguous) flush()
      run.push(cue)
    }
    flush()
  }
  if (!best || best.durationSeconds < DUB_REFERENCE_MIN_SECONDS) {
    return { ok: false, reason: 'Not enough of this speaker’s own speech (3 s or more in a row) to clone. Pick a preset voice.' }
  }
  return best
}

/**
 * What happens to each original dialogue clip, all in the same undo step:
 * - duck: turned down (18 dB) while the dub speaks, so the background stays
 * - mute / instrumental: switched off (kept on the timeline, not deleted)
 * @returns {{ updates: Array<{ clipId, changes, how }>, warnings: string[] }}
 */
export function planOriginalAudioUpdates({ originalClips = [], tracks = [], dubClips = [], mode = 'duck' } = {}) {
  const updates = []
  const warnings = []
  const trackById = new Map(tracks.map((track) => [track.id, track]))
  for (const clip of originalClips) {
    if (locked(clip) || locked(trackById.get(clip.trackId))) {
      warnings.push(`“${clip.name || clip.id}” is locked, so its original dialogue was left as it is.`)
      continue
    }
    if (mode !== 'duck') {
      updates.push({ clipId: clip.id, changes: { enabled: false }, how: 'muted' })
      continue
    }
    const activity = dubClips
      .map((dub) => ({ start: dub.startTime - clip.startTime, end: dub.startTime + dub.duration - clip.startTime }))
      .filter((item) => item.end > 0 && item.start < clip.duration)
    if (!activity.length) continue
    const ducked = buildDuckingEnvelope(clip, activity, DUB_DUCKING_SETTINGS)
    if (ducked.ok) {
      updates.push({ clipId: clip.id, changes: { volumeEnvelope: ducked.envelope }, how: 'ducked' })
    } else {
      // Over 10 minutes or too many points: turn the whole clip down instead.
      const gainDb = Math.max(-24, (Number(clip.gainDb) || 0) - DUB_DUCKING_SETTINGS.reductionDb)
      updates.push({ clipId: clip.id, changes: { gainDb }, how: 'lowered' })
      warnings.push(`“${clip.name || clip.id}” was turned down as a whole (${ducked.reason})`)
    }
  }
  return { updates, warnings }
}

// ---------------------------------------------------------------- instrumental

/**
 * Bundled vocal_extract_melband.json saves the vocal stem; for dubbing we want
 * the other output of the Mel-Band RoFormer sampler (instruments).
 */
export function buildInstrumentalExtractWorkflow(template, { inputAudio, filenamePrefix = 'audio/drama_studio_dub_background' } = {}) {
  const workflow = JSON.parse(JSON.stringify(template || {}))
  const entries = Object.entries(workflow)
  const load = entries.find(([, node]) => node?.class_type === 'LoadAudio')
  const sampler = entries.find(([, node]) => node?.class_type === 'MelBandRoFormerSampler')
  const save = entries.find(([, node]) => ['SaveAudioMP3', 'SaveAudio', 'SaveAudioOpus'].includes(node?.class_type))
  if (!load || !sampler || !save) throw new Error('The bundled vocal-extract workflow is incomplete.')
  if (!inputAudio) throw new Error('No audio to separate.')
  load[1].inputs.audio = String(inputAudio)
  save[1].inputs.audio = [sampler[0], 1]
  save[1].inputs.filename_prefix = String(filenamePrefix)
  return workflow
}

/** Original clips whose sources need an instrumental, each source once. */
export function listInstrumentalSources(originalClips = []) {
  const seen = new Map()
  for (const clip of originalClips) {
    if (!clip?.assetId) continue
    if (!seen.has(clip.assetId)) seen.set(clip.assetId, { assetId: clip.assetId, clipIds: [] })
    seen.get(clip.assetId).clipIds.push(clip.id)
  }
  return [...seen.values()]
}

/** Background clips that replace the switched-off originals, same timing. */
export function planInstrumentalClips({ originalClips = [], instrumentalByAssetId = {} } = {}) {
  return originalClips
    .filter((clip) => instrumentalByAssetId[clip.assetId])
    .map((clip) => ({
      fromClipId: clip.id,
      takeId: instrumentalByAssetId[clip.assetId],
      startTime: clip.startTime,
      duration: clip.duration,
      trimStart: Number(clip.trimStart) || 0,
      trimEnd: clip.trimEnd ?? ((Number(clip.trimStart) || 0) + clip.duration * clipRate(clip)),
      speed: clipRate(clip),
      gainDb: Number(clip.gainDb) || 0,
      fadeIn: Number(clip.fadeIn) || 0,
      fadeOut: Number(clip.fadeOut) || 0,
    }))
}

// ---------------------------------------------------------------- lip-sync

/** Video clips a dub could be lip-synced onto (they overlap dub lines). */
export function listDubLipSyncTargets({ clips = [], tracks = [], dubClips = [], canLipSync = () => true } = {}) {
  const trackById = new Map(tracks.map((track) => [track.id, track]))
  return clips
    .filter((clip) => clip?.type === 'video' && trackById.get(clip.trackId)?.type === 'video' && trackById.get(clip.trackId)?.visible !== false)
    .filter((clip) => clip.enabled !== false && canLipSync(clip, trackById.get(clip.trackId)))
    .map((clip) => {
      const end = clip.startTime + clip.duration
      const overlapping = dubClips.filter((dub) => Math.min(end, dub.startTime + dub.duration) - Math.max(clip.startTime, dub.startTime) > 0.05)
      return { clipId: clip.id, name: clip.name || clip.id, startTime: clip.startTime, duration: clip.duration, lineCount: overlapping.length }
    })
    .filter((target) => target.lineCount > 0)
}

/**
 * Pieces of the dub that play inside a lip-sync window (timeline seconds),
 * for one mixed dialogue file of exactly the window's length.
 * @returns {Array<{ takeId, offsetSeconds, sourceStart, sourceSeconds, tempo }>}
 */
export function buildDubMixParts({ windowStart, windowSeconds, dubClips = [] } = {}) {
  const windowEnd = windowStart + windowSeconds
  const parts = []
  for (const dub of dubClips) {
    const start = Math.max(windowStart, dub.startTime)
    const end = Math.min(windowEnd, dub.startTime + dub.duration)
    if (end - start < 0.02) continue
    const tempo = Number(dub.speed) > 0 ? Number(dub.speed) : 1
    parts.push({
      takeId: dub.takeId,
      offsetSeconds: round(start - windowStart, 4),
      sourceStart: round((Number(dub.trimStart) || 0) + (start - dub.startTime) * tempo, 4),
      sourceSeconds: round((end - start) * tempo, 4),
      tempo,
    })
  }
  return parts.sort((a, b) => a.offsetSeconds - b.offsetSeconds)
}

// ---------------------------------------------------------------- languages

const QWEN_LANGUAGE_BY_PREFIX = Object.freeze({
  en: 'English', zh: 'Chinese', ja: 'Japanese', ko: 'Korean', de: 'German', fr: 'French',
  ru: 'Russian', pt: 'Portuguese', es: 'Spanish', it: 'Italian',
})

/** Qwen3-TTS language for a caption language ('Auto' when it has none). */
export function qwenLanguageFor({ code = '', label = '' } = {}) {
  const prefix = String(code || '').toLowerCase().split('-')[0]
  if (QWEN_LANGUAGE_BY_PREFIX[prefix]) return QWEN_LANGUAGE_BY_PREFIX[prefix]
  const first = String(label || '').trim().split(/[\s(]/)[0].toLowerCase()
  return Object.values(QWEN_LANGUAGE_BY_PREFIX).find((name) => name.toLowerCase() === first) || 'Auto'
}
