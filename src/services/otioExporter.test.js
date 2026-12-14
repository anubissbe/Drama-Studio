import test from 'node:test'
import assert from 'node:assert/strict'
import buildOtio, { filePathToFileUrl, toOtioMarkerColor } from './otioExporter.js'

function project(overrides = {}) {
  return {
    projectName: 'Short',
    timelineName: 'Cut 1',
    timelineSettings: { width: 1920, height: 1080, fps: 24 },
    timeline: {
      tracks: [
        { id: 'v2', type: 'video', name: 'Top', visible: false },
        { id: 'v1', type: 'video', name: 'Base' },
        { id: 'a1', type: 'audio', name: 'Music' },
      ],
      clips: [
        { id: 'c1', trackId: 'v1', assetId: 'a', type: 'video', name: 'One', startTime: 1, duration: 2, trimStart: 3 },
        { id: 'c2', trackId: 'v1', assetId: 'b', type: 'video', name: 'Two', startTime: 3, duration: 1, trimStart: 0, speed: 2 },
        { id: 'title', trackId: 'v2', type: 'text', name: 'Title', startTime: 0.5, duration: 1 },
        { id: 'm', trackId: 'a1', assetId: 'song', type: 'audio', name: 'Song', startTime: 0, duration: 4 },
      ],
      transitions: [
        { id: 't1', kind: 'between', clipAId: 'c1', clipBId: 'c2', type: 'dissolve', duration: 0.5, settings: { alignment: 'center' } },
        { id: 't2', kind: 'edge', clipId: 'c2', edge: 'out', type: 'zoom-in', duration: 0.25 },
      ],
      markers: [{ id: 'mk1', time: 2, label: 'Beat', color: '#22c55e' }],
    },
    assets: [
      { id: 'a', name: 'A', type: 'video', path: 'media/shot a.mp4', absolutePath: 'C:\\Proj\\media\\shot a.mp4', duration: 10 },
      { id: 'b', name: 'B', type: 'video', path: 'D:/Library/b#1.mov', absolutePath: 'D:/Library/b#1.mov', duration: 5 },
      { id: 'song', name: 'Song', type: 'audio', path: 'audio/song.wav', absolutePath: '/home/me/proj/audio/song.wav', duration: 30 },
    ],
    ...overrides,
  }
}

test('writes an OTIO Timeline.1 with a Stack of video then audio tracks', () => {
  const { otio, timeline, warnings, clipCount, trackCount } = buildOtio(project())
  assert.deepEqual(JSON.parse(otio), timeline, 'output is plain JSON')
  assert.equal(timeline.OTIO_SCHEMA, 'Timeline.1')
  assert.equal(timeline.name, 'Cut 1')
  assert.deepEqual(timeline.global_start_time, { OTIO_SCHEMA: 'RationalTime.1', rate: 24, value: 0 })
  assert.equal(timeline.tracks.OTIO_SCHEMA, 'Stack.1')
  assert.equal(trackCount, 3)
  assert.equal(clipCount, 3)
  assert.deepEqual(timeline.tracks.children.map((track) => [track.OTIO_SCHEMA, track.kind, track.name, track.enabled]), [
    ['Track.1', 'Video', 'Base', true],
    ['Track.1', 'Video', 'Top', false],
    ['Track.1', 'Audio', 'Music', true],
  ])
  assert.ok(warnings.some((warning) => /1 text\/title clip left out/.test(warning)))
  assert.ok(warnings.some((warning) => /zoom-in is written as a custom OTIO transition/.test(warning)))
})

test('clips, gaps, transitions and speed sit on the track in order', () => {
  const { timeline } = buildOtio(project())
  const base = timeline.tracks.children[0]
  assert.deepEqual(base.children.map((child) => child.OTIO_SCHEMA), [
    'Gap.1', 'Clip.2', 'Transition.1', 'Clip.2', 'Transition.1', 'Gap.1',
  ])
  const [leadGap, one, dissolve, two, fadeOut, tailGap] = base.children
  assert.equal(leadGap.source_range.duration.value, 24)
  assert.deepEqual(one.source_range, {
    OTIO_SCHEMA: 'TimeRange.1',
    duration: { OTIO_SCHEMA: 'RationalTime.1', rate: 24, value: 48 },
    start_time: { OTIO_SCHEMA: 'RationalTime.1', rate: 24, value: 72 },
  })
  assert.equal(one.media_references.DEFAULT_MEDIA.OTIO_SCHEMA, 'ExternalReference.1')
  assert.equal(one.media_references.DEFAULT_MEDIA.target_url, 'file:///C:/Proj/media/shot%20a.mp4')
  assert.equal(one.media_references.DEFAULT_MEDIA.available_range.duration.value, 240)
  assert.equal(one.active_media_reference_key, 'DEFAULT_MEDIA')
  assert.equal(one.metadata.drama_studio.projectRelativePath, 'media/shot a.mp4')
  assert.equal(dissolve.transition_type, 'SMPTE_Dissolve')
  assert.equal(dissolve.in_offset.value, 6)
  assert.equal(dissolve.out_offset.value, 6)
  assert.equal(two.media_references.DEFAULT_MEDIA.target_url, 'file:///D:/Library/b%231.mov')
  assert.deepEqual(two.effects, [{
    OTIO_SCHEMA: 'LinearTimeWarp.1', metadata: {}, name: 'Speed', effect_name: 'LinearTimeWarp', time_scalar: 2,
  }])
  assert.equal(fadeOut.transition_type, 'Custom_Transition')
  assert.equal(fadeOut.in_offset.value, 6)
  assert.equal(fadeOut.out_offset.value, 0)
  assert.equal(tailGap.source_range.duration.value, 0, 'a fade at the track end fades into a zero-length gap')

  const top = timeline.tracks.children[1]
  assert.deepEqual(top.children.map((child) => [child.OTIO_SCHEMA, child.source_range.duration.value]), [
    ['Gap.1', 12], ['Gap.1', 24],
  ])
  assert.equal(top.children[1].metadata.drama_studio.skipped, 'text')
})

test('markers carry name, color and frame position on the stack', () => {
  const { timeline } = buildOtio(project())
  assert.deepEqual(timeline.tracks.markers, [{
    OTIO_SCHEMA: 'Marker.2',
    metadata: { drama_studio: { markerId: 'mk1' } },
    name: 'Beat',
    color: 'GREEN',
    marked_range: {
      OTIO_SCHEMA: 'TimeRange.1',
      duration: { OTIO_SCHEMA: 'RationalTime.1', rate: 24, value: 0 },
      start_time: { OTIO_SCHEMA: 'RationalTime.1', rate: 24, value: 48 },
    },
    comment: '',
  }])
  assert.equal(toOtioMarkerColor('#ef4444'), 'RED')
  assert.equal(toOtioMarkerColor('#3b82f6'), 'BLUE')
  assert.equal(toOtioMarkerColor('#eab308'), 'YELLOW')
  assert.equal(toOtioMarkerColor('nope'), 'RED')
})

test('project-relative media URLs and NTSC rates', () => {
  const { timeline } = buildOtio(project({ mediaPathMode: 'relative', timelineSettings: { fps: 29.97 } }))
  const audio = timeline.tracks.children[2].children[0]
  assert.equal(audio.media_references.DEFAULT_MEDIA.target_url, 'audio/song.wav')
  const two = timeline.tracks.children[0].children[3]
  assert.equal(two.media_references.DEFAULT_MEDIA.target_url, 'file:///D:/Library/b%231.mov', 'outside media stays absolute')
  assert.equal(audio.source_range.duration.rate, 29.97003)
  assert.equal(audio.source_range.duration.value, 120)
  assert.equal(filePathToFileUrl('\\\\server\\share\\a b.mp4'), 'file://server/share/a%20b.mp4')
  assert.equal(filePathToFileUrl('/Users/me/clip?.mov'), 'file:///Users/me/clip%3F.mov')
})

test('compound clips become placeholder gaps with a warning', () => {
  const base = project()
  base.timeline.clips.push({ id: 'nest', trackId: 'v1', type: 'compound', name: 'Nest', startTime: 5, duration: 2 })
  const { timeline, warnings } = buildOtio(base)
  const last = timeline.tracks.children[0].children.at(-1)
  assert.equal(last.OTIO_SCHEMA, 'Gap.1')
  assert.equal(last.source_range.duration.value, 48)
  assert.ok(warnings.some((warning) => /1 compound clip \("Nest"\) left out/.test(warning)))
})

test('an edge fade next to an abutting clip fades through a zero-length gap, not into the other clip', () => {
  const { timeline } = buildOtio({
    timelineSettings: { fps: 24 },
    timeline: {
      tracks: [{ id: 'v1', type: 'video', name: 'V' }],
      clips: [
        { id: 'a', type: 'video', trackId: 'v1', assetId: 'm', startTime: 0, duration: 2, trimStart: 0, name: 'A' },
        { id: 'b', type: 'video', trackId: 'v1', assetId: 'm', startTime: 2, duration: 2, trimStart: 0, name: 'B' },
      ],
      transitions: [{ id: 'f', kind: 'edge', clipId: 'b', edge: 'in', type: 'fade-black', duration: 0.5 }],
    },
    assets: [{ id: 'm', absolutePath: 'C:/m.mp4', duration: 10 }],
  })
  const children = timeline.tracks.children[0].children
  assert.deepEqual(children.map((child) => [child.OTIO_SCHEMA, child.name]), [
    ['Clip.2', 'A'], ['Gap.1', ''], ['Transition.1', 'Fade In'], ['Clip.2', 'B'],
  ])
  assert.equal(children[1].source_range.duration.value, 0)
  assert.equal(children[2].out_offset.value, 12)
})

test('clip effects such as Chroma Key are listed as not carried over', () => {
  const input = project()
  input.timeline.clips[0].effects = [{ id: 'fx1', type: 'glslChromaKey', enabled: true, settings: {} }]
  input.timeline.clips[1].effects = [{ id: 'fx2', type: 'vhsDamage', enabled: true }]
  const { warnings } = buildOtio(input)
  const note = warnings.find((warning) => /effect/i.test(warning))
  assert.ok(note, `expected an effects warning, got ${JSON.stringify(warnings)}`)
  assert.match(note, /2 clips/)
  assert.match(note, /"One": Chroma Key/)
  assert.match(note, /"Two": VHS \/ Analog Damage/)
})
