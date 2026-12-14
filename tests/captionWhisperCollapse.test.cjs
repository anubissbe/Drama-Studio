const test = require('node:test')
const assert = require('node:assert/strict')
const { countCollapsedWords, runWhisperTranscription } = require('../electron/captionWhisper.js')

// E2E export r2: with music under the speech and the project vocabulary hint
// as whisper's prompt, whisper.cpp returned the last sentences of a 30 s
// window all at 30.00 s (from === to) and stretched the line before them over
// the time they were spoken. Captions and the exported SRT/VTT then packed
// "And, uh, at the end we will export the" / "finished video." / "Thanks for
// watching." into 30.00-30.50 s, after all speech.

const entry = (from, to, text) => ({ offsets: { from, to }, text })
const json = (entries) => JSON.stringify({ result: { language: 'en' }, transcription: entries })

// Shape of the real collapsed output (base model, -ml 1).
const COLLAPSED = json([
  entry(19620, 20130, ' Um'), entry(20130, 20640, ','), entry(20640, 21670, ' this'),
  entry(26570, 26830, ' a'), entry(26830, 27860, ' long'), entry(27860, 29150, ' pause'), entry(29150, 30000, '.'),
  entry(30000, 30000, ' And'), entry(30000, 30000, ','), entry(30000, 30000, ' uh'), entry(30000, 30000, ','),
  entry(30000, 30000, ' at'), entry(30000, 30000, ' the'), entry(30000, 30000, ' end'),
  entry(30000, 30000, ' Thanks'), entry(30000, 30000, ' for'), entry(30000, 30000, ' watching'), entry(30000, 30000, '.'),
])
// The same audio without the prompt and carried-over context.
const GOOD = json([
  entry(18000, 18390, ' Um'), entry(18390, 18420, ','), entry(18420, 18850, ' this'),
  entry(20900, 21000, ' a'), entry(21000, 21430, ' long'), entry(21430, 22000, ' pause'), entry(22000, 22000, '.'),
  entry(22000, 22390, ' And'), entry(22390, 22410, ','), entry(22410, 22570, ' uh'), entry(22570, 22730, ','),
  entry(22730, 22890, ' at'), entry(22890, 23140, ' the'), entry(23140, 23390, ' end'),
  entry(26390, 26600, ' Thanks'), entry(26600, 26900, ' for'), entry(26900, 27690, ' watching'), entry(27690, 28000, '.'),
])

test('countCollapsedWords finds runs of words whisper put at one instant', () => {
  assert.equal(countCollapsedWords(COLLAPSED), 8)
  assert.equal(countCollapsedWords(GOOD), 0)
  // A zero-length full stop, or one or two zero-length words, are normal.
  assert.equal(countCollapsedWords(json([entry(15000, 15000, '.'), entry(15000, 15000, ' Okay'), entry(15000, 15660, ' we')])), 0)
  assert.equal(countCollapsedWords('not json'), 0)
})

function fakeWhisper(outputs) {
  const calls = []
  const files = new Map()
  const run = async (binary, args) => {
    calls.push(args)
    const outBase = args[args.indexOf('-of') + 1]
    files.set(`${outBase}.json`, outputs[calls.length - 1])
  }
  const readFile = async (filePath) => files.get(filePath)
  return { calls, run, readFile }
}

const BASE_ARGS = ['-m', 'ggml-base.bin', '-f', 'timeline.wav', '-l', 'auto', '-oj', '-ml', '1', '-pp', '-np', '-t', '4']

test('collapsed word timings are transcribed again without the prompt, and the better result wins', async () => {
  const whisper = fakeWhisper([COLLAPSED, GOOD])
  const result = await runWhisperTranscription({
    binaryPath: 'whisper-cli.exe', baseArgs: BASE_ARGS, outBase: 'C:/tmp/timeline-out',
    vocabularyHint: 'Export E2E r2, Timeline 1.', run: whisper.run, readFile: whisper.readFile,
  })
  assert.equal(whisper.calls.length, 2)
  assert.ok(whisper.calls[0].includes('--prompt'))
  assert.ok(!whisper.calls[1].includes('--prompt'), 'the retry drops the vocabulary prompt')
  assert.deepEqual(whisper.calls[1].slice(-2), ['-mc', '0'])
  assert.equal(result.retried, true)
  assert.equal(result.collapsedWords, 0)
  const thanks = result.parsed.words.find((word) => word.text === 'Thanks')
  assert.equal(thanks.start, 26.39, 'the last line is timed where it is spoken, not at the window end')
  assert.ok(result.parsed.words.every((word) => word.start < 28))
})

test('a clean first pass runs whisper once; a retry that is no better keeps the first result', async () => {
  const clean = fakeWhisper([GOOD])
  const once = await runWhisperTranscription({ binaryPath: 'w', baseArgs: BASE_ARGS, outBase: 'o', vocabularyHint: 'Hint.', run: clean.run, readFile: clean.readFile })
  assert.equal(clean.calls.length, 1)
  assert.equal(once.retried, false)

  const stuck = fakeWhisper([COLLAPSED, COLLAPSED])
  const kept = await runWhisperTranscription({ binaryPath: 'w', baseArgs: BASE_ARGS, outBase: 'o', vocabularyHint: 'Hint.', run: stuck.run, readFile: stuck.readFile })
  assert.equal(stuck.calls.length, 2)
  assert.equal(kept.collapsedWords, 8)
  assert.equal(kept.parsed.words.find((word) => word.text === 'Thanks').start, 30)

  const failing = fakeWhisper([COLLAPSED])
  const failingRun = async (binary, args) => {
    if (args.includes('-mc')) throw new Error('whisper-cli exited with code 1')
    return failing.run(binary, args)
  }
  const fallback = await runWhisperTranscription({ binaryPath: 'w', baseArgs: BASE_ARGS, outBase: 'o', run: failingRun, readFile: failing.readFile })
  assert.equal(fallback.collapsedWords, 8, 'a failed retry never fails the transcription')
})
