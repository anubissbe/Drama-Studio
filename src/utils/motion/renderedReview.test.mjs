import test from 'node:test'
import assert from 'node:assert/strict'
import {
  dipSpansFromTimeline,
  estimateLoudnessFromRms,
  findBlackRuns,
  findDeadAir,
  formatTimestamp,
  meanLumaFromRgba,
  musicSpansFromTimeline,
  programDurationOf,
  readWavMono,
  reviewRenderedCut,
  rmsWindowsFromSamples,
} from './renderedReview.mjs'
import { measureIntegratedLoudness } from '../audioAnalysisDsp.mjs'

const W = 0.1 // rms window seconds
const dbToAmp = (db) => 10 ** (db / 20)
// n windows at a given dBFS level
const level = (db, seconds) => Array.from({ length: Math.round(seconds / W) }, () => dbToAmp(db))
const ids = (findings) => findings.map((finding) => finding.id)
const bright = (seconds, step = 0.5) => Array.from({ length: Math.round(seconds / step) }, () => 0.4)
const dark = (seconds, step = 0.5) => Array.from({ length: Math.round(seconds / step) }, () => 0.01)

test('formatTimestamp reads like the ruler', () => {
  assert.equal(formatTimestamp(0), '0:00')
  assert.equal(formatTimestamp(7.9), '0:07')
  assert.equal(formatTimestamp(62), '1:02')
})

test('dead air: a 2 s silence is found with its timestamps, 1 s is not', () => {
  const rms = [...level(-20, 5), ...level(-70, 2), ...level(-20, 3), ...level(-70, 1), ...level(-20, 2)]
  const spans = findDeadAir(rms, { windowSeconds: W })
  assert.equal(spans.length, 1)
  assert.deepEqual(spans[0], { start: 5, end: 7 })
})

test('dead air: quiet stretches under music are not flagged', () => {
  const rms = [...level(-20, 3), ...level(-70, 3), ...level(-20, 3)]
  assert.equal(findDeadAir(rms, { windowSeconds: W, musicSpans: [{ start: 0, end: 9 }] }).length, 0)
  // Music until 4.5 s leaves 1.5 s of quiet: not longer than the limit.
  assert.equal(findDeadAir(rms, { windowSeconds: W, musicSpans: [{ start: 0, end: 4.5 }] }).length, 0)
})

test('dead air: music covering part of a gap leaves only the uncovered part', () => {
  const rms = [...level(-20, 2), ...level(-70, 4), ...level(-20, 2)]
  const spans = findDeadAir(rms, { windowSeconds: W, musicSpans: [{ start: 0, end: 3 }] })
  assert.deepEqual(spans, [{ start: 3, end: 6 }])
})

test('loudness estimate tracks level and ignores silence (gating)', () => {
  const loud = estimateLoudnessFromRms(level(-10, 10), W)
  const quiet = estimateLoudnessFromRms(level(-30, 10), W)
  assert.ok(Math.abs(loud - -10.7) < 0.2, `loud ${loud}`)
  assert.ok(Math.abs(quiet - -30.7) < 0.2, `quiet ${quiet}`)
  const withGap = estimateLoudnessFromRms([...level(-10, 10), ...level(-90, 10)], W)
  assert.ok(Math.abs(withGap - loud) < 0.2, 'silence is gated out')
  assert.equal(estimateLoudnessFromRms(level(-100, 5), W), null)
})

test('review: loud cut warns and points at Export normalize', () => {
  const findings = reviewRenderedCut({ duration: 10, audio: { rms: level(-8, 10), windowSeconds: W, integratedLufs: -8.2 }, frames: { luma: bright(10), stepSeconds: 0.5 } })
  const loud = findings.find((finding) => finding.id === 'loudness')
  assert.ok(loud)
  assert.equal(loud.level, 'warn')
  assert.match(loud.text, /louder/)
  assert.match(loud.text, /Normalize Loudness in Export/)
  assert.ok(!ids(findings).includes('black-frames'))
})

test('review: quiet cut warns, near-target cut is info only', () => {
  const quiet = reviewRenderedCut({ duration: 10, audio: { rms: level(-25, 10), windowSeconds: W, integratedLufs: -24 }, frames: { luma: bright(10) } })
  assert.match(quiet.find((finding) => finding.id === 'loudness').text, /10 LU quieter/)
  const fine = reviewRenderedCut({ duration: 10, audio: { rms: level(-14, 10), windowSeconds: W, integratedLufs: -15.5 }, frames: { luma: bright(10) } })
  assert.ok(ids(fine).includes('loudness-ok'))
  assert.ok(!fine.some((finding) => finding.level !== 'info'))
})

test('review: loudness falls back to the RMS estimate when no LUFS is given', () => {
  const findings = reviewRenderedCut({ duration: 10, audio: { rms: level(-30, 10), windowSeconds: W }, frames: { luma: bright(10) } })
  assert.ok(ids(findings).includes('loudness'))
})

test('review: dead air finding carries clickable spans', () => {
  const rms = [...level(-14, 4), ...level(-80, 2), ...level(-14, 4)]
  const findings = reviewRenderedCut({ duration: 10, audio: { rms, windowSeconds: W, integratedLufs: -14 }, frames: { luma: bright(10) } })
  const dead = findings.find((finding) => finding.id === 'dead-air')
  assert.equal(dead.level, 'warn')
  assert.deepEqual(dead.spans, [{ start: 4, end: 6 }])
  assert.match(dead.text, /at 0:04/)
})

test('review: a fully silent mix says so', () => {
  const findings = reviewRenderedCut({ duration: 5, audio: { rms: level(-120, 5), windowSeconds: W, integratedLufs: null }, frames: { luma: bright(5) } })
  assert.ok(ids(findings).includes('silent-mix'))
})

test('review: no audio skips the audio checks and says so', () => {
  const findings = reviewRenderedCut({ duration: 6, audio: null, frames: { luma: bright(6) } })
  assert.deepEqual(ids(findings), ['no-audio'])
  assert.equal(findings[0].level, 'info')
})

test('review: audio mix failure is reported, picture is still checked', () => {
  const findings = reviewRenderedCut({ duration: 6, audioError: 'file not found', frames: { luma: [...bright(2), ...dark(2), ...bright(2)] } })
  assert.deepEqual(ids(findings), ['audio-unchecked', 'black-frames'])
})

test('black frames: a 1.5 s black run is flagged with its span', () => {
  const luma = [...bright(3), ...dark(1.5), ...bright(3)]
  const spans = findBlackRuns(luma, { stepSeconds: 0.5 })
  assert.deepEqual(spans, [{ start: 3, end: 4.5 }])
})

test('black frames: one dark sample (0.5 s) is not longer than 0.5 s', () => {
  assert.equal(findBlackRuns([...bright(2), ...dark(0.5), ...bright(2)], { stepSeconds: 0.5 }).length, 0)
})

test('black frames: on a long cut (step > 0.5 s) one dark sample is still not a run', () => {
  assert.equal(findBlackRuns([0.4, 0.01, 0.4], { stepSeconds: 0.8 }).length, 0)
  assert.deepEqual(findBlackRuns([0.4, 0.01, 0.01, 0.4], { stepSeconds: 0.8 }), [{ start: 0.8, end: 2.4 }])
})

test('black frames: unknown samples break a run instead of counting as black', () => {
  assert.equal(findBlackRuns([0.4, 0.01, null, 0.01, 0.4], { stepSeconds: 0.5 }).length, 0)
})

test('black frames: an intended dip-to-black is excluded', () => {
  const clips = [
    { id: 'a', startTime: 0, duration: 3 },
    { id: 'b', startTime: 3, duration: 3 },
  ]
  const transitions = [{ id: 't1', kind: 'between', clipAId: 'a', clipBId: 'b', type: 'dip-to-black', duration: 0.5, editPoint: 3 }]
  const dips = dipSpansFromTimeline({ clips, transitions })
  assert.deepEqual(dips, [{ start: 2.25, end: 3.75 }])
  const luma = [...bright(2.5), ...dark(1), ...bright(2.5)] // dark at 2.5 and 3.0
  const findings = reviewRenderedCut({ duration: 6, audio: null, frames: { luma, stepSeconds: 0.5 }, dips })
  assert.ok(!ids(findings).includes('black-frames'))
  // Without the dip the same run is a problem.
  assert.ok(ids(reviewRenderedCut({ duration: 6, frames: { luma, stepSeconds: 0.5 } })).includes('black-frames'))
})

test('dip spans: dissolves are ignored, fade-black edges count', () => {
  const clips = [{ id: 'a', startTime: 0, duration: 4 }, { id: 'b', startTime: 4, duration: 4 }]
  const transitions = [
    { kind: 'between', clipAId: 'a', clipBId: 'b', type: 'dissolve', duration: 0.5, editPoint: 4 },
    { kind: 'edge', clipId: 'b', edge: 'out', type: 'fade-black', duration: 1 },
    { kind: 'edge', clipId: 'a', edge: 'in', type: 'fade-black', duration: 1 },
  ]
  assert.deepEqual(dipSpansFromTimeline({ clips, transitions }), [{ start: 0, end: 1.25 }, { start: 6.75, end: 8.25 }])
})

test('music spans: bgm tracks and music assets, muted tracks ignored', () => {
  const tracks = [
    { id: 'v', type: 'video' },
    { id: 'm', type: 'audio', mixRole: 'bgm' },
    { id: 'x', type: 'audio' },
    { id: 'mm', type: 'audio', mixRole: 'bgm', muted: true },
  ]
  const clips = [
    { id: 'c1', type: 'audio', trackId: 'm', assetId: 'song', startTime: 0, duration: 5 },
    { id: 'c2', type: 'audio', trackId: 'x', assetId: 'song2', startTime: 4, duration: 4 },
    { id: 'c3', type: 'audio', trackId: 'x', assetId: 'voice', startTime: 10, duration: 4 },
    { id: 'c4', type: 'audio', trackId: 'mm', assetId: 'song', startTime: 20, duration: 4 },
  ]
  assert.deepEqual(musicSpansFromTimeline({ clips, tracks, musicAssetIds: ['song2'] }), [{ start: 0, end: 8 }])
})

test('empty timeline is an error finding', () => {
  assert.deepEqual(ids(reviewRenderedCut({ duration: 0 })), ['empty-cut'])
  assert.equal(programDurationOf([{ startTime: 2, duration: 3 }, { startTime: 1, duration: 10, enabled: false }]), 5)
})

test('frames that could not be sampled are reported', () => {
  assert.ok(ids(reviewRenderedCut({ duration: 3, frames: { luma: [null, null] } })).includes('frames-unchecked'))
})

test('meanLumaFromRgba: black, white and grey', () => {
  assert.equal(meanLumaFromRgba(new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 255])), 0)
  assert.ok(Math.abs(meanLumaFromRgba(new Uint8ClampedArray([255, 255, 255, 255])) - 1) < 1e-9)
  assert.ok(Math.abs(meanLumaFromRgba(new Uint8ClampedArray([128, 128, 128, 255])) - 128 / 255) < 1e-9)
  assert.equal(meanLumaFromRgba(new Uint8ClampedArray([])), null)
})

function wav16(samples, sampleRate = 16000, channels = 1) {
  const data = samples.length * 2
  const buffer = new ArrayBuffer(44 + data)
  const view = new DataView(buffer)
  const str = (offset, text) => [...text].forEach((ch, i) => view.setUint8(offset + i, ch.charCodeAt(0)))
  str(0, 'RIFF'); view.setUint32(4, 36 + data, true); str(8, 'WAVE')
  str(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, channels, true)
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * channels * 2, true); view.setUint16(32, channels * 2, true); view.setUint16(34, 16, true)
  str(36, 'data'); view.setUint32(40, data, true)
  samples.forEach((value, i) => view.setInt16(44 + i * 2, Math.round(value * 32767), true))
  return buffer
}

test('readWavMono + rms windows: tone then silence', () => {
  const rate = 16000
  const samples = []
  for (let i = 0; i < rate; i += 1) samples.push(0.5 * Math.sin((2 * Math.PI * 440 * i) / rate))
  for (let i = 0; i < rate * 2; i += 1) samples.push(0)
  const { sampleRate, samples: mono } = readWavMono(wav16(samples, rate))
  assert.equal(sampleRate, rate)
  assert.equal(mono.length, rate * 3)
  const rms = rmsWindowsFromSamples(mono, sampleRate, 0.1)
  assert.equal(rms.length, 30)
  assert.ok(Math.abs(rms[3] - 0.5 / Math.SQRT2) < 0.01)
  assert.equal(rms[25], 0)
  assert.deepEqual(findDeadAir(rms, { windowSeconds: 0.1 }), [{ start: 1, end: 3 }])
  const lufs = measureIntegratedLoudness([mono], sampleRate)
  assert.ok(lufs > -12 && lufs < -6, `tone loudness ${lufs}`)
})

test('readWavMono averages stereo and rejects non-WAV data', () => {
  const { samples } = readWavMono(wav16([0.5, -0.5, 0.25, 0.25], 8000, 2))
  assert.equal(samples.length, 2)
  assert.ok(Math.abs(samples[0]) < 1e-4)
  assert.ok(Math.abs(samples[1] - 0.25) < 1e-3)
  assert.throws(() => readWavMono(new ArrayBuffer(8)), /not a WAV/)
})
