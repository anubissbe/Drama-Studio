import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'

import { getTimelineClipTileKind } from './timelineClipTile.mjs'

test('shape clips get a shape tile, not the video placeholder', () => {
  assert.equal(getTimelineClipTileKind({ type: 'shape' }), 'shape')
  assert.equal(getTimelineClipTileKind({ type: 'text' }), 'text')
  assert.equal(getTimelineClipTileKind({ type: 'image' }), 'image')
  assert.equal(getTimelineClipTileKind({ type: 'video' }), 'video')
})

test('the timeline renders the shape tile and an offline state for media clips', () => {
  const source = readFileSync(new URL('../components/Timeline.jsx', import.meta.url), 'utf8')
  assert.match(source, /data-testid="shape-tile"/)
  assert.match(source, /tileKind === 'shape'/)
  assert.match(source, /isTimelineClipMediaOffline\(/)
  assert.match(source, /Media offline/)
})
