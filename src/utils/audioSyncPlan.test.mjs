import test from 'node:test'
import assert from 'node:assert/strict'
import {
  audioSyncClipProblem, audioSyncTimingKey, buildAudioSyncApply, buildAudioSyncRows, collectAudioSyncUnits,
  pickAudioSyncReference, planAudioSync,
} from './audioSyncPlan.mjs'

const assets = {
  camA: { id: 'camA', type: 'video', path: 'media/camA.mp4' },
  camB: { id: 'camB', type: 'video', absolutePath: 'C:\\shoot\\camB.mp4' },
  rec: { id: 'rec', type: 'audio', path: 'media/zoom.wav' },
  silentCam: { id: 'silentCam', type: 'video', hasAudio: false },
}
const getAsset = (id) => assets[id] || null
const clip = (id, type, assetId, startTime, duration, extra = {}) => ({ id, type, assetId, startTime, duration, trimStart: 0, name: id, trackId: type === 'audio' ? 'a1' : 'v1', ...extra })

// Camera A (video + its linked audio), camera B (video + audio), recorder.
const scene = () => [
  clip('va', 'video', 'camA', 10, 120, { linkGroupId: 'A', trimStart: 5 }),
  clip('aa', 'audio', 'camA', 10, 120, { linkGroupId: 'A', trimStart: 5 }),
  clip('vb', 'video', 'camB', 12, 90, { linkGroupId: 'B' }),
  clip('ab', 'audio', 'camB', 12, 90, { linkGroupId: 'B' }),
  clip('rec', 'audio', 'rec', 0, 200),
]

test('units group linked clips, prefer the linked audio clip, and skip clips without usable sound', () => {
  const clips = [...scene(), clip('s', 'video', 'silentCam', 0, 10), clip('fast', 'audio', 'rec', 300, 10, { speed: 2 })]
  const { units, skipped } = collectAudioSyncUnits(clips, ['va', 'vb', 'rec', 's', 'fast'], getAsset)
  assert.deepEqual(units.map((unit) => [unit.key, unit.soundClip.id, unit.hasVideo]), [['link:A', 'aa', true], ['link:B', 'ab', true], ['clip:rec', 'rec', false]])
  assert.deepEqual(units[0].clipIds, ['va', 'aa'])
  assert.deepEqual(skipped.map((entry) => entry.reason), ['it has no sound', 'its speed is changed'])
  assert.equal(audioSyncClipProblem(clip('r', 'audio', 'rec', 0, 5, { reverse: true }), assets.rec), 'it plays in reverse')
  assert.equal(audioSyncClipProblem(clip('t', 'text', null, 0, 5), null), 'not an audio or video clip')
  assert.equal(audioSyncClipProblem(clip('v', 'video', 'camA', 0, 5, { sourceTimeScale: 1 }), assets.camA), '')
})

test('the reference is the longest clip with picture, even if an audio recording is longer', () => {
  const { units } = collectAudioSyncUnits(scene(), ['va', 'vb', 'rec'], getAsset)
  assert.equal(pickAudioSyncReference(units).key, 'link:A')
  const audioOnly = collectAudioSyncUnits([clip('x', 'audio', 'rec', 5, 30), clip('y', 'audio', 'rec', 0, 30)], ['x', 'y'], getAsset).units
  assert.equal(pickAudioSyncReference(audioOnly).soundClip.id, 'y')
})

test('the plan sends source ranges and a +/-60 s search around where each clip sits now', () => {
  const plan = planAudioSync({ clips: scene(), selectedClipIds: ['va', 'vb', 'rec'], getAsset, projectPath: 'D:\\Project' })
  assert.equal(plan.reference.key, 'link:A')
  // Reference camera A: timeline 10..130, source starts at 5 s.
  assert.deepEqual(plan.referenceRange, { timelineStart: 10, startSeconds: 5, endSeconds: 125 })
  assert.deepEqual(plan.request.reference.source, { url: '', absolutePath: '', path: 'media/camA.mp4', projectPath: 'D:\\Project' })
  const [camB, recorder] = plan.request.others
  assert.deepEqual([camB.startSeconds, camB.endSeconds, camB.minLagSeconds, camB.maxLagSeconds], [0, 90, -58, 62])
  // Recorder 0..200 is cut to what can overlap camera A +/- 60 s (timeline 0..190).
  assert.deepEqual([recorder.startSeconds, recorder.endSeconds, recorder.minLagSeconds, recorder.maxLagSeconds], [0, 190, -70, 50])
})

test('selections that cannot be synced explain why', () => {
  assert.throws(() => planAudioSync({ clips: scene(), selectedClipIds: ['va'], getAsset }), /at least two clips/)
  const far = [clip('a', 'video', 'camA', 0, 10), clip('b', 'audio', 'rec', 500, 10)]
  assert.throws(() => planAudioSync({ clips: far, selectedClipIds: ['a', 'b'], getAsset }), /more than 60 seconds|within 60 seconds/)
  const tooMany = Array.from({ length: 10 }, (_, index) => clip(`c${index}`, 'audio', 'rec', index, 10))
  assert.throws(() => planAudioSync({ clips: tooMany, selectedClipIds: tooMany.map((entry) => entry.id), getAsset }), /up to 9/)
})

test('results become moves; unsure and failed clips are flagged instead of moved', () => {
  const clips = scene()
  const plan = planAudioSync({ clips, selectedClipIds: ['va', 'vb', 'rec'], getAsset })
  const rows = buildAudioSyncRows(plan, [
    { success: true, offsetSeconds: 0.5, confidence: 0.9 }, // camera B belongs at timeline 10.5 (now 12)
    { success: true, offsetSeconds: -3.25, confidence: 0.3 }, // recorder: unsure
  ])
  assert.deepEqual(rows.map((row) => [row.key, row.status, row.deltaSeconds]), [['link:B', 'match', -1.5], ['clip:rec', 'unsure', 6.75]])
  const failed = buildAudioSyncRows(plan, [{ success: false, error: 'missing' }, { success: true, offsetSeconds: null, reason: 'silent', confidence: 0 }])
  assert.deepEqual(failed.map((row) => [row.status, row.error]), [['error', 'missing'], ['error', 'This clip is silent.']])

  const apply = buildAudioSyncApply(plan, rows, { acceptedKeys: new Set(['link:B']), clips })
  assert.deepEqual(apply.moves, [{ id: 'vb', startTime: 10.5 }, { id: 'ab', startTime: 10.5 }])
  assert.deepEqual(apply.disableClipIds, [])
  assert.deepEqual(apply.linkClipIds, [])
})

test('moves never go before zero, camera audio is muted only next to a separate recording, and links cover synced clips', () => {
  const clips = scene()
  const plan = planAudioSync({ clips, selectedClipIds: ['va', 'vb', 'rec'], getAsset })
  const rows = buildAudioSyncRows(plan, [
    { success: true, offsetSeconds: 0.5, confidence: 0.9 },
    { success: true, offsetSeconds: -12, confidence: 0.8 }, // recorder would start at -2
  ])
  const apply = buildAudioSyncApply(plan, rows, { acceptedKeys: new Set(['link:B', 'clip:rec']), muteCameraAudio: true, linkClips: true, clips })
  const starts = Object.fromEntries(apply.moves.map((move) => [move.id, move.startTime]))
  assert.deepEqual(starts, { vb: 12.5, ab: 12.5, rec: 0, va: 12, aa: 12 })
  assert.deepEqual(apply.disableClipIds.sort(), ['aa', 'ab'])
  assert.deepEqual(apply.linkClipIds.sort(), ['aa', 'ab', 'rec', 'va', 'vb'])

  const camerasOnly = buildAudioSyncApply(plan, rows, { acceptedKeys: new Set(['link:B']), muteCameraAudio: true, clips })
  assert.deepEqual(camerasOnly.disableClipIds, [], 'no separate recording -> keep camera sound')
})

test('the timing key changes when a synced clip is moved or trimmed', () => {
  const clips = scene()
  const plan = planAudioSync({ clips, selectedClipIds: ['va', 'vb', 'rec'], getAsset })
  const before = audioSyncTimingKey(clips, plan)
  assert.equal(audioSyncTimingKey(scene(), plan), before)
  assert.notEqual(audioSyncTimingKey(clips.map((entry) => entry.id === 'rec' ? { ...entry, startTime: 1 } : entry), plan), before)
})

test('when the shift right is needed, unticked clips shift with the rest and keep their rough position', () => {
  const clips = scene()
  const plan = planAudioSync({ clips, selectedClipIds: ['va', 'vb', 'rec'], getAsset })
  const rows = buildAudioSyncRows(plan, [
    { success: true, offsetSeconds: 0.5, confidence: 0.2 }, // camera B unsure, left unticked
    { success: true, offsetSeconds: -12, confidence: 0.8 }, // recorder would start at -2
  ])
  const apply = buildAudioSyncApply(plan, rows, { acceptedKeys: new Set(['clip:rec']), clips })
  const starts = Object.fromEntries(apply.moves.map((move) => [move.id, move.startTime]))
  assert.deepEqual(starts, { rec: 0, va: 12, aa: 12, vb: 14, ab: 14 })
  assert.equal(apply.moves.length, 5)
})
