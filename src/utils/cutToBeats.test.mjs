import test from 'node:test'
import assert from 'node:assert/strict'
import {
  analyzePacing, buildBeatGridFrames, describeCutToBeatsPlan, getBeatIntervalSeconds, getBeatTimes, isBeatMarker, planCutToBeats,
} from './cutToBeats.mjs'

const FPS = 24
const tracks = [{ id: 'v1', name: 'Video 1', type: 'video' }, { id: 'a1', name: 'Audio 1', type: 'audio' }]
const clip = (id, startTime, duration, patch = {}) => ({ id, name: id, trackId: 'v1', type: 'video', startTime, duration,
  trimStart: 0, trimEnd: duration, sourceDuration: 100, ...patch })
// A beat every 0.5s (120 BPM) from 0 to 20s.
const beatMarkers = Array.from({ length: 41 }, (_, i) => ({ id: `m${i}`, time: i * 0.5, color: '#38bdf8', kind: 'beat', label: '' }))
const starts = plan => plan.clips.filter(c => plan.shots.some(s => s.clipId === c.id)).map(c => [c.id, c.startTime, c.duration])

test('beat markers are recognised by kind or the legacy beat colour; other markers are ignored', () => {
  assert.equal(isBeatMarker({ time: 1, kind: 'beat' }), true)
  assert.equal(isBeatMarker({ time: 1, color: '#38BDF8' }), true)
  assert.equal(isBeatMarker({ time: 1, color: '#f5c451' }), false)
  assert.deepEqual(getBeatTimes([{ time: 2, kind: 'beat' }, { time: 1, color: '#38bdf8' }, { time: 1.01, kind: 'beat' }, { time: 3 }], FPS), [1, 2])
  assert.equal(getBeatIntervalSeconds([0, 0.5, 1, 1.5, 3]), 0.5)
  assert.equal(getBeatIntervalSeconds([1]), null)
})

test('the grid takes every N beats from the anchor, and downbeats every bar from the first beat', () => {
  const beats = [0, 12, 24, 36, 48, 60, 72, 84, 96]
  assert.deepEqual(buildBeatGridFrames(beats, { anchorFrame: 0, everyNBeats: 2 }), [24, 48, 72, 96])
  assert.deepEqual(buildBeatGridFrames(beats, { anchorFrame: 13, everyNBeats: 2 }), [24, 48, 72, 96])
  assert.deepEqual(buildBeatGridFrames(beats, { anchorFrame: 10, everyNBeats: 3 }), [12, 48, 84])
  assert.deepEqual(buildBeatGridFrames(beats, { anchorFrame: 0, downbeatsOnly: true }), [48, 96])
  assert.deepEqual(buildBeatGridFrames(beats, { anchorFrame: 0, downbeatsOnly: true, beatsPerBar: 3 }), [36, 72])
  assert.deepEqual(buildBeatGridFrames(beats, { anchorFrame: 200 }), [])
})

test('every beat: clips are laid end-to-end, tails trimmed to the last beat they reach, order kept', () => {
  const clips = [clip('a', 0, 1.3), clip('b', 2, 2.2), clip('c', 5, 0.9)]
  const plan = planCutToBeats({ clips, tracks, markers: beatMarkers, fps: FPS, clipIds: ['a', 'b', 'c'] })
  assert.equal(plan.ok, true)
  assert.equal(plan.changed, true)
  assert.deepEqual(starts(plan), [['a', 0, 1], ['b', 1, 2], ['c', 3, 0.5]])
  const b = plan.clips.find(c => c.id === 'b')
  assert.equal(b.trimEnd, 2, 'trimEnd follows the shorter tail')
  assert.deepEqual(plan.shots.map(s => s.status), ['trimmed', 'trimmed', 'trimmed'])
  assert.equal(plan.beatIntervalSeconds, 0.5)
  assert.match(describeCutToBeatsPlan(plan), /3 clips cut every beat on "Video 1"/)
})

test('every 4 beats and downbeats only cut on the coarser grid', () => {
  const clips = [clip('a', 0, 4.4), clip('b', 4.4, 3)]
  const every4 = planCutToBeats({ clips, tracks, markers: beatMarkers, fps: FPS, clipIds: ['a', 'b'], everyNBeats: 4 })
  assert.deepEqual(starts(every4), [['a', 0, 4], ['b', 4, 2]])
  const bars = planCutToBeats({ clips, tracks, markers: beatMarkers, fps: FPS, clipIds: ['a', 'b'], downbeatsOnly: true, everyNBeats: 2 })
  assert.deepEqual(starts(bars), [['a', 0, 4], ['b', 4, 3]])
  assert.equal(bars.shots[1].status, 'short', 'b (3s) is shorter than one 2-bar span (4s)')
})

test('a video shorter than the beat keeps its length and the next clip waits for the next beat', () => {
  const clips = [clip('a', 0, 0.25), clip('b', 1, 1.2)]
  const plan = planCutToBeats({ clips, tracks, markers: beatMarkers, fps: FPS, clipIds: ['a', 'b'] })
  assert.deepEqual(starts(plan), [['a', 0, 0.25], ['b', 0.5, 1]])
  assert.equal(plan.counts.short, 1)
  assert.match(describeCutToBeatsPlan(plan), /shorter than the beat/)
})

test('a still shorter than the beat is held to the next beat', () => {
  const clips = [clip('a', 0, 0.25, { type: 'image', trimEnd: undefined }), clip('b', 1, 1.2)]
  const plan = planCutToBeats({ clips, tracks, markers: beatMarkers, fps: FPS, clipIds: ['a', 'b'] })
  assert.deepEqual(starts(plan), [['a', 0, 0.5], ['b', 0.5, 1]])
  assert.equal(plan.shots[0].status, 'held')
})

test('gaps between clips are closed; a first clip off the beat keeps its start and cuts on the next beat', () => {
  const clips = [clip('a', 0.25, 1), clip('b', 3, 1)]
  const plan = planCutToBeats({ clips, tracks, markers: beatMarkers, fps: FPS, trackId: 'v1' })
  assert.deepEqual(starts(plan), [['a', 0.25, 0.75], ['b', 1, 1]])
})

test('clips past the last beat are laid end-to-end unchanged', () => {
  const markers = [0, 0.5, 1].map((time, i) => ({ id: `b${i}`, time, kind: 'beat' }))
  const clips = [clip('a', 0, 0.7), clip('b', 2, 1)]
  const plan = planCutToBeats({ clips, tracks, markers, fps: FPS, clipIds: ['a', 'b'] })
  assert.deepEqual(starts(plan), [['a', 0, 0.5], ['b', 0.5, 0.5]])
  const later = planCutToBeats({ clips: [clip('a', 0, 1), clip('b', 2, 1)], tracks, markers, fps: FPS, clipIds: ['a', 'b'] })
  assert.deepEqual(starts(later), [['a', 0, 1], ['b', 1, 1]])
  assert.equal(later.shots[1].status, 'past-beats')
})

test('linked sound follows its picture; a clip that would cover an unselected one moves to a free layer', () => {
  const clips = [
    clip('a', 0, 1.3, { linkGroupId: 'g1' }), { ...clip('a-snd', 0, 1.3, { linkGroupId: 'g1' }), trackId: 'a1', type: 'audio' },
    clip('keep', 1.1, 0.4), clip('b', 3, 2),
  ]
  const plan = planCutToBeats({ clips, tracks, markers: beatMarkers, fps: FPS, clipIds: ['a', 'a-snd', 'b'] })
  assert.equal(plan.ok, true, plan.reason)
  const byId = Object.fromEntries(plan.clips.map(c => [c.id, c]))
  assert.deepEqual([byId['a-snd'].startTime, byId['a-snd'].duration, byId['a-snd'].trimEnd], [0, 1, 1])
  assert.deepEqual([byId.keep.startTime, byId.keep.trackId], [1.1, 'v1'], 'the unselected clip is never overwritten')
  assert.equal(byId.b.startTime, 1)
  assert.notEqual(byId.b.trackId, 'v1', 'b went to a free layer')
  assert.equal(plan.tracks.length, 3)
  assert.equal(plan.relocated.length, 1)
})

test('refusals: no beats, locked track, transitions, reversed, mismatched link, clips on two tracks', () => {
  const clips = [clip('a', 0, 1.3), clip('b', 2, 1)]
  assert.equal(planCutToBeats({ clips, tracks, markers: [{ time: 1, color: '#f5c451' }], fps: FPS, clipIds: ['a'] }).code, 'no-beats')
  assert.equal(planCutToBeats({ clips, tracks: [{ ...tracks[0], locked: true }, tracks[1]], markers: beatMarkers, fps: FPS, clipIds: ['a'] }).code, 'locked-track')
  assert.equal(planCutToBeats({ clips, tracks, transitions: [{ id: 't', clipAId: 'a', clipBId: 'b' }], markers: beatMarkers, fps: FPS, clipIds: ['a', 'b'] }).code, 'has-transitions')
  assert.equal(planCutToBeats({ clips: [clip('a', 0, 1, { reverse: true })], tracks, markers: beatMarkers, fps: FPS, clipIds: ['a'] }).code, 'reversed-clip')
  const linked = [clip('a', 0, 1.3, { linkGroupId: 'g' }), { ...clip('s', 0.5, 1, { linkGroupId: 'g' }), trackId: 'a1', type: 'audio' }]
  assert.equal(planCutToBeats({ clips: linked, tracks, markers: beatMarkers, fps: FPS, clipIds: ['a'] }).code, 'split-link')
  const twoTracks = [clip('a', 0, 1.3), { ...clip('m', 0, 10), trackId: 'a1', type: 'audio' }]
  assert.equal(planCutToBeats({ clips: twoTracks, tracks, markers: beatMarkers, fps: FPS, clipIds: ['a', 'm'] }).code, 'multiple-tracks')
})

test('explicit beatTimes override markers; already-on-beat clips report no change', () => {
  const clips = [clip('a', 0, 1), clip('b', 1, 1)]
  const plan = planCutToBeats({ clips, tracks, markers: [], beatTimes: [0, 1, 2], fps: FPS, clipIds: ['a', 'b'] })
  assert.equal(plan.ok, true)
  assert.equal(plan.changed, false)
  assert.equal(describeCutToBeatsPlan(plan), 'These clips already cut on the beat.')
})

test('pacing: average shot vs beat interval and long shots', () => {
  const clips = [clip('a', 0, 1), clip('b', 1, 6), clip('c', 7, 2), { ...clip('m', 0, 10), trackId: 'a1', type: 'audio' }]
  const pacing = analyzePacing({ clips, tracks, markers: beatMarkers, fps: FPS })
  assert.equal(pacing.track.id, 'v1')
  assert.equal(pacing.shotCount, 3)
  assert.equal(pacing.averageShotSeconds, 3)
  assert.equal(pacing.beatIntervalSeconds, 0.5)
  assert.equal(pacing.bpm, 120)
  assert.equal(pacing.averageShotBeats, 6)
  assert.deepEqual(pacing.longShots.map(s => [s.clipId, s.beats]), [['b', 12]])
  assert.match(pacing.hint, /1 shot runs longer than 8 beats/)
  const noBeats = analyzePacing({ clips, tracks, markers: [], fps: FPS, longShotSeconds: 5 })
  assert.equal(noBeats.beatIntervalSeconds, null)
  assert.deepEqual(noBeats.longShots.map(s => s.clipId), ['b'])
  assert.match(noBeats.hint, /Detect beats/)
})

test('a selection that includes the music keeps only the shots and their linked sound', async () => {
  const { pickCutToBeatsSelection } = await import('./cutToBeats.mjs')
  const clips = [clip('a', 0, 1, { linkGroupId: 'g' }), { ...clip('a-snd', 0, 1, { linkGroupId: 'g' }), trackId: 'a1', type: 'audio' },
    { ...clip('song', 0, 10), trackId: 'a1', type: 'audio' }, clip('b', 1, 1)]
  assert.deepEqual(pickCutToBeatsSelection(clips, ['a', 'a-snd', 'song', 'b']), ['a', 'a-snd', 'b'])
  assert.deepEqual(pickCutToBeatsSelection(clips, ['song']), ['song'])
  assert.deepEqual(pickCutToBeatsSelection(clips, []), [])
})
