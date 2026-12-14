import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MATURE_RECIPE_IDS,
  RECIPES,
  RECIPE_BY_ID,
  buildInventory,
  guessRole,
  normalizeBrief,
  normalizeEditPlan,
  normalizePlan,
  parseModelJson,
  quickAssemble,
  assetIdsToRefs,
  findRecipe,
  mergePackRecipes,
  normalizeMotionData,
  recipesForContent,
  refsToAssetIds,
  validateRecipe,
} from './contracts.mjs'
import { describeSteps, editPlanToSteps } from './editPlanToSteps.mjs'
import { reviewEditPlan } from './review.mjs'

const ASSETS = [
  { id: 'a-speaker', name: 'Interview take 2.mp4', type: 'video', duration: 42 },
  { id: 'a-broll', name: 'Street broll.mp4', type: 'video', duration: 12 },
  { id: 'a-photo', name: 'Poster.png', type: 'image' },
  { id: 'a-vo', name: 'Narration VO.wav', type: 'audio', duration: 20 },
  { id: 'a-song', name: 'Neon Rain.mp3', type: 'audio', settings: { duration: 30 } },
  { id: 'a-hit', name: 'impact sfx.wav', type: 'audio', duration: 1.2 },
  { id: 'a-text', name: 'Old title', type: 'text' },
]
const inventory = buildInventory(ASSETS)
const ref = (assetId) => inventory.find((item) => item.assetId === assetId).ref

test('recipes are complete and ids unique', () => {
  assert.equal(new Set(RECIPES.map((r) => r.id)).size, RECIPES.length)
  for (const recipe of RECIPES) {
    assert.ok(recipe.title && recipe.blurb && recipe.director)
    assert.ok(recipe.questions.length >= 2)
    assert.ok(['16:9', '9:16', '1:1'].includes(recipe.defaults.aspect))
  }
})

test('the 18+ recipe is offered only while mature content is on', () => {
  const general = recipesForContent().map((recipe) => recipe.id)
  assert.deepEqual(general, RECIPES.filter((recipe) => recipe.mature !== true).map((recipe) => recipe.id))
  assert.ok(!general.includes('adult-drama'))
  assert.deepEqual(recipesForContent({ mature: false }), recipesForContent())

  const mature = recipesForContent({ mature: true }).map((recipe) => recipe.id)
  assert.deepEqual(mature, RECIPES.map((recipe) => recipe.id))
  assert.deepEqual([...MATURE_RECIPE_IDS], ['adult-drama'])

  // A production made with it keeps resolving after the setting goes off.
  const recipe = RECIPE_BY_ID['adult-drama']
  assert.equal(recipe.mature, true)
  assert.match(recipe.director, /adult/i)
  assert.match(recipe.director, /never imply anyone is a minor/)
  assert.match(recipe.title, /\(18\+\)/)
})

test('inventory: media only, short refs, roles guessed from type and name', () => {
  assert.equal(inventory.length, 6, 'text items are left out')
  assert.deepEqual(inventory.map((item) => item.ref), ['e1', 'e2', 'e3', 'e4', 'e5', 'e6'])
  assert.deepEqual(inventory.map((item) => item.role), ['footage', 'footage', 'image', 'voice', 'music', 'sfx'])
  assert.equal(inventory[4].durationSeconds, 30, 'duration read from settings too')
  assert.equal(guessRole({ type: 'audio', name: 'theme.mp3' }), 'music')
  assert.equal(buildInventory(ASSETS, { 'a-song': 'voice' })[4].role, 'voice', 'the user can override a role')
})

test('parseModelJson reads fenced or plain JSON and explains failures', () => {
  assert.deepEqual(parseModelJson('Here you go:\n```json\n{"a":1}\n```'), { a: 1 })
  assert.deepEqual(parseModelJson('{"b":2} thanks'), { b: 2 })
  assert.throws(() => parseModelJson('no json here'), /did not return a plan/)
  assert.throws(() => parseModelJson('{"broken": }'), /could not be read/)
})

test('normalizeBrief clamps and falls back to recipe defaults', () => {
  const recipe = RECIPE_BY_ID['social-short']
  assert.deepEqual(normalizeBrief({ topic: '  The hook ', targetSeconds: '2000', aspect: '4:3' }, recipe), {
    topic: 'The hook', audience: '', tone: '', mustInclude: '', aspect: '9:16', targetSeconds: 900, pace: 'energetic',
  })
})

test('normalizePlan keeps only real elements and reports the rest', () => {
  const plan = normalizePlan({
    title: 'Rain', scenes: [
      { title: 'Open', seconds: 6, overlay: 'City in the rain', shots: [{ ref: ref('a-broll') }, { ref: 'e99' }, { need: 'aerial shot of the bridge' }] },
      { title: 'Empty', shots: [] },
    ],
  }, inventory)
  assert.equal(plan.scenes.length, 1)
  assert.deepEqual(plan.scenes[0].shots, [{ ref: 'e2', note: '' }, { ref: null, need: 'aerial shot of the bridge' }])
  assert.match(plan.issues.join(' '), /e99/)
})

test('normalizeEditPlan clamps in/out to the asset and drops bad cuts', () => {
  const plan = normalizeEditPlan({
    title: 'T',
    cuts: [
      { ref: ref('a-broll'), in: 10, out: 30 },          // clamped to 12 s long → 2 s
      { ref: ref('a-photo'), seconds: 4 },                // image
      { ref: ref('a-vo'), in: 0, out: 3 },                // audio is not a shot
      { ref: ref('a-speaker'), in: 5, out: 5.2 },         // too short
      { ref: 'e42', in: 0, out: 2 },                      // unknown
    ],
    overlays: [{ text: 'Hello', start: 0, seconds: 99 }, { text: '', start: 1 }, { text: 'Late', start: 500 }],
    music: { ref: ref('a-song') },
    voice: [{ ref: ref('a-vo'), start: 0 }],
  }, inventory, { aspect: '9:16' })
  assert.deepEqual(plan.cuts.map((c) => [c.ref, c.inSeconds, c.seconds, c.kind]), [['e2', 10, 2, 'video'], ['e3', 0, 4, 'image']])
  assert.equal(plan.totalSeconds, 6)
  assert.deepEqual(plan.overlays, [{ text: 'Hello', startSeconds: 0, seconds: 6, style: 'title' }])
  assert.equal(plan.aspect, '9:16')
  assert.equal(plan.music.duck, true, 'music ducks when there is a voice')
  assert.equal(plan.issues.length, 3)
})

test('editPlanToSteps: golden layout for a small edit', () => {
  const plan = normalizeEditPlan({
    title: 'Rain',
    cuts: [{ ref: ref('a-broll'), in: 1, out: 4 }, { ref: ref('a-photo'), seconds: 3, transition: 'dissolve' }],
    overlays: [{ text: 'City in the rain', start: 0, seconds: 2 }],
    music: { ref: ref('a-song'), volumeDb: -12 },
    voice: [{ ref: ref('a-vo'), start: 0.5 }],
    sfx: [{ ref: ref('a-hit'), start: 3 }],
    captions: true,
  }, inventory, { aspect: '16:9' })
  const { steps, totalSeconds } = editPlanToSteps(plan)
  assert.equal(totalSeconds, 6)
  assert.deepEqual(steps, [
    { op: 'checkpoint', label: 'Before Motion: Rain' },
    { op: 'createTimeline', name: 'Motion: Rain', width: 1920, height: 1080 },
    { op: 'useMainTrack', key: 'main' },
    // Under a voice-over the b-roll's own sound is left off.
    { op: 'placeClip', key: 'cut-1', track: 'main', assetId: 'a-broll', startSeconds: 0, inSeconds: 1, audio: false, seconds: 3 },
    { op: 'placeClip', key: 'cut-2', track: 'main', assetId: 'a-photo', startSeconds: 3, seconds: 3 },
    { op: 'transition', between: ['cut-1', 'cut-2'], type: 'dissolve', seconds: 0.5 },
    { op: 'addTrack', key: 'titles', type: 'video', name: 'Titles' },
    { op: 'addText', key: 'title-1', track: 'titles', text: 'City in the rain', style: 'title', startSeconds: 0, seconds: 2 },
    { op: 'addTrack', key: 'voice', type: 'audio', name: 'Voice', mixRole: 'dialogue' },
    { op: 'placeClip', key: 'voice-1', track: 'voice', assetId: 'a-vo', startSeconds: 0.5, inSeconds: 0, seconds: 5.5 },
    { op: 'addTrack', key: 'music', type: 'audio', name: 'Music', mixRole: 'bgm' },
    { op: 'placeClip', key: 'music-1', track: 'music', assetId: 'a-song', startSeconds: 0, inSeconds: 0, seconds: 6 },
    { op: 'audioLevel', clip: 'music-1', gainDb: -12, fadeInSeconds: 1, fadeOutSeconds: 2 },
    { op: 'addTrack', key: 'sfx', type: 'audio', name: 'Sound effects', mixRole: 'sfx' },
    { op: 'placeClip', key: 'sfx-1', track: 'sfx', assetId: 'a-hit', startSeconds: 3, inSeconds: 0, seconds: 1.2 },
    { op: 'duck', optional: true },
    { op: 'captions', optional: true },
  ])
  assert.deepEqual(describeSteps({ steps, totalSeconds }), {
    length: '6 s', shots: 2, titles: 1, transitions: 1, voice: 1, music: true, sfx: 1, ducking: true, captions: true,
  })
})

test('main cuts are back to back: no gaps, no overlaps', () => {
  const plan = normalizeEditPlan(quickAssemble(inventory, { targetSeconds: 20, pace: 'steady' }, RECIPE_BY_ID['documentary-montage']), inventory)
  const { steps } = editPlanToSteps(plan)
  const main = steps.filter((step) => step.op === 'placeClip' && step.track === 'main')
  let cursor = 0
  for (const clip of main) {
    assert.ok(Math.abs(clip.startSeconds - cursor) < 1e-6, `gap or overlap at ${clip.key}`)
    cursor += clip.seconds
  }
  assert.ok(Math.abs(cursor - 20) < 0.3, 'fills the target length')
})

test('quick assembly: music video follows the song length', () => {
  const plan = normalizeEditPlan(quickAssemble(inventory, {}, RECIPE_BY_ID['music-video']), inventory)
  assert.ok(Math.abs(plan.totalSeconds - 30) < 0.3)
  assert.equal(plan.music.assetId, 'a-song')
})

test('quick assembly with no visuals gives an empty edit the review explains', () => {
  const audioOnly = buildInventory(ASSETS.filter((a) => a.type === 'audio'))
  const plan = normalizeEditPlan(quickAssemble(audioOnly, { targetSeconds: 10 }), audioOnly)
  assert.equal(plan.cuts.length, 0)
  assert.throws(() => editPlanToSteps(plan), /no shots/)
  assert.equal(reviewEditPlan(plan)[0].id, 'no-shots')
})

test('review flags slideshow risk, length and missing captions', () => {
  const stills = buildInventory([1, 2, 3, 4, 5].map((n) => ({ id: `p${n}`, name: `p${n}.png`, type: 'image' })).concat([{ id: 'vo', name: 'vo narration.wav', type: 'audio', duration: 30 }]))
  const plan = normalizeEditPlan({ cuts: stills.slice(0, 5).map((s) => ({ ref: s.ref, seconds: 7 })), voice: [{ ref: 'e6' }] }, stills)
  const ids = reviewEditPlan(plan, { brief: { targetSeconds: 60 }, recipe: RECIPE_BY_ID['talking-head'] }).map((f) => f.id)
  for (const id of ['slideshow', 'long-still', 'too-short', 'no-music', 'no-captions']) assert.ok(ids.includes(id), id)
})

test('saved plans survive ticking and unticking elements', () => {
  const all = buildInventory([
    { id: 'a1', name: 'one.mp4', type: 'video', duration: 6 },
    { id: 'a2', name: 'two.mp4', type: 'video', duration: 6 },
    { id: 'a3', name: 'three.mp4', type: 'video', duration: 6 },
  ])
  const saved = refsToAssetIds({ cuts: [{ ref: 'e3', in: 1, seconds: 2 }], scenes: [{ shots: [{ ref: 'e2', note: 'x' }, { ref: null, need: 'drone' }] }] }, all)
  assert.deepEqual(saved.cuts[0], { assetId: 'a3', in: 1, seconds: 2 })
  const fewer = buildInventory([{ id: 'a2', name: 'two.mp4', type: 'video', duration: 6 }, { id: 'a3', name: 'three.mp4', type: 'video', duration: 6 }])
  const loaded = assetIdsToRefs(saved, fewer)
  assert.equal(loaded.cuts[0].ref, 'e2', 'a3 is now e2')
  assert.equal(loaded.scenes[0].shots[0].ref, 'e1')
  assert.equal(loaded.scenes[0].shots[1].need, 'drone')
  const gone = assetIdsToRefs(saved, fewer.slice(0, 1))
  assert.equal(gone.cuts[0].ref, null)
  assert.equal(normalizeEditPlan(gone, fewer.slice(0, 1)).cuts.length, 0)
})

// ---- More recipes (explainer, cinematic teaser, podcast to clips, product ad)

const NEW_RECIPES = ['explainer', 'cinematic-teaser', 'podcast-to-clips', 'product-ad']

test('the four new recipes are offered to everyone and are valid recipe data', () => {
  const offered = recipesForContent().map((recipe) => recipe.id)
  for (const id of NEW_RECIPES) {
    assert.ok(offered.includes(id), id)
    const recipe = RECIPE_BY_ID[id]
    assert.notEqual(recipe.mature, true)
    // Built-ins obey the same rules as pack recipes (bar the id being taken).
    const rest = { ...recipe }
    delete rest.id
    const check = validateRecipe({ id: `x-${id}`, ...rest })
    assert.equal(check.ok, true, `${id}: ${check.errors.join(' ')}`)
  }
  assert.equal(RECIPE_BY_ID['cinematic-teaser'].defaults.aspect, '16:9')
  assert.equal(RECIPE_BY_ID['cinematic-teaser'].defaults.transition, 'dip-to-black')
  assert.equal(RECIPE_BY_ID['podcast-to-clips'].defaults.aspect, '9:16')
  assert.equal(RECIPE_BY_ID['explainer'].defaults.captions, true)
  assert.equal(RECIPE_BY_ID['podcast-to-clips'].defaults.captions, true)
})

test('each new recipe normalizes a brief and quick-assembles into a valid, buildable plan', () => {
  for (const id of NEW_RECIPES) {
    const recipe = RECIPE_BY_ID[id]
    const brief = normalizeBrief({ ...recipe.defaults, topic: 'A topic', mustInclude: 'Order today' }, recipe)
    assert.equal(brief.aspect, recipe.defaults.aspect, id)
    const plan = normalizeEditPlan(quickAssemble(inventory, brief, recipe), inventory, brief)
    assert.ok(plan.cuts.length > 0, id)
    assert.deepEqual(plan.issues, [], id)
    const { steps } = editPlanToSteps(plan)
    assert.equal(steps[1].op, 'createTimeline', id)
    assert.ok(reviewEditPlan(plan, { brief, recipe }).every((finding) => finding.level !== 'error'), id)
  }
})

test('explainer: the voice is the spine, captions on', () => {
  const recipe = RECIPE_BY_ID['explainer']
  const brief = normalizeBrief({ topic: 'How it works' }, recipe)
  assert.equal(brief.targetSeconds, 0, 'length follows the voice')
  const plan = normalizeEditPlan(quickAssemble(inventory, brief, recipe), inventory, brief)
  assert.ok(Math.abs(plan.totalSeconds - 20) < 0.3, 'runs as long as the 20 s voice-over')
  assert.equal(plan.voice.length, 1)
  assert.equal(plan.captions, true)
  assert.equal(plan.overlays[0].startSeconds, 0)
})

test('cinematic teaser: dips to black and the title at the end', () => {
  const recipe = RECIPE_BY_ID['cinematic-teaser']
  const brief = normalizeBrief({ topic: 'The Long Night', targetSeconds: 20 }, recipe)
  const plan = normalizeEditPlan(quickAssemble(inventory, brief, recipe), inventory, brief)
  assert.equal(plan.aspect, '16:9')
  assert.ok(plan.cuts.slice(1).every((cut) => cut.transition === 'dip-to-black'))
  const title = plan.overlays.find((overlay) => overlay.text === 'The Long Night')
  assert.ok(Math.abs(title.startSeconds + title.seconds - plan.totalSeconds) < 0.01, 'the title closes the teaser')
  assert.ok(title.startSeconds > 0)
})

test('product ad: 15 to 30 seconds and a call-to-action card at the end', () => {
  const recipe = RECIPE_BY_ID['product-ad']
  assert.equal(normalizeBrief({ targetSeconds: 120 }, recipe).targetSeconds, 30)
  assert.equal(normalizeBrief({ targetSeconds: 5 }, recipe).targetSeconds, 15)
  const brief = normalizeBrief({ topic: 'Hot for 24 hours', mustInclude: 'Order today', targetSeconds: 20 }, recipe)
  const plan = normalizeEditPlan(quickAssemble(inventory, brief, recipe), inventory, brief)
  assert.ok(Math.abs(plan.totalSeconds - 20) < 0.3)
  const card = plan.overlays.find((overlay) => overlay.style === 'caption-card')
  assert.equal(card.text, 'Order today')
  assert.ok(Math.abs(card.startSeconds + card.seconds - plan.totalSeconds) < 0.01)
  assert.equal(plan.overlays[0].text, 'Hot for 24 hours', 'the hook opens the ad')
  assert.equal(plan.overlays[0].startSeconds, 0)
  const noCta = normalizeBrief({ topic: 'Hot' }, recipe)
  const ids = reviewEditPlan(normalizeEditPlan(quickAssemble(inventory, noCta, recipe), inventory, noCta), { brief: noCta, recipe }).map((f) => f.id)
  assert.ok(ids.includes('no-cta'))
})

test('podcast to clips: 1 to 3 highlights from the long voice, kept in one piece, in sync', () => {
  const recipe = RECIPE_BY_ID['podcast-to-clips']
  const podcast = buildInventory([
    { id: 'cam', name: 'Studio cam.mp4', type: 'video', duration: 1800 },
    { id: 'pod', name: 'Episode 12 voice.wav', type: 'audio', duration: 1800 },
    { id: 'bed', name: 'theme.mp3', type: 'audio', duration: 60 },
  ])
  const brief = normalizeBrief({ topic: 'Why small studios win', targetSeconds: 45 }, recipe)
  const plan = normalizeEditPlan(quickAssemble(podcast, brief, recipe), podcast, brief)
  assert.equal(plan.aspect, '9:16')
  assert.equal(plan.voice.length, 3)
  assert.equal(plan.cuts.length, 3)
  assert.ok(Math.abs(plan.totalSeconds - 45) < 0.3)
  plan.voice.forEach((cue, index) => {
    assert.equal(cue.assetId, 'pod')
    assert.equal(cue.seconds, 15)
    assert.equal(plan.cuts[index].assetId, 'cam')
    assert.equal(plan.cuts[index].inSeconds, cue.inSeconds, 'camera and voice stay in sync')
  })
  assert.ok(plan.voice[0].inSeconds < plan.voice[1].inSeconds && plan.voice[1].inSeconds < plan.voice[2].inSeconds, 'spread over the episode')
  assert.equal(plan.music, null, 'no music unless asked')
  assert.equal(plan.captions, true)
  assert.ok(!reviewEditPlan(plan, { brief, recipe }).some((f) => f.id === 'no-music'), 'no nag about music the recipe leaves out')
  const { steps } = editPlanToSteps(plan)
  assert.deepEqual(steps.filter((step) => step.track === 'voice').map((step) => step.startSeconds), [0, 15, 30])

  // A short recording gives fewer highlights; footage only works too.
  const short = buildInventory([{ id: 'cam', name: 'cam.mp4', type: 'video', duration: 12 }])
  const shortPlan = normalizeEditPlan(quickAssemble(short, brief, recipe), short, brief)
  assert.equal(shortPlan.cuts.length, 1)
  assert.equal(shortPlan.totalSeconds, 12)
  assert.equal(shortPlan.voice.length, 0)
})

test('the music-video length rule is a recipe flag, not an id check', () => {
  assert.equal(RECIPE_BY_ID['music-video'].lengthFrom, 'music')
  const song = { ...RECIPE_BY_ID['documentary-montage'], id: 'pack-song', lengthFrom: 'music' }
  const plan = normalizeEditPlan(quickAssemble(inventory, { targetSeconds: 10 }, song), inventory)
  assert.ok(Math.abs(plan.totalSeconds - 30) < 0.3, 'follows the song, not the asked 10 s')
  const ids = reviewEditPlan(plan, { brief: { targetSeconds: 10 }, recipe: song }).map((f) => f.id)
  assert.ok(!ids.includes('too-long'))
})

// ---- Pack recipes

const PACK_RECIPE = {
  id: 'noir-recap',
  title: 'Noir recap',
  blurb: 'A moody recap.',
  roles: ['footage', 'music'],
  defaults: { aspect: '1:1', targetSeconds: 30, pace: 'calm', transition: 'dissolve' },
  questions: [
    { id: 'topic', label: 'What happens?', kind: 'text', placeholder: 'e.g. a chase' },
    { id: 'aspect', label: 'Shape', kind: 'choice', options: ['16:9', '1:1'] },
    { id: 'targetSeconds', label: 'Length', kind: 'number', min: 10, max: 120 },
  ],
  director: 'Build a noir recap.',
}

test('validateRecipe accepts plain recipe data and caps long text', () => {
  const result = validateRecipe({ ...PACK_RECIPE, title: 'T'.repeat(200), director: 'D'.repeat(5000) })
  assert.equal(result.ok, true, result.errors.join(' '))
  assert.equal(result.recipe.title.length, 60)
  assert.equal(result.recipe.director.length, 1500)
  assert.equal(result.recipe.defaults.music, true, 'missing defaults are filled in')
  assert.deepEqual(result.recipe.questions[1].options, ['16:9', '1:1'])
  const brief = normalizeBrief({ topic: 'Chase' }, result.recipe)
  assert.equal(brief.aspect, '1:1')
  const plan = normalizeEditPlan(quickAssemble(inventory, brief, result.recipe), inventory, brief)
  assert.ok(plan.cuts.length > 0)
})

test('validateRecipe rejects unknown fields, taken ids, bad values and code', () => {
  const reasons = (raw, options) => { const r = validateRecipe(raw, options); assert.equal(r.ok, false); assert.equal(r.recipe, null); return r.errors.join(' ') }
  assert.match(reasons({ ...PACK_RECIPE, onLoad: 'alert(1)' }), /Unknown field "onLoad"/)
  assert.match(reasons({ ...PACK_RECIPE, defaults: { ...PACK_RECIPE.defaults, shader: 'x' } }), /Unknown default "shader"/)
  assert.match(reasons({ ...PACK_RECIPE, questions: [{ ...PACK_RECIPE.questions[0], html: '<b>' }] }), /unknown field "html"/)
  assert.match(reasons({ ...PACK_RECIPE, id: 'talking-head' }), /already used/)
  assert.match(reasons(PACK_RECIPE, { takenIds: ['noir-recap'] }), /already used/)
  assert.match(reasons({ ...PACK_RECIPE, id: '../evil' }), /lowercase/)
  assert.match(reasons({ ...PACK_RECIPE, director: () => 'run me' }), /only hold text/)
  assert.match(reasons({ ...PACK_RECIPE, defaults: { aspect: '4:3' } }), /defaults.aspect/)
  assert.match(reasons({ ...PACK_RECIPE, roles: ['footage', 'hologram'] }), /roles/)
  assert.match(reasons({ ...PACK_RECIPE, questions: [{ id: 'password', label: 'x', kind: 'text' }] }), /not a brief field/)
  assert.match(reasons({ ...PACK_RECIPE, questions: [PACK_RECIPE.questions[0], PACK_RECIPE.questions[0]] }), /repeats "topic"/)
  assert.match(reasons({ ...PACK_RECIPE, questions: [{ id: 'aspect', label: 'x', kind: 'choice', options: ['4:3'] }] }), /shapes/)
  assert.match(reasons({ ...PACK_RECIPE, highlights: 9 }), /highlights/)
  assert.match(reasons({ ...PACK_RECIPE, title: 42 }), /"title" must be text/)
  assert.match(reasons({ ...PACK_RECIPE, blurb: 'x'.repeat(20000) }), /too large/)
  assert.equal(validateRecipe('noir').ok, false)
  assert.equal(validateRecipe(null).ok, false)
})

test('pack recipes merge after the built-ins, labelled with the pack, never replacing one', () => {
  const { recipes, rejected } = mergePackRecipes([
    { name: 'Newest Pack', recipes: [PACK_RECIPE, { ...PACK_RECIPE, id: 'social-short', title: 'Hijack' }] },
    { name: 'Older Pack', recipes: [{ ...PACK_RECIPE, title: 'Older noir' }, { ...PACK_RECIPE, id: 'adult-pack', mature: true }] },
  ])
  assert.deepEqual(recipes.map((recipe) => [recipe.id, recipe.pack]), [['noir-recap', 'Newest Pack'], ['adult-pack', 'Older Pack']])
  assert.equal(recipes[0].title, 'Noir recap', 'the newest pack wins an id')
  assert.deepEqual(rejected.map((item) => [item.pack, item.id]), [['Newest Pack', 'social-short'], ['Older Pack', 'noir-recap']])

  const offered = recipesForContent({ extra: recipes })
  assert.equal(offered.find((recipe) => recipe.id === 'social-short').title, 'Social short')
  assert.deepEqual(offered.slice(-1).map((recipe) => recipe.id), ['noir-recap'], 'pack recipes come last; 18+ ones stay hidden')
  assert.ok(recipesForContent({ mature: true, extra: recipes }).some((recipe) => recipe.id === 'adult-pack'))
  assert.equal(findRecipe('noir-recap', recipes).pack, 'Newest Pack')
  assert.equal(findRecipe('talking-head', recipes), RECIPE_BY_ID['talking-head'])
  assert.equal(findRecipe('gone', recipes), null)
})

test('saved productions keep a pack recipe id while the pack is missing', () => {
  const saved = normalizeMotionData({ productions: [
    { id: 'mp-abcd-1', recipeId: 'noir-recap', title: '', stage: 'brief' },
    { id: 'mp-abcd-2', recipeId: '../bad', title: 'x' },
    { id: 'mp-abcd-3', recipeId: 'explainer', title: '' },
  ] })
  assert.deepEqual(saved.productions.map((item) => [item.recipeId, item.title]), [['noir-recap', 'Motion cut'], ['explainer', 'Explainer']])
})

test('quick assembly: a talking head keeps the speaker clip whole as the spine, with captions', () => {
  const recipe = RECIPE_BY_ID['talking-head']
  const talking = buildInventory([
    { id: 't-talk', name: 'talking.mp4', type: 'video', duration: 27.9 },
    { id: 't-still', name: 'still.png', type: 'image' },
    { id: 't-music', name: 'music_120bpm.wav', type: 'audio', duration: 60 },
  ])
  const brief = normalizeBrief({ topic: 'Three tips for shooting on a phone', audience: 'beginners', aspect: '16:9', targetSeconds: 30 }, recipe)
  const plan = normalizeEditPlan(quickAssemble(talking, brief, recipe), talking, brief)
  // One continuous piece of speech: no 3 s fragments, no stills between them, nothing cut off.
  assert.deepEqual(plan.cuts.map((cut) => [cut.assetId, cut.inSeconds, cut.seconds]), [['t-talk', 0, 27.9]])
  assert.equal(plan.captions, true)
  assert.ok(plan.music.volumeDb <= -16)
  const { steps } = editPlanToSteps(plan)
  assert.ok(steps.some((step) => step.op === 'captions'))

  // A much longer recording is trimmed to the asked length, still in one piece from the start.
  const long = buildInventory([{ id: 't-long', name: 'talk.mp4', type: 'video', duration: 600 }])
  const longPlan = normalizeEditPlan(quickAssemble(long, brief, recipe), long, brief)
  assert.deepEqual(longPlan.cuts.map((cut) => [cut.inSeconds, cut.seconds]), [[0, 30]])

  // With a separate voice-over the voice stays the spine, as before.
  const withVoice = normalizeEditPlan(quickAssemble(inventory, brief, recipe), inventory, brief)
  assert.equal(withVoice.voice[0].assetId, 'a-vo')

  // Pack recipes can ask for the same spine; anything else is refused.
  assert.equal(validateRecipe({ ...PACK_RECIPE, id: 'pack-talk', spine: 'footage' }).recipe.spine, 'footage')
  assert.match(validateRecipe({ ...PACK_RECIPE, id: 'pack-talk', spine: 'voice' }).errors.join(' '), /spine/)
})

test('applying a Motion build finishes it as one undo step, only after every step ran', async () => {
  const { runMotionSteps } = await import('./runMotionSteps.mjs')
  const plan = normalizeEditPlan(quickAssemble(inventory, { targetSeconds: 20, pace: 'steady' }, RECIPE_BY_ID['documentary-montage']), inventory)
  const built = editPlanToSteps(plan)
  const actions = []
  const finished = []
  const run = async (action) => {
    actions.push(action)
    if (action === 'create_project_checkpoint') return { checkpointId: 'cp-1' }
    if (action === 'create_timeline') return { timeline: { id: 'tl-new' } }
    if (action === 'add_track') return { track: { id: `track-${actions.length}` } }
    if (action === 'add_asset_to_timeline' || action === 'add_text_clip') return { clip: { id: `clip-${actions.length}` } }
    return { success: true }
  }
  const result = await runMotionSteps(built, {
    run,
    findMainTrackId: () => 'video-1',
    finishBuild: (info) => finished.push({ ...info, afterActions: actions.length }),
  })
  assert.equal(result.timelineId, 'tl-new')
  // finishBuild (which drops the per-clip undo entries) runs once, after the last action.
  assert.deepEqual(finished, [{ timelineId: 'tl-new', checkpointId: 'cp-1', afterActions: actions.length }])

  // A build that fails part-way is not collapsed: the error carries the checkpoint instead.
  const failed = []
  const broken = async (action) => (action === 'add_asset_to_timeline' ? {} : run(action))
  await assert.rejects(runMotionSteps(built, { run: broken, findMainTrackId: () => 'video-1', finishBuild: (info) => failed.push(info) }), /could not be placed/)
  assert.deepEqual(failed, [])
})
