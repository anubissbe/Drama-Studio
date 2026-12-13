// Local CivitAI favorites (src/utils/civitaiFavorites.mjs): compact snapshots
// in settings.json, toggling, the Favorites filter (mature still applies) and
// the settings round-trip the store uses.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CIVITAI_FAVORITES_LIMIT,
  CIVITAI_FAVORITES_SETTING_KEY,
  civitaiFavoriteSnapshot,
  filterCivitaiFavorites,
  isCivitaiFavorite,
  normalizeCivitaiFavorites,
  readCivitaiFavorites,
  toggleCivitaiFavorite,
  writeCivitaiFavorites,
} from './civitaiFavorites.mjs'
import { normalizeCivitaiModel } from './civitaiModels.mjs'

const model = (overrides = {}) => normalizeCivitaiModel({
  id: 10,
  name: 'Film Grain LoRA',
  type: 'LORA',
  description: '<p>long text that must not be stored</p>',
  creator: { username: 'maker' },
  stats: { downloadCount: 1234 },
  allowCommercialUse: ['Image', 'Sell'],
  modelVersions: [
    {
      id: 20,
      name: 'v2',
      baseModel: 'SDXL 1.0',
      files: [{ id: 30, name: 'grain.safetensors' }],
      images: [{ url: 'https://image.civitai.com/a.jpeg', nsfwLevel: 'None' }, { url: 'https://image.civitai.com/b.jpeg' }],
    },
    { id: 19, name: 'v1', baseModel: 'SD 1.5' },
  ],
  ...overrides,
})

test('a favorite keeps only the card fields', () => {
  const snapshot = civitaiFavoriteSnapshot(model(), { savedAt: 5 })
  assert.deepEqual(snapshot, {
    id: 10,
    name: 'Film Grain LoRA',
    type: 'LORA',
    nsfw: false,
    creator: { username: 'maker' },
    stats: { downloadCount: 1234 },
    allowCommercialUse: ['Image', 'Sell'],
    versions: [{
      id: 20,
      name: 'v2',
      baseModel: 'SDXL 1.0',
      nsfwLevel: 'None',
      images: [{ url: 'https://image.civitai.com/a.jpeg', nsfwLevel: 'None' }],
    }],
    savedAt: 5,
  })
  assert.equal(civitaiFavoriteSnapshot({ name: 'no id' }), null)
})

test('a mature model stays marked mature in its snapshot', () => {
  const mature = model({ modelVersions: [{ id: 20, images: [{ url: 'https://image.civitai.com/x.jpeg', nsfwLevel: 'X' }] }] })
  const snapshot = civitaiFavoriteSnapshot(mature)
  assert.equal(snapshot.nsfw, true)
  assert.equal(snapshot.versions[0].nsfwLevel, 'X')
})

test('toggling adds newest first and removes again', () => {
  let list = []
  list = toggleCivitaiFavorite(list, model(), { now: 1 })
  list = toggleCivitaiFavorite(list, model({ id: 11, name: 'Second' }), { now: 2 })
  assert.deepEqual(list.map((entry) => entry.id), [11, 10])
  assert.equal(isCivitaiFavorite(list, 10), true)
  list = toggleCivitaiFavorite(list, { id: 10 })
  assert.deepEqual(list.map((entry) => entry.id), [11])
  assert.equal(isCivitaiFavorite(list, 10), false)
  assert.deepEqual(toggleCivitaiFavorite(list, { name: 'no id' }).map((entry) => entry.id), [11])
})

test('stored favorites are cleaned: junk dropped, duplicates merged, capped', () => {
  const a = civitaiFavoriteSnapshot(model(), { savedAt: 1 })
  const b = civitaiFavoriteSnapshot(model({ id: 12 }), { savedAt: 3 })
  assert.deepEqual(normalizeCivitaiFavorites([a, null, 'x', { id: -1 }, b, { ...a, savedAt: 0 }]).map((entry) => entry.id), [12, 10])
  assert.deepEqual(normalizeCivitaiFavorites('not a list'), [])
  const many = Array.from({ length: CIVITAI_FAVORITES_LIMIT + 5 }, (_, index) => ({ id: index + 1, savedAt: index }))
  assert.equal(normalizeCivitaiFavorites(many).length, CIVITAI_FAVORITES_LIMIT)
})

test('the Favorites filter uses the search row and hides mature favorites while the toggle is off', () => {
  const list = normalizeCivitaiFavorites([
    civitaiFavoriteSnapshot(model(), { savedAt: 3 }),
    civitaiFavoriteSnapshot(model({ id: 11, name: 'Portrait Checkpoint', type: 'Checkpoint', creator: { username: 'other' } }), { savedAt: 2 }),
    civitaiFavoriteSnapshot(model({ id: 12, name: 'Spicy', nsfw: true }), { savedAt: 1 }),
  ])

  const off = filterCivitaiFavorites(list, { nsfwEnabled: false })
  assert.deepEqual(off.models.map((entry) => entry.id), [10, 11])
  assert.equal(off.hiddenMature, 1)

  const on = filterCivitaiFavorites(list, { nsfwEnabled: true })
  assert.deepEqual(on.models.map((entry) => entry.id), [10, 11, 12])
  assert.equal(on.hiddenMature, 0)

  assert.deepEqual(filterCivitaiFavorites(list, { query: 'portrait' }).models.map((entry) => entry.id), [11])
  assert.deepEqual(filterCivitaiFavorites(list, { query: 'MAKER' }).models.map((entry) => entry.id), [10])
  assert.deepEqual(filterCivitaiFavorites(list, { types: ['lora', 'LoCon'] }).models.map((entry) => entry.id), [10])
  assert.deepEqual(filterCivitaiFavorites(list, { baseModel: 'sdxl 1.0' }).models.map((entry) => entry.id), [10, 11])
  assert.deepEqual(filterCivitaiFavorites(list, { baseModel: 'Pony' }).models, [])
})

test('favorites round-trip through the settings bridge', async () => {
  const store = {}
  const api = {
    getSetting: async (key) => store[key],
    setSetting: async (key, value) => { store[key] = JSON.parse(JSON.stringify(value)); return { success: true } },
  }
  assert.deepEqual(await readCivitaiFavorites(api), [])
  const list = toggleCivitaiFavorite([], model(), { now: 9 })
  assert.equal(await writeCivitaiFavorites(api, list), true)
  assert.ok(Array.isArray(store[CIVITAI_FAVORITES_SETTING_KEY]))
  assert.equal(JSON.stringify(store).includes('must not be stored'), false)
  assert.deepEqual(await readCivitaiFavorites(api), list)
})

test('a missing bridge or a refused write reports failure instead of throwing', async () => {
  assert.deepEqual(await readCivitaiFavorites(null), [])
  assert.deepEqual(await readCivitaiFavorites({ getSetting: async () => { throw new Error('boom') } }), [])
  assert.equal(await writeCivitaiFavorites(null, []), false)
  assert.equal(await writeCivitaiFavorites({ setSetting: async () => ({ success: false, error: 'no' }) }, []), false)
  assert.equal(await writeCivitaiFavorites({ setSetting: async () => { throw new Error('boom') } }, []), false)
})
