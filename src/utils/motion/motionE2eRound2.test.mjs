// Regressions from the Motion Studio end-to-end run (round 2). Each block
// names the failure it pins.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { RECIPE_BY_ID, buildInventory, normalizeBrief, normalizeEditPlan, quickAssemble } from './contracts.mjs'
import { reviewEditPlan } from './review.mjs'
import { editPlanToSteps } from './editPlanToSteps.mjs'
import { runMotionSteps } from './runMotionSteps.mjs'
import { findBlackRuns, hasPictureAt, isCaptionOverlay } from './renderedReview.mjs'
import { cutCheckFor, revisionNoteKind, revisionStrategy } from './productions.mjs'
import { fitCuesToDuration } from '../captionCueFit.mjs'

const WORKSPACE = readFileSync(new URL('../../components/MotionStudioWorkspace.jsx', import.meta.url), 'utf8')
const RUNNER = readFileSync(new URL('../../services/motion/renderedReviewRunner.js', import.meta.url), 'utf8')
const MCP_CAPTIONS = readFileSync(new URL('../../services/mcpCaptions.js', import.meta.url), 'utf8')

const inventory = buildInventory([
  { id: 'cam', name: 'talking.mp4', type: 'video', duration: 27.9 },
  { id: 'cuts', name: 'cuts_3.mp4', type: 'video', duration: 9 },
  { id: 'still', name: 'still.png', type: 'image' },
  { id: 'vo', name: 'speech.wav', type: 'audio', duration: 27.9 },
  { id: 'song', name: 'music_120bpm.wav', type: 'audio', duration: 30 },
])
const planFor = (recipeId, answers = {}) => {
  const recipe = RECIPE_BY_ID[recipeId]
  const brief = normalizeBrief({ ...recipe.defaults, ...answers }, recipe)
  return { recipe, brief, plan: normalizeEditPlan(quickAssemble(inventory, brief, recipe), inventory, brief) }
}

// ---- Pack recipe production crashed Motion Studio ('reading targetSeconds')

test('reviewing an edit while its recipe is unknown (pack still loading or removed) does not throw', () => {
  const { plan } = planFor('social-short')
  assert.doesNotThrow(() => reviewEditPlan(plan, { brief: null, recipe: null }))
  assert.ok(Array.isArray(reviewEditPlan(plan, { brief: null, recipe: null })))
  assert.doesNotThrow(() => reviewEditPlan(plan, {}))
})

test('the workspace waits for pack recipes before it decides a recipe is missing', () => {
  assert.match(WORKSPACE, /editPlan && recipe \? reviewEditPlan/)
  assert.match(WORKSPACE, /!recipe && !packsLoaded/)
})

// ---- Black-frame check was blind under the full-length captions clip

test('a captions clip alone is not picture; footage or a title is', () => {
  const videoTrack = { id: 'v2', type: 'video' }
  const captionsTrack = { id: 'v3', type: 'video', role: 'captions' }
  assert.equal(hasPictureAt([{ clip: { id: 'cap', type: 'captions' }, track: videoTrack }]), false)
  assert.equal(hasPictureAt([{ clip: { id: 'cap', type: 'video', metadata: { captionScope: 'timeline' } }, track: videoTrack }]), false)
  assert.equal(hasPictureAt([{ clip: { id: 'cap', type: 'text' }, track: captionsTrack }]), false)
  assert.equal(hasPictureAt([
    { clip: { id: 'cap', type: 'captions' }, track: videoTrack },
    { clip: { id: 'shot', type: 'video' }, track: { id: 'v1', type: 'video' } },
  ]), true)
  assert.equal(hasPictureAt([{ clip: { id: 'title', type: 'text' }, track: videoTrack }]), true)
  assert.equal(hasPictureAt([{ clip: { id: 'vo', type: 'audio' }, track: { id: 'a1', type: 'audio' } }]), false)
  assert.equal(isCaptionOverlay({ type: 'captions' }), true)
  // A 3.6 s gap under captions now counts as black and is reported.
  const luma = Array.from({ length: 30 }, (_, i) => (i >= 11 && i < 18 ? 0 : 0.4))
  assert.equal(findBlackRuns(luma, { stepSeconds: 0.5 }).length, 1)
  assert.match(RUNNER, /hasPictureAt\(/)
  assert.doesNotMatch(RUNNER, /\.some\(\(\{ track \}\) => track\?\.type === 'video'\)/)
})

// ---- Podcast: captions ran 1.35 s past the end of the cut

test('timeline cues that run past the program are pulled back inside it', () => {
  const cues = [
    { id: 'a', start: 20.1, end: 22.4, text: 'so that is the' },
    { id: 'b', start: 26.18, end: 27.17, text: 'finished video.' },
    { id: 'c', start: 28.6, end: 29.25, text: 'Thanks for watching.' },
  ]
  const fitted = fitCuesToDuration(cues, 27.9)
  assert.ok(Math.max(...fitted.map((cue) => cue.end)) <= 27.9)
  assert.deepEqual(fitted.map((cue) => cue.text), cues.map((cue) => cue.text))
  assert.deepEqual(fitted[0], cues[0])
  assert.deepEqual(fitted[1], cues[1])
  assert.equal(fitted[2].end, 27.9)
  assert.ok(Math.abs((fitted[2].end - fitted[2].start) - 0.65) < 1e-6)
  for (let i = 1; i < fitted.length; i += 1) assert.ok(fitted[i].start >= fitted[i - 1].end - 1e-6)
  // A tail that overlaps the cue before it moves that cue too.
  const pushed = fitCuesToDuration([{ start: 9, end: 10.5 }, { start: 10.5, end: 12 }], 10)
  assert.deepEqual(pushed, [{ start: 7, end: 8.5 }, { start: 8.5, end: 10 }])
  // Cues that fit, or an unknown length, are left alone.
  assert.equal(fitCuesToDuration(cues, 30), cues)
  assert.equal(fitCuesToDuration(cues, 0), cues)
  assert.match(MCP_CAPTIONS, /scope === 'timeline' \? fitCuesToDuration\(ordered, audioDuration\)/)
})

// ---- Quick assemble dropped the call to action / release line

test('Social short ends on the call to action the brief asks for', () => {
  const { plan, recipe, brief } = planFor('social-short', { topic: 'The one setting nobody uses', mustInclude: 'Follow for more' })
  const card = plan.overlays.find((overlay) => overlay.text === 'Follow for more')
  assert.ok(card, 'the end card is placed')
  assert.ok(Math.abs(card.startSeconds + card.seconds - plan.totalSeconds) < 0.05)
  assert.ok(plan.overlays.find((overlay) => overlay.text.startsWith('The one setting')).startSeconds === 0)
  // Left empty, the optional question adds nothing and does not nag.
  const empty = planFor('social-short', { topic: 'Hook' })
  assert.equal(empty.plan.overlays.length, 1)
  assert.ok(!reviewEditPlan(empty.plan, { brief: empty.brief, recipe }).some((f) => f.id === 'no-cta'))
  assert.ok(!reviewEditPlan(plan, { brief, recipe }).some((f) => f.id === 'no-cta'))
})

test('Cinematic teaser reveals the title, then the release line, without overlap', () => {
  const { plan } = planFor('cinematic-teaser', { topic: 'The Long Night', mustInclude: 'Coming this winter' })
  const title = plan.overlays.find((overlay) => overlay.text === 'The Long Night')
  const line = plan.overlays.find((overlay) => overlay.text === 'Coming this winter')
  assert.ok(title && line)
  assert.ok(title.startSeconds + title.seconds <= line.startSeconds + 1e-6)
  assert.ok(Math.abs(line.startSeconds + line.seconds - plan.totalSeconds) < 0.05)
})

test('Product ad still asks for its required call to action', () => {
  const recipe = RECIPE_BY_ID['product-ad']
  const { plan, brief } = planFor('product-ad', { topic: 'Mug' })
  assert.ok(reviewEditPlan(plan, { brief, recipe }).some((f) => f.id === 'no-cta'))
})

// ---- Cut-check results of the previous build stayed on a rebuilt timeline

test('cut-check results belong to the timeline they were made on', () => {
  const done = { status: 'done', productionId: 'p1', timelineId: 'tl-1', findings: [{ id: 'dead-air' }], progress: null, error: '' }
  assert.equal(cutCheckFor(done, { id: 'p1', applied: { timelineId: 'tl-1' } }), done)
  assert.equal(cutCheckFor(done, { id: 'p1', applied: { timelineId: 'tl-2' } }).status, 'idle')
  assert.equal(cutCheckFor(done, { id: 'p2', applied: { timelineId: 'tl-1' } }).status, 'idle')
  assert.equal(cutCheckFor(null, null).status, 'idle')
  assert.match(WORKSPACE, /cutCheckFor\(cutCheck, production\)/)
})

test('the built banner names the timeline as it was really called', async () => {
  const { plan } = planFor('talking-head')
  const built = editPlanToSteps(plan)
  const run = async (action) => {
    switch (action) {
      case 'create_timeline': return { timeline: { id: 'tl-2', name: `${built.timelineName} (2)` } }
      case 'add_track': return { track: { id: 't' } }
      case 'add_asset_to_timeline':
      case 'add_text_clip': return { clip: { id: `c-${Math.random()}` } }
      case 'transcribe_captions': return { jobId: 'j' }
      case 'generate_captions': return { jobId: 'g' }
      case 'get_caption_status': return { job: { status: 'done' } }
      default: return { success: true }
    }
  }
  const result = await runMotionSteps(built, { run, findMainTrackId: () => 'v1', sleep: async () => {}, uniqueTimelineName: (name) => `${name} (2)` })
  assert.equal(result.timelineName, `${built.timelineName} (2)`)
  assert.match(WORKSPACE, /name: result\.timelineName \|\| built\.timelineName/)
})

// ---- The revision note promised a storyboard rebuild with no model set

test('with no AI model the revision note says the storyboard edit is replaced', () => {
  const storyboard = { plan: { scenes: [] }, editSource: 'plan' }
  assert.equal(revisionNoteKind(revisionStrategy(storyboard, { hasModel: false })), 'replace')
  assert.equal(revisionNoteKind(revisionStrategy(storyboard, { hasModel: true })), 'plan')
  assert.equal(revisionNoteKind(revisionStrategy({ editSource: 'quick' }, { hasModel: false })), 'quick')
  assert.match(WORKSPACE, /reviseNote === 'replace'/)
})
