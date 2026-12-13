import test from 'node:test'
import assert from 'node:assert/strict'
import {
  AUDIO_SYNC_DEFAULTS, buildSyncEnvelope, crossCorrelate, findAudioSyncOffset, findAudioSyncOffsetFromSamples,
} from './audioSyncOffset.mjs'

const RATE = AUDIO_SYNC_DEFAULTS.sampleRate

function rng(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6D2B79F5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296 - 0.5
  }
}

function noise(seconds, seed, amplitude = 1) {
  const random = rng(seed)
  return Float32Array.from({ length: Math.round(seconds * RATE) }, () => random() * amplitude)
}

// Speech-like material: noise bursts of random length and loudness.
function bursts(seconds, seed) {
  const random = rng(seed)
  const out = noise(seconds, seed + 1, 0.02)
  let t = 0
  while (t < out.length) {
    const length = Math.round((0.08 + (random() + 0.5) * 0.4) * RATE)
    const gap = Math.round((0.05 + (random() + 0.5) * 0.3) * RATE)
    const gain = 0.2 + (random() + 0.5) * 0.8
    for (let i = t; i < Math.min(out.length, t + length); i += 1) out[i] += random() * gain
    t += length + gap
  }
  return out
}

function slice(samples, startSeconds, seconds) {
  const start = Math.round(startSeconds * RATE)
  return samples.slice(start, start + Math.round(seconds * RATE))
}

function mix(a, b) { return a.map((value, index) => value + (b[index] || 0)) }

test('a single clap lines up two otherwise quiet recordings', () => {
  const clap = (seconds, at, seed) => {
    const out = noise(seconds, seed, 0.01)
    const random = rng(seed + 7)
    const start = Math.round(at * RATE)
    for (let i = 0; i < 0.05 * RATE; i += 1) out[start + i] += random() * 1.6 * Math.exp(-i / (0.008 * RATE))
    return out
  }
  const reference = clap(10, 3.2, 11)
  const other = clap(5, 1.0, 23)
  const result = findAudioSyncOffsetFromSamples(reference, other, RATE)
  assert.ok(Math.abs(result.offsetSeconds - 2.2) < 0.006, String(result.offsetSeconds))
  assert.ok(result.confidence >= AUDIO_SYNC_DEFAULTS.minConfidence, JSON.stringify(result))
})

test('noise with a known shift is found to within a few milliseconds, despite extra room noise', () => {
  const reference = bursts(30, 3)
  const other = mix(slice(reference, 7.35, 12), noise(12, 99, 0.05))
  const result = findAudioSyncOffsetFromSamples(reference, other, RATE)
  assert.ok(Math.abs(result.offsetSeconds - 7.35) < 0.004, String(result.offsetSeconds))
  assert.ok(result.confidence >= 0.8, JSON.stringify(result))
  assert.ok(result.correlation > 0.5)
  assert.equal(result.overlapSeconds > 11.9, true)
})

test('the other clip may start before the reference (negative offset)', () => {
  const scene = bursts(30, 5)
  const reference = slice(scene, 10, 15)
  const other = slice(scene, 4, 20)
  const result = findAudioSyncOffsetFromSamples(reference, other, RATE)
  assert.ok(Math.abs(result.offsetSeconds + 6) < 0.004, String(result.offsetSeconds))
  assert.ok(result.confidence >= AUDIO_SYNC_DEFAULTS.minConfidence, JSON.stringify(result))
})

test('inverted polarity still syncs (loudness envelopes ignore polarity)', () => {
  const reference = bursts(20, 8)
  const other = slice(reference, 4.5, 8).map((value) => -0.4 * value)
  const result = findAudioSyncOffsetFromSamples(reference, other, RATE)
  assert.ok(Math.abs(result.offsetSeconds - 4.5) < 0.004, String(result.offsetSeconds))
  assert.ok(result.confidence >= 0.8, JSON.stringify(result))
})

test('unrelated recordings give low confidence', () => {
  for (const seed of [1, 2, 3]) {
    const result = findAudioSyncOffsetFromSamples(bursts(20, 100 + seed), bursts(10, 200 + seed), RATE)
    assert.ok(result.confidence < AUDIO_SYNC_DEFAULTS.minConfidence, JSON.stringify(result))
  }
  const plain = findAudioSyncOffsetFromSamples(noise(20, 41), noise(10, 42), RATE)
  assert.ok(plain.confidence < AUDIO_SYNC_DEFAULTS.minConfidence, JSON.stringify(plain))
})

test('a steady repeating click is ambiguous and is not trusted', () => {
  const click = (seconds, seed) => {
    const out = noise(seconds, seed, 0.005)
    for (let start = 0; start < out.length; start += RATE / 2) {
      for (let i = 0; i < 0.01 * RATE && start + i < out.length; i += 1) out[start + i] += Math.sin(i / 3) * Math.exp(-i / 30)
    }
    return out
  }
  const result = findAudioSyncOffsetFromSamples(click(20, 1), click(8, 2), RATE)
  assert.ok(result.confidence < AUDIO_SYNC_DEFAULTS.minConfidence, JSON.stringify(result))
})

test('silence and too-short input return no offset instead of throwing', () => {
  const silent = new Float32Array(RATE * 5)
  assert.equal(findAudioSyncOffsetFromSamples(silent, silent.slice(0, RATE * 2), RATE).offsetSeconds, null)
  assert.equal(findAudioSyncOffsetFromSamples(silent, silent.slice(0, RATE * 2), RATE).reason, 'silent')
  assert.equal(findAudioSyncOffset([1], [1, 2], { rate: 500 }).reason, 'too-short')
  assert.throws(() => findAudioSyncOffset([1, 2], [1, 2], { rate: 0 }))
  assert.throws(() => buildSyncEnvelope(null, RATE))
})

test('the search window limits which lags are considered', () => {
  const reference = bursts(40, 12)
  const other = slice(reference, 25, 8)
  const outside = findAudioSyncOffsetFromSamples(reference, other, RATE, { minLagSeconds: 0, maxLagSeconds: 10 })
  assert.ok(outside.offsetSeconds <= 10)
  assert.ok(outside.confidence < AUDIO_SYNC_DEFAULTS.minConfidence, JSON.stringify(outside))
  const inside = findAudioSyncOffsetFromSamples(reference, other, RATE, { minLagSeconds: 20, maxLagSeconds: 30 })
  assert.ok(Math.abs(inside.offsetSeconds - 25) < 0.004)
  assert.equal(findAudioSyncOffsetFromSamples(reference, other, RATE, { minLagSeconds: 100, maxLagSeconds: 120 }).reason, 'no-overlap')
})

test('envelope rate and FFT correlation match a direct computation', () => {
  const { envelope, rate } = buildSyncEnvelope(noise(2, 4), RATE)
  assert.equal(rate, 500)
  assert.equal(envelope.length, Math.floor((2 * RATE - 80) / 16) + 1)
  assert.ok(envelope.every((value) => value >= 0 && Number.isFinite(value)))
  const a = [1, 3, -2, 5, 0, 4]
  const b = [2, -1, 3]
  const corr = crossCorrelate(a, b)
  for (let lag = -(b.length - 1); lag < a.length; lag += 1) {
    let direct = 0
    for (let i = 0; i < b.length; i += 1) if (i + lag >= 0 && i + lag < a.length) direct += a[i + lag] * b[i]
    assert.ok(Math.abs(corr(lag) - direct) < 1e-9, `lag ${lag}`)
  }
})
