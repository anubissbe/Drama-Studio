// Regressions from the Motion Studio end-to-end run (round 1). Each block
// names the failure it pins.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { RECIPE_BY_ID, buildInventory, guessRole, normalizeBrief, normalizeEditPlan, normalizeMotionData, quickAssemble } from './contracts.mjs'
import { editPlanToSteps, keepsCameraSound } from './editPlanToSteps.mjs'
import { runMotionSteps } from './runMotionSteps.mjs'
import { findDeadAir, reviewRenderedCut } from './renderedReview.mjs'
import { FIELD_BASE_CLASS, ROLE_SELECT_CLASS } from './motionUi.mjs'
import { editSourceOf, pickActiveProductionId, removeProduction, restoreProduction, revisionStrategy, watchChatModel } from './productions.mjs'
import { GENERATE_PROMPT_EVENT, generatePromptFromDetail, offerGeneratePrompt, takeGeneratePrompt } from '../generatePromptHandoff.mjs'
import { dragMayCarryPack } from '../packImportPlan.mjs'

const WORKSPACE = readFileSync(new URL('../../components/MotionStudioWorkspace.jsx', import.meta.url), 'utf8')
const APP = readFileSync(new URL('../../App.jsx', import.meta.url), 'utf8')
const GENERATE = readFileSync(new URL('../../components/GenerateWorkspace.jsx', import.meta.url), 'utf8')

const widthClasses = (className) => className.split(/\s+/).filter((name) => /^w-/.test(name))

// ---- Elements list: the role dropdown took the whole row (name 0 px wide)

test('Elements role dropdown has one narrow width and does not grow', () => {
  assert.deepEqual(widthClasses(FIELD_BASE_CLASS), [])
  assert.deepEqual(widthClasses(ROLE_SELECT_CLASS), ['w-28'])
  assert.ok(ROLE_SELECT_CLASS.split(/\s+/).includes('shrink-0'))
  assert.match(WORKSPACE, /<select className=\{ROLE_SELECT_CLASS\}/)
  // No field may stack a second width on top of the full-width field class.
  assert.doesNotMatch(WORKSPACE, /\$\{field\}\s+w-/)
})

// ---- Captions were promised but never placed

const fakeRun = ({ transcribe = 'done', generate = 'done' } = {}) => {
  const calls = []
  let polls = 0
  const run = async (action, payload = {}) => {
    calls.push({ action, payload })
    switch (action) {
      case 'create_project_checkpoint': return { checkpointId: 'cp' }
      case 'create_timeline': return { timeline: { id: 'tl-new' } }
      case 'add_track': return { track: { id: `tr-${calls.length}` } }
      case 'add_asset_to_timeline':
      case 'add_text_clip': return { clip: { id: `c-${calls.length}` } }
      case 'transcribe_captions': return { success: true, jobId: 'job-t' }
      case 'generate_captions': return { success: true, jobId: 'job-g' }
      case 'get_caption_status': {
        polls += 1
        const wanted = payload.jobId === 'job-t' ? transcribe : generate
        // Running once, then the end state.
        return { job: { id: payload.jobId, status: polls % 2 ? 'running' : wanted, error: wanted === 'error' ? 'No speech found.' : '' } }
      }
      default: return { success: true }
    }
  }
  return { run, calls }
}

const explainer = RECIPE_BY_ID.explainer
const explainerInventory = buildInventory([
  { id: 'cam', name: 'talking.mp4', type: 'video', duration: 27.9 },
  { id: 'still', name: 'diagram.png', type: 'image' },
  { id: 'vo', name: 'speech.wav', type: 'audio', duration: 27.9095 },
  { id: 'song', name: 'music_120bpm.wav', type: 'audio', duration: 30 },
])
const explainerBrief = normalizeBrief({ topic: 'Phone tips' }, explainer)
const explainerPlan = normalizeEditPlan(quickAssemble(explainerInventory, explainerBrief, explainer), explainerInventory, explainerBrief)

test('the captions step transcribes the new timeline and then places the captions', async () => {
  assert.equal(explainerPlan.captions, true)
  const built = editPlanToSteps(explainerPlan)
  const { run, calls } = fakeRun()
  const result = await runMotionSteps(built, { run, findMainTrackId: () => 'v1', sleep: async () => {} })
  const order = calls.map((call) => call.action).filter((action) => /caption/.test(action))
  assert.deepEqual(order.filter((action) => action !== 'get_caption_status'), ['transcribe_captions', 'generate_captions'])
  // It waits for the transcription to finish before placing.
  const transcribeAt = order.indexOf('transcribe_captions')
  const generateAt = order.indexOf('generate_captions')
  assert.ok(order.slice(transcribeAt, generateAt).filter((action) => action === 'get_caption_status').length >= 2)
  assert.equal(calls.find((call) => call.action === 'generate_captions').payload.previewOnly, false)
  assert.deepEqual(result.skipped, [])
})

test('a failed transcription is reported as a skipped step with its reason', async () => {
  const built = editPlanToSteps(explainerPlan)
  const { run, calls } = fakeRun({ transcribe: 'error' })
  const result = await runMotionSteps(built, { run, findMainTrackId: () => 'v1', sleep: async () => {} })
  assert.ok(!calls.some((call) => call.action === 'generate_captions'))
  assert.deepEqual(result.skipped, [{ op: 'captions', reason: 'No speech found.' }])
})

test('captions are not placed when another timeline was opened meanwhile', async () => {
  const built = editPlanToSteps(explainerPlan)
  const { run, calls } = fakeRun()
  const result = await runMotionSteps(built, { run, findMainTrackId: () => 'v1', sleep: async () => {}, isCurrentTimeline: () => false })
  assert.ok(!calls.some((call) => call.action === 'transcribe_captions'))
  assert.equal(result.skipped[0].op, 'captions')
})

test('agents (MCP) get the caption job back instead of waiting past the bridge timeout', async () => {
  const built = editPlanToSteps(explainerPlan)
  const { run, calls } = fakeRun()
  const result = await runMotionSteps(built, { run, findMainTrackId: () => 'v1', waitForCaptions: false })
  assert.ok(!calls.some((call) => call.action === 'generate_captions'))
  assert.equal(result.pending[0].jobId, 'job-t')
  assert.match(readFileSync(new URL('../../services/mcpMotion.js', import.meta.url), 'utf8'), /waitForCaptions: false/)
})

// ---- Camera sound of the footage under the voice and the song

const mainVideoSteps = (built) => built.steps.filter((step) => step.op === 'placeClip' && step.track === 'main' && step.inSeconds !== undefined)

test('with a voice-over the footage is placed without its own sound', async () => {
  assert.equal(keepsCameraSound(explainerPlan), false)
  const built = editPlanToSteps(explainerPlan)
  assert.ok(mainVideoSteps(built).length > 0)
  for (const step of mainVideoSteps(built)) assert.equal(step.audio, false)
  const { run, calls } = fakeRun()
  await runMotionSteps(built, { run, findMainTrackId: () => 'v1', sleep: async () => {} })
  const placed = calls.filter((call) => call.action === 'add_asset_to_timeline' && call.payload.assetId === 'cam')
  assert.ok(placed.length > 0)
  for (const call of placed) assert.equal(call.payload.includeAudio, false)
})

test('a music video plays only the song', () => {
  const recipe = RECIPE_BY_ID['music-video']
  const inv = buildInventory([
    { id: 'cam', name: 'talking.mp4', type: 'video', duration: 27.9 },
    { id: 'song', name: 'music_120bpm.wav', type: 'audio', duration: 30 },
  ])
  const brief = normalizeBrief({}, recipe)
  const plan = normalizeEditPlan(quickAssemble(inv, brief, recipe), inv, brief)
  for (const step of mainVideoSteps(editPlanToSteps(plan))) assert.equal(step.audio, false)
})

test('a talking head without a voice file keeps the speaker sound, music or not', () => {
  const recipe = RECIPE_BY_ID['talking-head']
  const inv = buildInventory([
    { id: 'cam', name: 'talking.mp4', type: 'video', duration: 27.9 },
    { id: 'song', name: 'music_120bpm.wav', type: 'audio', duration: 30 },
  ])
  const brief = normalizeBrief({}, recipe)
  const plan = normalizeEditPlan(quickAssemble(inv, brief, recipe), inv, brief)
  assert.equal(plan.speakerSpine, true)
  for (const step of mainVideoSteps(editPlanToSteps(plan))) assert.equal(step.audio, undefined)
  // An AI-written talking-head edit (no speakerSpine flag) keeps it through the recipe.
  const aiPlan = { ...plan, speakerSpine: false }
  for (const step of mainVideoSteps(editPlanToSteps(aiPlan, { footageSpine: true }))) assert.equal(step.audio, undefined)
  // Plain footage with nothing else to hear keeps its sound too.
  assert.equal(keepsCameraSound({ voice: [], music: null }), true)
})

// ---- Tighter / calmer replaced an approved storyboard edit

test('revisions keep an approved storyboard edit, or ask first without AI', () => {
  const storyboard = { plan: { scenes: [{}] }, edit: { cuts: [] }, editSource: 'plan' }
  assert.equal(revisionStrategy(storyboard, { hasModel: true }), 'ai')
  assert.equal(revisionStrategy(storyboard, { hasModel: false }), 'confirm')
  assert.equal(revisionStrategy({ plan: null, edit: {}, editSource: 'quick' }, { hasModel: true }), 'quick')
  assert.equal(revisionStrategy({ plan: { scenes: [] }, edit: {}, editSource: 'quick' }, { hasModel: true }), 'quick')
  // Older productions without editSource but with a plan count as storyboard edits.
  assert.equal(editSourceOf({ plan: { scenes: [] }, edit: {} }), 'plan')
  // editSource survives a save (setMotionData normalizes).
  const saved = normalizeMotionData({ productions: [{ id: 'mp-abcd-1', recipeId: 'talking-head', editSource: 'plan' }, { id: 'mp-abcd-2', recipeId: 'talking-head', editSource: 'bogus' }] })
  assert.equal(saved.productions[0].editSource, 'plan')
  assert.equal(saved.productions[1].editSource, undefined)
  assert.match(WORKSPACE, /revisionStrategy\(production, \{ hasModel \}\)/)
})

// ---- Make it in Generate dropped the shot description

test('a prompt sent to Generate waits until Generate takes it', () => {
  assert.equal(generatePromptFromDetail({ prompt: '  a close-up of a phone screen  ' }), 'a close-up of a phone screen')
  assert.equal(offerGeneratePrompt({ source: 'idea-pad' }), false)
  assert.equal(takeGeneratePrompt(), null)
  const target = new EventTarget()
  const heard = []
  target.addEventListener(GENERATE_PROMPT_EVENT, (event) => heard.push(event.detail.prompt))
  assert.equal(offerGeneratePrompt({ source: 'motion-studio', prompt: 'a close-up of a phone screen showing the grid setting' }, target), true)
  assert.deepEqual(heard, ['a close-up of a phone screen showing the grid setting'])
  assert.equal(takeGeneratePrompt().prompt, 'a close-up of a phone screen showing the grid setting')
  assert.equal(takeGeneratePrompt(), null)
  // Wired: App hands the prompt over; Generate takes it on mount and on the event.
  assert.match(APP, /offerGeneratePrompt\(event\?\.detail/)
  assert.match(GENERATE, /takeGeneratePrompt\(\)/)
  assert.match(GENERATE, /addEventListener\(GENERATE_PROMPT_EVENT/)
})

// ---- A .dspack dropped on a tab without a drop zone did nothing

test('a drag with an untyped file (a .dspack on Windows) may carry a pack', () => {
  assert.ok(dragMayCarryPack({ items: [{ kind: 'file', type: '' }] }))
  assert.ok(dragMayCarryPack({ items: [{ kind: 'file', type: 'application/x-zip-compressed' }] }))
  assert.ok(!dragMayCarryPack({ items: [{ kind: 'file', type: 'video/mp4' }] }))
  assert.ok(!dragMayCarryPack({ items: [{ kind: 'string', type: '' }] }))
})

// ---- Deleting a production had no undo

test('a deleted production can be put back where it was', () => {
  const list = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
  const { productions, removed } = removeProduction(list, 'b')
  assert.deepEqual(productions.map((item) => item.id), ['a', 'c'])
  assert.deepEqual(restoreProduction(productions, removed).map((item) => item.id), ['a', 'b', 'c'])
  assert.equal(removeProduction(list, 'zz').removed, null)
  // Not twice.
  assert.deepEqual(restoreProduction(list, removed).map((item) => item.id), ['a', 'b', 'c'])
  assert.match(WORKSPACE, /data-testid="motion-undo-remove"/)
})

// ---- AI model chosen in Settings was not picked up

test('the AI model is read again when Settings changes it', async () => {
  const target = new EventTarget()
  let model = { model: '' }
  const seen = []
  const stop = watchChatModel({ target, eventName: 'changed', load: async () => model, onModel: (value) => seen.push(value.model) })
  await new Promise((resolve) => setTimeout(resolve, 0))
  model = { model: 'fake-planner' }
  target.dispatchEvent(new Event('changed'))
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(seen, ['', 'fake-planner'])
  stop()
  target.dispatchEvent(new Event('changed'))
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(seen.length, 2)
  assert.match(WORKSPACE, /eventName: CHAT_BACKEND_CHANGED_EVENT/)
})

// ---- Switching tabs forgot the open production

test('coming back to Motion Studio opens the production that was open', () => {
  const list = [{ id: 'explainer' }, { id: 'talking-head' }]
  assert.equal(pickActiveProductionId(list, 'talking-head'), 'talking-head')
  assert.equal(pickActiveProductionId(list, 'gone'), 'explainer')
  assert.equal(pickActiveProductionId([], 'gone'), null)
  assert.match(WORKSPACE, /pickActiveProductionId\(productions, lastActiveByProject\.get\(projectKey\)\)/)
})

// ---- Voice files with underscores were guessed as music

test('audio roles are guessed across underscores and dashes', () => {
  assert.equal(guessRole({ type: 'audio', name: 'speech_offset_1p7s.wav' }), 'voice')
  assert.equal(guessRole({ type: 'audio', name: 'speech.wav' }), 'voice')
  assert.equal(guessRole({ type: 'audio', name: 'my_vo-take2.wav' }), 'voice')
  assert.equal(guessRole({ type: 'audio', name: 'door_whoosh_01.wav' }), 'sfx')
  assert.equal(guessRole({ type: 'audio', name: 'music_120bpm.wav' }), 'music')
  // Not inside other words.
  assert.equal(guessRole({ type: 'audio', name: 'voxel_theme.wav' }), 'music')
})

// ---- Podcast to clips ignored speaker footage 0.01 s shorter than the audio

test('speaker footage a few ms shorter than the voice still plays in sync', () => {
  const recipe = RECIPE_BY_ID['podcast-to-clips']
  const inv = buildInventory([
    { id: 'cam', name: 'talking.mp4', type: 'video', duration: 27.9 },
    { id: 'vo', name: 'speech.wav', type: 'audio', duration: 27.9095 },
    { id: 'still', name: 'cover.png', type: 'image' },
  ])
  const brief = normalizeBrief({}, recipe)
  const plan = normalizeEditPlan(quickAssemble(inv, brief, recipe), inv, brief)
  assert.ok(plan.cuts.length >= 1)
  plan.voice.forEach((cue, index) => {
    assert.equal(plan.cuts[index].assetId, 'cam')
    assert.equal(plan.cuts[index].inSeconds, cue.inSeconds)
  })
  // And the camera's own copy of the speech is not laid under the voice again.
  for (const step of mainVideoSteps(editPlanToSteps(plan))) assert.equal(step.audio, false)
})

// ---- Dead air at the end of the program was cut short

test('silence after the mixed sound ends counts up to the end of the program', () => {
  const W = 0.1
  // 30 s of sound, then the WAV stops at 72 s (42 s of silence), program runs to 75 s.
  const rms = [...Array(300).fill(0.3), ...Array(420).fill(0)]
  assert.deepEqual(findDeadAir(rms, { windowSeconds: W, duration: 75 }), [{ start: 30, end: 75 }])
  assert.deepEqual(findDeadAir(rms, { windowSeconds: W }), [{ start: 30, end: 72 }])
  const findings = reviewRenderedCut({ duration: 75, audio: { rms, windowSeconds: W, integratedLufs: -14 }, frames: { luma: Array(150).fill(0.4), stepSeconds: 0.5 } })
  assert.deepEqual(findings.find((finding) => finding.id === 'dead-air').spans, [{ start: 30, end: 75 }])
  // A WAV that ends with the program is unchanged.
  assert.deepEqual(findDeadAir([...Array(300).fill(0.3), ...Array(150).fill(0)], { windowSeconds: W, duration: 45 }), [{ start: 30, end: 45 }])
})
