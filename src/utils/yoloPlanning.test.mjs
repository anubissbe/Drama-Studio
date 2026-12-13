import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

import {
  buildMusicVideoStoryboardPrompt,
  buildYoloPlanFromScript,
  flattenYoloPlanVariants,
  isMusicVideoPlanShot,
} from './yoloPlanning.js'

const sha256 = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

const AD_PLAN = [{
  id: 'S1',
  summary: 'Kitchen morning.',
  contextText: 'A bright kitchen at dawn',
  styleNotes: 'Warm film look. Consistency mode: strict',
  shots: [{
    id: 'S1_SH1',
    imageBeat: 'Hand lifts the mug into the light',
    videoBeat: 'Hand lifts mug',
    cameraDirection: 'slow push-in',
    adBeat: 'Hook',
    productAction: 'Mug lifted',
    productMode: 'hero',
    talentMode: 'hands only',
    textOverlay: 'Wake up better',
    endCard: 'Brew Co',
    takesPerAngle: 2,
    angles: ['Close-up', 'Wide shot'],
    durationSeconds: 3,
  }],
}]

const FILM_SCRIPT = 'Scene 1: A rainy street at night. Mara runs under neon signs.\nShe stops at a door.\n\nScene 2: Inside, a quiet room. Mara breathes.'
const FILM_OPTIONS = { shotsPerScene: 2, anglesPerShot: 2, takesPerAngle: 1, styleNotes: 'Noir', variationSeed: 3 }

// Snapshot captured from the shared template before the music storyboard pass
// was added. Ad and Short Film storyboard prompts must stay byte-identical.
const AD_FIRST_STORYBOARD = 'Single cinematic keyframe still for S1 S1_SH1. Scene context: A bright kitchen at dawn. Commercial beat: Hook. Product action: Mug lifted. Product mode: hero. Talent mode: hands only. Use this full keyframe prompt: Hand lifts the mug into the light. Camera framing: close-up. Camera treatment: slow push-in. Reserve clean negative space for editor-native text overlay: "Wake up better". Do not render the words into the image. End-card intent: reserve a clean packshot/brand-safe layout for editor-native typography: "Brew Co". Do not render the words into the image. Render one image only: one frame, one moment, one continuous camera view. Do not create split-screen, collage, diptych, triptych, storyboard grid, comic panels, or multiple images in one frame. Do not depict a before/after sequence or montage in a single image. Show one primary subject instance only unless the script explicitly requires extra characters. No on-screen text, no captions, no subtitles, no labels, no watermarks. Keep the same person identity and wardrobe fully locked to references. Warm film look. Consistency mode: strict Hard rule: do not render overlay words, end-card words, captions, subtitles, labels, watermarks, random letters, or fake typography in the image.'
const FILM_FIRST_STORYBOARD = 'Single cinematic keyframe still for S1 S1_SH1. Scene context: She stops at a door.. Use this full keyframe prompt: She stops at a door.. Camera framing: low angle. Render one image only: one frame, one moment, one continuous camera view. Do not create split-screen, collage, diptych, triptych, storyboard grid, comic panels, or multiple images in one frame. Do not depict a before/after sequence or montage in a single image. Show one primary subject instance only unless the script explicitly requires extra characters. No on-screen text, no captions, no subtitles, no labels, no watermarks. Keep character identity and wardrobe reasonably consistent with adjacent shots. Noir Hard rule: do not render overlay words, end-card words, captions, subtitles, labels, watermarks, random letters, or fake typography in the image.'

test('Ad storyboard prompts are unchanged (snapshot)', () => {
  const prompts = flattenYoloPlanVariants(AD_PLAN).map((variant) => variant.storyboardPrompt)
  assert.equal(prompts.length, 4)
  assert.equal(prompts[0], AD_FIRST_STORYBOARD)
  assert.equal(sha256(prompts), 'e1cc0b034b0f860fb7ea5985aed61b1b6be12006e0a4017b6d78909860d24b2f')
})

test('Short Film storyboard prompts are unchanged (snapshot)', () => {
  const plan = buildYoloPlanFromScript(FILM_SCRIPT, FILM_OPTIONS)
  const prompts = flattenYoloPlanVariants(plan).map((variant) => variant.storyboardPrompt)
  assert.equal(prompts.length, 8)
  assert.equal(prompts[0], FILM_FIRST_STORYBOARD)
  assert.equal(sha256(prompts), '18213e2b3cd41c31fda91ee1b17c46ef11628be5b4f872517f223d49003d7d24')
})

const REFERENCE_PROMPT = 'Singer on a rain-soaked rooftop at dusk, neon reflections, looking into the lens.'

function musicPlan(shotOverrides = {}, sceneOverrides = {}) {
  return [{
    id: 'S1',
    label: 'Rooftop',
    pass: { type: 'master', altSlotId: null, altLabel: 'Master Performance' },
    ...sceneOverrides,
    shots: [{
      id: 'S1_SH1',
      beat: 'The singer sways to the beat.',
      imageBeat: REFERENCE_PROMPT,
      videoBeat: 'The singer sways to the beat.',
      cameraDirection: 'slow orbit',
      durationSeconds: 4,
      takesPerAngle: 1,
      angles: ['Medium shot'],
      musicShotType: 'performance',
      referenceImagePrompt: REFERENCE_PROMPT,
      musicVisualStyle: 'Teal and orange grade, anamorphic flares.',
      resolvedArtistAssetIds: ['asset-rose'],
      resolvedArtistLabels: ['Rose'],
      ...shotOverrides,
    }],
  }]
}

test('music variants use the music storyboard pass with no ad lines', () => {
  const [variant] = flattenYoloPlanVariants(musicPlan())
  const prompt = variant.storyboardPrompt
  assert.ok(prompt.startsWith(REFERENCE_PROMPT), prompt)
  for (const adOnly of [
    'Single cinematic keyframe still for',
    'Scene context:',
    'Commercial beat:',
    'Product action:',
    'Product mode:',
    'Talent mode:',
    'Use this full keyframe prompt:',
    'End-card',
    'negative space for editor-native text overlay',
    'Hard rule:',
  ]) {
    assert.ok(!prompt.includes(adOnly), `unexpected ad line "${adOnly}" in: ${prompt}`)
  }
  assert.match(prompt, /performance close-up/)
  assert.match(prompt, /Camera treatment: slow orbit\./)
  assert.match(prompt, /Performer lock: keep Rose identity, face, hairstyle and wardrobe locked to the attached reference image\./)
  assert.match(prompt, /Visual style: Teal and orange grade, anamorphic flares\./)
  assert.match(prompt, /Render one image only: one frame, one moment, one continuous camera view\./)
  assert.match(prompt, /Do not create split-screen, collage/)
  // Other variant fields keep their pre-existing behavior.
  assert.equal(variant.keyframePrompt, REFERENCE_PROMPT)
  assert.equal(variant.musicShotType, 'performance')
})

test('referenceImagePrompt is preferred over a stale or missing imageBeat', () => {
  assert.ok(buildMusicVideoStoryboardPrompt({ referenceImagePrompt: REFERENCE_PROMPT, imageBeat: '', beat: 'motion text', musicShotType: 'b_roll' })
    .startsWith(REFERENCE_PROMPT))
  assert.ok(buildMusicVideoStoryboardPrompt({ referenceImagePrompt: REFERENCE_PROMPT, imageBeat: REFERENCE_PROMPT, musicShotType: 'b_roll' })
    .startsWith(REFERENCE_PROMPT))
  // Falls back to imageBeat, then beat, when there is no reference prompt.
  assert.ok(buildMusicVideoStoryboardPrompt({ imageBeat: 'Only the beat', musicShotType: 'b_roll' }).startsWith('Only the beat'))
  assert.ok(buildMusicVideoStoryboardPrompt({ beat: 'Legacy beat', musicShotType: 'b_roll' }).startsWith('Legacy beat'))
})

test('a creator edit to the keyframe prompt wins over the planner reference prompt', () => {
  const edited = 'Close on her hands gripping the rooftop railing.'
  const prompt = buildMusicVideoStoryboardPrompt({ referenceImagePrompt: REFERENCE_PROMPT, imageBeat: edited, musicShotType: 'performance' })
  assert.ok(prompt.startsWith(edited), prompt)
  assert.ok(!prompt.includes('neon reflections'))
})

test('song style is included, music-audio vocabulary is dropped, duplicates are skipped', () => {
  const prompt = buildMusicVideoStoryboardPrompt(
    { referenceImagePrompt: 'Empty highway at night.', musicShotType: 'b_roll' },
    { styleNotes: 'Boom bap at 90 BPM with a male vocal. Grainy 16mm, sodium-vapor light.' },
  )
  assert.match(prompt, /Visual style: Grainy 16mm, sodium-vapor light\./)
  assert.ok(!/bpm|boom bap|vocal/i.test(prompt), prompt)

  const alreadyStyled = buildMusicVideoStoryboardPrompt({
    referenceImagePrompt: 'Empty highway at night. Style: Grainy 16mm.',
    musicShotType: 'b_roll',
    musicVisualStyle: 'Grainy 16mm.',
  })
  assert.ok(!alreadyStyled.includes('Visual style:'), alreadyStyled)
})

test('shot type sets framing and performer handling', () => {
  const wide = buildMusicVideoStoryboardPrompt({ referenceImagePrompt: 'Band on a stage.', musicShotType: 'performance_wide', resolvedArtistLabels: ['Rose', 'Jay'], resolvedArtistAssetIds: ['a', 'b'] })
  assert.match(wide, /wide performance shot/)
  assert.match(wide, /keep Rose and Jay identity.*attached reference images\./)

  const broll = buildMusicVideoStoryboardPrompt({ referenceImagePrompt: 'Rain on a window.', musicShotType: 'b_roll' })
  assert.match(broll, /b-roll cutaway/)
  assert.match(broll, /Do not add a performer unless this prompt describes one\./)
  assert.ok(!broll.includes('Performer lock'))

  const noCast = buildMusicVideoStoryboardPrompt({ referenceImagePrompt: 'Singer in a field.', musicShotType: 'performance' })
  assert.match(noCast, /Keep the performer identity and wardrobe consistent across every shot/)

  const override = buildMusicVideoStoryboardPrompt({ referenceImagePrompt: 'Singer.', musicShotType: 'performance', nanoBananaReferenceOverrideEnabled: true, nanoBananaReferenceAssetId1: 'x' })
  assert.match(override, /Performer lock: keep the performer identity.*attached reference image\./)

  const legacy = buildMusicVideoStoryboardPrompt({ referenceImagePrompt: 'Singer.' }, { angle: 'Medium shot' })
  assert.match(legacy, /Camera framing: medium shot\./)
})

test('music shot detection only matches music plans', () => {
  assert.equal(isMusicVideoPlanShot({ musicShotType: 'b_roll' }), true)
  assert.equal(isMusicVideoPlanShot({ referenceImagePrompt: 'x' }), true)
  assert.equal(isMusicVideoPlanShot({}, { pass: { type: 'master' } }), true)
  assert.equal(isMusicVideoPlanShot(AD_PLAN[0].shots[0], AD_PLAN[0]), false)
  const film = buildYoloPlanFromScript(FILM_SCRIPT, FILM_OPTIONS)
  assert.equal(isMusicVideoPlanShot(film[0].shots[0], film[0]), false)
})

test('legacy music plan without musicShotType still gets the music pass via the pass stamp', () => {
  const [variant] = flattenYoloPlanVariants(musicPlan({ musicShotType: '', referenceImagePrompt: '' }))
  assert.ok(variant.storyboardPrompt.startsWith(REFERENCE_PROMPT))
  assert.ok(!variant.storyboardPrompt.includes('Single cinematic keyframe still for'))
  assert.match(variant.storyboardPrompt, /Camera framing: medium shot\./)
})
