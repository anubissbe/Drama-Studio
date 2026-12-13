import test from 'node:test'
import assert from 'node:assert/strict'
import { applyAiSiteRecipe, groupRecipesByPack, usableRecipes } from './aiSiteRecipePicker.mjs'

const sites = [
  { id: 'kling', label: 'Kling AI', kinds: ['video', 'image'], group: 'video' },
  { id: 'suno', label: 'Suno', kinds: ['audio'], group: 'music' },
  { id: 'ideogram', label: 'Ideogram', kinds: ['image'], group: 'image' },
]

const recipe = (extra) => ({ key: 'noir/rain', packSlug: 'noir', packName: 'Noir', id: 'rain', title: 'Rain', siteId: 'kling', kind: 'video', aspect: '9:16', promptTemplate: 'Wet street at night', notes: '', ...extra })

test('a recipe fills site, kind, shape and prompt', () => {
  assert.deepEqual(applyAiSiteRecipe(recipe(), sites), { siteId: 'kling', kind: 'video', aspect: '9:16', prompt: 'Wet street at night', songMode: null })
})

test('songs start in simple mode and have no shape', () => {
  assert.deepEqual(applyAiSiteRecipe(recipe({ siteId: 'suno', kind: 'audio', aspect: '16:9', promptTemplate: 'lo-fi synthwave' }), sites),
    { siteId: 'suno', kind: 'audio', aspect: null, prompt: 'lo-fi synthwave', songMode: 'simple' })
})

test('unknown sites give nothing; an unknown kind or shape falls back', () => {
  assert.equal(applyAiSiteRecipe(recipe({ siteId: 'evil' }), sites), null)
  assert.equal(applyAiSiteRecipe(null, sites), null)
  const fallback = applyAiSiteRecipe(recipe({ siteId: 'ideogram', kind: 'video', aspect: '2:1' }), sites)
  assert.equal(fallback.kind, 'image')
  assert.equal(fallback.aspect, null)
})

test('usable recipes need a known site that makes that kind', () => {
  const list = [recipe(), recipe({ key: 'a', siteId: 'gone' }), recipe({ key: 'b', siteId: 'ideogram', kind: 'video' })]
  assert.deepEqual(usableRecipes(list, sites).map((item) => item.key), ['noir/rain'])
})

test('recipes are grouped by pack in order', () => {
  const groups = groupRecipesByPack([recipe(), recipe({ key: 'sun/a', packSlug: 'sun', packName: 'Sun' }), recipe({ key: 'noir/b' }), { key: '' }])
  assert.deepEqual(groups.map((group) => [group.packName, group.recipes.length]), [['Noir', 2], ['Sun', 1]])
})
