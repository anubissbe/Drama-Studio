// Local (whisper) transcription → caption cues: the grouped cues never
// overlap, so "Generate captions" works straight away (the caption editor
// refuses overlapping cues). Timings from the E2E run on talking.mp4.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { clampCuesToDuration, moveWordsOutOfSilences, repairSmearedWordTimings, separateOverlappingCues, snapWordsToAudibleSpans } from './captionWordTiming.js'
import { validateCaptionCues } from '../utils/captionCueEditing.js'

const require = createRequire(import.meta.url)
const code = (await build({
  stdin: { contents: "export { groupWordsIntoCues } from './captionLocalTranscription.js'", resolveDir: fileURLToPath(new URL('.', import.meta.url)), loader: 'js' },
  bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent',
  plugins: [{ name: 'stubs', setup(b) {
    b.onResolve({ filter: /^\.\/timelineAudioMix$/ }, (args) => ({ path: args.path, namespace: 'stub' }))
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const mixTimelineAudioToWav = async () => ({})', loader: 'js' }))
  } }],
})).outputFiles[0].text
const mod = { exports: {} }
Function('require', 'module', 'exports', code)(require, mod, mod.exports)
const { groupWordsIntoCues } = mod.exports

test('a short last word padded to 0.4 s no longer runs into the next cue', () => {
  const cues = groupWordsIntoCues([
    { start: 20.9, end: 21.5, text: 'Wait.' }, { start: 21.68, end: 21.75, text: 'pause.' },
    { start: 21.95, end: 22.4, text: 'Then' }, { start: 22.4, end: 22.9, text: 'continue.' },
  ])
  assert.deepEqual(cues.map((cue) => [cue.text, cue.start, cue.end]), [
    ['Wait.', 20.9, 21.5],
    ['pause.', 21.68, 21.95],
    ['Then continue.', 21.95, 22.9],
  ])
  assert.equal(validateCaptionCues(cues).valid, true)
})

test('overlapping word timings across a sentence end are trimmed', () => {
  const cues = groupWordsIntoCues([
    { start: 26.19, end: 26.9, text: 'finished' }, { start: 26.9, end: 27.59, text: 'video.' },
    { start: 27.55, end: 27.9, text: 'Thanks' }, { start: 27.9, end: 28.1, text: 'for' }, { start: 28.1, end: 28.6, text: 'watching.' },
  ])
  assert.equal(cues[0].end, 27.55)
  assert.equal(validateCaptionCues(cues).valid, true, JSON.stringify(validateCaptionCues(cues).errors))
})

test('cues that start almost together push the later one back instead of vanishing', () => {
  const cues = separateOverlappingCues([
    { id: 'a', start: 1, end: 1.5, text: 'Hi.' },
    { id: 'b', start: 1.05, end: 2, text: 'Hello there.' },
  ])
  assert.deepEqual(cues.map((cue) => [cue.id, cue.start, cue.end]), [['a', 1, 1.5], ['b', 1.5, 2]])
  assert.equal(validateCaptionCues(cues).valid, true)
})

// E2E round 2 on talking.mp4 (27.9 s; speech ends at 27.17 per silencedetect):
// whisper lagged across the 25.27-26.14 pause, so "the finished video." sat
// where "Thanks for watching" is spoken and "Thanks for watching." was moved
// after the final silence, 28.49-29.25, past the end of the media. The dub
// then cloned a voice sample whose transcript did not match its audio.
test('words lagging into the final silence are laid out before it, never past the end of the audio', () => {
  const raw = [
    ['And,', 21.72, 22.39], ['uh,', 22.39, 23.0], ['at', 23.0, 23.02], ['the', 23.02, 23.19], ['end', 23.19, 23.36],
    ['we', 23.36, 23.54], ['will', 23.54, 23.76], ['export', 23.76, 24.16], ['the', 24.16, 26.38],
    ['finished', 26.38, 27.65], ['video.', 27.65, 28.02], ['Thanks', 28.02, 28.4], ['for', 28.4, 28.6], ['watching.', 28.6, 29.25],
  ].map(([text, start, end]) => ({ text, start, end }))
  const silences = [{ start: 20.37, end: 21.72 }, { start: 25.27, end: 26.14 }, { start: 27.17, end: 27.88 }]
  const words = repairSmearedWordTimings(moveWordsOutOfSilences(
    snapWordsToAudibleSpans(raw, [{ start: 0, end: 27.9 }]), silences, { audioDuration: 27.9 },
  ))
  const cues = clampCuesToDuration(groupWordsIntoCues(words), 27.9)
  const thanks = cues.find((cue) => cue.text === 'Thanks for watching.')
  assert.ok(thanks, JSON.stringify(cues))
  assert.ok(thanks.start >= 26.14 - 1e-9 && thanks.end <= 27.17 + 1e-9, `${thanks.start}-${thanks.end} is where it is spoken`)
  const video = cues.find((cue) => /video\.$/.test(cue.text))
  assert.ok(video.end <= 25.27 + 1e-9, `"…video." ends before the pause, not at ${video.end}`)
  assert.ok(cues.every((cue) => cue.end <= 27.9), 'no cue past the end of the media')
  assert.equal(validateCaptionCues(cues).valid, true)
})

test('cues are clamped to the media length', () => {
  const cues = clampCuesToDuration([
    { id: 'a', start: 26, end: 27.5, text: 'One.' },
    { id: 'b', start: 27.6, end: 28.4, text: 'Two.' },
    { id: 'c', start: 28.49, end: 29.25, text: 'Three.' },
  ], 27.9)
  assert.deepEqual(cues.map((cue) => cue.id), ['a', 'b', 'c'], 'no cue is lost')
  assert.ok(cues.every((cue) => cue.end <= 27.9 && cue.end - cue.start >= 0.2 - 1e-9), JSON.stringify(cues))
  assert.equal(validateCaptionCues(cues).valid, true, JSON.stringify(cues))
})
