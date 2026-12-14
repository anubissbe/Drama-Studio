import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {
  DUB_TEMPO_MAX, DUB_TEMPO_MIN, buildDubCues, buildDubMixParts, buildDubTrackPlan, buildInstrumentalExtractWorkflow,
  cleanDubText, dubTrackName, findOriginalDialogueClips, fitDubCueToSlot, groupCuesBySpeaker, listDubLipSyncTargets,
  listDubSourceVersions, listInstrumentalSources, parseCueSpeaker, pickSpeakerReference, planInstrumentalClips,
  planOriginalAudioUpdates, qwenLanguageFor,
} from './dubbingPlan.mjs'

const near = (actual, expected, eps = 1e-3) => assert.ok(Math.abs(actual - expected) < eps, `${actual} ≈ ${expected}`)

// ---------------------------------------------------------------- fit

test('a take that already fits plays at normal speed and is padded', () => {
  const fit = fitDubCueToSlot({ start: 10, end: 12 }, 1.98)
  assert.equal(fit.ok, true)
  assert.equal(fit.tempo, 1)
  near(fit.clipDuration, 1.98)
  near(fit.padSeconds, 0.02)
  assert.equal(fit.trimSeconds, 0)
  assert.equal(fit.warning, null)
})

test('a slightly long take is sped up to exactly fill its caption', () => {
  const fit = fitDubCueToSlot({ start: 0, end: 2 }, 2.3)
  near(fit.tempo, 1.15)
  near(fit.clipDuration, 2)
  near(fit.sourceSeconds, 2.3)
  assert.equal(fit.trimSeconds, 0)
  assert.equal(fit.fadeOutSeconds, 0)
  assert.equal(fit.warning, null)
})

test('a slightly short take is slowed down', () => {
  const fit = fitDubCueToSlot({ start: 0, end: 2 }, 1.7)
  near(fit.tempo, 0.85)
  near(fit.clipDuration, 2)
})

test('tempo is clamped to 1.25× and the overrun is cut with a fade and a warning', () => {
  const fit = fitDubCueToSlot({ start: 5, end: 7 }, 4)
  assert.equal(fit.tempo, DUB_TEMPO_MAX)
  near(fit.neededTempo, 2)
  near(fit.fittedSeconds, 3.2)
  near(fit.clipDuration, 2)
  near(fit.trimSeconds, 1.2)
  near(fit.sourceSeconds, 2.5)
  assert.ok(fit.fadeOutSeconds > 0)
  assert.equal(fit.warning.kind, 'too-long')
  assert.match(fit.warning.message, /1\.25×/)
})

test('free time before the next line is used before anything is cut', () => {
  const fit = fitDubCueToSlot({ start: 0, end: 2, slotEnd: 2.6 }, 3)
  assert.equal(fit.tempo, DUB_TEMPO_MAX)
  near(fit.fittedSeconds, 2.4)
  near(fit.clipDuration, 2.4)
  assert.equal(fit.trimSeconds, 0)
  assert.equal(fit.warning, null)
})

test('tempo is clamped to 0.8× for a very short take and warns about the gap', () => {
  const fit = fitDubCueToSlot({ start: 0, end: 4 }, 1)
  assert.equal(fit.tempo, DUB_TEMPO_MIN)
  near(fit.clipDuration, 1.25)
  near(fit.padSeconds, 2.75)
  assert.equal(fit.warning.kind, 'too-short')
})

test('invalid slots or takes are refused', () => {
  assert.equal(fitDubCueToSlot({ start: 3, end: 3 }, 1).ok, false)
  assert.equal(fitDubCueToSlot({ start: 0, end: 2 }, 0).ok, false)
  assert.equal(fitDubCueToSlot({ start: 0, end: 2 }, Number.NaN).ok, false)
})

// ---------------------------------------------------------------- speakers & cues

test('speaker labels are read from the line, not from sound tags', () => {
  assert.deepEqual(parseCueSpeaker({ text: 'ANNA: Where were you?' }), { speaker: 'ANNA', text: 'Where were you?' })
  assert.deepEqual(parseCueSpeaker({ text: '>> Dr. Ruiz: Sit down.' }), { speaker: 'Dr. Ruiz', text: 'Sit down.' })
  assert.deepEqual(parseCueSpeaker({ text: '[Mark] Fine.' }), { speaker: 'Mark', text: 'Fine.' })
  assert.equal(parseCueSpeaker({ text: '[music] la la' }).speaker, null)
  assert.equal(parseCueSpeaker({ text: 'just a sentence, with: colon later on' }).speaker, null)
  assert.equal(parseCueSpeaker({ text: 'Hi', speaker: 'Bea' }).speaker, 'Bea')
  assert.equal(cleanDubText('[laughs] Okay ♪ (music) then\nnow'), 'Okay then now')
})

const captionsClip = (cues, extra = {}) => ({ id: 'cap', type: 'captions', trackId: 'v-cap', startTime: 10, duration: 20, trimStart: 0, captions: { cues }, ...extra })

test('lines are placed in timeline time and get a slot up to the next line', () => {
  const clip = captionsClip([], { trimStart: 1 })
  const lines = buildDubCues({
    captionsClip: clip,
    targetCues: [
      { start: 0, end: 0.5, text: 'cut off by the trim' },
      { start: 2, end: 4, text: 'ANA: Hola.' },
      { start: 4.2, end: 6, text: 'BEN: ¿Qué tal?' },
      { start: 8, end: 9, text: '[music]' },
    ],
    sourceCues: [
      { start: 0, end: 0.5, text: 'x' }, { start: 2, end: 4, text: 'ANA: Hello.' }, { start: 4.2, end: 6, text: 'BEN: How are you?' }, { start: 8, end: 9, text: '[music]' },
    ],
  })
  assert.equal(lines.length, 2)
  assert.deepEqual(lines.map((line) => [line.start, line.end, line.slotEnd, line.text, line.speakerId, line.sourceText]), [
    [11, 13, 13.2, 'Hola.', 'ana', 'Hello.'],
    [13.2, 15, 15.6, '¿Qué tal?', 'ben', 'How are you?'],
  ])
})

test('speaker grouping: named speakers by talk time, unnamed lines join the main one; none named → one voice', () => {
  const lines = [
    { start: 0, end: 1, speakerId: 'ana', speakerLabel: 'ANA' },
    { start: 1, end: 5, speakerId: 'ben', speakerLabel: 'BEN' },
    { start: 5, end: 6, speakerId: null },
  ]
  const groups = groupCuesBySpeaker(lines)
  assert.deepEqual(groups.map((group) => [group.id, group.cueIndexes]), [['ben', [1, 2]], ['ana', [0]]])
  const single = groupCuesBySpeaker([{ start: 0, end: 1 }, { start: 2, end: 3 }])
  assert.equal(single.length, 1)
  assert.equal(single[0].id, 'all')
  assert.deepEqual(single[0].cueIndexes, [0, 1])
})

test('translated caption versions are offered first', () => {
  const clip = captionsClip([{ start: 0, end: 1, text: 'Hola' }], {
    captions: { activeVersion: 'es', cues: [{ start: 0, end: 1, text: 'Hola' }], versions: { original: { cues: [{ start: 0, end: 1, text: 'Hi' }] } } },
  })
  const versions = listDubSourceVersions(clip)
  assert.deepEqual(versions.map((version) => version.key), ['es', 'original'])
  assert.equal(versions[0].isTranslation, true)
})

// ---------------------------------------------------------------- track plan

test('the track plan has one clip per spoken line and collects fit warnings', () => {
  const lines = [
    { start: 1, end: 3, slotEnd: 3.2, text: 'Uno', speakerId: null },
    { start: 3.2, end: 4, slotEnd: 4.6, text: 'Dos', speakerId: 'ana' },
    { start: 6, end: 7, slotEnd: 7.6, text: 'Tres' },
  ]
  const plan = buildDubTrackPlan({
    cues: lines,
    takes: [{ lineIndex: 0, takeId: 't0', durationSeconds: 2 }, { lineIndex: 1, takeId: 't1', durationSeconds: 3 }],
    languageLabel: 'Spanish',
  })
  assert.equal(plan.trackName, 'Dub (Spanish)')
  assert.equal(plan.skipped, 1)
  assert.equal(plan.clips.length, 2)
  assert.deepEqual(plan.clips.map((clip) => [clip.takeId, clip.startTime, clip.speed, clip.speakerId]), [['t0', 1, 1, 'all'], ['t1', 3.2, 1.25, 'ana']])
  near(plan.clips[1].duration, 1.4)
  assert.equal(plan.warnings.length, 1)
  assert.equal(plan.warnings[0].lineIndex, 1)
  assert.equal(dubTrackName(''), 'Dub')
  // Clips never overlap the next line.
  for (let i = 1; i < plan.clips.length; i++) assert.ok(plan.clips[i - 1].startTime + plan.clips[i - 1].duration <= plan.clips[i].startTime + 1e-9)
})

// ---------------------------------------------------------------- original dialogue

const tracks = [
  { id: 'v1', type: 'video' },
  { id: 'a1', type: 'audio', name: 'Dialogue' },
  { id: 'a2', type: 'audio', mixRole: 'bgm' },
  { id: 'a3', type: 'audio', dubLanguage: 'fr' },
]
const clips = [
  { id: 'v', type: 'video', trackId: 'v1', startTime: 0, duration: 20, assetId: 'vid' },
  { id: 'd', type: 'audio', trackId: 'a1', startTime: 0, duration: 20, trimStart: 0, assetId: 'vid', name: 'Cam audio' },
  { id: 'm', type: 'audio', trackId: 'a2', startTime: 0, duration: 20, assetId: 'song' },
  { id: 'old', type: 'audio', trackId: 'a3', startTime: 0, duration: 2, assetId: 'x' },
  { id: 'late', type: 'audio', trackId: 'a1', startTime: 50, duration: 5, assetId: 'vid' },
]
const lines = [{ start: 2, end: 4, text: 'a', sourceText: 'Hello there' }, { start: 4.5, end: 7, text: 'b', sourceText: 'my friend' }, { start: 12, end: 13, text: 'c' }]

test('original dialogue: overlapping audio clips, never music, earlier dubs or clips outside the lines', () => {
  assert.deepEqual(findOriginalDialogueClips({ clips, tracks, cues: lines }).map((clip) => clip.id), ['d'])
  const marked = tracks.map((track) => (track.id === 'a2' ? { ...track, mixRole: 'dialogue' } : track))
  assert.deepEqual(findOriginalDialogueClips({ clips, tracks: marked, cues: lines }).map((clip) => clip.id), ['m'])
})

test('a clone reference is the longest run of the speaker’s lines inside one dialogue clip', () => {
  const ref = pickSpeakerReference({ cues: lines, cueIndexes: [0, 1, 2], dialogueClips: [clips[1]] })
  assert.equal(ref.ok, true)
  assert.equal(ref.assetId, 'vid')
  assert.equal(ref.startSeconds, 2)
  assert.equal(ref.durationSeconds, 5)
  assert.equal(ref.text, 'Hello there my friend')
  assert.equal(pickSpeakerReference({ cues: lines, cueIndexes: [2], dialogueClips: [clips[1]] }).ok, false)
})

test('the clone transcript names only the lines the reference audio really contains', () => {
  // E2E round 2: a line cut in half by the 15 s window was still in the
  // transcript, so the voice sample did not match its text and Qwen3-TTS babbled.
  const talk = [
    { start: 1, end: 5, text: 'a', sourceText: 'Okay, we are back.' },
    { start: 5.5, end: 11, text: 'b', sourceText: 'This part comes right after a long pause.' },
    { start: 11.5, end: 17, text: 'c', sourceText: 'At the end we will export the finished video.' },
  ]
  const camera = { id: 'cam', type: 'audio', trackId: 'a1', startTime: 0, duration: 30, trimStart: 0, assetId: 'vid' }
  const ref = pickSpeakerReference({ cues: talk, cueIndexes: [0, 1, 2], dialogueClips: [camera] })
  assert.equal(ref.ok, true)
  assert.equal(ref.startSeconds, 1)
  assert.equal(ref.durationSeconds, 10, 'ends with the last whole line, not mid-line at 15 s')
  assert.equal(ref.text, 'Okay, we are back. This part comes right after a long pause.')
  // A single line longer than the window: no transcript (voice-only cloning).
  const long = pickSpeakerReference({ cues: [{ start: 0, end: 18, text: 'x', sourceText: 'One very long line' }], cueIndexes: [0], dialogueClips: [camera] })
  assert.equal(long.durationSeconds, 15)
  assert.equal(long.text, '')
})

test('the original dialogue is ducked under the dub, or switched off — never deleted', () => {
  const dubClips = [{ startTime: 2, duration: 2 }, { startTime: 4.5, duration: 2.5 }]
  const ducked = planOriginalAudioUpdates({ originalClips: [clips[1]], tracks, dubClips, mode: 'duck' })
  assert.equal(ducked.updates.length, 1)
  assert.equal(ducked.updates[0].how, 'ducked')
  const points = ducked.updates[0].changes.volumeEnvelope.points
  assert.ok(points.some((point) => point.db <= -18 + 1e-9))
  assert.ok(points.some((point) => point.db === 0))
  const muted = planOriginalAudioUpdates({ originalClips: [clips[1]], tracks, dubClips, mode: 'mute' })
  assert.deepEqual(muted.updates, [{ clipId: 'd', changes: { enabled: false }, how: 'muted' }])
  const lockedTrack = planOriginalAudioUpdates({ originalClips: [clips[1]], tracks: tracks.map((track) => ({ ...track, locked: true })), dubClips, mode: 'mute' })
  assert.equal(lockedTrack.updates.length, 0)
  assert.equal(lockedTrack.warnings.length, 1)
})

// ---------------------------------------------------------------- background & lip-sync

test('the instrumental workflow saves the sampler’s second (instruments) output', () => {
  const template = JSON.parse(fs.readFileSync(new URL('../../public/workflows/vocal_extract_melband.json', import.meta.url), 'utf8'))
  const workflow = buildInstrumentalExtractWorkflow(template, { inputAudio: 'dub_in.wav', filenamePrefix: 'audio/bg' })
  assert.equal(workflow['10'].inputs.audio, 'dub_in.wav')
  assert.deepEqual(workflow['40'].inputs.audio, ['30', 1])
  assert.equal(workflow['40'].inputs.filename_prefix, 'audio/bg')
  assert.deepEqual(template['40'].inputs.audio, ['30', 0], 'template untouched')
  assert.throws(() => buildInstrumentalExtractWorkflow({}, { inputAudio: 'x' }))
})

test('background clips copy the original timing, one separation per source', () => {
  const originals = [clips[1], { ...clips[1], id: 'd2', startTime: 30, trimStart: 30 }]
  assert.deepEqual(listInstrumentalSources(originals), [{ assetId: 'vid', clipIds: ['d', 'd2'] }])
  const planned = planInstrumentalClips({ originalClips: originals, instrumentalByAssetId: { vid: 'bg' } })
  assert.deepEqual(planned.map((item) => [item.fromClipId, item.takeId, item.startTime, item.trimStart, item.trimEnd]), [['d', 'bg', 0, 0, 20], ['d2', 'bg', 30, 30, 50]])
})

test('lip-sync targets and the dub parts that play inside a shot window', () => {
  const dubClips = [
    { takeId: 't0', startTime: 1, duration: 2, trimStart: 0, speed: 1 },
    { takeId: 't1', startTime: 4, duration: 2, trimStart: 0, speed: 1.25 },
    { takeId: 't2', startTime: 40, duration: 1, trimStart: 0, speed: 1 },
  ]
  assert.deepEqual(listDubLipSyncTargets({ clips, tracks, dubClips }).map((target) => [target.clipId, target.lineCount]), [['v', 2]])
  const parts = buildDubMixParts({ windowStart: 2, windowSeconds: 3, dubClips })
  assert.deepEqual(parts, [
    { takeId: 't0', offsetSeconds: 0, sourceStart: 1, sourceSeconds: 1, tempo: 1 },
    { takeId: 't1', offsetSeconds: 2, sourceStart: 0, sourceSeconds: 1.25, tempo: 1.25 },
  ])
})

test('caption languages map to Qwen3-TTS languages', () => {
  assert.equal(qwenLanguageFor({ code: 'es', label: 'Spanish' }), 'Spanish')
  assert.equal(qwenLanguageFor({ code: 'pt-BR', label: 'Portuguese (Brazil)' }), 'Portuguese')
  assert.equal(qwenLanguageFor({ code: 'zh-Hant' }), 'Chinese')
  assert.equal(qwenLanguageFor({ code: 'custom', label: 'German' }), 'German')
  assert.equal(qwenLanguageFor({ code: 'nl', label: 'Dutch' }), 'Auto')
})
