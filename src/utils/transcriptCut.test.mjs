import test from 'node:test'
import assert from 'node:assert/strict'
import { mapTimeThroughCuts, mergeTimeRanges, planRangeCuts, shiftCaptionsThroughCuts } from './transcriptCut.mjs'
import { collectCaptionWords, planFillerRemoval } from './fillerDetection.mjs'

const tracks = [
  { id: 'v1', name: 'Video 1', type: 'video' },
  { id: 'a1', name: 'Audio 1', type: 'audio' },
  { id: 'a2', name: 'Music', type: 'audio' },
  { id: 'cap', name: 'Captions', type: 'video', role: 'captions' },
]
const clip = (id, trackId, startTime, duration, patch = {}) => ({
  id, name: id, trackId, startTime, duration, type: trackId.startsWith('a') ? 'audio' : 'video',
  assetId: `asset-${id}`, trimStart: 0, trimEnd: duration, sourceDuration: 100, ...patch,
})
const view = plan => plan.clips.map(c => [c.id, c.trackId, Number(c.startTime.toFixed(4)), Number(c.duration.toFixed(4)), Number(c.trimStart.toFixed(4))])

test('range helpers merge, and map times through cuts', () => {
  assert.deepEqual(mergeTimeRanges([{ start: 3, end: 4 }, { start: 1, end: 2 }, { start: 1.5, end: 3 }]), [{ start: 1, end: 4 }])
  const cuts = [{ start: 1, end: 2 }, { start: 3, end: 3.5 }]
  assert.equal(mapTimeThroughCuts(0.5, cuts), 0.5)
  assert.equal(mapTimeThroughCuts(1.5, cuts), 1)
  assert.equal(mapTimeThroughCuts(2.5, cuts), 1.5)
  assert.equal(mapTimeThroughCuts(5, cuts), 3.5)
})

test('cuts ranges out of a linked picture/sound pair and ripples later clips on those tracks only', () => {
  const clips = [
    clip('v', 'v1', 0, 10, { linkGroupId: 'g', trimStart: 5, trimEnd: 15 }),
    clip('d', 'a1', 0, 10, { linkGroupId: 'g', trimStart: 5, trimEnd: 15, fadeIn: 0.2, fadeOut: 0.3 }),
    clip('v2', 'v1', 10, 2),
    clip('m', 'a2', 0, 20),
  ]
  const plan = planRangeCuts({ clips, tracks, clipId: 'd', ranges: [{ start: 2, end: 3 }, { start: 6, end: 6.5 }], fps: 24, clipCounter: 10 })
  assert.equal(plan.ok, true, plan.reason)
  assert.equal(plan.changed, true)
  assert.equal(plan.removedSeconds, 1.5)
  assert.deepEqual(view(plan), [
    ['v', 'v1', 0, 2, 5], ['clip-10', 'v1', 2, 3, 8], ['clip-11', 'v1', 5, 3.5, 11.5],
    ['d', 'a1', 0, 2, 5], ['clip-12', 'a1', 2, 3, 8], ['clip-13', 'a1', 5, 3.5, 11.5],
    ['v2', 'v1', 8.5, 2, 0],
    ['m', 'a2', 0, 20, 0],
  ])
  const byId = Object.fromEntries(plan.clips.map(c => [c.id, c]))
  // Matching pieces stay linked to each other, not to the first pair.
  assert.equal(byId.v.linkGroupId, 'g')
  assert.equal(byId['clip-10'].linkGroupId, byId['clip-12'].linkGroupId)
  assert.notEqual(byId['clip-10'].linkGroupId, 'g')
  assert.equal(byId['clip-13'].trimEnd, 15)
  // Fades stay on the outer edges only.
  assert.deepEqual([byId.d.fadeIn, byId.d.fadeOut, byId['clip-12'].fadeIn, byId['clip-13'].fadeOut], [0.2, 0, 0, 0.3])
  assert.equal(plan.clipCounter, 14)
  assert.equal(clips[0].duration, 10, 'planning must not mutate input')
})

test('source trim follows the clip speed', () => {
  const clips = [clip('d', 'a1', 4, 4, { speed: 2, trimStart: 10, trimEnd: 18 })]
  const plan = planRangeCuts({ clips, tracks, clipId: 'd', ranges: [{ start: 5, end: 6 }], fps: 24 })
  assert.deepEqual(plan.clips.map(c => [c.startTime, c.duration, c.trimStart, c.trimEnd]), [[4, 1, 10, 12], [5, 2, 14, 18]])
})

test('captions on the timeline are re-timed and words inside the cut disappear', () => {
  const captions = {
    cues: [
      { id: 'c1', start: 0, end: 3, text: 'Hello um there', words: [{ text: 'Hello', start: 0.2, end: 0.8 }, { text: 'um', start: 1.2, end: 1.6 }, { text: 'there', start: 2.2, end: 2.8 }] },
      { id: 'c2', start: 4, end: 5, text: 'Bye' },
    ],
  }
  const clips = [clip('d', 'a1', 0, 6), { id: 'cc', trackId: 'cap', type: 'captions', startTime: 0, duration: 6, trimStart: 0, trimEnd: 6, captions }]
  const plan = planRangeCuts({ clips, tracks, clipId: 'd', ranges: [{ start: 1, end: 2 }], fps: 24 })
  const cc = plan.clips.find(c => c.id === 'cc')
  assert.equal(cc.duration, 5)
  assert.deepEqual(cc.captions.cues.map(c => [c.start, c.end, c.text]), [[0, 2, 'Hello there'], [3, 4, 'Bye']])
  assert.deepEqual(cc.captions.cues[0].words.map(word => [word.text, word.start]), [['Hello', 0.2], ['there', 1.2]])
  const direct = shiftCaptionsThroughCuts({ cues: [{ start: 1.1, end: 1.9, text: 'gone' }] }, [{ start: 1, end: 2 }])
  assert.deepEqual(direct.cues, [])
})

test('captions clips that start after or inside a cut move instead of getting negative cue times', () => {
  const later = { id: 'late', trackId: 'cap', type: 'captions', startTime: 20, duration: 5,
    captions: { cues: [{ start: 1, end: 2, text: 'hi', words: [{ text: 'hi', start: 1, end: 2 }] }] } }
  const straddle = { id: 'mid', trackId: 'cap', type: 'captions', startTime: 4, duration: 10, captions: { cues: [{ start: 3, end: 4, text: 'yo' }] } }
  const early = { id: 'early', trackId: 'cap', type: 'captions', startTime: 0, duration: 1, captions: { cues: [{ start: 0, end: 1, text: 'a' }] } }
  const plan = planRangeCuts({ clips: [clip('d', 'a1', 0, 10), early, straddle, later], tracks, clipId: 'd', ranges: [{ start: 2, end: 6 }], fps: 24 })
  const byId = Object.fromEntries(plan.clips.map(c => [c.id, c]))
  assert.equal(byId.early, early)
  assert.equal(byId.late.startTime, 16)
  assert.equal(byId.late.duration, 5)
  assert.deepEqual(byId.late.captions.cues.map(c => [c.start, c.end]), [[1, 2]])
  assert.equal(byId.mid.startTime, 2)
  assert.equal(byId.mid.duration, 8)
  assert.deepEqual(byId.mid.captions.cues.map(c => [c.start, c.end, c.text]), [[1, 2, 'yo']])
})

test('refuses unsafe cuts without moving anything', () => {
  const base = [clip('d', 'a1', 0, 4), clip('x', 'a1', 4, 2)]
  assert.equal(planRangeCuts({ clips: base, tracks, clipId: 'd', ranges: [{ start: 0, end: 4 }] }).code, 'whole-clip')
  assert.equal(planRangeCuts({ clips: [clip('d', 'a1', 0, 4, { locked: true })], tracks, clipId: 'd', ranges: [{ start: 1, end: 2 }] }).code, 'locked')
  assert.equal(planRangeCuts({ clips: [clip('d', 'a1', 0, 4, { reverse: true })], tracks, clipId: 'd', ranges: [{ start: 1, end: 2 }] }).code, 'reversed')
  const withTransition = planRangeCuts({ clips: base, tracks, clipId: 'd', ranges: [{ start: 3.5, end: 4 }],
    transitions: [{ id: 't', kind: 'between', clipAId: 'd', clipBId: 'x', editPoint: 4 }] })
  assert.equal(withTransition.code, 'edge-transition')
  const nothing = planRangeCuts({ clips: base, tracks, clipId: 'd', ranges: [{ start: 9, end: 10 }] })
  assert.equal(nothing.ok, true)
  assert.equal(nothing.changed, false)
})

test('a transition after the cut follows the last piece and shifts left', () => {
  const clips = [clip('d', 'a1', 0, 4), clip('x', 'a1', 4, 2)]
  const transitions = [{ id: 't', kind: 'between', clipAId: 'd', clipBId: 'x', editPoint: 4, startTime: 3.75, endTime: 4.25 }]
  const plan = planRangeCuts({ clips, tracks, transitions, clipId: 'd', ranges: [{ start: 1, end: 2 }], fps: 24, clipCounter: 5 })
  assert.equal(plan.ok, true, plan.reason)
  assert.deepEqual(plan.transitions[0], { ...transitions[0], clipAId: 'clip-5', editPoint: 3, startTime: 2.75, endTime: 3.25 })
})

test('linked partners of moved clips on other tracks move too, refusing collisions', () => {
  const clips = [
    clip('d', 'a1', 0, 4),
    clip('d2', 'a1', 5, 2, { linkGroupId: 'p' }), clip('v2', 'v1', 5, 2, { linkGroupId: 'p' }),
  ]
  const plan = planRangeCuts({ clips, tracks, clipId: 'd', ranges: [{ start: 1, end: 2 }], fps: 24 })
  assert.equal(plan.clips.find(c => c.id === 'v2').startTime, 4)
  const blocked = planRangeCuts({ clips: [...clips, clip('b', 'v1', 3.5, 1)], tracks, clipId: 'd', ranges: [{ start: 1, end: 2 }], fps: 24 })
  assert.equal(blocked.code, 'linked-collision')
})

test('filler cuts drop the filler from local-engine cue text (words kept only in the workspace)', () => {
  // Shape the local caption engine stores: cues carry words: [], the timed
  // words live in captions.workspace.words. Timings from the E2E project.
  const words = [
    ['studio.', 2.77, 4.07], ['Um,', 4.07, 4.74], ['Today', 4.74, 4.78], ['we', 4.78, 4.95], ['are', 4.95, 5.21],
    ['going', 5.21, 5.65], ['to', 5.65, 5.86], ['test', 5.86, 6.2], ['the', 6.2, 6.43], ['editor.', 6.43, 8.07],
    ['So,', 8.07, 8.49], ['uh,', 8.49, 9.54], ['the', 9.54, 9.6], ['first', 9.6, 10.08], ['thing', 10.08, 10.16],
  ].map(([text, start, end]) => ({ text, start, end }))
  const captions = {
    cues: [
      { id: 'c1', start: 4.07, end: 8.07, text: 'Um, Today we are going to test the editor.', words: [] },
      { id: 'c2', start: 8.07, end: 10.16, text: 'So, uh, the first thing', words: [] },
    ],
    workspace: { words },
  }
  // Filler cuts keep 0.08 s of air on each side, so they never cover the
  // whole (smeared) word.
  const next = shiftCaptionsThroughCuts(captions, [{ start: 4.15, end: 4.66 }, { start: 8.57, end: 9.46 }], 0)
  assert.deepEqual(next.cues.map(cue => cue.text), ['Today we are going to test the editor.', 'So, the first thing'])
  assert.deepEqual(next.cues[0].words, [])
  assert.ok(!next.workspace.words.some(word => /^(um|uh),$/i.test(word.text)), 'fillers leave the workspace words too')
  // A creator's own wording elsewhere in the line survives.
  const edited = shiftCaptionsThroughCuts({ ...captions, cues: [{ ...captions.cues[1], text: 'So, uh, the FIRST thing!' }] }, [{ start: 8.57, end: 9.46 }], 0)
  assert.equal(edited.cues[0].text, 'So, the FIRST thing!')
})

test('a short filler cut still drops the whole filler word from the captions (E2E round 2)', () => {
  // The caption word "uh," is 8.66-8.93 s; the cut keeps 0.08 s of air on
  // each side and snaps to frames, so it covers only 8.733-8.867 s (under
  // half the word). The detector's own word span decides instead.
  const words = [
    ['editor.', 6.24, 6.75], ['So,', 8.21, 8.66], ['uh,', 8.66, 8.93], ['the', 8.93, 9.6], ['first', 9.6, 10.0], ['thing', 10.0, 10.3],
  ].map(([text, start, end]) => ({ text, start, end }))
  const captions = {
    cues: [{ id: 'c1', start: 8.21, end: 10.3, text: 'So, uh, the first thing', words: [] }],
    workspace: { words },
  }
  const captionsClip = { id: 'cc', trackId: 'cap', type: 'captions', startTime: 0, duration: 30, trimStart: 0, trimEnd: 30, captions }
  const dialogue = clip('d', 'a1', 1.5, 28)
  const found = planFillerRemoval({ clip: dialogue, words: collectCaptionWords(captionsClip), fillers: ['uh'], removeSilences: false })
  assert.equal(found.ranges.length, 1)
  assert.ok(found.ranges[0].duration < 0.135, `cut is shorter than half the word (${found.ranges[0].duration})`)
  const plan = planRangeCuts({ clips: [dialogue, captionsClip], tracks, clipId: 'd', ranges: found.ranges, fps: 30 })
  assert.equal(plan.ok, true, plan.reason)
  const cc = plan.clips.find(c => c.id === 'cc')
  assert.deepEqual(cc.captions.cues.map(cue => cue.text), ['So, the first thing'])
  assert.ok(!cc.captions.workspace.words.some(word => word.text === 'uh,'))
  // A plain silence cut of the same size inside a real word keeps the word.
  const silence = planRangeCuts({ clips: [dialogue, captionsClip], tracks, clipId: 'd', ranges: [{ start: 9.1, end: 9.2 }], fps: 30 })
  assert.deepEqual(silence.clips.find(c => c.id === 'cc').captions.cues.map(cue => cue.text), ['So, uh, the first thing'])
})
