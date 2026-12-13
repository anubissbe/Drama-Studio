// Sync by sound: find how far apart two recordings of the same moment are.
// Pure DSP, shared by the native worker and tests. Each recording becomes an
// onset envelope (how fast the loudness rises, ~500 values a second). The
// envelopes are cross-correlated with an FFT, normalised per overlap, and the
// best lag is scored for confidence. Loudness envelopes ignore polarity and
// mic colour, so a camera mic and a lav recorder still line up.

export const AUDIO_SYNC_DEFAULTS = Object.freeze({
  sampleRate: 8000,
  envelopeRate: 500,
  windowSeconds: 0.01,
  maxOffsetSeconds: 60,
  minConfidence: 0.5,
  exclusionSeconds: 0.25,
})

const clamp01 = (value) => (value <= 0 ? 0 : value >= 1 ? 1 : value)

/**
 * Onset envelope of mono PCM samples.
 * @returns {{ envelope: Float64Array, rate: number }}
 */
export function buildSyncEnvelope(samples, sampleRate, {
  envelopeRate = AUDIO_SYNC_DEFAULTS.envelopeRate,
  windowSeconds = AUDIO_SYNC_DEFAULTS.windowSeconds,
} = {}) {
  if (!samples || typeof samples.length !== 'number') throw new Error('Sync needs audio samples.')
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) throw new Error('Sync needs a valid sample rate.')
  const hop = Math.max(1, Math.round(sampleRate / envelopeRate))
  const window = Math.max(hop, Math.round(windowSeconds * sampleRate))
  const frames = samples.length >= window ? Math.floor((samples.length - window) / hop) + 1 : 0
  // Prefix sums of the pre-emphasised signal's energy: O(n) for any window.
  const prefix = new Float64Array(samples.length + 1)
  let previous = 0
  for (let index = 0; index < samples.length; index += 1) {
    const value = Number.isFinite(samples[index]) ? samples[index] : 0
    const emphasised = value - 0.97 * previous
    previous = value
    prefix[index + 1] = prefix[index] + emphasised * emphasised
  }
  const level = new Float64Array(frames)
  for (let frame = 0; frame < frames; frame += 1) {
    const start = frame * hop
    const rms = Math.sqrt(Math.max(0, prefix[start + window] - prefix[start]) / window)
    level[frame] = Math.log(rms + 1e-4)
  }
  const lag = Math.max(1, Math.round(window / hop))
  const envelope = new Float64Array(frames)
  for (let frame = lag; frame < frames; frame += 1) {
    const rise = level[frame] - level[frame - lag]
    envelope[frame] = rise > 0 ? rise : 0
  }
  return { envelope, rate: sampleRate / hop }
}

function fftInPlace(re, im, inverse = false) {
  const n = re.length
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      let swap = re[i]; re[i] = re[j]; re[j] = swap
      swap = im[i]; im[i] = im[j]; im[j] = swap
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const angle = (inverse ? 2 : -2) * Math.PI / size
    const stepRe = Math.cos(angle)
    const stepIm = Math.sin(angle)
    const half = size >> 1
    for (let start = 0; start < n; start += size) {
      let wRe = 1
      let wIm = 0
      for (let k = 0; k < half; k += 1) {
        const a = start + k
        const b = a + half
        const tRe = re[b] * wRe - im[b] * wIm
        const tIm = re[b] * wIm + im[b] * wRe
        re[b] = re[a] - tRe; im[b] = im[a] - tIm
        re[a] += tRe; im[a] += tIm
        const nextRe = wRe * stepRe - wIm * stepIm
        wIm = wRe * stepIm + wIm * stepRe
        wRe = nextRe
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i += 1) { re[i] /= n; im[i] /= n }
}

/**
 * Raw cross-correlation c[L] = sum_i reference[i + L] * other[i] for every
 * lag L in [-(other.length - 1), reference.length - 1].
 * @returns {(lag: number) => number}
 */
export function crossCorrelate(reference, other) {
  let size = 1
  while (size < reference.length + other.length) size <<= 1
  const aRe = new Float64Array(size); const aIm = new Float64Array(size)
  const bRe = new Float64Array(size); const bIm = new Float64Array(size)
  aRe.set(reference); bRe.set(other)
  fftInPlace(aRe, aIm)
  fftInPlace(bRe, bIm)
  for (let i = 0; i < size; i += 1) {
    // A * conj(B)
    const re = aRe[i] * bRe[i] + aIm[i] * bIm[i]
    const im = aIm[i] * bRe[i] - aRe[i] * bIm[i]
    aRe[i] = re; aIm[i] = im
  }
  fftInPlace(aRe, aIm, true)
  return (lag) => aRe[lag >= 0 ? lag : size + lag]
}

function centred(envelope) {
  let mean = 0
  for (let i = 0; i < envelope.length; i += 1) mean += envelope[i]
  mean /= envelope.length || 1
  const out = new Float64Array(envelope.length)
  for (let i = 0; i < envelope.length; i += 1) out[i] = envelope[i] - mean
  return out
}

function squarePrefix(values) {
  const prefix = new Float64Array(values.length + 1)
  for (let i = 0; i < values.length; i += 1) prefix[i + 1] = prefix[i] + values[i] * values[i]
  return prefix
}

/**
 * Find the lag that lines `other` up with `reference`: other at its window
 * time t sounds like reference at window time t + offsetSeconds.
 * Both envelopes must share `rate`. The search is limited to
 * [minLagSeconds, maxLagSeconds] (defaults: every lag with enough overlap).
 *
 * @returns {{ offsetSeconds: number|null, confidence: number, correlation: number,
 *   runnerUpRatio: number, overlapSeconds: number, reason?: string }}
 */
export function findAudioSyncOffset(reference, other, {
  rate,
  minLagSeconds = -Infinity,
  maxLagSeconds = Infinity,
  minOverlapSeconds,
  exclusionSeconds = AUDIO_SYNC_DEFAULTS.exclusionSeconds,
} = {}) {
  const none = (reason) => ({ offsetSeconds: null, confidence: 0, correlation: 0, runnerUpRatio: 1, overlapSeconds: 0, reason })
  if (!Number.isFinite(rate) || rate <= 0) throw new Error('Sync needs a valid envelope rate.')
  const nR = reference?.length || 0
  const nO = other?.length || 0
  if (nR < 2 || nO < 2) return none('too-short')
  const shorter = Math.min(nR, nO)
  const minOverlap = Math.max(2, Math.min(shorter, Number.isFinite(minOverlapSeconds)
    ? Math.round(minOverlapSeconds * rate)
    : Math.max(Math.round(rate), Math.round(shorter * 0.5))))
  const lo = Math.max(-(nO - minOverlap), Math.ceil(minLagSeconds * rate))
  const hi = Math.min(nR - minOverlap, Math.floor(maxLagSeconds * rate))
  if (!(lo <= hi)) return none('no-overlap')

  const ref = centred(reference)
  const oth = centred(other)
  const refEnergy = squarePrefix(ref)
  const othEnergy = squarePrefix(oth)
  if (refEnergy[nR] <= 1e-12 || othEnergy[nO] <= 1e-12) return none('silent')
  const raw = crossCorrelate(ref, oth)

  const count = hi - lo + 1
  const scores = new Float64Array(count)
  const correlations = new Float64Array(count)
  const overlaps = new Int32Array(count)
  let best = -1
  for (let k = 0; k < count; k += 1) {
    const lag = lo + k
    const i0 = Math.max(0, -lag)
    const i1 = Math.min(nO, nR - lag)
    const overlap = i1 - i0
    const energy = (othEnergy[i1] - othEnergy[i0]) * (refEnergy[i1 + lag] - refEnergy[i0 + lag])
    const r = energy > 1e-12 ? raw(lag) / Math.sqrt(energy) : 0
    correlations[k] = r
    overlaps[k] = overlap
    // Prefer lags with more shared material so a tiny overlap cannot win on
    // a lucky match.
    scores[k] = r * Math.sqrt(overlap / shorter)
    if (best < 0 || scores[k] > scores[best]) best = k
  }

  const exclusion = Math.max(1, Math.round(exclusionSeconds * rate))
  let runnerUp = -Infinity
  let sum = 0
  let sumSq = 0
  for (let k = 0; k < count; k += 1) {
    sum += scores[k]
    sumSq += scores[k] * scores[k]
    if (Math.abs(k - best) > exclusion && scores[k] > runnerUp) runnerUp = scores[k]
  }
  const mean = sum / count
  const std = Math.sqrt(Math.max(0, sumSq / count - mean * mean))
  const peak = scores[best]
  if (!Number.isFinite(runnerUp)) runnerUp = mean

  // Sub-sample refinement by parabolic interpolation around the peak.
  let refined = lo + best
  if (best > 0 && best < count - 1) {
    const a = scores[best - 1]; const b = peak; const c = scores[best + 1]
    const denominator = a - 2 * b + c
    if (denominator < 0) refined += Math.max(-0.5, Math.min(0.5, 0.5 * (a - c) / denominator))
  }

  // Three independent checks, all of which must pass for a confident sync:
  // the match is strong, it stands out from the rest of the search window,
  // and nothing else in the window comes close (no repeating pattern).
  const strength = clamp01((correlations[best] - 0.08) / 0.22)
  const zScore = std > 0 ? (peak - mean) / std : 0
  const standout = clamp01((zScore - 6) / 6)
  const distinct = peak > 0 ? clamp01(((peak - Math.max(0, runnerUp)) / peak) / 0.35) : 0
  const confidence = peak > 0 ? Math.min(strength, standout, distinct) : 0

  return {
    offsetSeconds: refined / rate,
    confidence: Math.round(confidence * 1000) / 1000,
    correlation: Math.round(correlations[best] * 1000) / 1000,
    runnerUpRatio: Math.round((peak > 0 ? Math.max(0, runnerUp) / peak : 1) * 1000) / 1000,
    overlapSeconds: overlaps[best] / rate,
  }
}

/**
 * Convenience wrapper: mono PCM in, offset in seconds out. `samplesOrEnvelope`
 * may be a prebuilt envelope ({ envelope, rate }) so a reference decoded once
 * is not re-enveloped for every other clip.
 */
export function findAudioSyncOffsetFromSamples(reference, other, sampleRate, options = {}) {
  const toEnvelope = (input) => (input && input.envelope && Number.isFinite(input.rate)
    ? input : buildSyncEnvelope(input, sampleRate, options))
  const ref = toEnvelope(reference)
  const oth = toEnvelope(other)
  if (Math.abs(ref.rate - oth.rate) > 1e-9) throw new Error('Sync envelopes must share one rate.')
  return findAudioSyncOffset(ref.envelope, oth.envelope, { ...options, rate: ref.rate })
}
