import test from 'node:test'
import assert from 'node:assert/strict'
import { SNAP_TYPES, buildClipEdgeSnapPoints, buildMarkerSnapPoints, findNearestSnapPoint } from './timelineSnapPoints.mjs'

const clips = [{ id: 'a', startTime: 0, duration: 2 }, { id: 'b', startTime: 5, duration: 1 }]
const markers = [{ id: 'm1', time: 3, color: '#f5c451' }, { id: 'b1', time: 3.5, kind: 'beat' }, { id: 'b2', time: 4, color: '#38bdf8' }]
const points = [{ time: 10, type: SNAP_TYPES.PLAYHEAD, priority: 1 }, ...buildClipEdgeSnapPoints(clips), ...buildMarkerSnapPoints(markers)]

test('markers and beat markers become snap points next to clip edges', () => {
  assert.deepEqual(buildMarkerSnapPoints(markers).map(p => [p.type, p.time, p.markerId]),
    [['marker', 3, 'm1'], ['beat', 3.5, 'b1'], ['beat', 4, 'b2']])
  assert.equal(buildClipEdgeSnapPoints(clips).length, 4)
  assert.deepEqual(buildMarkerSnapPoints([{ time: -1 }, { time: 'x' }, null]), [])
})

test('trimming or moving near a beat marker snaps to it', () => {
  const result = findNearestSnapPoint(points, 3.58, { threshold: 0.2 })
  assert.equal(result.snapped, true)
  assert.equal(result.time, 3.5)
  assert.equal(result.snapPoint.type, SNAP_TYPES.BEAT)
  assert.equal(findNearestSnapPoint(points, 3.9, { threshold: 0.2 }).time, 4)
})

test('the Snap toggle turns beat snapping off, and nothing snaps outside the threshold', () => {
  assert.deepEqual(findNearestSnapPoint(points, 3.58, { threshold: 0.2, enabled: false }), { snapped: false, time: 3.58 })
  assert.equal(findNearestSnapPoint(points, 3.75, { threshold: 0.2 }).snapped, false)
})

test('excluded clips do not snap to themselves but markers still do', () => {
  assert.equal(findNearestSnapPoint(points, 2.05, { threshold: 0.2, excludeClipIds: ['a'] }).snapped, false)
  assert.equal(findNearestSnapPoint(points, 2.05, { threshold: 0.2, excludeClipIds: new Set(['b']) }).time, 2)
  assert.equal(findNearestSnapPoint(points, 3.05, { threshold: 0.2, excludeClipIds: ['a', 'b'] }).time, 3)
})

test('tie-breaks keep the previous nearest-first behaviour', () => {
  const tie = [{ time: 1, type: 'clip_start', priority: 2 }, { time: 1.005, type: 'playhead', priority: 1 }]
  assert.equal(findNearestSnapPoint(tie, 1.002, { threshold: 0.1 }).snapPoint.type, 'clip_start')
  const tie2 = [{ time: 1.005, type: 'clip_start', priority: 2 }, { time: 1, type: 'playhead', priority: 1 }]
  assert.equal(findNearestSnapPoint(tie2, 1.004, { threshold: 0.1 }).snapPoint.type, 'clip_start')
})
