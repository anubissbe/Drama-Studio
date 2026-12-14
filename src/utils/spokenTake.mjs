/**
 * Is a text-to-speech take actually spoken?
 *
 * TTS-Audio-Suite catches engine errors (for example "Shared Runtime is
 * missing or needs repair") and writes about 1 s of silence, so ComfyUI
 * reports success. A take whose loudest sample stays below -60 dBFS is
 * treated as failed instead of being dubbed onto the timeline.
 */

export const SILENT_TAKE_PEAK = 10 ** (-60 / 20) // -60 dBFS

/** Loudest absolute sample of a decoded AudioBuffer-like object. */
export function audioBufferPeak(buffer) {
  const channels = Number(buffer?.numberOfChannels) || 0
  let peak = 0
  for (let channel = 0; channel < channels; channel += 1) {
    const data = buffer.getChannelData(channel)
    for (let index = 0; index < data.length; index += 1) {
      const value = Math.abs(data[index])
      if (value > peak) peak = value
    }
  }
  return peak
}

/** true / false, or null when the peak is unknown (the take is kept). */
export function isSilentTake(peak) {
  const value = Number(peak)
  if (peak === null || peak === undefined || !Number.isFinite(value)) return null
  return value < SILENT_TAKE_PEAK
}

export function silentTakeMessage({ engine = 'qwen3', lineNumber = null } = {}) {
  const line = lineNumber ? `line ${lineNumber}` : 'a line'
  if (engine === 'elevenlabs') {
    return `ElevenLabs returned silence for ${line}, so dubbing stopped. Nothing was added to the timeline. Check the ComfyUI log, then dub again.`
  }
  return `Qwen3 TTS returned silence for ${line}, so dubbing stopped and nothing was added to the timeline. `
    + 'This usually means TTS-Audio-Suite’s Shared Runtime is not installed. In ComfyUI open Settings > TTS Audio Suite > Runtime installation, '
    + 'turn on “Install shared runtime automatically”, repair TTS-Audio-Suite in ComfyUI-Manager (or reinstall it from Workflow Setup), '
    + 'restart ComfyUI and dub again. The ComfyUI log names the exact cause.'
}
