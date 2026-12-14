import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { planSpriteResume, seekVideoForFrame, stripSessionSpriteFields, withTimeout } from './assetSpriteState.mjs'

const require = createRequire(import.meta.url)
const code = buildSync({ entryPoints: [fileURLToPath(new URL('../stores/assetsStore.js', import.meta.url))],
  bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent', external: ['react', 'zustand', 'zustand/*'],
}).outputFiles[0].text
const memoryStorage = { getItem: () => null, setItem() {}, removeItem() {} }
// zustand/persist is external and reads the global; newer Node ships an
// unusable global localStorage without --localstorage-file.
Object.defineProperty(globalThis, 'localStorage', { value: memoryStorage, configurable: true, writable: true })
const output = { exports: {} }
Function('require', 'module', 'exports', 'localStorage', code)(require, output, output.exports, memoryStorage)
const assets = output.exports.useAssetsStore

const interrupted = { id: 'talking', type: 'video', name: 'talking.mp4', isImported: true, path: 'assets/video/talking.mp4',
  url: 'blob:file:///dead', duration: 20, spriteGenerating: true }
const done = { id: 'shaky', type: 'video', name: 'shaky.mp4', isImported: true, path: 'assets/video/shaky.mp4', duration: 5,
  sprite: { url: 'blob:file:///old-sprite', blob: {}, spritePath: 'C:/p/thumbnails/shaky/sprite.jpg', frames: [{ x: 0 }], width: 10, height: 10 } }

test('saving a project drops the live sprite job flag and session sprite URLs', () => {
  assets.setState({ assets: [interrupted, done] })
  const saved = JSON.parse(JSON.stringify(assets.getState().getProjectData()))
  assert.equal('spriteGenerating' in saved[0], false)
  assert.equal(saved[1].sprite.url, undefined)
  assert.equal('blob' in saved[1].sprite, false)
  assert.equal(saved[1].sprite.spritePath, done.sprite.spritePath)
})

test('opening a project saved mid-job does not leave the asset stuck on Generating', async () => {
  await assets.getState().loadFromProject([interrupted, done], null)
  const [talking, shaky] = assets.getState().assets
  assert.equal(talking.spriteGenerating, undefined)
  assert.equal(shaky.sprite.url, undefined)
  assert.deepEqual(planSpriteResume([interrupted, done]), { reload: ['shaky'], regenerate: ['talking'] })
})

test('stripSessionSpriteFields keeps clean records untouched', () => {
  const clean = { id: 'a', type: 'video', sprite: { url: 'file:///x.jpg', spritePath: 'x' } }
  assert.equal(stripSessionSpriteFields(clean), clean)
})

const fakeVideo = ({ fireSeeked = true } = {}) => {
  const listeners = new Set()
  return {
    addEventListener: (_, fn) => listeners.add(fn),
    removeEventListener: (_, fn) => listeners.delete(fn),
    set currentTime(value) { if (fireSeeked) setTimeout(() => [...listeners].forEach(fn => fn()), 1) },
    get listenerCount() { return listeners.size },
  }
}

test('a seek whose animation frames never run still finishes', async () => {
  const video = fakeVideo()
  await seekVideoForFrame(video, 1, { nextFrame: () => {}, frameFallbackMs: 5, timeoutMs: 500 })
  assert.equal(video.listenerCount, 0)
})

test('a seek that never fires seeked fails instead of holding the sprite queue', async () => {
  const video = fakeVideo({ fireSeeked: false })
  await assert.rejects(seekVideoForFrame(video, 1, { timeoutMs: 10 }), /timed out/)
  assert.equal(video.listenerCount, 0)
  await assert.rejects(withTimeout(new Promise(() => {}), 10, 'Sprite timed out'), /Sprite timed out/)
})
