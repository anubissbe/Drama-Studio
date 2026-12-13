import test from 'node:test'
import assert from 'node:assert/strict'
import {
  collectCaptionWords, defaultFillerList, detectFillerRanges, detectWordGapSilences, matchFillerWords,
  mergeLabeledRanges, normalizeFillerToken, parseFillerList, planFillerRemoval, silencesToTimelineRanges, summarizeRanges,
} from './fillerDetection.mjs'

const w = (text, start, end) => ({ text, start, end })
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} != ${expected}`)

test('normalizes case, punctuation and drawn-out fillers', () => {
  assert.equal(normalizeFillerToken(' Ummm, '), 'um')
  assert.equal(normalizeFillerToken('Hmm...'), 'hm')
  assert.equal(normalizeFillerToken('UH?'), 'uh')
  assert.equal(normalizeFillerToken('えーー、'), 'えー')
  assert.equal(normalizeFillerToken('...'), '')
})

test('parses the editable list and offers per-language defaults', () => {
  assert.deepEqual(parseFillerList('Um, uh\nyou  know, um'), ['um', 'uh', 'you know'])
  assert.deepEqual(parseFillerList('えー、あの'), ['えー', 'あの'])
  assert.ok(defaultFillerList('en').includes('um'))
  assert.ok(!defaultFillerList('en').includes('you know'), '"you know" is opt-in')
  assert.ok(defaultFillerList('en', { includeOptional: true }).includes('you know'))
  assert.ok(defaultFillerList('ja').includes('えっと'))
  assert.deepEqual(defaultFillerList('xx'), defaultFillerList('en'))
})

test('matches single words, punctuation/case variants and multi-word phrases', () => {
  const words = [w('So,', 0, 0.3), w('UMMM,', 0.4, 0.7), w('you', 0.8, 0.9), w('know', 0.9, 1.1), w('it', 1.2, 1.3), w('works.', 1.3, 1.6)]
  assert.deepEqual(matchFillerWords(words, ['um']).map(m => [m.startIndex, m.endIndex]), [[1, 1]])
  assert.deepEqual(matchFillerWords(words, ['um', 'you know']).map(m => [m.startIndex, m.endIndex, m.phrase]),
    [[1, 1, 'um'], [2, 3, 'you know']])
  // "you" alone is not a filler, and "umbrella" is not "um".
  assert.deepEqual(matchFillerWords([w('you', 0, 1), w('umbrella', 1, 2)], ['um', 'you know']), [])
})

test('Japanese fillers match even when split across tokens', () => {
  const words = [w('え', 0, 0.1), w('ーと', 0.1, 0.4), w('今日', 0.6, 0.9)]
  assert.deepEqual(matchFillerWords(words, defaultFillerList('ja')).map(m => [m.startIndex, m.endIndex, m.phrase]), [[0, 1, 'えーと']])
})

test('filler cuts keep a handle of air next to real speech', () => {
  const words = [w('I', 1.0, 1.2), w('um', 1.5, 1.8), w('went', 2.1, 2.5)]
  const [range] = detectFillerRanges({ words, fillers: ['um'], handleSeconds: 0.08 })
  close(range.start, 1.28)
  close(range.end, 2.02)
  assert.equal(range.kind, 'filler')
  assert.equal(range.text, 'um')
})

test('neighbouring fillers merge into one cut and edge fillers stay inside the clip', () => {
  const words = [w('Um', 0.0, 0.3), w('uh', 0.35, 0.6), w('hello', 0.9, 1.3)]
  const ranges = detectFillerRanges({ words, fillers: ['um', 'uh'], clipStart: 0, clipEnd: 2, handleSeconds: 0.08 })
  assert.equal(ranges.length, 1)
  close(ranges[0].start, 0)
  close(ranges[0].end, 0.82)
  assert.equal(ranges[0].text, 'Um uh')
})

test('word-gap silences respect the minimum and the handle', () => {
  const words = [w('one', 0.5, 0.9), w('two', 1.0, 1.3), w('three', 2.5, 2.9)]
  const ranges = detectWordGapSilences({ words, clipStart: 0, clipEnd: 4, minSilenceSeconds: 0.4, handleSeconds: 0.08 })
  assert.deepEqual(ranges.map(r => [Number(r.start.toFixed(3)), Number(r.end.toFixed(3))]), [[0, 0.42], [1.38, 2.42], [2.98, 4]])
})

test('silencedetect spans map from source time to timeline time through the clip trim and speed', () => {
  const clip = { startTime: 10, duration: 5, trimStart: 20, speed: 2 }
  // Source-relative spans: 0-1s (clip head), 4-6s (middle), 9-10s (tail).
  const ranges = silencesToTimelineRanges([{ start: 0, end: 1 }, { start: 4, end: 6 }, { start: 9, end: 10 }], clip, { handleSeconds: 0.1 })
  assert.deepEqual(ranges.map(r => [Number(r.start.toFixed(3)), Number(r.end.toFixed(3))]), [[10, 10.4], [12.1, 12.9], [14.6, 15]])
})

test('merging joins overlaps, numbers ranges, and totals selected time', () => {
  const merged = mergeLabeledRanges([
    { start: 2, end: 3, kind: 'silence' }, { start: 1, end: 2.5, kind: 'filler', text: 'um' }, { start: 5, end: 5.5, kind: 'silence' },
  ])
  assert.deepEqual(merged.map(r => [r.id, r.start, r.end, r.kind]), [['r1', 1, 3, 'filler+silence'], ['r2', 5, 5.5, 'silence']])
  assert.equal(summarizeRanges(merged), 2.5)
  assert.equal(summarizeRanges(merged, ['r2']), 0.5)
})

test('plans a clip from caption words and audio silences, and explains a missing transcript', () => {
  const clip = { id: 'c', startTime: 0, duration: 4, trimStart: 0 }
  const words = [w('Hi', 0.2, 0.5), w('um', 0.8, 1.0), w('there', 1.3, 1.6)]
  const plan = planFillerRemoval({ clip, words, fillers: ['um'], removeSilences: true, audioSilences: [{ start: 2, end: 4 }], handleSeconds: 0.08 })
  assert.equal(plan.ok, true)
  assert.deepEqual(plan.ranges.map(r => r.kind), ['filler', 'silence'])
  assert.equal(plan.totalSeconds, 2.56)
  const bare = planFillerRemoval({ clip, words: [], removeSilences: false })
  assert.equal(bare.ranges.length, 0)
  assert.match(bare.notes[0], /Add captions/)
})

test('collects caption words from cues, offset by the captions clip start', () => {
  const words = collectCaptionWords({ startTime: 1, captions: { cues: [{ start: 0, end: 1, text: 'a b', words: [w('a', 0, 0.4), w('b', 0.5, 0.9)] }] } })
  assert.deepEqual(words.map(x => [x.text, x.start]), [['a', 1], ['b', 1.5]])
  const fallback = collectCaptionWords({ startTime: 0, captions: { cues: [{ start: 0, end: 1, text: 'x' }], workspace: { words: [w('x', 0.1, 0.3)] } } })
  assert.deepEqual(fallback.map(x => x.text), ['x'])
})
