import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'

const require = createRequire(import.meta.url)
const code = buildSync({
  stdin: { contents: `export { useTimelineStore } from './src/stores/timelineStore'; export * from './src/utils/clipBakeSignature'`,
    resolveDir: fileURLToPath(new URL('../../', import.meta.url)) },
  bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent', external: ['react', 'zustand', 'zustand/*'],
}).outputFiles[0].text
const memoryStorage = { getItem: () => null, setItem() {}, removeItem() {} }
Object.defineProperty(globalThis, 'localStorage', { value: memoryStorage, configurable: true, writable: true })
const output = { exports: {} }
Function('require', 'module', 'exports', 'localStorage', code)(require, output, output.exports, memoryStorage)
const { useTimelineStore: store, getLegacyClipBakeSignature, isFullBakeFresh } = output.exports
const initial = store.getState()

const ORIGINAL = 'file:///C:/Users/me/projects/EC%20Round2/assets/images/still.png'
const clip = patch => ({ id: 'clip-8', type: 'image', trackId: 'video-1', assetId: 'still', startTime: 0, duration: 5,
  trimStart: 0, trimEnd: 5, sourceDuration: Infinity, url: ORIGINAL, ...patch })
const timeline = clips => ({ tracks: [{ id: 'video-1', type: 'video' }, { id: 'text-1', type: 'video' }], clips, transitions: [], markers: [] })

test('saved clips keep no blob: URLs and no file:// URLs into a project folder', () => {
  store.setState({ ...initial, ...timeline([
    clip(),
    clip({ id: 'clip-2', type: 'video', assetId: 'talking', url: 'blob:file:///f776f89f', thumbnail: 'blob:file:///thumb' }),
    clip({ id: 'clip-3', type: 'video', assetId: 'web', url: 'https://example.com/a.mp4' }),
  ]) })
  const saved = JSON.parse(JSON.stringify(store.getState().getProjectData()))
  const byId = Object.fromEntries(saved.clips.map(item => [item.id, item]))
  assert.equal(byId['clip-8'].url, undefined)
  assert.equal(byId['clip-2'].url, undefined)
  assert.equal(byId['clip-2'].thumbnail, undefined)
  assert.equal(byId['clip-3'].url, 'https://example.com/a.mp4')
  assert.doesNotMatch(JSON.stringify(saved), /blob:|file:\/\//)
})

test('opening an older save drops clip URLs that point at another project folder', () => {
  store.getState().loadFromProject(timeline([clip()]), [{ id: 'still', type: 'image' }], 30)
  assert.equal(store.getState().clips[0].url, undefined)
  assert.equal(store.getState().clips[0].assetId, 'still')
})

test('a full bake signed with the old clip URL stays fresh through save and load', () => {
  const baked = clip({ cacheStatus: 'cached', cacheKind: 'full', cacheUrl: 'file:///bake.mp4', cachePath: 'cache/clip-8.mp4' })
  const legacyBaked = { ...baked, cacheSignature: getLegacyClipBakeSignature(baked) }
  assert.equal(isFullBakeFresh(legacyBaked), true)
  store.setState({ ...initial, ...timeline([legacyBaked]) })
  const saved = JSON.parse(JSON.stringify(store.getState().getProjectData())).clips[0]
  assert.equal(saved.url, undefined)
  assert.equal(isFullBakeFresh({ ...saved, cacheUrl: 'file:///bake.mp4' }), true)
})
