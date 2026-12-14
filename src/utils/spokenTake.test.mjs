// Is a dub take usable? Silence, a near-empty take and a runaway take (the
// engine babbling "Bien, bien, bien…" for 46 s on "Bienvenidos al estudio.")
// are bad takes; the per-line max_new_tokens keeps a runaway from running
// to the engine's 2048 frames (164 s). Values from the E2E round 2 run.
import test from 'node:test'
import assert from 'node:assert/strict'
import { QWEN3_TTS_FRAMES_PER_SECOND, maxTakeSeconds, silentTakeMessage, takeMaxNewTokens, takeProblem } from './spokenTake.mjs'

test('the E2E babble takes are runaways, normal takes are fine', () => {
  const line1 = { text: 'Bienvenidos al estudio.', slotSeconds: 1.6 }
  assert.equal(takeProblem({ peak: 0.5, durationSeconds: 46.1, ...line1 }), 'runaway')
  assert.equal(takeProblem({ peak: 0.5, durationSeconds: 163.6, text: 'Gracias por ver.', slotSeconds: 0.8 }), 'runaway')
  assert.equal(takeProblem({ peak: 0.5, durationSeconds: 1.9, ...line1 }), null)
  assert.equal(takeProblem({ peak: 0.5, durationSeconds: 3.4, ...line1 }), null, 'a slow but real take is kept')
  // A long line read slowly is not a runaway.
  const long = 'Y al final exportaremos el video terminado con todos los cambios que hicimos hoy.'
  assert.equal(takeProblem({ peak: 0.5, durationSeconds: 9, text: long, slotSeconds: 4 }), null)
})

test('silent and near-empty takes are bad, unknown measurements are not held against a take', () => {
  assert.equal(takeProblem({ peak: 10 ** (-74.7 / 20), durationSeconds: 0.288, text: 'editor.', slotSeconds: 0.5 }), 'silent')
  assert.equal(takeProblem({ peak: 0.4, durationSeconds: 0.16, text: 'Bienvenidos.', slotSeconds: 1 }), 'too-short')
  assert.equal(takeProblem({ peak: 0.4, durationSeconds: 0.4, text: 'Sí.', slotSeconds: 0.5 }), null)
  assert.equal(takeProblem({ peak: null, durationSeconds: null, text: 'Hola' }), null)
})

test('each take is capped a little above its runaway limit, far below 2048 frames', () => {
  const line = { text: 'Bienvenidos al estudio.', slotSeconds: 1.6 }
  const tokens = takeMaxNewTokens(line)
  assert.ok(tokens < 2048 / 10, `${tokens}`)
  assert.ok(tokens / QWEN3_TTS_FRAMES_PER_SECOND > maxTakeSeconds(line), 'a capped babble is still long enough to be caught')
  assert.equal(takeMaxNewTokens({ text: 'x'.repeat(5000), slotSeconds: 600 }), 2048)
})

test('the silence message blames the install only when no line was spoken yet', () => {
  assert.match(silentTakeMessage({ lineNumber: 1 }), /Shared Runtime.*Repair TTS-Audio-Suite/s)
  const after = silentTakeMessage({ lineNumber: 3, engineWorked: true })
  assert.doesNotMatch(after, /Shared Runtime|not installed|reinstall/)
})

test('one-word lines still get the Qwen3 engine minimum of 64 new tokens', async () => {
  const { takeMaxNewTokens, QWEN3_TTS_MIN_NEW_TOKENS } = await import('./spokenTake.mjs')
  assert.equal(QWEN3_TTS_MIN_NEW_TOKENS, 64)
  for (const text of ['Yes.', 'No', 'Hi!', 'Okay']) {
    assert.ok(takeMaxNewTokens({ text, slotSeconds: 0.4 }) >= 64, `${text} gets at least 64`)
  }
})
