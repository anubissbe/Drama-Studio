import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildLongShotPlan,
  buildLongShotTimeline,
  buildSegmentPrompts,
  clampCrossfade,
  estimateLongShotCost,
  getChainFrameTime,
  isLongShotWorkflowId,
  LONG_SHOT_PRICE_REFERENCE_SECONDS,
  snapSegmentSeconds,
  splitLongShot, capResolution , localSegmentResolution , normalizeLocalQuality } from './longShotPlan.mjs'
import { runLongShot } from './longShotRunner.mjs'
import { readFileSync } from 'node:fs'

const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-9, `${message}: ${actual} != ${expected}`)

test('segment length snaps to the lengths the workflow can make', () => {
  assert.equal(snapSegmentSeconds(6, [2, 3, 5, 8]), 5)
  assert.equal(snapSegmentSeconds(7, [2, 3, 5, 8]), 8)
  assert.equal(snapSegmentSeconds(0, [5, 10, 15]), 15)
  assert.equal(snapSegmentSeconds(4, []), 4)
})

test('split covers the exact total and drops the shared first frame of chained segments', () => {
  const split = splitLongShot({ totalSeconds: 22, segmentSeconds: 5, allowedDurations: [2, 3, 5, 8], fps: 24 })
  assert.equal(split.ok, true)
  // 22s is 528 frames. 120 + 3 x 119 = 477, so 51 frames remain for a fifth segment.
  assert.equal(split.segments.length, 5)
  near(split.segments.reduce((sum, s) => sum + s.useSeconds, 0), 22, 'total used')
  near(split.totalSeconds, 22, 'reported total')
  assert.equal(split.roundedDown, false)
  assert.equal(split.segments[0].trimStartSeconds, 0)
  for (const segment of split.segments.slice(1)) near(segment.trimStartSeconds, 1 / 24, 'chained trim')
  near(split.segments[1].useSeconds, 5 - 1 / 24, 'full chained segment')
  // The tail needs 51 new frames + 1 shared frame: 52 frames, so 3s (72) is the shortest that fits.
  assert.equal(split.segments[4].generateSeconds, 3)
  near(split.segments[4].useSeconds, 51 / 24, 'tail')
})

test('a cut plan gives every segment its full length and no trim', () => {
  const split = splitLongShot({ totalSeconds: 22, segmentSeconds: 5, allowedDurations: [2, 3, 5, 8], fps: 24, chained: false })
  assert.equal(split.ok, true)
  assert.equal(split.segments.length, 5)
  for (const segment of split.segments) assert.equal(segment.trimStartSeconds, 0)
  near(split.segments[0].useSeconds, 5, 'full segment')
  near(split.segments.reduce((sum, s) => sum + s.useSeconds, 0), 22, 'total used')
})

test('a cut plan is marked as such so the runner never continues a video', async () => {
  const plan = buildLongShotPlan({ workflowId: 'wan22-i2v', totalSeconds: 10, segmentSeconds: 5, allowedDurations: [5], fps: 24, basePrompt: 'Go', chained: false })
  assert.equal(plan.chained, false)
  const calls = []
  await runLongShot({
    plan,
    startSource: { kind: 'start-picture' },
    runSegment: async (request) => { calls.push(request); return { assetId: `v-${request.index}` } },
  })
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[1].startFrom, { kind: 'start-picture' }, 'shot 2 starts on the picture, not shot 1')
})

test('a leftover under half a second is dropped instead of generating a whole segment', () => {
  const split = splitLongShot({ totalSeconds: 20, segmentSeconds: 5, allowedDurations: [2, 3, 5, 8], fps: 24 })
  // 120 + 3 x 119 = 477 frames; the 3 frames left over are not worth a run.
  assert.equal(split.segments.length, 4)
  assert.equal(split.roundedDown, true)
  near(split.totalSeconds, 477 / 24, 'rounded total')
})

test('split rounds an off-grid total to whole frames', () => {
  const split = splitLongShot({ totalSeconds: 10.01, segmentSeconds: 10, allowedDurations: [5, 10, 15], fps: 24 })
  assert.equal(split.ok, true)
  near(split.totalSeconds, 240 / 24, 'frame-rounded total')
  assert.equal(split.segments.length, 1)
})

test('split refuses totals out of range and too many segments', () => {
  assert.equal(splitLongShot({ totalSeconds: 1, segmentSeconds: 5 }).ok, false)
  assert.equal(splitLongShot({ totalSeconds: 301, segmentSeconds: 5 }).ok, false)
  assert.match(splitLongShot({ totalSeconds: 120, segmentSeconds: 2, allowedDurations: [2] }).reason, /more than 40 segments/)
})

test('evolve prompts keep the base and add where in the shot the change happens', () => {
  const prompts = buildSegmentPrompts({ count: 4, basePrompt: 'A lighthouse at dusk.', evolveNote: 'the storm rolls in' })
  assert.equal(prompts[0], 'A lighthouse at dusk.')
  assert.equal(prompts[1], 'A lighthouse at dusk. Same continuous shot, early in the shot: the storm rolls in')
  assert.match(prompts[2], /midway through the shot: the storm rolls in$/)
  assert.match(prompts[3], /toward the end of the shot: the storm rolls in$/)
  assert.deepEqual(buildSegmentPrompts({ count: 2, basePrompt: 'Waves' }), ['Waves', 'Waves'])
})

test('per-segment prompts fall back to the previous line, then the base', () => {
  const prompts = buildSegmentPrompts({ count: 4, mode: 'per-segment', basePrompt: 'Base', segmentPrompts: ['', 'Two', '  ', 'Four'] })
  assert.deepEqual(prompts, ['Base', 'Two', 'Two', 'Four'])
})

test('cost totals per route', () => {
  const segments = [{ generateSeconds: 5 }, { generateSeconds: 5 }, { generateSeconds: 2 }]
  const local = estimateLongShotCost({ segments, route: 'local' })
  assert.deepEqual(local.total, { min: 0, max: 0 })
  assert.match(local.notes[0], /no credits/)

  const paid = estimateLongShotCost({ segments, route: 'local', creditsPerRun: { min: 50, max: 70 }, referenceSeconds: 5 })
  near(paid.total.min, 50 + 50 + 20, 'per-second scaled min')
  near(paid.total.max, 70 + 70 + 28, 'per-second scaled max')
  assert.ok(paid.usd.max > 0)

  const flat = estimateLongShotCost({ segments, route: 'cloud', creditsPerRun: 10, perSecond: false })
  assert.deepEqual(flat.total, { min: 30, max: 30 })
  assert.ok(flat.notes.some((note) => /Comfy Cloud GPU time/.test(note)))

  const unknown = estimateLongShotCost({ segments, route: 'local', hasPriceMetadata: true })
  assert.equal(unknown.total, null)
  assert.equal(unknown.known, false)

  assert.equal(estimateLongShotCost({ segments, route: 'direct' }).available, false)
})

test('partner prices are scaled from the length the bundled graph is priced at', () => {
  const graphs = { 'kling-o3-i2v': 'api_kling_o3_i2v.json', 'grok-video-i2v': 'api_grok_video.json', 'vidu-q2-i2v': 'api_vidu_q2_i2v.json' }
  for (const [workflowId, file] of Object.entries(graphs)) {
    const graph = JSON.parse(readFileSync(new URL(`../../public/workflows/${file}`, import.meta.url), 'utf8'))
    const durations = Object.values(graph).map((node) => node?.inputs?.duration).filter((value) => typeof value === 'number')
    assert.deepEqual([...new Set(durations)], [LONG_SHOT_PRICE_REFERENCE_SECONDS[workflowId]], workflowId)
  }
  // The form's own length (here 10 s) must not rescale a price made for 5 s.
  const plan = buildLongShotPlan({
    workflowId: 'kling-o3-i2v', totalSeconds: 20, segmentSeconds: 10, allowedDurations: [5, 10], basePrompt: 'x',
    route: 'cloud', creditsPerRun: { min: 50, max: 50 }, hasPriceMetadata: true, referenceSeconds: 10,
  })
  near(plan.cost.total.min, 2 * 100, 'two 10 s runs at 50 credits per 5 s')
  // A paid workflow whose price could not be read is unknown, never free.
  const unpriced = buildLongShotPlan({ workflowId: 'vidu-q2-i2v', totalSeconds: 10, segmentSeconds: 5, allowedDurations: [5], basePrompt: 'x', hasPriceMetadata: true })
  assert.equal(unpriced.cost.total, null)
})

test('plan joins split, prompts and cost, and rejects workflows that cannot chain', () => {
  assert.equal(isLongShotWorkflowId('wan22-i2v'), true)
  assert.equal(isLongShotWorkflowId('ltx23-ia2v'), false)
  assert.equal(buildLongShotPlan({ workflowId: 'ltx23-t2v', totalSeconds: 10, segmentSeconds: 5 }).ok, false)
  assert.equal(buildLongShotPlan({ workflowId: 'wan22-i2v', totalSeconds: 10, segmentSeconds: 5 }).ok, false, 'needs a prompt')
  assert.equal(buildLongShotPlan({ workflowId: 'wan22-i2v', totalSeconds: 10, segmentSeconds: 5, basePrompt: 'x', route: 'direct' }).ok, false)

  const plan = buildLongShotPlan({
    workflowId: 'ltx23-i2v', totalSeconds: 32, segmentSeconds: 10, allowedDurations: [5, 10, 15], fps: 24,
    basePrompt: 'A train crosses a desert', evolveNote: 'night falls', crossfadeSeconds: 0.5,
    creditsPerRun: { min: 10, max: 10 }, referenceSeconds: 10,
  })
  assert.equal(plan.ok, true)
  assert.equal(plan.segments.length, 4)
  assert.equal(plan.segments[3].generateSeconds, 5)
  near(plan.crossfadeSeconds, 0.5, 'crossfade')
  near(plan.cost.total.min, 35, 'credits')
  assert.equal(plan.generatedSeconds, 35)
})

test('a storyboard carries its own line and still note per shot', () => {
  const plan = buildLongShotPlan({
    workflowId: 'nsfw-woman-solo', totalSeconds: 10, segmentSeconds: 5, allowedDurations: [5], fps: 24,
    promptMode: 'per-segment', segmentPrompts: ['Wide. The room.', 'Close. Her face.'],
    keyframePrompts: ['Wardrobe: black slip.', ''], chained: false,
  })
  assert.equal(plan.ok, true)
  assert.equal(plan.segments[0].prompt, 'Wide. The room.')
  assert.equal(plan.segments[0].keyframePrompt, 'Wardrobe: black slip.')
  assert.equal('keyframePrompt' in plan.segments[1], false, 'a shot without a note leaves it off')
  assert.equal(plan.chained, false)
})

test('crossfade is clamped to the frame grid and to what the segments can give', () => {
  near(clampCrossfade(0.5, 5, 5, 24), 12 / 24, 'normal')
  near(clampCrossfade(3, 5, 5, 24), 1, 'max limit')
  near(clampCrossfade(0.5, 0.25, 5, 24), 6 / 24, 'short neighbour')
  assert.equal(clampCrossfade(0.04, 5, 5, 24), 0, 'under two frames is no crossfade')
})

test('timeline layout: back to back, shared frame trimmed, crossfades centred on the cuts', () => {
  const plan = buildLongShotPlan({ workflowId: 'wan22-i2v', totalSeconds: 12, segmentSeconds: 5, allowedDurations: [2, 3, 5, 8], fps: 24, basePrompt: 'x', crossfadeSeconds: 0.5 })
  const finished = plan.segments.map((segment) => ({ index: segment.index, assetId: `a${segment.index}`, durationSeconds: segment.generateSeconds }))
  const layout = buildLongShotTimeline({ plan, finished })
  assert.equal(layout.clips.length, plan.segments.length)
  near(layout.totalSeconds, 12, 'total')
  for (let i = 1; i < layout.clips.length; i += 1) {
    near(layout.clips[i].startTime, layout.clips[i - 1].startTime + layout.clips[i - 1].duration, 'contiguous')
    near(layout.clips[i].trimStart, 1 / 24, 'trimmed shared frame')
  }
  assert.equal(layout.transitions.length, layout.clips.length - 1)
  const [first] = layout.transitions
  near(first.start, layout.clips[1].startTime - first.duration / 2, 'centred start')
  near(first.end - first.start, first.duration, 'overlap length')
  assert.equal(layout.groupAsCompound, false)

  const plain = buildLongShotTimeline({ plan, finished, crossfadeSeconds: 0 })
  assert.equal(plain.transitions.length, 0)
  assert.equal(plain.groupAsCompound, true)
})

test('timeline layout keeps a cancelled run contiguous and respects shorter real videos', () => {
  const plan = buildLongShotPlan({ workflowId: 'wan22-i2v', totalSeconds: 15, segmentSeconds: 5, allowedDurations: [5], fps: 24, basePrompt: 'x' })
  const layout = buildLongShotTimeline({ plan, finished: [
    { index: 0, assetId: 'a0', durationSeconds: 4 },
    { index: 2, assetId: 'a2', durationSeconds: 5 },
  ] })
  assert.equal(layout.clips.length, 1, 'a gap stops the layout')
  near(layout.clips[0].duration, 4, 'real video was shorter than asked')
})

test('runner: a board keeps going past a refused shot', async () => {
  const plan = buildLongShotPlan({ workflowId: 'nsfw-woman-solo', totalSeconds: 9, segmentSeconds: 3, allowedDurations: [3], fps: 24, basePrompt: 'Go', chained: false })
  const result = await runLongShot({
    plan,
    startSource: { kind: 'start-picture' },
    continueOnError: true,
    runSegment: async (request) => {
      if (request.index === 1) throw new Error('refused')
      return { assetId: `v-${request.index}` }
    },
  })
  assert.equal(result.status, 'partial')
  assert.deepEqual(result.finished.map((entry) => entry.index), [0, 2])
  assert.equal(result.failures.length, 1)
  assert.equal(result.failures[0].index, 1)
  // The two survivors still lay out back to back, without a compound.
  const layout = buildLongShotTimeline({ plan, finished: result.finished })
  assert.equal(layout.clips.length, 2)
  assert.equal(layout.groupAsCompound, false)
})

test('runner: a segment without a video also does not stop a board', async () => {
  const plan = buildLongShotPlan({ workflowId: 'nsfw-woman-solo', totalSeconds: 6, segmentSeconds: 3, allowedDurations: [3], fps: 24, basePrompt: 'Go', chained: false })
  const result = await runLongShot({
    plan,
    startSource: { kind: 'start-picture' },
    continueOnError: true,
    runSegment: async (request) => (request.index === 0 ? {} : { assetId: 'v-1' }),
  })
  assert.equal(result.status, 'partial')
  assert.deepEqual(result.finished.map((entry) => entry.index), [1])
  assert.match(result.failures[0].error, /without a video/)
})

test('a chained run still stops at the first refusal', async () => {
  const plan = buildLongShotPlan({ workflowId: 'wan22-i2v', totalSeconds: 10, segmentSeconds: 5, allowedDurations: [5], fps: 24, basePrompt: 'Go' })
  const result = await runLongShot({
    plan,
    startSource: { kind: 'start-picture' },
    continueOnError: false,
    runSegment: async () => { throw new Error('refused') },
  })
  assert.equal(result.status, 'failed')
  assert.equal(result.finished.length, 0)
})

test('runner: segment N+1 starts from the last frame of segment N', async () => {
  const plan = buildLongShotPlan({ workflowId: 'wan22-i2v', totalSeconds: 14, segmentSeconds: 5, allowedDurations: [2, 3, 5], fps: 24, basePrompt: 'Go', evolveNote: 'faster' })
  const calls = []
  const result = await runLongShot({
    plan,
    startSource: { kind: 'timeline-frame' },
    runSegment: async (request) => {
      calls.push(request)
      return { assetId: `video-${request.index}`, durationSeconds: request.index === 0 ? 4.5 : request.durationSeconds }
    },
  })
  assert.equal(result.status, 'done')
  assert.equal(calls.length, plan.segments.length)
  assert.deepEqual(calls[0].startFrom, { kind: 'timeline-frame' })
  assert.equal(calls[1].startFrom.assetId, 'video-0')
  near(calls[1].startFrom.frameTime, getChainFrameTime(4.5, 24), 'last frame of the real video')
  near(calls[1].startFrom.frameTime, (4.5 * 24 - 1) / 24, 'last whole frame')
  assert.equal(calls[2].startFrom.assetId, 'video-1')
  assert.equal(calls[1].prompt, plan.segments[1].prompt)
})

test('runner: cancel stops after the current segment and keeps finished segments', async () => {
  const plan = buildLongShotPlan({ workflowId: 'wan22-i2v', totalSeconds: 20, segmentSeconds: 5, allowedDurations: [5], fps: 24, basePrompt: 'Go' })
  let cancelled = false
  const started = []
  const result = await runLongShot({
    plan,
    startSource: { kind: 'asset', assetId: 'still', frameTime: 0 },
    isCancelled: () => cancelled,
    runSegment: async ({ index }) => {
      started.push(index)
      if (index === 1) cancelled = true // pressed while segment 2 was generating
      return { assetId: `v${index}`, durationSeconds: 5 }
    },
  })
  assert.equal(result.status, 'cancelled')
  assert.deepEqual(started, [0, 1], 'the running segment finished, no new one started')
  assert.deepEqual(result.finished.map((item) => item.assetId), ['v0', 'v1'])
})

test('runner: a failing segment stops the run and keeps what finished', async () => {
  const plan = buildLongShotPlan({ workflowId: 'wan22-i2v', totalSeconds: 15, segmentSeconds: 5, allowedDurations: [5], fps: 24, basePrompt: 'Go' })
  const events = []
  const result = await runLongShot({
    plan,
    startSource: { kind: 'timeline-frame' },
    onEvent: (event) => events.push(event.type),
    runSegment: async ({ index }) => {
      if (index === 1) throw new Error('ComfyUI ran out of memory')
      return { assetId: `v${index}` }
    },
  })
  assert.equal(result.status, 'failed')
  assert.equal(result.error, 'ComfyUI ran out of memory')
  assert.equal(result.finished.length, 1)
  assert.equal(result.finished[0].durationSeconds, 5, 'falls back to the planned length')
  assert.deepEqual(events, ['segment-start', 'segment-done', 'segment-start', 'failed'])
})

test('runner: a keyframe request only reaches the segments the mode names', async () => {
  const makePlan = () => buildLongShotPlan({ workflowId: 'nsfw-woman-solo', totalSeconds: 15, segmentSeconds: 5, allowedDurations: [5], fps: 24, basePrompt: 'x' })
  const collect = async (mode) => {
    const requests = []
    const result = await runLongShot({
      plan: makePlan(),
      startSource: { kind: 'asset', assetId: 'still', frameTime: 0 },
      keyframes: { mode, model: 'qwen3', cloudModel: 'own.safetensors', workflowId: 'image-edit' },
      runSegment: async (request) => {
        requests.push(request)
        return { assetId: `v${request.index}`, durationSeconds: 5 }
      },
    })
    assert.equal(result.status, 'done')
    return requests
  }
  const first = await collect('first')
  assert.ok(first[0].keyframe, 'segment 1 asks for an opening still')
  assert.equal(first[0].keyframe.workflowId, 'image-edit')
  assert.equal(first[0].keyframe.model, 'qwen3', 'the chosen cloud model travels with the request')
  assert.equal(first[0].keyframe.cloudModel, 'own.safetensors')
  assert.equal(first[1].keyframe, null, 'chained segments do not')
  const each = await collect('each-segment')
  assert.ok(each.every((request) => request.keyframe), 'every segment asks for one')
  const off = await collect('off')
  assert.ok(off.every((request) => !request.keyframe))
  assert.deepEqual(off[0].startFrom, { kind: 'asset', assetId: 'still', frameTime: 0 })
})

test('a local storyboard shrinks to fit 832x480 and keeps the aspect', () => {
  assert.deepEqual(capResolution({ width: 1280, height: 720 }, 832, 480), { width: 832, height: 464 })
  assert.deepEqual(capResolution({ width: 720, height: 1280 }, 832, 480), { width: 272, height: 480 })
  // Only snapped to the patch grid, never enlarged.
  assert.deepEqual(capResolution({ width: 512, height: 512 }, 832, 480), { width: 480, height: 480 })
})

test('a local adult segment drafts at 480p and renders final at 720p', () => {
  assert.deepEqual(localSegmentResolution({ width: 1280, height: 720 }, 'draft'), { width: 832, height: 464 })
  assert.deepEqual(localSegmentResolution({ width: 1280, height: 720 }, 'final'), { width: 1280, height: 720 })
  assert.deepEqual(localSegmentResolution({ width: 1280, height: 720 }), { width: 832, height: 464 })
})

test('the plan carries the local quality the card was set to', () => {
  const draft = buildLongShotPlan({ workflowId: 'nsfw-woman-solo', totalSeconds: 6, segmentSeconds: 3, allowedDurations: [3], fps: 24, basePrompt: 'Go' })
  assert.equal(draft.localQuality, 'draft')
  const final = buildLongShotPlan({ workflowId: 'nsfw-woman-solo', totalSeconds: 6, segmentSeconds: 3, allowedDurations: [3], fps: 24, basePrompt: 'Go', localQuality: 'final' })
  assert.equal(final.localQuality, 'final')
})

test('a stored quality normalises to draft or final', () => {
  assert.equal(normalizeLocalQuality('final'), 'final')
  assert.equal(normalizeLocalQuality('draft'), 'draft')
  assert.equal(normalizeLocalQuality(''), 'draft')
  assert.equal(normalizeLocalQuality(undefined), 'draft')
  assert.equal(normalizeLocalQuality('FINAL'), 'draft')
})
