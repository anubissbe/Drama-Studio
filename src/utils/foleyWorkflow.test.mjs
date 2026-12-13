import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  DEFAULT_FOLEY_NEGATIVE, FOLEY_MODELS, FOLEY_TRACK_NAME, applyFoleyPlacement, buildFoleyWorkflow,
  canMakeFoleyForClip, cleanFoleyText, nextFoleyTrackName, planFoley, planFoleyPlacement,
} from './foleyWorkflow.mjs'

const template = JSON.parse(readFileSync(new URL('../../public/workflows/video_to_audio_mmaudio.json', import.meta.url), 'utf8'))
const node = (workflow, classType) => Object.values(workflow).find((item) => item.class_type === classType)

const videoTrack = { id: 'v1', type: 'video' }
const audioTrack = { id: 'a1', type: 'audio', name: 'Audio 1' }
const shot = (patch = {}) => ({ id: 'c1', type: 'video', trackId: 'v1', assetId: 'src', startTime: 10, duration: 4, trimStart: 2, speed: 1, ...patch })
const getAsset = (id) => (id === 'src' ? { id: 'src', type: 'video', duration: 30 } : null)

test('buildFoleyWorkflow patches video, prompts, seed, length and output into the right nodes', () => {
  const built = buildFoleyWorkflow(template, {
    videoName: 'drama_studio_foley_src_1.mp4', prompt: '  footsteps\non gravel  ', negativePrompt: 'music',
    seed: -4294967296 - 7.8, durationSeconds: 3.456, filenamePrefix: 'audio/drama_studio_foley_shot_1',
  })
  assert.equal(node(built, 'LoadVideo').inputs.file, 'drama_studio_foley_src_1.mp4')
  const sampler = node(built, 'MMAudioSampler')
  assert.equal(sampler.inputs.prompt, 'footsteps on gravel')
  assert.equal(sampler.inputs.negative_prompt, 'music')
  assert.ok(Number.isInteger(sampler.inputs.seed) && sampler.inputs.seed >= 0 && sampler.inputs.seed < 2147483647)
  assert.equal(sampler.inputs.duration, 3.46)
  assert.equal(sampler.inputs.steps, FOLEY_MODELS.mmaudio.steps)
  assert.equal(sampler.inputs.cfg, FOLEY_MODELS.mmaudio.cfg)
  // Links are untouched: the frames still come from the loaded clip.
  assert.deepEqual(sampler.inputs.images, node(template, 'MMAudioSampler').inputs.images)
  assert.equal(node(built, 'SaveAudioAdvanced').inputs.filename_prefix, 'audio/drama_studio_foley_shot_1')
  // The template itself is not mutated.
  assert.equal(node(template, 'LoadVideo').inputs.file, 'drama_studio_foley_src.mp4')
})

test('buildFoleyWorkflow defaults: empty hint, default negative, length capped per model', () => {
  const built = buildFoleyWorkflow(template, { videoName: 'x.mp4', durationSeconds: 95 })
  const sampler = node(built, 'MMAudioSampler')
  assert.equal(sampler.inputs.prompt, '')
  assert.equal(sampler.inputs.negative_prompt, DEFAULT_FOLEY_NEGATIVE)
  assert.equal(sampler.inputs.duration, FOLEY_MODELS.mmaudio.maxSeconds)
  assert.equal(sampler.inputs.seed, 0)
})

test('buildFoleyWorkflow refuses an incomplete graph or missing inputs', () => {
  assert.throws(() => buildFoleyWorkflow({}, { videoName: 'x.mp4', durationSeconds: 2 }), /incomplete/)
  assert.throws(() => buildFoleyWorkflow(template, { durationSeconds: 2 }), /No video/)
  assert.throws(() => buildFoleyWorkflow(template, { videoName: 'x.mp4', durationSeconds: 0 }), /length/)
})

test('cleanFoleyText collapses whitespace and caps the length', () => {
  assert.equal(cleanFoleyText('  a \n\t b  '), 'a b')
  assert.equal(cleanFoleyText(null), '')
  assert.equal(cleanFoleyText('x'.repeat(900)).length, 500)
})

test('canMakeFoleyForClip: video clips on video tracks at real-time speed', () => {
  assert.equal(canMakeFoleyForClip(shot(), videoTrack), true)
  assert.equal(canMakeFoleyForClip(shot({ type: 'audio' }), audioTrack), false)
  assert.equal(canMakeFoleyForClip(shot(), audioTrack), false)
  assert.equal(canMakeFoleyForClip(shot({ speed: 0.5 }), videoTrack), false)
  assert.equal(canMakeFoleyForClip(shot({ reverse: true }), videoTrack), false)
  assert.equal(canMakeFoleyForClip(shot({ keyframes: { speed: [{ time: 0, value: 1 }] } }), videoTrack), false)
  assert.equal(canMakeFoleyForClip(null, videoTrack), false)
})

test('planFoley sends the clip range from its trim point and aligns to the clip start', () => {
  const plan = planFoley({ clips: [shot()], tracks: [videoTrack], getAsset, clipId: 'c1' })
  assert.equal(plan.ok, true)
  assert.deepEqual(plan.video, { assetId: 'src', startSeconds: 2, durationSeconds: 4, fps: 25, maxHeight: 384 })
  assert.equal(plan.timelineStartSeconds, 10)
  assert.equal(plan.durationSeconds, 4)
  assert.equal(plan.truncated, false)
})

test('planFoley caps long clips per model and stops at the end of the source', () => {
  const long = planFoley({ clips: [shot({ duration: 45 })], tracks: [videoTrack], getAsset: () => ({ id: 'src', type: 'video', duration: 120 }), clipId: 'c1' })
  assert.equal(long.durationSeconds, FOLEY_MODELS.mmaudio.maxSeconds)
  assert.equal(long.truncated, true)
  assert.equal(long.clipDurationSeconds, 45)
  const nearEnd = planFoley({ clips: [shot({ trimStart: 28, duration: 4 })], tracks: [videoTrack], getAsset, clipId: 'c1' })
  assert.equal(nearEnd.durationSeconds, 2)
})

test('planFoley explains why it cannot run', () => {
  const reason = (clips, opts = {}) => planFoley({ clips, tracks: [videoTrack, audioTrack], getAsset, clipId: 'c1', ...opts }).reason
  assert.match(reason([]), /Select one video clip/)
  assert.match(reason([shot({ trackId: 'a1' })]), /video track/)
  assert.match(reason([shot({ speed: 2 })]), /retimed/)
  assert.match(reason([shot({ assetId: 'missing' })]), /not available/)
  assert.match(reason([shot({ duration: 0.2 })]), /too short/)
  assert.match(reason([shot({ trimStart: 40 })]), /beyond the video file/)
})

test('nextFoleyTrackName avoids names already used', () => {
  assert.equal(nextFoleyTrackName([audioTrack]), FOLEY_TRACK_NAME)
  assert.equal(nextFoleyTrackName([{ name: 'AI sound effects' }, { name: 'ai sound effects 2' }]), 'AI sound effects 3')
})

test('planFoleyPlacement: new track at the clip start, never longer than the range sent', () => {
  const plan = planFoley({ clips: [shot()], tracks: [videoTrack], getAsset, clipId: 'c1' })
  assert.deepEqual(planFoleyPlacement({ plan, tracks: [videoTrack, audioTrack], assetDuration: 4.08 }),
    { ok: true, trackName: FOLEY_TRACK_NAME, startTime: 10, duration: 4 })
  assert.equal(planFoleyPlacement({ plan, assetDuration: 3.5 }).duration, 3.5)
  assert.equal(planFoleyPlacement({ plan, assetDuration: null }).duration, 4)
  assert.equal(planFoleyPlacement({ plan: { ok: false, reason: 'nope' } }).ok, false)
})

function fakeStore({ failClip = false } = {}) {
  const calls = []
  let state
  const store = {
    getState: () => state,
    setState: (update) => { calls.push(['setState']); state = { ...state, ...(typeof update === 'function' ? update(state) : update) } },
  }
  state = {
    tracks: [videoTrack],
    saveToHistory: () => calls.push(['saveToHistory']),
    addTrack: (type, options) => { calls.push(['addTrack', type, options]); const track = { id: 'audio-9', type, name: options.name }; state = { ...state, tracks: [...state.tracks, track] }; return track },
    addClip: (trackId, asset, start, fps, options) => { calls.push(['addClip', trackId, asset.id, start, options]); return failClip ? null : { id: 'clip-9' } },
  }
  return { store, calls }
}

test('applyFoleyPlacement takes one checkpoint, then adds track and clip without their own', () => {
  const { store, calls } = fakeStore()
  const placement = { ok: true, trackName: 'AI sound effects', startTime: 10, duration: 4 }
  const result = applyFoleyPlacement(store, { asset: { id: 'sfx' }, placement })
  assert.deepEqual(result, { ok: true, trackId: 'audio-9', clipId: 'clip-9' })
  assert.deepEqual(calls.map((call) => call[0]), ['saveToHistory', 'addTrack', 'addClip'])
  assert.deepEqual(calls[1], ['addTrack', 'audio', { name: 'AI sound effects', channels: 'stereo' }])
  assert.deepEqual(calls[2], ['addClip', 'audio-9', 'sfx', 10, { saveHistory: false, duration: 4, trimStart: 0, trimEnd: 4 }])
})

test('applyFoleyPlacement removes the empty track when the clip cannot be placed', () => {
  const { store } = fakeStore({ failClip: true })
  const result = applyFoleyPlacement(store, { asset: { id: 'sfx' }, placement: { ok: true, trackName: 'AI sound effects', startTime: 0, duration: 2 } })
  assert.equal(result.ok, false)
  assert.deepEqual(store.getState().tracks, [videoTrack])
  assert.equal(applyFoleyPlacement(store, { asset: null, placement: { ok: true } }).ok, false)
})
