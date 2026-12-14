// E2E round 2: Prepare Timing without Qwen ASR stopped at the setup check,
// yet the sidebar said the job "failed inside ComfyUI" and pointed at the
// node graph. Nothing was queued; the hint must point at Workflow Setup.
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildGenerationErrorTroubleshootingHints, isSetupPrecheckError } from './generationErrorHints.mjs'
import { buildMissingSetupMessage } from './musicVideoSetupNotice.mjs'

const summary = 'Caption Transcription (Qwen ASR) (3 nodes)'

test('setup pre-check errors never claim a ComfyUI failure', () => {
  for (const text of [
    `Cannot queue Lyric timing. Missing dependencies: ${summary}.`,
    buildMissingSetupMessage('Lyric timing', summary),
  ]) {
    assert.equal(isSetupPrecheckError(text), true, text)
    const hints = buildGenerationErrorTroubleshootingHints(text)
    assert.ok(hints.length > 0)
    for (const hint of hints) {
      assert.doesNotMatch(hint, /failed inside ComfyUI|caption_qwen_asr_transcription\.json|node class/i)
    }
    assert.match(hints.join(' '), /Workflow Setup/)
  }
})

test('a real Qwen ASR run failure keeps its ComfyUI debugging hints', () => {
  const hints = buildGenerationErrorTroubleshootingHints('UnifiedASRTranscribeNode: check_model_inputs() missing 1 required positional argument')
  assert.equal(isSetupPrecheckError('UnifiedASRTranscribeNode failed'), false)
  assert.match(hints.join(' '), /failed inside ComfyUI/)
  assert.match(hints.join(' '), /transformers compatibility/)
  assert.deepEqual(buildGenerationErrorTroubleshootingHints(''), [])
})
