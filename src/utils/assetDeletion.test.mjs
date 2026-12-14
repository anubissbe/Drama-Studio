import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'

import {
  buildAssetDeletionMessage,
  countAssetTimelineUsage,
  getClipStoredMediaUrl,
  isTimelineClipMediaOffline,
} from './assetDeletion.mjs'

test('counts clips on the open timeline from live clips and on other timelines from the project', () => {
  const usage = countAssetTimelineUsage(['still'], {
    currentTimelineId: 't1',
    currentClips: [{ id: 'c1', assetId: 'still' }, { id: 'c2', assetId: 'other' }],
    timelines: [
      { id: 't1', clips: [] }, // stale saved copy of the open timeline: ignored
      { id: 't2', clips: [{ id: 'c3', assetId: 'still' }, { id: 'c4', assetId: 'still' }] },
    ],
  })
  assert.deepEqual(usage, { clipCount: 3, timelineCount: 2 })
})

test('the delete confirmation names the asset and warns about the clip that uses it', () => {
  const message = buildAssetDeletionMessage([{ id: 'a1', name: 'still.png' }], { clipCount: 1, timelineCount: 1 })
  assert.match(message, /"still\.png"/)
  assert.match(message, /used by 1 clip on the timeline/)
  assert.match(message, /media offline/)
})

test('unused assets get a short named confirmation', () => {
  assert.equal(
    buildAssetDeletionMessage([{ id: 'a1', name: 'speech.wav' }], { clipCount: 0 }),
    'Remove "speech.wav" from the project?'
  )
  assert.equal(
    buildAssetDeletionMessage([{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }], {}),
    'Remove 4 assets from the project?'
  )
})

test('media clips whose asset is gone are offline; generated clips never are', () => {
  assert.equal(isTimelineClipMediaOffline({ type: 'image', assetId: 'still' }, null), true)
  assert.equal(isTimelineClipMediaOffline({ type: 'image', assetId: 'still' }, { id: 'still' }), false)
  assert.equal(isTimelineClipMediaOffline({ type: 'shape', assetId: null }, null), false)
  assert.equal(isTimelineClipMediaOffline({ type: 'text' }, null), false)
})

test('the Assets panel uses the named usage message for every delete path', () => {
  const source = readFileSync(new URL('../components/panels/AssetsPanel.jsx', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /'Remove this asset from the project\?'/)
  assert.match(source, /buildAssetDeletionMessage\(/)
})

test('the preview gets no stored clip URL for a deleted (offline) asset', () => {
  const still = { id: 'clip-8', type: 'image', assetId: 'still', url: 'blob:file:///still-session' }
  assert.equal(getClipStoredMediaUrl(still, null), null)
  assert.equal(getClipStoredMediaUrl(still, { id: 'still' }), 'blob:file:///still-session')
  assert.equal(getClipStoredMediaUrl({ id: 'legacy', type: 'video', url: 'file:///a.mp4' }, null), 'file:///a.mp4')
})

test('both preview renderers treat offline clips as having no media', () => {
  const canvas = readFileSync(new URL('../components/CanvasPreviewRenderer.jsx', import.meta.url), 'utf8')
  const start = canvas.indexOf('function resolvePreviewUrl(')
  const body = canvas.slice(start, canvas.indexOf('\n}\n', start))
  assert.ok(body.indexOf('isTimelineClipMediaOffline(clip, asset)') > 0)
  assert.ok(body.indexOf('isTimelineClipMediaOffline(clip, asset)') < body.indexOf('clip.cacheUrl'))
  const layers = readFileSync(new URL('../components/VideoLayerRenderer.jsx', import.meta.url), 'utf8')
  const hook = layers.slice(layers.indexOf('function useClipUrl('), layers.indexOf('function useClipUrl(') + 6000)
  assert.match(hook, /if \(assetMissing\) return \{ url: null/)
})
