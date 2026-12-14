// E2E captions-audio round 2: a file dropped 2-4 px into a lane (time ~0.1 s)
// was imported into the bin but no clip was placed, a new copy every try.
// At 0 s the playhead's grab strip covers the first pixels of every lane, so
// the drop hit the playhead and fell through to the editor-wide bin import.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { URL } from 'node:url'
import { findTrackLaneIdAtPointer, findTrackLaneIdInElements } from './timelineDropLane.mjs'

const el = (dataset) => ({ dataset })

test('finds the lane under an overlay, topmost first', () => {
  const playhead = el({ testid: 'timeline-playhead-line' })
  const wrapper = el({ testid: 'timeline-playhead' })
  const lane = el({ trackLane: 'true', trackId: 'audio-1' })
  const other = el({ trackLane: 'true', trackId: 'video-1' })
  assert.equal(findTrackLaneIdInElements([playhead, wrapper, lane, other]), 'audio-1')
  assert.equal(findTrackLaneIdInElements([playhead, wrapper]), null)
  assert.equal(findTrackLaneIdInElements([el({ trackLane: 'true' })]), null)
  assert.equal(findTrackLaneIdInElements(null), null)
})

test('reads the elements at the drop point', () => {
  const calls = []
  const doc = { elementsFromPoint: (x, y) => { calls.push([x, y]); return [el({}), el({ trackLane: 'true', trackId: 'a1' })] } }
  assert.equal(findTrackLaneIdAtPointer({ clientX: 203, clientY: 410 }, doc), 'a1')
  assert.deepEqual(calls, [[203, 410]])
  assert.equal(findTrackLaneIdAtPointer({ clientX: Number.NaN, clientY: 1 }, doc), null)
  assert.equal(findTrackLaneIdAtPointer({ clientX: 1, clientY: 1 }, {}), null)
})

test('the timeline lanes carry their track id and the playhead forwards drops to them', () => {
  const source = readFileSync(new URL('../components/Timeline.jsx', import.meta.url), 'utf8')
  const lanes = source.match(/data-track-lane="true"\s+data-track-id=\{track\.id\}/g) || []
  assert.equal(lanes.length, 2, 'video and audio lanes both expose data-track-id')
  const playhead = source.slice(source.indexOf('ref={playheadElRef}'), source.indexOf('ref={playheadElRef}') + 600)
  assert.match(playhead, /onDragOver=\{forwardOverlayDragOver\}/)
  assert.match(playhead, /onDrop=\{forwardOverlayDrop\}/)
  assert.match(source, /const forwardOverlayDrop = \(e\) => \{[\s\S]{0,400}handleDrop\(e, trackId\)/)
})
