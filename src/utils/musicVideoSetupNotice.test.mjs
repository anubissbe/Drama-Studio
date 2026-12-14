// Music Video Prepare Timing / Separate now and the Foley and Object Removal
// dialogs: a missing workflow is caught before anything is queued, the error
// shows next to the button with a way into Workflow Setup, and a click never
// leaves an uncaught rejection.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { LYRIC_TIMING_WORKFLOW_ID, buildMissingSetupMessage, musicVideoNoticeFor } from './musicVideoSetupNotice.mjs'
import { mentionsWorkflowSetup } from './workflowSetupLink.mjs'

const root = new URL('../../', import.meta.url)
const read = (rel) => fs.readFileSync(new URL(rel, root), 'utf8')

test('the missing-setup message names the pack and points at Workflow Setup', () => {
  const message = buildMissingSetupMessage('Lyric timing', 'Caption Transcription (Qwen ASR) (3 nodes)')
  assert.match(message, /^Lyric timing needs Caption Transcription \(Qwen ASR\) \(3 nodes\)\./)
  assert.equal(mentionsWorkflowSetup(message), true)
  assert.equal(mentionsWorkflowSetup(buildMissingSetupMessage('', '')), true)
})

test('notices are scoped to the step that raised them', () => {
  const notice = { scope: 'vocals', message: 'Vocal separation needs X.' }
  assert.equal(musicVideoNoticeFor(notice, 'vocals'), 'Vocal separation needs X.')
  assert.equal(musicVideoNoticeFor(notice, 'timing'), null)
  assert.equal(musicVideoNoticeFor(null, 'timing'), null)
})

test('lyric timing checks the Qwen ASR workflow that transcription actually queues', () => {
  const registry = read('src/config/workflowRegistry.js')
  assert.match(registry, new RegExp(`'${LYRIC_TIMING_WORKFLOW_ID}': getBundledWorkflowPath\\('caption_qwen_asr_transcription\\.json'\\)`))
  assert.match(read('src/services/captionComfyTranscription.js'), /caption_qwen_asr_transcription\.json/)
})

test('Prepare Timing checks dependencies before uploading, and the click swallows the rejection', () => {
  const src = read('src/components/GenerateWorkspace.jsx')
  const start = src.indexOf('const handleYoloMusicTranscribeSrt = useCallback')
  const handler = src.slice(start, src.indexOf('const handleYoloMusicPrepareTimingClick', start))
  const check = handler.indexOf('validateDependenciesForQueue([LYRIC_TIMING_WORKFLOW_ID]')
  const queue = handler.indexOf('await transcribeAsset(')
  assert.ok(check > 0 && queue > check, 'dependency check runs before transcribeAsset')
  assert.match(src, /const handleYoloMusicPrepareTimingClick = useCallback\(\(\) => \{\s*handleYoloMusicTranscribeSrt\(\)\.catch\(/)
  assert.doesNotMatch(src, /onClick=\{handleYoloMusicTranscribeSrt\}/)
  assert.match(src, /handleYoloMusicTranscribeSrt=\{handleYoloMusicPrepareTimingClick\}/)
  // Separate now reports next to its button too.
  assert.match(src, /'Vocal separation', \{\s*\/\/[^\n]*\n\s*onBlocked: \(summary\) => setYoloMusicSetupNotice\(\{ scope: 'vocals'/)
})

test('Music Video shows the notices next to their buttons', () => {
  const src = read('src/components/generate/MusicVideoEasyMode.jsx')
  assert.match(src, /musicVideoNoticeFor\(yoloMusicSetupNotice, 'timing'\)/)
  assert.match(src, /musicVideoNoticeFor\(yoloMusicSetupNotice, 'vocals'\)/)
  assert.match(src, /openWorkflowSetup\(\)/)
})

test('Foley and Object Removal setup errors offer Open Workflow Setup', () => {
  for (const [dialog, service] of [
    ['src/components/FoleyDialog.jsx', 'src/services/foley.js'],
    ['src/components/ObjectRemovalDialog.jsx', 'src/services/objectRemoval.js'],
  ]) {
    const src = read(dialog)
    assert.match(src, /mentionsWorkflowSetup\(error\)/, dialog)
    assert.match(src, /openWorkflowSetup\(\)/, dialog)
    assert.match(read(service), /Settings › Workflow Setup/, service)
  }
})
