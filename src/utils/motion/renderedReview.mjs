// Motion Studio review checks on the finished (built) cut. review.mjs looks at
// the plan; this module looks at what the new timeline actually sounds and
// looks like. Pure rules only: the renderer runner
// (services/motion/renderedReviewRunner.js) mixes the audio and samples the
// frames, then hands plain arrays to reviewRenderedCut. No ComfyUI, no AI.
//
// Findings use the same { level, id, text } shape as reviewEditPlan, plus an
// optional `spans` list ([{ start, end }] in timeline seconds) the panel turns
// into clickable timestamps.

export const RENDERED_REVIEW_DEFAULTS = Object.freeze({
  rmsWindowSeconds: 0.1,
  deadAirDb: -50,
  deadAirSeconds: 1.5,
  loudnessTarget: -14,
  loudnessToleranceLu: 3,
  frameStepSeconds: 0.5,
  maxFrames: 1200,
  blackLuma: 0.03,
  blackSeconds: 0.5,
  dipPadSeconds: 0.25,
  maxSpansListed: 8,
})

// Transition types that fade through black on purpose. A black stretch inside
// one of these is the effect the creator asked for, not a mistake.
export const DIP_TO_BLACK_TYPES = Object.freeze(['dip-to-black', 'fade-black', 'dip-black'])

const round3 = (value) => Math.round(value * 1000) / 1000
const toDb = (amplitude) => (amplitude > 1e-8 ? 20 * Math.log10(amplitude) : -160)

/** 0:07, 1:02 — the timestamp creators see in the timeline ruler. */
export function formatTimestamp(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

// ─────────────────────────────────────────────────────────────────────
// Input helpers (pure; the runner feeds them browser data)
// ─────────────────────────────────────────────────────────────────────

/**
 * Read a PCM or float WAV into mono Float32 samples without Web Audio (the
 * native Web Audio decoder can crash the Electron renderer; see
 * services/audioAnalysis.js). Supports 16/24/32-bit integer and 32-bit float.
 */
export function readWavMono(arrayBuffer) {
  const view = new DataView(arrayBuffer)
  const tag = (offset) => String.fromCharCode(view.getUint8(offset), view.getUint8(offset + 1), view.getUint8(offset + 2), view.getUint8(offset + 3))
  if (view.byteLength < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('The mixed audio is not a WAV file.')
  let format = null
  let dataOffset = -1
  let dataLength = 0
  let offset = 12
  while (offset + 8 <= view.byteLength) {
    const id = tag(offset)
    const size = view.getUint32(offset + 4, true)
    const body = offset + 8
    if (id === 'fmt ') {
      let audioFormat = view.getUint16(body, true)
      if (audioFormat === 0xfffe && size >= 26) audioFormat = view.getUint16(body + 24, true)
      format = {
        audioFormat,
        channels: view.getUint16(body + 2, true),
        sampleRate: view.getUint32(body + 4, true),
        bitsPerSample: view.getUint16(body + 14, true),
      }
    } else if (id === 'data') {
      dataOffset = body
      dataLength = Math.min(size, view.byteLength - body)
      break
    }
    offset = body + size + (size % 2)
  }
  if (!format || dataOffset < 0) throw new Error('The mixed audio has no readable sound data.')
  const { audioFormat, channels, sampleRate, bitsPerSample } = format
  const bytes = bitsPerSample / 8
  const isFloat = audioFormat === 3 && bitsPerSample === 32
  if (!channels || !sampleRate || (audioFormat !== 1 && !isFloat) || ![16, 24, 32].includes(bitsPerSample)) {
    throw new Error('The mixed audio uses a WAV format this check cannot read.')
  }
  const frames = Math.floor(dataLength / (bytes * channels))
  const samples = new Float32Array(frames)
  const read = (at) => {
    if (isFloat) return view.getFloat32(at, true)
    if (bitsPerSample === 16) return view.getInt16(at, true) / 32768
    if (bitsPerSample === 32) return view.getInt32(at, true) / 2147483648
    const value = view.getUint8(at) | (view.getUint8(at + 1) << 8) | (view.getInt8(at + 2) << 16)
    return value / 8388608
  }
  for (let frame = 0; frame < frames; frame += 1) {
    let sum = 0
    const base = dataOffset + frame * bytes * channels
    for (let c = 0; c < channels; c += 1) sum += read(base + c * bytes)
    samples[frame] = sum / channels
  }
  return { sampleRate, samples }
}

/** Linear RMS per fixed window (default 0.1 s) of a mono sample array. */
export function rmsWindowsFromSamples(samples, sampleRate, windowSeconds = RENDERED_REVIEW_DEFAULTS.rmsWindowSeconds) {
  const hop = Math.max(1, Math.round(windowSeconds * sampleRate))
  const out = []
  for (let start = 0; start < samples.length; start += hop) {
    const end = Math.min(samples.length, start + hop)
    let sum = 0
    for (let i = start; i < end; i += 1) sum += samples[i] * samples[i]
    out.push(Math.sqrt(sum / Math.max(1, end - start)))
  }
  return out
}

/** Mean Rec.709 luma (0..1) of an RGBA pixel array such as ImageData.data. */
export function meanLumaFromRgba(data) {
  const pixels = Math.floor((data?.length || 0) / 4)
  if (!pixels) return null
  let sum = 0
  for (let i = 0; i < pixels * 4; i += 4) sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]
  return sum / pixels / 255
}

/** A captions overlay: live captions clip, caption render, or anything on a Captions track. */
export function isCaptionOverlay(clip, track = null) {
  return Boolean(
    clip?.type === 'captions'
    || clip?.overlayKind === 'captions'
    || clip?.captionScope
    || clip?.metadata?.captionScope
    || track?.role === 'captions'
  )
}

/**
 * Does the frame at this time show picture? `activeClips` is
 * timelineStore.getActiveClipsAtTime()'s [{ clip, track }]. Captions do not
 * count: over a gap they draw text on black, which would hide the gap from
 * the black-frame check (Motion Studio puts one captions clip over the whole
 * cut on every voice-led recipe).
 */
export function hasPictureAt(activeClips = []) {
  return (activeClips || []).some(({ clip, track } = {}) => track?.type === 'video' && !isCaptionOverlay(clip, track))
}

/** End of the last enabled clip: the length of the finished cut. */
export function programDurationOf(clips = []) {
  return (clips || []).reduce((max, clip) => (clip && clip.enabled !== false ? Math.max(max, (Number(clip.startTime) || 0) + (Number(clip.duration) || 0)) : max), 0)
}

/**
 * Timeline stretches where music plays: clips on an audio track whose mix
 * role is background music, or clips of assets the production marked as music.
 */
export function musicSpansFromTimeline({ clips = [], tracks = [], musicAssetIds = [] } = {}) {
  const musicTracks = new Set((tracks || []).filter((track) => track?.type === 'audio' && track.mixRole === 'bgm' && !track.muted).map((track) => track.id))
  const audioTracks = new Map((tracks || []).filter((track) => track?.type === 'audio').map((track) => [track.id, track]))
  const assets = new Set(musicAssetIds || [])
  return mergeSpans((clips || [])
    .filter((clip) => clip && clip.enabled !== false && clip.type === 'audio')
    .filter((clip) => musicTracks.has(clip.trackId) || (assets.has(clip.assetId) && audioTracks.has(clip.trackId) && !audioTracks.get(clip.trackId).muted))
    .map((clip) => ({ start: Number(clip.startTime) || 0, end: (Number(clip.startTime) || 0) + (Number(clip.duration) || 0) })))
}

/**
 * Where the timeline dips to black on purpose: between-clip and edge
 * transitions of a dip/fade-to-black type, padded a little on both sides.
 */
export function dipSpansFromTimeline({ clips = [], transitions = [] } = {}, { padSeconds = RENDERED_REVIEW_DEFAULTS.dipPadSeconds } = {}) {
  const byId = new Map((clips || []).map((clip) => [clip?.id, clip]))
  const spans = []
  for (const transition of transitions || []) {
    if (!transition || !DIP_TO_BLACK_TYPES.includes(transition.type)) continue
    const length = Math.max(0, Number(transition.duration) || 0)
    if (transition.kind === 'edge') {
      const clip = byId.get(transition.clipId)
      if (!clip) continue
      const start = Number(clip.startTime) || 0
      const end = start + (Number(clip.duration) || 0)
      if (transition.edge === 'out') spans.push({ start: end - length - padSeconds, end: end + padSeconds })
      else spans.push({ start: start - padSeconds, end: start + length + padSeconds })
    } else {
      const clipA = byId.get(transition.clipAId)
      const editPoint = Number.isFinite(Number(transition.editPoint))
        ? Number(transition.editPoint)
        : clipA ? (Number(clipA.startTime) || 0) + (Number(clipA.duration) || 0) : NaN
      if (!Number.isFinite(editPoint)) continue
      spans.push({ start: editPoint - length - padSeconds, end: editPoint + length + padSeconds })
    }
  }
  return mergeSpans(spans.map((span) => ({ start: Math.max(0, span.start), end: Math.max(0, span.end) })))
}

function mergeSpans(spans) {
  const sorted = spans.filter((span) => span.end > span.start).sort((a, b) => a.start - b.start)
  const merged = []
  for (const span of sorted) {
    const last = merged[merged.length - 1]
    if (last && span.start <= last.end) last.end = Math.max(last.end, span.end)
    else merged.push({ ...span })
  }
  return merged
}

const inside = (time, spans) => (spans || []).some((span) => time >= span.start && time < span.end)

// ─────────────────────────────────────────────────────────────────────
// Rules
// ─────────────────────────────────────────────────────────────────────

/**
 * Runs of mixed audio quieter than thresholdDb for longer than minSeconds,
 * outside music. The mixed WAV stops at the last sound, not at the end of
 * the program: pass `duration` and the time after the WAV counts as silent.
 */
export function findDeadAir(rms, { windowSeconds = RENDERED_REVIEW_DEFAULTS.rmsWindowSeconds, musicSpans = [], thresholdDb = RENDERED_REVIEW_DEFAULTS.deadAirDb, minSeconds = RENDERED_REVIEW_DEFAULTS.deadAirSeconds, duration = Infinity } = {}) {
  const spans = []
  const windows = Number.isFinite(duration) && duration > 0 ? Math.max(rms.length, Math.ceil(duration / windowSeconds - 1e-9)) : rms.length
  const end = Number.isFinite(duration) && duration > 0 ? duration : Infinity
  let start = null
  for (let i = 0; i <= windows; i += 1) {
    const time = Math.min(i * windowSeconds, end)
    const level = i < rms.length ? toDb(rms[i]) : -Infinity
    const quiet = i < windows && level < thresholdDb && !inside(time + windowSeconds / 2, musicSpans)
    if (quiet && start === null) start = time
    else if (!quiet && start !== null) {
      if (time - start > minSeconds + 1e-9) spans.push({ start: round3(start), end: round3(time) })
      start = null
    }
  }
  return spans
}

/** Runs of frames darker than threshold for longer than minSeconds, outside intended dips. */
export function findBlackRuns(luma, { stepSeconds = RENDERED_REVIEW_DEFAULTS.frameStepSeconds, threshold = RENDERED_REVIEW_DEFAULTS.blackLuma, minSeconds = RENDERED_REVIEW_DEFAULTS.blackSeconds, dips = [], duration = Infinity } = {}) {
  const spans = []
  let start = null
  let count = 0
  for (let i = 0; i <= luma.length; i += 1) {
    const time = i * stepSeconds
    const value = luma[i]
    const black = i < luma.length && typeof value === 'number' && value < threshold && !inside(time, dips)
    if (black) {
      if (start === null) start = time
      count += 1
    } else if (start !== null) {
      const end = Math.min(time, duration)
      // Two dark samples in a row at least: on long cuts the step grows past
      // 0.5 s, and one dark sample alone says nothing about how long it lasts.
      if (count >= 2 && end - start > minSeconds + 1e-9) spans.push({ start: round3(start), end: round3(end) })
      start = null
      count = 0
    }
  }
  return spans
}

/**
 * Rough integrated loudness from RMS windows (BS.1770-style gating, no
 * K-weighting). The runner prefers the K-weighted measure from
 * audioAnalysisDsp; this is the fallback when that is unavailable.
 */
export function estimateLoudnessFromRms(rms, windowSeconds = RENDERED_REVIEW_DEFAULTS.rmsWindowSeconds) {
  const perBlock = Math.max(1, Math.round(0.4 / windowSeconds))
  const blocks = []
  for (let i = 0; i + perBlock <= rms.length; i += perBlock) {
    let sum = 0
    for (let j = i; j < i + perBlock; j += 1) sum += rms[j] * rms[j]
    blocks.push(sum / perBlock)
  }
  const level = (power) => -0.691 + 10 * Math.log10(Math.max(power, 1e-12))
  const absolute = blocks.filter((power) => level(power) > -70)
  if (!absolute.length) return null
  const mean = (list) => list.reduce((total, value) => total + value, 0) / list.length
  const relativeGate = level(mean(absolute)) - 10
  const gated = absolute.filter((power) => level(power) > relativeGate)
  return Math.round(level(mean(gated.length ? gated : absolute)) * 10) / 10
}

const listTimes = (spans, max) => {
  const shown = spans.slice(0, max).map((span) => formatTimestamp(span.start)).join(', ')
  return spans.length > max ? `${shown} and ${spans.length - max} more` : shown
}

/**
 * Check the finished cut. Inputs are precomputed arrays:
 *   audio:  null (no audio on the timeline) or { rms: number[], windowSeconds, integratedLufs? }
 *   audioError: why the audio could not be checked (shown as info), if any
 *   frames: null or { luma: (number|null)[], stepSeconds }  (null entries = could not sample)
 *   musicSpans, dips: [{ start, end }] in timeline seconds
 * Returns [{ level, id, text, spans? }].
 */
export function reviewRenderedCut({ duration = 0, audio = null, audioError = '', frames = null, musicSpans = [], dips = [] } = {}, options = {}) {
  const o = { ...RENDERED_REVIEW_DEFAULTS, ...options }
  const findings = []
  const add = (level, id, text, spans) => findings.push(spans?.length ? { level, id, text, spans: spans.slice(0, o.maxSpansListed) } : { level, id, text })

  if (!(duration > 0)) {
    add('error', 'empty-cut', 'The Motion timeline is empty, so there is nothing to check. Press Create timeline again.')
    return findings
  }

  // Audio: dead air + loudness
  if (audioError) {
    add('info', 'audio-unchecked', `The sound could not be checked: ${audioError}`)
  } else if (!audio || !Array.isArray(audio.rms) || !audio.rms.length) {
    add('info', 'no-audio', 'This cut has no sound, so dead air and loudness were not checked. Add voice or music in Elements if you want sound.')
  } else {
    const windowSeconds = Number(audio.windowSeconds) || o.rmsWindowSeconds
    const silent = findDeadAir(audio.rms, { windowSeconds, musicSpans, thresholdDb: o.deadAirDb, minSeconds: o.deadAirSeconds, duration })
    if (silent.length) {
      const what = silent.length === 1 ? 'There is a silent gap' : `There are ${silent.length} silent gaps`
      add('warn', 'dead-air', `${what} longer than ${o.deadAirSeconds} s with no music under it (at ${listTimes(silent, o.maxSpansListed)}). Add voice, music or room tone there, or trim the gap in the editor.`, silent)
    }
    const measured = Number.isFinite(Number(audio.integratedLufs)) && audio.integratedLufs !== null
      ? Number(audio.integratedLufs)
      : estimateLoudnessFromRms(audio.rms, windowSeconds)
    if (measured === null || measured < -60) {
      add('warn', 'silent-mix', 'The sound is almost silent all the way through. Check that the voice and music tracks are not muted.')
    } else {
      const lufs = Math.round(measured * 10) / 10
      const off = Math.round((lufs - o.loudnessTarget) * 10) / 10
      if (Math.abs(off) > o.loudnessToleranceLu) {
        const direction = off < 0 ? 'quieter' : 'louder'
        add('warn', 'loudness', `The cut is about ${lufs} LUFS, ${Math.abs(off)} LU ${direction} than the ${o.loudnessTarget} LUFS target for social and streaming. Turn on Normalize Loudness in Export › Audio, or ${off < 0 ? 'raise' : 'lower'} the voice and music levels.`)
      } else {
        add('info', 'loudness-ok', `Loudness is about ${lufs} LUFS, close to the ${o.loudnessTarget} LUFS target.`)
      }
    }
  }

  // Picture: black frames
  const luma = Array.isArray(frames?.luma) ? frames.luma : []
  if (!luma.some((value) => typeof value === 'number')) {
    add('info', 'frames-unchecked', 'The picture could not be sampled, so black frames were not checked.')
  } else {
    const black = findBlackRuns(luma, { stepSeconds: Number(frames.stepSeconds) || o.frameStepSeconds, threshold: o.blackLuma, minSeconds: o.blackSeconds, dips, duration })
    if (black.length) {
      const what = black.length === 1 ? 'The picture goes black' : `The picture goes black ${black.length} times`
      add('warn', 'black-frames', `${what} for more than ${o.blackSeconds} s without a dip-to-black transition (at ${listTimes(black, o.maxSpansListed)}). Fill the gap with a shot, or close it in the editor.`, black)
    }
  }
  return findings
}
