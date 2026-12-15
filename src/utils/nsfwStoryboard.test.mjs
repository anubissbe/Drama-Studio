import test from 'node:test'
import assert from 'node:assert/strict'

import {
  clampStoryboardCount,
  buildNsfwStoryboard,
  buildStoryboardShot,
  storyboardBeat,
  storyboardPrompts,
  updateStoryboardShot,
  NSFW_STORYBOARD_LIMITS,
} from './nsfwStoryboard.mjs'

const SCENE = 'a woman alone on a bed, starting dressed'

test('the board starts wide and ends on a settle, whatever the count', () => {
  for (const count of [2, 5, 9]) {
    const { shots } = buildNsfwStoryboard({ scene: SCENE, count })
    assert.equal(shots.length, count)
    assert.match(shots[0].prompt, /^Wide establishing shot/)
    assert.match(shots[count - 1].prompt, /^Wide closing shot/)
  }
})

test('every shot carries framing, the scene and the creator direction', () => {
  const { shots } = buildNsfwStoryboard({ scene: SCENE, direction: 'evening light', count: 4 })
  assert.equal(shots.length, 4)
  for (const shot of shots) {
    assert.match(shot.prompt, /Scene: a woman alone on a bed/)
    assert.match(shot.prompt, /Direction: evening light/)
    assert.ok(shot.framing.length > 4)
  }
  // Consecutive shots differ: a board is not one line repeated.
  assert.notEqual(shots[0].prompt, shots[1].prompt)
})

test('shots are labelled in order for the list', () => {
  const { shots } = buildNsfwStoryboard({ scene: SCENE, count: 3 })
  assert.deepEqual(shots.map((shot) => shot.label.split('.')[0]), ['1', '2', '3'])
})

test('a single beat still yields a usable line without a scene', () => {
  const line = buildStoryboardShot({ index: 0, count: 1 })
  assert.ok(line.length > 10)
  assert.equal(storyboardBeat(0, 1).size, 'Medium shot')
})

test('the count is clamped to the limits', () => {
  assert.equal(clampStoryboardCount(1), NSFW_STORYBOARD_LIMITS.min)
  assert.equal(clampStoryboardCount(40), NSFW_STORYBOARD_LIMITS.max)
  assert.equal(clampStoryboardCount('4'), 4)
  assert.equal(clampStoryboardCount(undefined), 6)
})

test('a wardrobe note rides along on the still side only', () => {
  const { shots } = buildNsfwStoryboard({ scene: SCENE, count: 2, wardrobe: 'black slip' })
  assert.equal(shots[0].keyframeNote, 'Wardrobe: black slip.')
  assert.equal(shots[0].prompt.includes('Wardrobe'), false)
})

test('editing a shot keeps the others and the order', () => {
  const { shots } = buildNsfwStoryboard({ scene: SCENE, count: 3 })
  const edited = updateStoryboardShot(shots, 1, 'my own line')
  assert.equal(edited[1].prompt, 'my own line')
  assert.equal(edited[0].prompt, shots[0].prompt)
  assert.equal(edited.length, 3)
  assert.deepEqual(updateStoryboardShot(shots, 9, 'x'), shots)
})

test('only filled lines reach the runner', () => {
  const { shots } = buildNsfwStoryboard({ scene: SCENE, count: 2 })
  const prompts = storyboardPrompts([shots[0], { ...shots[1], prompt: '  ' }])
  assert.equal(prompts.length, 1)
  assert.deepEqual(storyboardPrompts(null), [])
})
