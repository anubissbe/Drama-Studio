// Dub This Video around the job itself: the new Dub track is scrolled into
// view, a translation survives closing the wizard, the Translate button does
// not sit at "0%", and setup errors link to Workflow Setup.
import test from 'node:test'
import assert from 'node:assert/strict'
import { REVEAL_TIMELINE_TRACK_EVENT, requestTimelineTrackReveal, revealTrackScrollTop } from './timelineTrackReveal.mjs'
import { forgetDubTranslations, recallDubTranslation, rememberDubTranslation, translateButtonLabel } from './dubbingWizardState.mjs'
import { mentionsWorkflowSetup, openWorkflowSetup } from './workflowSetupLink.mjs'
import { OPEN_SETTINGS_EVENT } from './directGeneration.mjs'

const heights = { v1: 60, v2: 60, a1: 80, a2: 40, dub: 40 }
const geometry = {
  videoTracks: [{ id: 'v1' }, { id: 'v2' }],
  audioTracks: [{ id: 'a1' }, { id: 'a2' }, { id: 'dub' }],
  getTrackHeight: (track) => heights[track.id],
}

test('a track below the visible area is scrolled up to its bottom edge', () => {
  // v1 0-60, v2 60-120, spacer 120-140, a1 140-220, a2 220-260, dub 260-300
  assert.equal(revealTrackScrollTop({ trackId: 'dub', ...geometry, scrollTop: 0, clientHeight: 199 }), 101)
})

test('a visible track is left alone; one above the view is top-aligned', () => {
  assert.equal(revealTrackScrollTop({ trackId: 'v2', ...geometry, scrollTop: 0, clientHeight: 199 }), null)
  assert.equal(revealTrackScrollTop({ trackId: 'v2', ...geometry, scrollTop: 90, clientHeight: 199 }), 60)
  assert.equal(revealTrackScrollTop({ trackId: 'a1', ...geometry, scrollTop: 0, clientHeight: 50 }), 140, 'taller than the view: top')
  assert.equal(revealTrackScrollTop({ trackId: 'nope', ...geometry, scrollTop: 0, clientHeight: 199 }), null)
})

test('the reveal request is a window event with the track id', () => {
  const target = new EventTarget()
  const seen = []
  target.addEventListener(REVEAL_TIMELINE_TRACK_EVENT, (event) => seen.push(event.detail.trackId))
  assert.equal(requestTimelineTrackReveal('dub', target), true)
  assert.equal(requestTimelineTrackReveal('', target), false)
  assert.deepEqual(seen, ['dub'])
})

test('a wizard translation is kept for the session while the original captions are unchanged', () => {
  forgetDubTranslations()
  const original = [{ start: 1, end: 2, text: 'Hello' }]
  const spanish = { code: 'es', label: 'Spanish', cues: [{ start: 1, end: 2, text: 'Hola' }], sourceKey: 'original' }
  rememberDubTranslation('cap', original, spanish)
  assert.deepEqual(recallDubTranslation('cap', original), spanish)
  assert.equal(recallDubTranslation('other', original), null)
  assert.equal(recallDubTranslation('cap', [{ start: 1, end: 2, text: 'Hello there' }]), null, 'edited captions: translate again')
  assert.equal(recallDubTranslation('cap', original), null, 'the stale entry is dropped')
})

test('the Translate button shows line count until real progress arrives', () => {
  assert.equal(translateButtonLabel({ translating: false }), 'Translate')
  assert.equal(translateButtonLabel({ translating: true, done: 0, total: 8 }), 'Translating 8 lines…')
  assert.equal(translateButtonLabel({ translating: true, done: 4, total: 8 }), 'Translating… 50%')
  assert.equal(translateButtonLabel({ translating: true }), 'Translating…')
})

test('setup errors that mention Workflow Setup get a button that opens it', () => {
  assert.equal(mentionsWorkflowSetup('Text to Speech (Qwen3 TTS) is not fully installed in ComfyUI yet. Open Workflow Setup and use Install missing on Text to Speech (Qwen3 TTS), then dub again.'), true)
  assert.equal(mentionsWorkflowSetup('Studio clean-up needs the ComfyUI-MelBandRoFormer nodes and the MelBandRoformer_fp16 model. Open Workflow Setup and use Install missing on Vocal Extract (Mel-Band), or use Light, Medium or Strong.'), true)
  assert.equal(mentionsWorkflowSetup('Lost connection to ComfyUI while dubbing.'), false)
  const target = new EventTarget()
  const sections = []
  target.addEventListener(OPEN_SETTINGS_EVENT, (event) => sections.push(event.detail.section))
  assert.equal(openWorkflowSetup(target), true)
  assert.deepEqual(sections, ['workflow-setup'])
})
