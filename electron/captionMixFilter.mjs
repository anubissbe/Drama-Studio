/**
 * Which timeline clips the captions mix may hear, and whether the mix that
 * came out has anything in it worth sending to speech recognition.
 *
 * Shared by the FFmpeg mixer in the main process (`captions:mixTimelineAudio`)
 * and the renderer's preflight / Web Audio fallback
 * (src/services/timelineAudioMix.js), so both paths skip exactly the same
 * clips. Pure: no Electron, DOM or store imports.
 *
 * Projects reloaded from JSON (or written by older builds and agent tools)
 * can carry flags as strings, numbers or `undefined`, so every flag is
 * normalized before it is read.
 */

const TRUE_STRINGS = new Set(['true', '1', 'yes', 'on'])
const FALSE_STRINGS = new Set(['false', '0', 'no', 'off'])

/**
 * Read a boolean-ish project flag. Returns `fallback` for missing values
 * (`undefined`, `null`, empty string) and for anything unrecognized.
 */
export function readProjectFlag(value, fallback) {
  if (value === true || value === false) return value
  if (value === undefined || value === null) return fallback
  if (typeof value === 'number') return Number.isFinite(value) ? value !== 0 : fallback
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase()
    if (TRUE_STRINGS.has(text)) return true
    if (FALSE_STRINGS.has(text)) return false
  }
  return fallback
}

export const isClipEnabledForMix = (clip) => readProjectFlag(clip?.enabled, true)
export const isTrackMutedForMix = (track) => readProjectFlag(track?.muted, false)
export const isTrackVisibleForMix = (track) => readProjectFlag(track?.visible, true)
export const isTrackSoloForMix = (track) => readProjectFlag(track?.solo, false)

const idKey = (id) => (id === undefined || id === null || id === '' ? null : String(id))

/**
 * Build the lookups the per-clip decision needs. Tracks and assets are keyed
 * by string id, so a project whose ids were numbers before a JSON round trip
 * still matches.
 */
export function createCaptionMixContext({ clips = [], tracks = [], assets = null } = {}) {
  const trackById = new Map()
  for (const track of tracks || []) {
    const key = idKey(track?.id)
    if (key && !trackById.has(key)) trackById.set(key, track)
  }
  const assetById = assets ? new Map() : null
  for (const asset of assets || []) {
    const key = idKey(asset?.id)
    if (key && !assetById.has(key)) assetById.set(key, asset)
  }
  const clipById = new Map()
  const disabledVideoLinkGroups = new Set()
  for (const clip of clips || []) {
    const key = idKey(clip?.id)
    if (key && !clipById.has(key)) clipById.set(key, clip)
    const group = idKey(clip?.linkGroupId)
    if (group && clip?.type === 'video' && !isClipEnabledForMix(clip)) {
      disabledVideoLinkGroups.add(group)
    }
  }
  const anySolo = (tracks || []).some((track) => track?.type === 'audio' && isTrackSoloForMix(track))
  return { trackById, assetById, clipById, disabledVideoLinkGroups, anySolo }
}

function linkedToDisabledVideo(clip, context) {
  const linkedId = idKey(clip?.linkedVideoClipId)
  if (linkedId) {
    const partner = context.clipById.get(linkedId)
    if (partner && !isClipEnabledForMix(partner)) return true
  }
  const group = idKey(clip?.linkGroupId)
  return Boolean(group && context.disabledVideoLinkGroups.has(group))
}

/**
 * Decide whether one clip belongs in the captions mix.
 *
 * Only clips on unmuted, visible audio tracks are heard — the same model as
 * playback and export. Asset checks run only when the context was built with
 * an asset list.
 *
 * @returns {{ include: boolean, reason: string }}
 */
export function getCaptionMixClipDecision(clip, context) {
  if (!clip) return { include: false, reason: 'no-clip' }
  if (clip.type !== 'audio') return { include: false, reason: `type=${clip.type}` }
  if (!isClipEnabledForMix(clip)) return { include: false, reason: 'clip-disabled' }
  if (linkedToDisabledVideo(clip, context)) return { include: false, reason: 'linked-video-disabled' }

  const track = context.trackById.get(idKey(clip.trackId))
  if (!track) return { include: false, reason: 'no-matching-track' }
  if (track.type !== 'audio') return { include: false, reason: `track.type=${track.type}` }
  if (isTrackMutedForMix(track)) return { include: false, reason: 'track-muted' }
  if (!isTrackVisibleForMix(track)) return { include: false, reason: 'track-hidden' }
  if (context.anySolo && !isTrackSoloForMix(track)) return { include: false, reason: 'track-not-soloed' }

  if (!readProjectFlag(clip.audioEnabled, true)) return { include: false, reason: 'clip-audio-off' }
  if (readProjectFlag(clip.reverse, false)) return { include: false, reason: 'clip-reversed' }

  if (context.assetById) {
    const asset = context.assetById.get(idKey(clip.assetId))
    if (!asset) return { include: false, reason: 'no-matching-asset' }
    // asset.audioEnabled is deliberately NOT checked: it is the video-clip
    // embedded-audio toggle, and playback ignores it for audio-track clips.
    if (asset.hasAudio === false) return { include: false, reason: 'asset-has-no-audio' }
  }
  return { include: true, reason: 'audible' }
}

/** Clips the captions mix should hear, in timeline order of the input. */
export function selectCaptionMixClips({ clips = [], tracks = [], assets = null } = {}) {
  const context = createCaptionMixContext({ clips, tracks, assets })
  return (clips || []).filter((clip) => getCaptionMixClipDecision(clip, context).include)
}

// ---------------------------------------------------------------------------
// Silence guard
// ---------------------------------------------------------------------------

/** Below this, the mix is treated as having no audible speech. */
export const CAPTION_SILENCE_THRESHOLD_DBFS = -45
export const NO_AUDIBLE_SPEECH_MESSAGE = 'No audible speech in the unmuted tracks.'

const toUint8Array = (data) => {
  if (data instanceof Uint8Array) return data
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  throw new TypeError('Expected WAV bytes.')
}

const readTag = (bytes, offset) => String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3])

/**
 * Measure a PCM WAV's level. Reports the RMS of the whole file and of its
 * loudest window (default 400 ms), both in dBFS (`-Infinity` for digital
 * silence). Supports 16-bit and 24/32-bit integer PCM and 32-bit float.
 */
export function measureWavLevel(data, { windowSeconds = 0.4 } = {}) {
  const bytes = toUint8Array(data)
  if (bytes.length < 12 || readTag(bytes, 0) !== 'RIFF' || readTag(bytes, 8) !== 'WAVE') {
    throw new Error('Not a WAV file.')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let format = null
  let dataOffset = -1
  let dataLength = 0
  let offset = 12
  while (offset + 8 <= bytes.length) {
    const tag = readTag(bytes, offset)
    const size = view.getUint32(offset + 4, true)
    const body = offset + 8
    if (tag === 'fmt ') {
      let audioFormat = view.getUint16(body, true)
      // WAVE_FORMAT_EXTENSIBLE keeps the real format in its sub-format GUID.
      if (audioFormat === 0xfffe && size >= 26) audioFormat = view.getUint16(body + 24, true)
      format = {
        audioFormat,
        channels: view.getUint16(body + 2, true),
        sampleRate: view.getUint32(body + 4, true),
        bitsPerSample: view.getUint16(body + 14, true),
      }
    } else if (tag === 'data') {
      dataOffset = body
      dataLength = Math.min(size, bytes.length - body)
      break
    }
    offset = body + size + (size % 2)
  }
  if (!format || dataOffset < 0) throw new Error('WAV file has no audio data.')

  const { audioFormat, channels, sampleRate, bitsPerSample } = format
  const isFloat = audioFormat === 3
  const bytesPerSample = bitsPerSample / 8
  if (![2, 3, 4].includes(bytesPerSample) || channels < 1 || (isFloat && bytesPerSample !== 4)) {
    throw new Error(`Unsupported WAV sample format (${bitsPerSample}-bit).`)
  }
  const readSample = (position) => {
    if (isFloat) return view.getFloat32(position, true)
    if (bytesPerSample === 2) return view.getInt16(position, true) / 32768
    if (bytesPerSample === 3) {
      let value = bytes[position] | (bytes[position + 1] << 8) | (bytes[position + 2] << 16)
      if (value & 0x800000) value |= ~0xffffff
      return value / 8388608
    }
    return view.getInt32(position, true) / 2147483648
  }

  const frameBytes = bytesPerSample * channels
  const frameCount = Math.floor(dataLength / frameBytes)
  const windowFrames = Math.max(1, Math.round((sampleRate || 16000) * windowSeconds))
  let totalSquares = 0
  let windowSquares = 0
  let windowCount = 0
  let loudestWindowMeanSquare = 0
  for (let frame = 0; frame < frameCount; frame++) {
    let sum = 0
    const base = dataOffset + frame * frameBytes
    for (let channel = 0; channel < channels; channel++) sum += readSample(base + channel * bytesPerSample)
    const sample = sum / channels
    const square = sample * sample
    totalSquares += square
    windowSquares += square
    windowCount += 1
    if (windowCount === windowFrames || frame === frameCount - 1) {
      const meanSquare = windowSquares / windowCount
      if (meanSquare > loudestWindowMeanSquare) loudestWindowMeanSquare = meanSquare
      windowSquares = 0
      windowCount = 0
    }
  }
  const toDb = (meanSquare) => (meanSquare > 0 ? 10 * Math.log10(meanSquare) : -Infinity)
  return {
    sampleRate,
    channels,
    frames: frameCount,
    rmsDbfs: frameCount > 0 ? toDb(totalSquares / frameCount) : -Infinity,
    loudestWindowRmsDbfs: toDb(loudestWindowMeanSquare),
  }
}

/**
 * True when the mix is too quiet to contain speech. Uses the loudest window
 * rather than the whole-file RMS so one short line on a long, mostly empty
 * timeline still counts as audible.
 */
export function isMixTooQuietForSpeech(level, thresholdDbfs = CAPTION_SILENCE_THRESHOLD_DBFS) {
  const loudest = Number(level?.loudestWindowRmsDbfs)
  if (Number.isNaN(loudest)) return false
  return loudest < thresholdDbfs
}
