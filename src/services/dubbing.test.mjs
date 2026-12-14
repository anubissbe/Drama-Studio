// The dubbing job (services/dubbingRun.mjs) with fake ComfyUI / lip-sync
// runners: step order, the ComfyUI guard, the credit gate and cancel.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { DubbingCanceledError, dubbingSpendsCredits, runDubbingJob } from './dubbingRun.mjs'

const require = createRequire(import.meta.url)
const { buildDubMixArgs, validateDubMixRequest } = require('../../electron/lipSyncMedia.cjs')

const lines = [
  { start: 4, end: 6, slotEnd: 6.5, text: 'Dos', speakerId: 'ben' },
  { start: 1, end: 3, slotEnd: 3.5, text: 'Uno', speakerId: 'ana' },
]
const speakers = [
  { id: 'ana', label: 'ANA', cueIndexes: [1] },
  { id: 'ben', label: 'BEN', cueIndexes: [0] },
]

function fakeDeps({ comfy = true, failLipSync = false, onSpeak } = {}) {
  const calls = []
  return {
    calls,
    ensureComfy: (feature) => { calls.push(`ensure:${feature}`); return comfy },
    checkSetup: async (engines, options) => { calls.push(`setup:${engines.join('+')}:${options.instrumental}:${options.lipSync}`) },
    prepareReference: async ({ speaker }) => { calls.push(`reference:${speaker.id}`); return { referenceAudio: `${speaker.id}.wav`, referenceText: 'hi' } },
    speakLine: async ({ line, lineIndex, voice, reference }) => {
      calls.push(`speak:${line.text}:${voice.engine}:${voice.mode || voice.voice}:${reference?.referenceAudio || '-'}`)
      await onSpeak?.(lineIndex)
      return { takeId: `take-${lineIndex}`, durationSeconds: 2 }
    },
    extractInstrumental: async ({ assetId }) => { calls.push(`background:${assetId}`); return { takeId: `bg-${assetId}` } },
    lipSyncShot: async ({ clipId, dubClips }) => {
      calls.push(`lipsync:${clipId}:${dubClips.length}`)
      if (failLipSync) throw new Error('sync.so is down')
      return { clipId, assetId: `ls-${clipId}`, sourceInSeconds: 0.25 }
    },
  }
}

const baseJob = {
  lines,
  speakers,
  language: { code: 'es', label: 'Spanish' },
  voices: { ana: { engine: 'qwen3', mode: 'clone', reference: { ok: true } }, ben: { engine: 'qwen3', mode: 'preset', preset: 'Ryan' } },
}

test('no ComfyUI call happens when ensureComfyFor says no (cloud-only mode)', async () => {
  const deps = fakeDeps({ comfy: false })
  const result = await runDubbingJob(baseJob, deps)
  assert.deepEqual(result, { status: 'needs-comfy' })
  assert.deepEqual(deps.calls, ['ensure:Dubbing'])
})

test('steps run in order: guard, setup, clone references, lines by time, background, lip-sync', async () => {
  const deps = fakeDeps()
  const progress = []
  const result = await runDubbingJob({
    ...baseJob,
    background: 'instrumental',
    originalClips: [{ id: 'd1', assetId: 'cam', startTime: 0, duration: 10 }, { id: 'd2', assetId: 'cam', startTime: 10, duration: 10 }],
    lipSyncClipIds: ['v1'],
    allowCloudSpend: true,
  }, deps, { onProgress: (item) => progress.push(item.step) })
  assert.deepEqual(deps.calls, [
    'ensure:Dubbing',
    'setup:qwen3:true:true',
    'reference:ana',
    'speak:Uno:qwen3:clone:ana.wav',
    'speak:Dos:qwen3:preset:-',
    'background:cam',
    'lipsync:v1:2',
  ])
  assert.equal(result.status, 'ready')
  assert.deepEqual(result.trackPlan.clips.map((clip) => [clip.takeId, clip.startTime]), [['take-0', 4], ['take-1', 1]])
  assert.equal(result.trackPlan.trackName, 'Dub (Spanish)')
  assert.deepEqual(result.instrumentalClips.map((clip) => [clip.fromClipId, clip.takeId]), [['d1', 'bg-cam'], ['d2', 'bg-cam']])
  assert.deepEqual(result.lipSyncs, [{ clipId: 'v1', assetId: 'ls-v1', sourceInSeconds: 0.25 }])
  assert.equal(progress[0], 'setup')
  assert.equal(progress.at(-1), 'done')
})

test('paid steps need the spend confirmation before anything is queued', async () => {
  assert.equal(dubbingSpendsCredits({ voices: { all: { engine: 'qwen3' } } }), false)
  assert.equal(dubbingSpendsCredits({ voices: { all: { engine: 'elevenlabs' } } }), true)
  assert.equal(dubbingSpendsCredits({ voices: {}, lipSyncClipIds: ['v'] }), true)
  const deps = fakeDeps()
  await assert.rejects(
    runDubbingJob({ ...baseJob, voices: { all: { engine: 'elevenlabs', voice: 'Roger' } } }, deps),
    /Confirm the cost/,
  )
  assert.deepEqual(deps.calls, ['ensure:Dubbing'])
  const lip = fakeDeps()
  await assert.rejects(runDubbingJob({ ...baseJob, lipSyncClipIds: ['v1'] }, lip), /Confirm the cost/)
  assert.deepEqual(lip.calls, ['ensure:Dubbing'])
})

test('cancel stops before the next line and returns nothing to apply', async () => {
  const controller = new AbortController()
  const deps = fakeDeps({ onSpeak: () => controller.abort() })
  await assert.rejects(runDubbingJob(baseJob, deps, { signal: controller.signal }), (error) => error instanceof DubbingCanceledError && error.canceled)
  assert.equal(deps.calls.filter((call) => call.startsWith('speak:')).length, 1)
  assert.ok(!deps.calls.some((call) => call.startsWith('lipsync') || call.startsWith('background')))
})

test('a failed lip-sync shot is reported but the dub itself is kept', async () => {
  const deps = fakeDeps({ failLipSync: true })
  const result = await runDubbingJob({ ...baseJob, lipSyncClipIds: ['v1'], allowCloudSpend: true }, deps)
  assert.equal(result.status, 'ready')
  assert.deepEqual(result.lipSyncs, [])
  assert.deepEqual(result.lipSyncErrors, [{ clipId: 'v1', message: 'sync.so is down' }])
  assert.equal(result.trackPlan.clips.length, 2)
})

test('one voice for everyone when no speaker is named', async () => {
  const deps = fakeDeps()
  const result = await runDubbingJob({ lines, language: { code: 'fr', label: 'French' }, voices: { all: { engine: 'qwen3', mode: 'preset', preset: 'Aiden' } } }, deps)
  assert.equal(result.status, 'ready')
  assert.deepEqual(deps.calls.filter((call) => call.startsWith('speak:')), ['speak:Uno:qwen3:preset:-', 'speak:Dos:qwen3:preset:-'])
})

test('the lip-sync dialogue mix: silent bed first, each line trimmed, retimed and delayed', () => {
  const check = validateDubMixRequest({
    totalSeconds: 5,
    parts: [
      { inputPath: 'C:/p/a.mp3', sourceStart: 0.5, sourceSeconds: 1, tempo: 1, offsetSeconds: 0 },
      { inputPath: 'C:/p/b.mp3', sourceStart: 0, sourceSeconds: 2.5, tempo: 1.25, offsetSeconds: 2 },
    ],
  })
  assert.equal(check.ok, true)
  const args = buildDubMixArgs({ parts: check.parts, totalSeconds: check.total, outputPath: 'out.wav' })
  const graph = args[args.indexOf('-filter_complex') + 1]
  assert.match(graph, /\[0:a\]atrim=start=0\.500000:duration=1\.000000,asetpts=PTS-STARTPTS,aformat/)
  assert.ok(!graph.split(';')[0].includes('atempo'), 'no atempo at normal speed')
  assert.match(graph, /\[1:a\]atrim=start=0\.000000:duration=2\.500000,asetpts=PTS-STARTPTS,atempo=1\.250000,aformat=[^;]*,adelay=delays=2000:all=1\[d1\]/)
  assert.match(graph, /\[bed\]\[d0\]\[d1\]amix=inputs=3:duration=longest:dropout_transition=0:normalize=0,apad=whole_dur=5\.000000,atrim=duration=5\.000000/)
  assert.equal(args.at(-1), 'out.wav')
  assert.equal(validateDubMixRequest({ totalSeconds: 5, parts: [] }).ok, false)
  assert.equal(validateDubMixRequest({ totalSeconds: 5, parts: [{ inputPath: 'a', sourceSeconds: 1, tempo: 9 }] }).ok, false)
  assert.equal(validateDubMixRequest({ totalSeconds: 0, parts: [{ inputPath: 'a', sourceSeconds: 1 }] }).ok, false)
})

// ---------------------------------------------------------------- bad takes (E2E round 2)

function takeDeps(script) {
  // script: lineText -> array of take results per attempt
  const calls = []
  const discarded = []
  const deps = fakeDeps()
  deps.speakLine = async ({ line, lineIndex, attempt }) => {
    calls.push(`${line.text}#${attempt}`)
    const results = script[line.text] || [{}]
    const result = results[Math.min(attempt, results.length - 1)]
    return { takeId: result.problem ? null : `take-${lineIndex}-${attempt}`, durationSeconds: result.durationSeconds ?? 2, problem: result.problem }
  }
  deps.discardTakes = (ids) => discarded.push(...ids)
  return { deps, calls, discarded }
}

test('a one-word line that comes back silent once is spoken again, and the dub goes on', async () => {
  const { deps, calls } = takeDeps({ Dos: [{ problem: 'silent' }, {}] })
  const result = await runDubbingJob(baseJob, deps)
  assert.equal(result.status, 'ready')
  assert.deepEqual(calls, ['Uno#0', 'Dos#0', 'Dos#1'])
  assert.equal(result.trackPlan.clips.length, 2)
})

test('silence after earlier lines were spoken flags that line and never blames the install', async () => {
  const { deps } = takeDeps({ Dos: [{ problem: 'silent' }] })
  const result = await runDubbingJob(baseJob, deps)
  assert.equal(result.status, 'ready')
  assert.equal(result.trackPlan.clips.length, 1)
  assert.deepEqual(result.failedLines.map((item) => [item.lineIndex, item.problem, item.attempts]), [[0, 'silent', 3]])
  const warning = result.trackPlan.warnings.find((item) => item.kind === 'failed')
  assert.doesNotMatch(warning.message, /Shared Runtime|reinstall|Workflow Setup/)
})

test('silence on every try of the first line stops with the repair hint and keeps nothing', async () => {
  const { deps, calls } = takeDeps({ Uno: [{ problem: 'silent' }] })
  await assert.rejects(runDubbingJob(baseJob, deps), (error) => {
    assert.match(error.message, /Shared Runtime/)
    assert.match(error.message, /Repair TTS-Audio-Suite/)
    return true
  })
  assert.deepEqual(calls, ['Uno#0', 'Uno#1', 'Uno#2'])
})

test('takes of a run that stops (cancel or error) are discarded, so a rerun leaves no duplicates', async () => {
  const controller = new AbortController()
  const { deps, discarded } = takeDeps({})
  const speak = deps.speakLine
  deps.speakLine = async (args) => {
    const take = await speak(args)
    if (args.line.text === 'Dos') controller.abort()
    return take
  }
  await assert.rejects(runDubbingJob(baseJob, deps, { signal: controller.signal }), (error) => error instanceof DubbingCanceledError)
  assert.deepEqual(discarded.sort(), ['take-0-0', 'take-1-0'])

  const failing = takeDeps({})
  failing.deps.extractInstrumental = async () => { throw new Error('separation failed') }
  await assert.rejects(runDubbingJob({ ...baseJob, background: 'instrumental', originalClips: [{ id: 'd1', assetId: 'cam', startTime: 0, duration: 10 }] }, failing.deps), /separation failed/)
  assert.equal(failing.discarded.length, 2)
})
