import test from 'node:test'
import assert from 'node:assert/strict'
import { assetIdsToRefs, buildInventory, normalizePlan, refsToAssetIds } from './contracts.mjs'
import { moveShot, removeShot, setSceneOverlay, setSceneSeconds, shotChoices, shotThumbnail, swapShot } from './storyboard.mjs'

const ASSETS = [
  { id: 'a-speaker', name: 'Interview.mp4', type: 'video', duration: 42, poster: { url: 'blob:poster-1' } },
  { id: 'a-broll', name: 'Street broll.mp4', type: 'video', duration: 12 },
  { id: 'a-photo', name: 'Poster.png', type: 'image', url: 'file:///poster.png' },
  { id: 'a-song', name: 'Neon Rain.mp3', type: 'audio', duration: 30 },
]
const inventory = buildInventory(ASSETS) // e1 speaker, e2 broll, e3 photo, e4 music

const plan = normalizePlan({
  title: 'Rainy city',
  logline: 'A walk in the rain',
  scenes: [
    { title: 'Open', seconds: 6, overlay: 'Rain', shots: [{ ref: 'e1', note: 'wide' }, { ref: 'e2' }, { need: 'Drone shot of the bridge' }] },
    { title: 'Close', seconds: 4, shots: [{ ref: 'e3' }] },
  ],
}, inventory)

const refs = (p, scene = 0) => p.scenes[scene].shots.map((shot) => shot.ref)

test('shotChoices offers only footage and images', () => {
  assert.deepEqual(shotChoices(inventory).map((item) => item.ref), ['e1', 'e2', 'e3'])
  assert.deepEqual(shotChoices(buildInventory(ASSETS, { 'a-song': 'voice' })).map((item) => item.ref), ['e1', 'e2', 'e3'])
})

test('shotThumbnail uses the image itself or the video poster', () => {
  assert.deepEqual(shotThumbnail(ASSETS[0]), { kind: 'video', url: 'blob:poster-1' })
  assert.deepEqual(shotThumbnail(ASSETS[1]), { kind: 'none', url: null })
  assert.deepEqual(shotThumbnail(ASSETS[2]), { kind: 'image', url: 'file:///poster.png' })
  assert.deepEqual(shotThumbnail(ASSETS[3]), { kind: 'none', url: null })
  assert.deepEqual(shotThumbnail(null), { kind: 'none', url: null })
})

test('swapShot replaces a shot and fills a missing one', () => {
  const swapped = swapShot(plan, inventory, 0, 0, 'e3')
  assert.deepEqual(refs(swapped), ['e3', 'e2', null])
  assert.equal(swapped.scenes[0].shots[0].note, 'wide', 'the note stays with the slot')
  const filled = swapShot(plan, inventory, 0, 2, 'e2')
  assert.deepEqual(refs(filled), ['e1', 'e2', 'e2'])
  assert.equal(filled.scenes[0].shots[2].note, 'Drone shot of the bridge')
  assert.equal(filled.scenes[0].shots[2].need, undefined)
  assert.deepEqual(refs(plan), ['e1', 'e2', null], 'the input plan is not changed')
})

test('swapShot rejects refs that are not a ticked picture', () => {
  assert.throws(() => swapShot(plan, inventory, 0, 0, 'e4'), /video or image/, 'audio is not a shot')
  assert.throws(() => swapShot(plan, inventory, 0, 0, 'e9'), /video or image/, 'unknown ref')
  assert.throws(() => swapShot(plan, inventory, 0, 0, ''), /video or image/)
  assert.throws(() => swapShot(plan, inventory, 5, 0, 'e1'), /scene/)
  assert.throws(() => swapShot(plan, inventory, 0, 7, 'e1'), /shot/)
})

test('removeShot removes a shot and drops a scene left empty', () => {
  assert.deepEqual(refs(removeShot(plan, inventory, 0, 1)), ['e1', null])
  const dropped = removeShot(plan, inventory, 1, 0)
  assert.equal(dropped.scenes.length, 1, 'no shots and no overlay: the scene goes')
  const kept = removeShot(removeShot(removeShot(plan, inventory, 0, 0), inventory, 0, 0), inventory, 0, 0)
  assert.equal(kept.scenes[0].shots.length, 0)
  assert.equal(kept.scenes[0].overlay, 'Rain', 'a title-card scene stays')
  assert.throws(() => removeShot(plan, inventory, 0, -1), /shot/)
})

test('moveShot reorders within a scene', () => {
  assert.deepEqual(refs(moveShot(plan, inventory, 0, 0, 2)), ['e2', null, 'e1'])
  assert.deepEqual(refs(moveShot(plan, inventory, 0, 2, 0)), [null, 'e1', 'e2'])
  assert.deepEqual(refs(moveShot(plan, inventory, 0, 1, 1)), ['e1', 'e2', null])
  assert.throws(() => moveShot(plan, inventory, 0, 0, 3), /shot/)
  assert.throws(() => moveShot(plan, inventory, 1, 0, 1), /shot/)
})

test('setSceneSeconds and setSceneOverlay edit one scene within limits', () => {
  assert.equal(setSceneSeconds(plan, inventory, 1, 7.5).scenes[1].seconds, 7.5)
  assert.equal(setSceneSeconds(plan, inventory, 1, '12').scenes[1].seconds, 12)
  assert.equal(setSceneSeconds(plan, inventory, 1, 5000).scenes[1].seconds, 600)
  for (const bad of [0, -3, '', 'abc', NaN, null]) assert.throws(() => setSceneSeconds(plan, inventory, 1, bad), /seconds/)
  assert.equal(setSceneOverlay(plan, inventory, 1, '  The   end ').scenes[1].overlay, 'The end')
  assert.equal(setSceneOverlay(plan, inventory, 1, 'x'.repeat(200)).scenes[1].overlay.length, 90)
  assert.equal(setSceneOverlay(plan, inventory, 0, '').scenes[0].overlay, '')
  assert.throws(() => setSceneOverlay(plan, inventory, 9, 'x'), /scene/)
})

test('edits keep title and logline and survive the save round trip', () => {
  const edited = moveShot(swapShot(plan, inventory, 0, 2, 'e3'), inventory, 0, 2, 0)
  assert.equal(edited.title, 'Rainy city')
  assert.equal(edited.logline, 'A walk in the rain')
  assert.deepEqual(edited.issues, [])
  const saved = refsToAssetIds(edited, inventory)
  assert.deepEqual(saved.scenes[0].shots.map((shot) => shot.assetId), ['a-photo', 'a-speaker', 'a-broll'])
  // Unticking the b-roll later turns its shot into a "Needs" placeholder, and edits still work.
  const fewer = buildInventory(ASSETS.filter((asset) => asset.id !== 'a-broll'))
  const reloaded = assetIdsToRefs(saved, fewer)
  assert.equal(reloaded.scenes[0].shots[2].ref, null)
  const next = removeShot(reloaded, fewer, 0, 0)
  assert.deepEqual(next.scenes[0].shots.map((shot) => shot.ref || shot.need), ['e1', 'An element that is no longer ticked'])
})
