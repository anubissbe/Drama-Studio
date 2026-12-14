import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'

import { VideoCache, releaseVideoElement } from './videoCache.js'

function fakeVideo(src) {
  const calls = []
  return {
    calls,
    src,
    hasSrc: true,
    pause() { calls.push('pause') },
    removeAttribute(name) { if (name === 'src') { this.hasSrc = false; this.src = '' } calls.push(`remove:${name}`) },
    load() { calls.push('load') },
  }
}

test('releasing a pooled video drops its source and reloads so the file handle closes', () => {
  const video = fakeVideo('comfystudio://C:/Projects/EC Round1/assets/video/talking.mp4')
  releaseVideoElement(video)
  assert.equal(video.hasSrc, false)
  assert.deepEqual(video.calls, ['pause', 'remove:src', 'load'])
})

test('clearing the cache releases every pooled element', () => {
  const cache = new VideoCache()
  const a = fakeVideo('a.mp4')
  const b = fakeVideo('b.mp4')
  cache.cache.set('clip-1', { videoElement: a, url: 'a.mp4' })
  cache.cache.set('clip-2', { videoElement: b, url: 'b.mp4' })
  cache.activeElements.add('clip-1')
  cache.clear()
  assert.equal(cache.cache.size, 0)
  assert.equal(cache.activeElements.size, 0)
  for (const video of [a, b]) {
    assert.equal(video.hasSrc, false)
    assert.ok(video.calls.includes('load'), 'load() must run after dropping src')
  }
})

test('closing a project releases the pooled preview videos', () => {
  const source = readFileSync(new URL('../stores/projectStore.js', import.meta.url), 'utf8')
  const start = source.indexOf('closeProject: async')
  const body = source.slice(start, source.indexOf('\n      },', start))
  assert.match(body, /videoCache\.clear\(\)/)
})
