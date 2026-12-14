import test from 'node:test'
import assert from 'node:assert/strict'
import buildEdl, { makeReelName } from './edlExporter.js'
import { framesToTimecode, resolveRate, timecodeToFrames } from './interchangeTimeline.js'

const eventLines = (edl) => edl.split('\r\n').filter((line) => /^\d{3}\s/.test(line))

function baseProject(overrides = {}) {
  return {
    timelineName: 'Main Edit',
    timelineSettings: { width: 1920, height: 1080, fps: 24 },
    timeline: {
      tracks: [
        { id: 'v2', type: 'video', name: 'Titles' },
        { id: 'v1', type: 'video', name: 'Picture' },
        { id: 'a1', type: 'audio', name: 'Dialogue' },
      ],
      clips: [],
      transitions: [],
    },
    assets: [
      { id: 'shot-a', name: 'Shot A', type: 'video', absolutePath: 'C:\\Media\\interview take 1.mp4', duration: 60 },
      { id: 'shot-b', name: 'Shot B', type: 'video', absolutePath: 'C:\\Media\\broll-street.mov', duration: 60 },
      { id: 'music', name: 'Music', type: 'audio', absolutePath: 'D:/Audio/score.wav', duration: 120 },
    ],
    ...overrides,
  }
}

test('timecode formatting at 23.976, 24, 25, 29.97 DF and 30', () => {
  const r23 = resolveRate(23.976)
  assert.equal(r23.nominal, 24)
  assert.equal(framesToTimecode(86400, r23), '01:00:00:00')
  assert.equal(framesToTimecode(25, resolveRate(24)), '00:00:01:01')
  assert.equal(framesToTimecode(25 * 61 + 3, resolveRate(25)), '00:01:01:03')
  assert.equal(framesToTimecode(30 * 3600, resolveRate(30)), '01:00:00:00')

  const df = resolveRate(29.97)
  assert.equal(df.dropFrameCapable, true)
  assert.equal(framesToTimecode(1799, df, { dropFrame: true }), '00:00:59;29')
  assert.equal(framesToTimecode(1800, df, { dropFrame: true }), '00:01:00;02')
  assert.equal(framesToTimecode(17982, df, { dropFrame: true }), '00:10:00;00')
  assert.equal(framesToTimecode(107892, df, { dropFrame: true }), '01:00:00;00')
  assert.equal(timecodeToFrames('01:00:00;00', df, { dropFrame: true }), 107892)
  assert.equal(timecodeToFrames('00:01:00;02', df, { dropFrame: true }), 1800)
  for (const frames of [0, 1, 1799, 1800, 17981, 17982, 50000, 107892]) {
    assert.equal(timecodeToFrames(framesToTimecode(frames, df, { dropFrame: true }), df, { dropFrame: true }), frames)
  }
  assert.equal(framesToTimecode(1800, df), '00:01:00:00', 'non-drop at 29.97 counts straight')
  assert.equal(framesToTimecode(3600, resolveRate(59.94), { dropFrame: true }), '00:01:00;04')
})

test('reel names come from file names, sanitized, truncated and unique', () => {
  const used = new Map()
  assert.equal(makeReelName('interview take 1.mp4', used, 'a'), 'INTERVIE')
  assert.equal(makeReelName('interview take 2.mp4', used, 'b'), 'INTERVI2')
  assert.equal(makeReelName('interview take 1.mp4', used, 'a'), 'INTERVIE', 'same asset keeps its reel')
  assert.equal(makeReelName('***.mov', used, 'c'), 'AX')
})

test('multi-clip track with gaps writes cuts with source and record timecode', () => {
  const project = baseProject()
  project.timeline.clips = [
    { id: 'c1', trackId: 'v1', assetId: 'shot-a', type: 'video', name: 'Interview', startTime: 0, duration: 2, trimStart: 10 },
    { id: 'c2', trackId: 'v1', assetId: 'shot-b', type: 'video', name: 'Street', startTime: 3, duration: 1.5, trimStart: 0 },
    { id: 'm1', trackId: 'a1', assetId: 'music', type: 'audio', name: 'Score', startTime: 0, duration: 4.5, trimStart: 0 },
  ]
  const { edl, warnings, eventCount, videoTrack } = buildEdl(project)
  assert.equal(videoTrack.id, 'v1')
  assert.equal(eventCount, 3)
  assert.deepEqual(warnings, [])
  assert.match(edl, /^TITLE: Main Edit\r\nFCM: NON-DROP FRAME\r\n/)
  const lines = eventLines(edl)
  assert.equal(lines[0], '001  INTERVIE V     C        00:00:10:00 00:00:12:00 01:00:00:00 01:00:02:00')
  assert.equal(lines[1], '002  SCORE    A     C        00:00:00:00 00:00:04:12 01:00:00:00 01:00:04:12')
  assert.equal(lines[2], '003  BROLL_ST V     C        00:00:00:00 00:00:01:12 01:00:03:00 01:00:04:12')
  assert.match(edl, /\* FROM CLIP NAME: Interview\r\n\* SOURCE FILE: interview take 1\.mp4/)
})

test('29.97 timeline writes a drop-frame EDL', () => {
  const project = baseProject({ timelineSettings: { fps: 29.97 } })
  project.timeline.clips = [
    { id: 'c1', trackId: 'v1', assetId: 'shot-a', type: 'video', name: 'Long', startTime: 0, duration: 70, trimStart: 0 },
  ]
  const { edl } = buildEdl(project)
  assert.match(edl, /FCM: DROP FRAME/)
  assert.equal(eventLines(edl)[0], '001  INTERVIE V     C        00:00:00;00 00:01:10;00 01:00:00;00 01:01:10;00')
})

test('between transitions become D events and fades dissolve from black', () => {
  const project = baseProject()
  project.timeline.clips = [
    { id: 'c1', trackId: 'v1', assetId: 'shot-a', type: 'video', name: 'One', startTime: 0, duration: 2, trimStart: 5 },
    { id: 'c2', trackId: 'v1', assetId: 'shot-b', type: 'video', name: 'Two', startTime: 2, duration: 2, trimStart: 1 },
  ]
  project.timeline.transitions = [
    { id: 't1', kind: 'between', clipAId: 'c1', clipBId: 'c2', type: 'dissolve', duration: 0.5, contributions: { clipA: 0.25, clipB: 0.25 } },
    { id: 't2', kind: 'edge', clipId: 'c1', edge: 'in', type: 'fade-black', duration: 0.5 },
    { id: 't3', kind: 'edge', clipId: 'c2', edge: 'out', type: 'wipe-left', duration: 1 },
  ]
  const { edl, warnings } = buildEdl(project)
  const lines = eventLines(edl)
  assert.deepEqual(lines, [
    '001  BL       V     C        00:00:00:00 00:00:00:00 01:00:00:00 01:00:00:00',
    '001  INTERVIE V     D    012 00:00:05:00 00:00:06:18 01:00:00:00 01:00:01:18',
    '002  INTERVIE V     C        00:00:06:18 00:00:06:18 01:00:01:18 01:00:01:18',
    '002  BROLL_ST V     D    012 00:00:00:18 00:00:02:00 01:00:01:18 01:00:03:00',
    '003  BROLL_ST V     C        00:00:02:00 00:00:02:00 01:00:03:00 01:00:03:00',
    '003  BL       V     D    024 00:00:00:00 00:00:01:00 01:00:03:00 01:00:04:00',
  ])
  assert.match(edl, /\* FROM CLIP NAME: One\r\n\* TO CLIP NAME: Two/)
  assert.ok(warnings.some((warning) => /wipe-left was written as a dissolve/.test(warning)))
})

test('speed changes write M2 lines with the playback rate', () => {
  const project = baseProject()
  project.timeline.clips = [
    { id: 'fast', trackId: 'v1', assetId: 'shot-a', type: 'video', name: 'Fast', startTime: 0, duration: 1, trimStart: 2, speed: 2 },
    { id: 'back', trackId: 'v1', assetId: 'shot-b', type: 'video', name: 'Back', startTime: 1, duration: 1, trimStart: 0, reverse: true },
  ]
  const { edl } = buildEdl(project)
  assert.match(edl, /^M2 {3}INTERVIE {7}048\.0 {16}00:00:02:00$/m)
  assert.match(edl, /^M2 {3}BROLL_ST {7}-024\.0 {16}00:00:00:00$/m)
})

test('other video tracks, text and compound clips produce warnings', () => {
  const project = baseProject()
  project.timeline.clips = [
    { id: 'c1', trackId: 'v1', assetId: 'shot-a', type: 'video', name: 'Base', startTime: 0, duration: 2 },
    { id: 'c2', trackId: 'v2', assetId: 'shot-b', type: 'video', name: 'Overlay', startTime: 0, duration: 1 },
    { id: 'title', trackId: 'v2', type: 'text', name: 'Title', startTime: 1, duration: 1 },
    { id: 'comp', trackId: 'v1', type: 'compound', name: 'Nest', startTime: 2, duration: 1 },
  ]
  const { warnings, eventCount } = buildEdl(project)
  assert.equal(eventCount, 1)
  assert.ok(warnings.some((warning) => /V2 "Titles" \(1 clip\) is not in this EDL/.test(warning)))
  assert.ok(warnings.some((warning) => /1 text\/title clip left out \("Title"\)/.test(warning)))
  assert.ok(warnings.some((warning) => /1 compound clip \("Nest"\) left out/.test(warning)))

  const v2 = buildEdl({ ...project, videoTrackId: 'v2', includeAudio: false })
  assert.equal(v2.videoTrack.label, 'V2')
  assert.match(v2.edl, /BROLL_ST V {5}C/)
})

test('clip effects such as Chroma Key are listed as not carried over', () => {
  const project = baseProject()
  project.timeline.clips = [
    { id: 'c1', trackId: 'v1', assetId: 'shot-a', type: 'video', name: 'talking.mp4', startTime: 0, duration: 2, trimStart: 0 },
    {
      id: 'c2', trackId: 'v1', assetId: 'shot-b', type: 'video', name: 'greenscreen.mp4', startTime: 2, duration: 2, trimStart: 0,
      effects: [
        { id: 'fx1', type: 'glslChromaKey', enabled: true, settings: {} },
        { id: 'fx2', type: 'gaussianBlur', enabled: false, settings: {} },
      ],
    },
  ]
  const { warnings } = buildEdl(project)
  const note = warnings.find((warning) => /effect/i.test(warning))
  assert.ok(note, `expected an effects warning, got ${JSON.stringify(warnings)}`)
  assert.match(note, /"greenscreen\.mp4": Chroma Key/)
  assert.doesNotMatch(note, /Gaussian Blur/, 'disabled effects are not reported')
  assert.doesNotMatch(note, /talking/)
})

test('a keyed clip on a video track the EDL leaves out gets only the track note', () => {
  // E2E export r2: greenscreen.mp4 (Chroma Key) on V2 was reported both as
  // "shown without the effect" and as "V2 is not in this EDL".
  const project = baseProject()
  project.timeline.clips = [
    { id: 'c1', trackId: 'v1', assetId: 'shot-a', type: 'video', name: 'talking.mp4', startTime: 0, duration: 2, trimStart: 0 },
    {
      id: 'c2', trackId: 'v2', assetId: 'shot-b', type: 'video', name: 'greenscreen.mp4', startTime: 0, duration: 2, trimStart: 0,
      effects: [{ id: 'fx1', type: 'glslChromaKey', enabled: true, settings: {} }],
    },
  ]
  const { warnings, edl } = buildEdl(project)
  assert.doesNotMatch(edl, /BROLL_ST/, 'V2 is not written')
  assert.ok(warnings.some((warning) => /V2 "Titles" \(1 clip\) is not in this EDL/.test(warning)), JSON.stringify(warnings))
  assert.ok(!warnings.some((warning) => /effect/i.test(warning)), `no effects note for a clip that is not in the EDL: ${JSON.stringify(warnings)}`)

  // Exporting V2 instead does write the keyed clip, so the note comes back.
  const v2 = buildEdl({ ...project, videoTrackId: 'v2', includeAudio: false })
  assert.ok(v2.warnings.some((warning) => /"greenscreen\.mp4": Chroma Key/.test(warning)), JSON.stringify(v2.warnings))
})
