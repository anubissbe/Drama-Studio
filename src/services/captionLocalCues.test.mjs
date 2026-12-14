// Local (whisper) transcription → caption cues: the grouped cues never
// overlap, so "Generate captions" works straight away (the caption editor
// refuses overlapping cues). Timings from the E2E run on talking.mp4.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { separateOverlappingCues } from './captionWordTiming.js'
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
