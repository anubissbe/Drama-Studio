const test = require('node:test')
const assert = require('node:assert/strict')

const { createComfyStudioMcpServer } = require('../electron/mcpServer')
const planner = require('../electron/storyboardPlanner.cjs')

const BRIEF = 'A lighthouse keeper finds a message in a bottle. She rows out into a storm. At dawn she reaches a hidden island.'

function baseTimeline(overrides = {}) {
  return {
    id: 'timeline-main',
    name: 'Main',
    duration: 60,
    fps: 24,
    width: 1920,
    height: 1080,
    playheadPosition: 0,
    tracks: [
      { id: 'video-1', name: 'Video 1', type: 'video' },
      { id: 'audio-1', name: 'Audio 1', type: 'audio' },
    ],
    clips: [],
    ...overrides,
  }
}

function createSnapshot(extra = {}) {
  const timeline = baseTimeline()
  return {
    app: { name: 'Drama Studio' },
    project: { id: 'project-1', name: 'Storyboard test', path: 'C:/test/project', width: 1920, height: 1080, fps: 24 },
    timelines: [{ id: timeline.id, name: timeline.name }],
    currentTimeline: timeline,
    assets: [],
    folders: [],
    ...extra,
  }
}

function parse(result) {
  assert.notEqual(result?.isError, true, result?.content?.[0]?.text)
  return JSON.parse(result.content[0].text)
}

function createServer(performAction) {
  return createComfyStudioMcpServer({ performAction, sleep: async () => {} })
}

// ---------------------------------------------------------------- schema / validation

test('both storyboard tools are listed with a previewOnly flag', () => {
  const server = createServer(null)
  const plan = server.tools.find((tool) => tool.name === 'plan_storyboard')
  const assemble = server.tools.find((tool) => tool.name === 'assemble_storyboard_review_cut')
  assert.ok(plan && assemble)
  for (const key of ['brief', 'targetSeconds', 'aspect', 'shotCount', 'route', 'previewOnly', 'confirmSpend']) {
    assert.ok(plan.inputSchema.properties[key], `plan_storyboard.${key}`)
  }
  assert.deepEqual(plan.inputSchema.properties.route.enum, ['local', 'cloud'])
  assert.deepEqual(assemble.inputSchema.required, ['storyboard'])
  assert.ok(assemble.inputSchema.properties.previewOnly)
})

test('normalizeStoryboardRequest rejects bad input', () => {
  assert.match(planner.normalizeStoryboardRequest({}).error, /brief/)
  assert.match(planner.normalizeStoryboardRequest({ brief: 'x', aspect: '5:3' }).error, /aspect/)
  assert.match(planner.normalizeStoryboardRequest({ brief: 'x', route: 'mars' }).error, /route/)
  assert.match(planner.normalizeStoryboardRequest({ brief: 'x', generate: 'audio' }).error, /generate/)
  assert.match(planner.normalizeStoryboardRequest({ brief: 'x', shotCount: 13 }).error, /at most 12/)
  assert.match(planner.normalizeStoryboardRequest({ brief: 'x', shotCount: 2.5 }).error, /whole number/)
  assert.match(planner.normalizeStoryboardRequest({ brief: 'x', targetSeconds: -4 }).error, /positive/)
  assert.equal(planner.normalizeStoryboardRequest({ brief: 'x', shotCount: 12, generate: 'both' }).error, undefined)
})

test('normalizeStoryboardRequest applies defaults and aspect aliases', () => {
  const { request } = planner.normalizeStoryboardRequest({ brief: BRIEF, aspect: 'vertical', targetSeconds: 20 })
  assert.equal(request.aspect, '9:16')
  assert.deepEqual(request.resolution, { width: 720, height: 1280 })
  assert.equal(request.route, 'local')
  assert.equal(request.spendsCredits, false)
  assert.equal(request.shotCount, 5)
  assert.equal(request.imageWorkflowId, 'z-image-turbo')
  const cloud = planner.normalizeStoryboardRequest({ brief: BRIEF, route: 'cloud', generate: 'video' }).request
  assert.equal(cloud.spendsCredits, true)
  assert.equal(cloud.videoWorkflowId, 'seedance2-t2v')
})

test('shot list keeps story order and builds image and video prompts', () => {
  const { request } = planner.normalizeStoryboardRequest({ brief: BRIEF, shotCount: 6, targetSeconds: 24, style: 'teal-orange grade' })
  const { shots } = planner.buildStoryboardShotList(request)
  assert.equal(shots.length, 6)
  assert.deepEqual(shots.map((shot) => shot.index), [1, 2, 3, 4, 5, 6])
  assert.match(shots[0].description, /lighthouse keeper/)
  assert.match(shots[5].description, /hidden island/)
  assert.equal(shots[5].title, 'Wide closing shot')
  for (const shot of shots) {
    assert.match(shot.imagePrompt, /teal-orange grade/)
    assert.ok(shot.videoPrompt.length > 0)
    assert.equal(shot.durationSeconds, 4)
  }
})

// ---------------------------------------------------------------- step 1: preview without spend

test('plan_storyboard preview returns the shot list and job plan without dispatching anything', async () => {
  const calls = []
  const server = createServer(async (request) => { calls.push(request.action); return { success: true } })
  server.updateSnapshot(createSnapshot())

  const body = parse(await server.callTool('plan_storyboard', { brief: BRIEF, targetSeconds: 16, aspect: '9:16', shotCount: 4, generate: 'both' }))

  assert.deepEqual(calls, [])
  assert.equal(body.previewOnly, true)
  assert.equal(body.success, undefined)
  assert.equal(body.shots.length, 4)
  assert.equal(body.jobs.length, 8)
  assert.deepEqual(body.jobs[0].resolution, { width: 720, height: 1280 })
  assert.equal(body.jobs[0].workflowId, 'z-image-turbo')
  assert.equal(body.jobs[1].workflowId, 'ltx23-t2v')
  assert.match(body.jobs[1].promptLabel, /^Shot 01 video/)
  assert.match(body.message, /nothing was spent/i)
  const apply = body.suggestedApplyCall
  assert.equal(apply.tool, 'plan_storyboard')
  assert.equal(apply.arguments.previewOnly, false)
  assert.equal(apply.arguments.shots.length, 4)
  assert.equal(typeof apply.arguments.baseSeed, 'number')
  assert.equal(apply.arguments.confirmSpend, undefined)
})

test('plan_storyboard keeps a slash in the title from nesting extra asset folders', async () => {
  const server = createServer(async () => ({ success: true }))
  server.updateSnapshot(createSnapshot())
  const body = parse(await server.callTool('plan_storyboard', { brief: BRIEF, title: 'Day/Night \\ Cut', shotCount: 2 }))
  assert.equal(body.storyboard.folderPath, 'Storyboards / Day-Night - Cut')
  assert.equal(body.suggestedApplyCall.arguments.folderName, 'Storyboards / Day-Night - Cut')
})

test('plan_storyboard rejects an unknown workflow override in the preview', async () => {
  const server = createServer(async () => ({ success: true }))
  server.updateSnapshot(createSnapshot())
  const result = await server.callTool('plan_storyboard', { brief: BRIEF, imageWorkflowId: 'not-a-workflow' })
  assert.equal(result.isError, true)
})

// ---------------------------------------------------------------- step 2: approval before queueing

test('plan_storyboard will not queue without the previewed shots', async () => {
  const calls = []
  const server = createServer(async (request) => { calls.push(request.action); return { available: true } })
  server.updateSnapshot(createSnapshot())
  const result = await server.callTool('plan_storyboard', { brief: BRIEF, previewOnly: false })
  assert.equal(result.isError, true)
  assert.match(result.content[0].text, /Preview the storyboard first/)
  assert.deepEqual(calls, [])
})

test('cloud storyboards need confirmSpend before anything is queued', async () => {
  const calls = []
  const server = createServer(async (request) => { calls.push(request.action); return { available: true } })
  server.updateSnapshot(createSnapshot())
  const preview = parse(await server.callTool('plan_storyboard', { brief: BRIEF, route: 'cloud', shotCount: 3 }))
  assert.match(preview.message, /spends Comfy\.org credits/)
  assert.equal(preview.suggestedApplyCall.arguments.confirmSpend, true)

  const { confirmSpend, ...withoutConfirm } = preview.suggestedApplyCall.arguments
  assert.equal(confirmSpend, true)
  const refused = await server.callTool('plan_storyboard', withoutConfirm)
  assert.equal(refused.isError, true)
  assert.match(refused.content[0].text, /confirmSpend/)
  assert.deepEqual(calls, [])
})

test('cloud-only mode stops the storyboard at the ComfyUI guard', async () => {
  const calls = []
  const server = createServer(async (request) => {
    calls.push(request.action)
    if (request.action === 'ensure_comfy_for') return { available: false }
    return { success: true }
  })
  server.updateSnapshot(createSnapshot())
  const preview = parse(await server.callTool('plan_storyboard', { brief: BRIEF, shotCount: 2 }))
  const result = await server.callTool('plan_storyboard', preview.suggestedApplyCall.arguments)
  assert.equal(result.isError, true)
  assert.match(result.content[0].text, /needs ComfyUI/)
  assert.deepEqual(calls, ['ensure_comfy_for'])
})

test('approved storyboard checkpoints, creates a folder and queues the previewed jobs in shot order', async () => {
  const calls = []
  let queuedPayload = null
  const server = createServer(async (request) => {
    calls.push(request.action)
    switch (request.action) {
      case 'ensure_comfy_for': return { available: true }
      case 'create_project_checkpoint': return { success: true, checkpoint: { id: 'cp-1' } }
      case 'create_asset_folder': return { created: true, folder: { id: 'folder-sb', name: 'Lighthouse' } }
      case 'queue_prompt_generation_batch':
        queuedPayload = request.payload
        return { success: true, jobs: request.payload.jobs.map((job, index) => ({ id: `job-${index + 1}`, status: 'queued' })) }
      default: throw new Error(`unexpected ${request.action}`)
    }
  })
  server.updateSnapshot(createSnapshot())

  const preview = parse(await server.callTool('plan_storyboard', { brief: BRIEF, title: 'Lighthouse', shotCount: 3, generate: 'both' }))
  const body = parse(await server.callTool('plan_storyboard', preview.suggestedApplyCall.arguments))

  assert.deepEqual(calls, ['ensure_comfy_for', 'create_project_checkpoint', 'create_asset_folder', 'queue_prompt_generation_batch'])
  assert.equal(body.success, true)
  assert.equal(queuedPayload.jobs.length, 6)
  assert.deepEqual(queuedPayload.jobs.map((job) => job.promptIndex), [1, 1, 2, 2, 3, 3])
  assert.ok(queuedPayload.jobs.every((job) => job.folderId === 'folder-sb'))
  // The seeds and prompts are the ones the user approved in the preview.
  assert.deepEqual(queuedPayload.jobs.map((job) => job.seed), preview.jobs.map((job) => job.seed))
  assert.deepEqual(queuedPayload.jobs.map((job) => job.prompt), preview.shots.flatMap((shot) => [shot.imagePrompt, shot.videoPrompt]))

  assert.equal(body.storyboard.folderId, 'folder-sb')
  assert.deepEqual(body.storyboard.jobs, [
    { shotIndex: 1, kind: 'image', jobId: 'job-1' },
    { shotIndex: 1, kind: 'video', jobId: 'job-2' },
    { shotIndex: 2, kind: 'image', jobId: 'job-3' },
    { shotIndex: 2, kind: 'video', jobId: 'job-4' },
    { shotIndex: 3, kind: 'image', jobId: 'job-5' },
    { shotIndex: 3, kind: 'video', jobId: 'job-6' },
  ])
  assert.equal(body.suggestedNextCall.tool, 'assemble_storyboard_review_cut')
})

// ---------------------------------------------------------------- step 3: assembly

const MANIFEST = {
  title: 'Lighthouse',
  aspect: '16:9',
  route: 'local',
  generate: 'image',
  shots: [
    { index: 1, title: 'Wide establishing shot', durationSeconds: 4 },
    { index: 2, title: 'Medium shot', durationSeconds: 3 },
    { index: 3, title: 'Wide closing shot', durationSeconds: 5 },
  ],
  jobs: [
    { shotIndex: 1, kind: 'image', jobId: 'job-1' },
    { shotIndex: 2, kind: 'image', jobId: 'job-2' },
    { shotIndex: 3, kind: 'image', jobId: 'job-3' },
  ],
}

const RESULT_ASSETS = [
  { id: 'asset-c', name: 'shot3.png', type: 'image' },
  { id: 'asset-a', name: 'shot1.png', type: 'image' },
  { id: 'asset-b', name: 'shot2.png', type: 'image' },
]

test('collectStoryboardResults matches jobs to shots and prefers the video take', () => {
  const manifest = planner.normalizeStoryboardManifest({
    ...MANIFEST,
    generate: 'both',
    jobs: [
      { shotIndex: 1, kind: 'image', jobId: 'i1' },
      { shotIndex: 1, kind: 'video', jobId: 'v1' },
      { shotIndex: 2, kind: 'image', jobId: 'i2' },
      { shotIndex: 2, kind: 'video', jobId: 'v2' },
    ],
  }).manifest
  const assets = new Map([
    ['img-1', { id: 'img-1', type: 'image' }],
    ['vid-1', { id: 'vid-1', type: 'video', duration: 5 }],
    ['img-2', { id: 'img-2', type: 'image' }],
  ])
  const collected = planner.collectStoryboardResults(manifest, [
    { id: 'v1', status: 'done', resultAssetIds: ['vid-1'] },
    { id: 'i1', status: 'done', resultAssetIds: ['img-1'] },
    { id: 'i2', status: 'done', resultAssetIds: ['img-2'] },
    { id: 'v2', status: 'error', error: 'out of memory' },
  ], assets)
  assert.equal(collected.shots[0].assetId, 'vid-1')
  assert.equal(collected.shots[1].assetId, 'img-2')
  assert.equal(collected.shots[2].state, 'failed') // shot 3 had no jobs at all
  const layout = planner.buildReviewCutLayout(collected)
  assert.deepEqual(layout.placements.map((p) => [p.shotIndex, p.startSeconds, p.durationSeconds]), [[1, 0, 4], [2, 4, 3]])
})

test('assemble preview reports readiness in shot order and changes nothing', async () => {
  const calls = []
  const server = createServer(async (request) => {
    calls.push(request.action)
    if (request.action === 'get_generation_queue_status') {
      return {
        success: true,
        jobs: [
          { id: 'job-3', status: 'done', resultAssetIds: ['asset-c'] },
          { id: 'job-1', status: 'done', resultAssetIds: ['asset-a'] },
          { id: 'job-2', status: 'running', progress: 40, resultAssetIds: [] },
        ],
      }
    }
    throw new Error(`unexpected ${request.action}`)
  })
  server.updateSnapshot(createSnapshot({ assets: RESULT_ASSETS }))

  const body = parse(await server.callTool('assemble_storyboard_review_cut', { storyboard: MANIFEST, waitSeconds: 0 }))
  assert.ok(calls.every((action) => action === 'get_generation_queue_status'))
  assert.equal(body.previewOnly, true)
  assert.deepEqual(body.counts, { ready: 2, pending: 1, failed: 0 })
  assert.deepEqual(body.shots.map((shot) => shot.state), ['ready', 'pending', 'ready'])
  assert.deepEqual(body.layout.placements.map((p) => p.assetId), ['asset-a', 'asset-c'])
  assert.deepEqual(body.layout.placements.map((p) => p.startSeconds), [0, 4])
  assert.equal(body.suggestedApplyCall.arguments.previewOnly, false)
})

test('assemble preview with nothing ready offers no apply', async () => {
  const server = createServer(async () => ({ success: true, jobs: [{ id: 'job-1', status: 'queued' }] }))
  server.updateSnapshot(createSnapshot())
  const body = parse(await server.callTool('assemble_storyboard_review_cut', { storyboard: MANIFEST, waitSeconds: 0 }))
  assert.equal(body.success, false)
  assert.equal(body.suggestedApplyCall, undefined)
})

test('assemble apply builds the Storyboard review timeline with title cards in shot order', async () => {
  const calls = []
  const textClips = []
  let placement = null
  let server = null
  const snapshot = createSnapshot({ assets: RESULT_ASSETS })
  server = createServer(async (request) => {
    calls.push(request.action)
    switch (request.action) {
      case 'get_generation_queue_status':
        return {
          success: true,
          jobs: [
            { id: 'job-2', status: 'done', resultAssetIds: ['asset-b'] },
            { id: 'job-3', status: 'done', resultAssetIds: ['asset-c'] },
            { id: 'job-1', status: 'done', resultAssetIds: ['asset-a'] },
          ],
        }
      case 'create_project_checkpoint':
        return { success: true }
      case 'create_timeline': {
        // The editor switches to the new timeline and publishes a snapshot.
        const timeline = baseTimeline({ id: 'timeline-sb', name: request.payload.name, width: request.payload.width, height: request.payload.height, tracks: [{ id: 'v1', name: 'Video 1', type: 'video' }] })
        server.updateSnapshot({ ...snapshot, timelines: [...snapshot.timelines, { id: timeline.id, name: timeline.name }], currentTimeline: timeline })
        return { success: true, timeline: { id: timeline.id } }
      }
      case 'add_assets_to_timeline':
        placement = request.payload
        return { success: true }
      case 'add_text_clip': {
        textClips.push(request.payload)
        const current = server.lastSnapshot
        const clips = [...placement.assets.map((asset) => ({ id: asset.assetId })), ...textClips.map((_, index) => ({ id: `text-${index}` }))]
        server.updateSnapshot({ ...current, currentTimeline: { ...current.currentTimeline, clips } })
        return { success: true }
      }
      case 'inspect_timeline_range':
        return { contactSheet: { data: 'AAAA', mimeType: 'image/jpeg' }, frames: [] }
      default:
        throw new Error(`unexpected ${request.action}`)
    }
  })
  server.updateSnapshot(snapshot)

  const result = await server.callTool('assemble_storyboard_review_cut', { storyboard: MANIFEST, waitSeconds: 0, previewOnly: false })
  const body = parse(result)

  assert.deepEqual(calls, [
    'get_generation_queue_status',
    'create_project_checkpoint',
    'create_timeline',
    'add_assets_to_timeline',
    'add_text_clip', 'add_text_clip', 'add_text_clip',
    'inspect_timeline_range',
  ])
  assert.equal(body.success, true)
  assert.equal(body.timelineName, 'Storyboard review')
  assert.deepEqual(placement.assets.map((asset) => asset.assetId), ['asset-a', 'asset-b', 'asset-c'])
  assert.equal(placement.layout, 'sequential')
  assert.deepEqual(textClips.map((clip) => [clip.text, clip.startSeconds, clip.durationSeconds]), [
    ['Shot 01 · Wide establishing shot', 0, 4],
    ['Shot 02 · Medium shot', 4, 3],
    ['Shot 03 · Wide closing shot', 7, 5],
  ])
  assert.equal(result.content[1].type, 'image')
})

test('assemble apply stops if the new timeline never becomes active', async () => {
  const calls = []
  const server = createServer(async (request) => {
    calls.push(request.action)
    if (request.action === 'get_generation_queue_status') return { jobs: [{ id: 'job-1', status: 'done', resultAssetIds: ['asset-a'] }] }
    return { success: true }
  })
  server.updateSnapshot(createSnapshot({ assets: RESULT_ASSETS }))
  // Keep the wait short: the snapshot never changes.
  const realNow = Date.now
  let clock = realNow()
  Date.now = () => { clock += 1000; return clock }
  try {
    const body = parse(await server.callTool('assemble_storyboard_review_cut', { storyboard: MANIFEST, waitSeconds: 0, previewOnly: false }))
    assert.equal(body.success, false)
    assert.match(body.message, /did not become the active timeline/)
  } finally {
    Date.now = realNow
  }
  assert.ok(!calls.includes('add_assets_to_timeline'))
})
