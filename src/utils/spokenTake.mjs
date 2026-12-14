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

// ---------------------------------------------------------------- length

// Qwen3-TTS generates 12.5 codec frames per second of audio; its
// max_new_tokens counts those frames (the engine default 2048 ≈ 164 s).
export const QWEN3_TTS_FRAMES_PER_SECOND = 12.5
// Slow speech, so a long word or a slow voice is never called a runaway.
const SLOW_LETTERS_PER_SECOND = 10
const FAST_LETTERS_PER_SECOND = 28

const letterCount = (text) => (String(text ?? '').match(/[\p{L}\p{N}]/gu) || []).length

/**
 * Longest a take of this line may reasonably last: about 2.5× the longer of
 * the caption slot and the line read slowly, and never under 4 s.
 */
export function maxTakeSeconds({ text = '', slotSeconds = 0 } = {}) {
  const slot = Math.max(0, Number(slotSeconds) || 0)
  const spoken = letterCount(text) / SLOW_LETTERS_PER_SECOND
  return Math.round(Math.max(4, Math.max(slot, spoken) * 2.5 + 1.5) * 100) / 100
}

/** Shortest a spoken take of this line can be (a word needs ~0.25 s). */
export function minTakeSeconds({ text = '' } = {}) {
  return Math.round(Math.min(1, Math.max(0.25, letterCount(text) / FAST_LETTERS_PER_SECOND)) * 100) / 100
}

/**
 * max_new_tokens for one line: a quarter above maxTakeSeconds, so a runaway
 * take stops early yet is still long enough to be recognised as one.
 */
// Qwen3TTSEngineNode rejects max_new_tokens below 64, which stopped every dub
// that had a one-word line.
export const QWEN3_TTS_MIN_NEW_TOKENS = 64

export function takeMaxNewTokens({ text = '', slotSeconds = 0 } = {}) {
  const frames = Math.ceil(maxTakeSeconds({ text, slotSeconds }) * 1.25 * QWEN3_TTS_FRAMES_PER_SECOND)
  return Math.min(2048, Math.max(QWEN3_TTS_MIN_NEW_TOKENS, frames))
}

/**
 * What is wrong with a take, or null when it looks spoken:
 * - 'silent'    the loudest sample stays below -60 dBFS
 * - 'too-short' shorter than the line could be said
 * - 'runaway'   many times longer than the line (the engine babbles or
 *               repeats until max_new_tokens)
 * Unknown peak or length is not held against the take.
 */
export function takeProblem({ peak = null, durationSeconds = null, text = '', slotSeconds = 0 } = {}) {
  if (isSilentTake(peak) === true) return 'silent'
  const duration = Number(durationSeconds)
  if (durationSeconds === null || durationSeconds === undefined || !Number.isFinite(duration)) return null
  if (duration < minTakeSeconds({ text })) return 'too-short'
  if (duration > maxTakeSeconds({ text, slotSeconds })) return 'runaway'
  return null
}

/** Review note for a line whose takes all failed. */
export function failedTakeMessage(problem, { attempts = 1, durationSeconds = null } = {}) {
  const tries = attempts > 1 ? ` in ${attempts} tries` : ''
  if (problem === 'runaway') {
    const seconds = Number(durationSeconds)
    const length = Number.isFinite(seconds) ? ` (${Math.round(seconds)} s)` : ''
    return `Not dubbed: the voice ran on far past this line${length}${tries}. Shorten or reword the line, or pick another voice, and dub again.`
  }
  if (problem === 'too-short') return `Not dubbed: the voice returned almost nothing for this line${tries}. Reword the line and dub again.`
  return `Not dubbed: the voice returned silence for this line${tries}. Dub again; if it keeps happening, check the ComfyUI log.`
}

/**
 * Why dubbing stopped on silence. `engineWorked` is true when an earlier line
 * of the same run was spoken: then the install is fine and is not blamed.
 */
export function silentTakeMessage({ engine = 'qwen3', lineNumber = null, engineWorked = false } = {}) {
  const line = lineNumber ? `line ${lineNumber}` : 'a line'
  if (engine === 'elevenlabs') {
    return `ElevenLabs returned silence for ${line}, so dubbing stopped. Nothing was added to the timeline. Check the ComfyUI log, then dub again.`
  }
  if (engineWorked) {
    return `Qwen3 TTS returned silence for ${line} again after earlier lines were spoken, so dubbing stopped and nothing was added to the timeline. `
      + 'The engine itself works; dub again, and check the ComfyUI log if it keeps happening.'
  }
  return `Qwen3 TTS returned silence for ${line}, so dubbing stopped and nothing was added to the timeline. `
    + 'This usually means TTS-Audio-Suite’s Shared Runtime is not installed. Open Workflow Setup, expand Text to Speech (Qwen3 TTS) and click Repair TTS-Audio-Suite, '
    + 'restart ComfyUI when it asks, and dub again. The ComfyUI log names the exact cause.'
}
