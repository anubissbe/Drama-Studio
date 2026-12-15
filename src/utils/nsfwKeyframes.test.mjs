import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildNsfwKeyframePrompt,
  countNsfwKeyframes,
  keyframeNeededForSegment,
  normalizeNsfwKeyframeMode,
  normalizeNsfwKeyframeModel,
  nsfwShotBeat,
  pickNsfwDirection,
  sceneSetting,
} from './nsfwKeyframes.mjs'
import {
  NSFW_KEYFRAME_CLOUD_GRAPHS,
  NSFW_KEYFRAME_MODEL_IDS,
  NSFW_KEYFRAME_MODES,
  NSFW_KEYFRAME_WORKFLOW_ID,
  NSFW_VIDEO_TEMPLATES,
} from '../config/nsfwVideoTemplates.js'

test('keyframe mode normalizes, unknown values fall back to off', () => {
  assert.equal(normalizeNsfwKeyframeMode('each-segment'), NSFW_KEYFRAME_MODES.EACH_SEGMENT)
  assert.equal(normalizeNsfwKeyframeMode(' first '), NSFW_KEYFRAME_MODES.FIRST)
  assert.equal(normalizeNsfwKeyframeMode('nuet'), NSFW_KEYFRAME_MODES.OFF)
  assert.equal(normalizeNsfwKeyframeMode(null), NSFW_KEYFRAME_MODES.OFF)
})

test('only the segments the mode asks for get a still', () => {
  assert.equal(keyframeNeededForSegment('off', 0), false)
  assert.equal(keyframeNeededForSegment('first', 0), true)
  assert.equal(keyframeNeededForSegment('first', 1), false)
  for (const index of [0, 1, 6, 36]) {
    assert.equal(keyframeNeededForSegment('each-segment', index), true)
  }
  assert.equal(countNsfwKeyframes('off', 37), 0)
  assert.equal(countNsfwKeyframes('first', 37), 1)
  assert.equal(countNsfwKeyframes('each-segment', 37), 37)
  assert.equal(countNsfwKeyframes('first', 0), 0)
})

test('shot beats spread over a chain and never leave the list', () => {
  const single = nsfwShotBeat(0, 1)
  assert.match(single, /Opening frame/)
  const beats = Array.from({ length: 9 }, (_, index) => nsfwShotBeat(index, 9))
  assert.match(beats[0], /Opening frame/)
  assert.match(beats[8], /Closing frame/)
  assert.notEqual(beats[0], beats[4])
})

test('the still prompt carries identity, scene and direction but no motion lines', () => {
  const template = NSFW_VIDEO_TEMPLATES[0]
  const prompt = buildNsfwKeyframePrompt({
    scene: template.scene,
    direction: 'evening light, slow tease',
    index: 0,
    count: 1,
    identityNotes: 'small nose, freckles',
    wardrobeKeywords: 'black lace',
  })
  assert.match(prompt, /same face shape, eyes, nose, mouth, hair, skin tone and body type/)
  assert.match(prompt, /single still frame/i)
  assert.match(prompt, /Wardrobe: black lace/)
  assert.match(prompt, /Identity notes: small nose, freckles/)
  assert.match(prompt, /Scene: SCENE — Woman solo/)
  assert.match(prompt, /Extra direction: evening light, slow tease/)
  // The template scene is used, not the motion-heavy scaffold.
  assert.doesNotMatch(prompt, /no jump cuts, no time skips/)
})

test('direction is lifted out of the run prompt', () => {
  const template = NSFW_VIDEO_TEMPLATES[0]
  const prompt = `${template.scaffold}\n\nCreator direction: closer, slower`
  assert.equal(pickNsfwDirection(prompt, template.scaffold), 'closer, slower')
  assert.equal(pickNsfwDirection('only my own words', template.scaffold), 'only my own words')
  assert.equal(pickNsfwDirection(template.scaffold, template.scaffold), '')
  assert.equal(pickNsfwDirection('', template.scaffold), '')
})

test('every template exposes its scene separately from the motion scaffold', () => {
  for (const template of NSFW_VIDEO_TEMPLATES) {
    assert.match(template.scene, /^SCENE — /)
    assert.ok(template.scaffold.endsWith(template.scene))
    assert.ok(template.scaffold.length > template.scene.length)
  }
})

test('the still model defaults to 2509 and knows Qwen 3.0', () => {
  assert.equal(normalizeNsfwKeyframeModel('qwen3'), 'qwen3')
  assert.equal(normalizeNsfwKeyframeModel('edit2509'), 'edit2509')
  assert.equal(normalizeNsfwKeyframeModel(undefined), 'edit2509', 'nothing picked means the open-weights graph')
  assert.equal(normalizeNsfwKeyframeModel('nonsense'), 'edit2509')
})

test('each cloud model maps to its own bundled graph', () => {
  for (const id of NSFW_KEYFRAME_MODEL_IDS) {
    assert.ok(NSFW_KEYFRAME_CLOUD_GRAPHS[id], `${id} has no graph`)
  }
  assert.equal(NSFW_KEYFRAME_CLOUD_GRAPHS.qwen3, 'image-edit-api')
  assert.equal(NSFW_KEYFRAME_CLOUD_GRAPHS.edit2509, NSFW_KEYFRAME_WORKFLOW_ID)
})

test('a tame still keeps the setting sentence and drops the action', () => {
  const scene = 'SCENE — Woman solo: a nude woman alone on a bed performs a slow solo for the camera. She touches herself and climaxes.'
  assert.equal(sceneSetting(scene), 'Woman solo: a nude woman alone on a bed performs a slow solo for the camera.')
  const tame = buildNsfwKeyframePrompt({ scene, index: 0, count: 3, tame: true })
  assert.match(tame, /Woman solo: a woman in lingerie alone/)
  assert.equal(tame.includes('climaxes'), false, 'the action tail is gone')
  assert.match(tame, /Frame it modest/)
  assert.match(tame, /full body in view/)
  // Without the flag the full scene and the shot beat stay in.
  const full = buildNsfwKeyframePrompt({ scene, index: 0, count: 3 })
  assert.match(full, /climaxes/)
  assert.match(full, /Opening frame/)
  assert.equal(full.includes('Frame it modest'), false)
})

test('a scene without a usable first sentence is kept whole', () => {
  assert.equal(sceneSetting('a nude woman on a bed'), 'a nude woman on a bed.')
  assert.equal(sceneSetting('a nude woman on a bed', { dressed: true }), 'a woman in lingerie on a bed.')
})

test('a tame still dresses the nudity down so providers accept the picture', () => {
  const scene = 'SCENE — Woman solo: a nude woman alone on a bed. She touches herself.'
  assert.equal(sceneSetting(scene, { dressed: true }), 'Woman solo: a woman in lingerie alone on a bed.')
  const prompt = buildNsfwKeyframePrompt({ scene, tame: true })
  assert.match(prompt, /in lingerie/)
  assert.equal(prompt.includes('a nude'), false)
// The full scene keeps its own wording.
  assert.match(buildNsfwKeyframePrompt({ scene }), /a nude woman alone/)
})
