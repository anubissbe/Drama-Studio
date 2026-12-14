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
  const server = createServer(async (request) => { calls.push(request); return { success: true } })
  server.updateSnapshot(createSnapshot())

  const body = parse(await server.callTool('plan_storyboard', { brief: BRIEF, targetSeconds: 16, aspect: '9:16', shotCount: 4, generate: 'both' }))

  // Only read-only checks reach the app: the cloud-only check (no dialog) and
  // the dependency check (install_workflow_setup preview).
  assert.deepEqual(calls.map((call) => [call.action, call.payload.workflowId, call.payload.previewOnly ?? call.payload.checkOnly]), [
    ['ensure_comfy_for', undefined, true],
    ['install_workflow_setup', 'z-image-turbo', true],
    ['install_workflow_setup', 'ltx23-t2v', true],
  ])
  assert.equal(body.missingDependencies, undefined)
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
  assert.deepEqual(calls, ['ensure_comfy_for']) // the preview's read-only cloud-only check
  calls.length = 0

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
  calls.length = 0
  const result = await server.callTool('plan_storyboard', preview.suggestedApplyCall.arguments)
  assert.equal(result.isError, true)
  assert.match(result.content[0].text, /needs ComfyUI/)
  assert.deepEqual(calls, ['ensure_comfy_for'])
})

test('cloud-only mode: the preview says ComfyUI is needed, shows no dialog and probes no ComfyUI', async () => {
  const calls = []
  const server = createServer(async (request) => {
    calls.push([request.action, request.payload?.checkOnly === true])
    if (request.action === 'ensure_comfy_for') return { available: false, cloudOnly: true }
    return { success: true, plan: { models: [{ filename: 'z_image_turbo.safetensors' }], hasActionableTasks: true } }
  })
  server.updateSnapshot(createSnapshot())
  for (const route of ['local', 'cloud']) {
    calls.length = 0
    const preview = parse(await server.callTool('plan_storyboard', { brief: 'A fox runs through snow.', shotCount: 1, route }))
    assert.equal(preview.previewOnly, true)
    assert.equal(preview.comfyRequired, true)
    assert.match(preview.message, /cloud-only mode/)
    assert.match(preview.message, /needs ComfyUI/)
    assert.doesNotMatch(preview.message, /runs on your ComfyUI|install_workflow_setup/)
    assert.equal(preview.suggestedSetupCalls, undefined)
    // Only the dialog-free check; no install_workflow_setup probe of a ComfyUI.
    assert.deepEqual(calls, [['ensure_comfy_for', true]], route)
  }
})

test('approved storyboard checkpoints, creates a folder and queues the previewed jobs in shot order', async () => {
  const calls = []
  let queuedPayload = null
  const server = createServer(async (request) => {
    calls.push(request.action)
    switch (request.action) {
      case 'ensure_comfy_for': return { available: true }
      case 'install_workflow_setup': return { previewOnly: true, plan: { nodePacks: [], models: [], manualNodes: [], manualModels: [], hasActionableTasks: false } }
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
  calls.length = 0
  const body = parse(await server.callTool('plan_storyboard', preview.suggestedApplyCall.arguments))

  assert.deepEqual(calls, ['ensure_comfy_for', 'install_workflow_setup', 'install_workflow_setup', 'create_project_checkpoint', 'create_asset_folder', 'queue_prompt_generation_batch'])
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

test('missing workflow models: the preview names them and the apply stops before any checkpoint or folder', async () => {
  const calls = []
  const server = createServer(async (request) => {
    calls.push(request.action)
    switch (request.action) {
      case 'ensure_comfy_for': return { available: true }
      case 'install_workflow_setup':
        return request.payload.workflowId === 'z-image-turbo'
          ? { previewOnly: true, plan: { nodePacks: [], models: [{ filename: 'z_image_turbo_bf16.safetensors', targetSubdir: 'diffusion_models' }], manualNodes: [], manualModels: [], hasActionableTasks: true } }
          : { previewOnly: true, plan: { nodePacks: [], models: [], manualNodes: [], manualModels: [], hasActionableTasks: false } }
      default: throw new Error(`unexpected ${request.action}`)
    }
  })
  server.updateSnapshot(createSnapshot())
  const preview = parse(await server.callTool('plan_storyboard', { brief: 'A fox runs through snow.', shotCount: 1 }))
  assert.match(preview.message, /z_image_turbo_bf16\.safetensors/)
  assert.match(preview.message, /install_workflow_setup/)
  assert.deepEqual(preview.missingDependencies.map((item) => item.workflowId), ['z-image-turbo'])
  assert.deepEqual(preview.suggestedSetupCalls, [{ tool: 'install_workflow_setup', arguments: { workflowId: 'z-image-turbo', previewOnly: true } }])

  calls.length = 0
  const result = await server.callTool('plan_storyboard', preview.suggestedApplyCall.arguments)
  assert.equal(result.isError, true)
  const body = JSON.parse(result.content[0].text)
  assert.match(body.message, /z_image_turbo_bf16\.safetensors/)
  assert.deepEqual(body.steps, [])
  assert.ok(!calls.includes('create_project_checkpoint'))
  assert.ok(!calls.includes('create_asset_folder'))
  assert.ok(!calls.includes('queue_prompt_generation_batch'))
})

test('a refused queue is a normal tool error with the steps done, not a JSON-RPC error', async () => {
  const server = createServer(async (request) => {
    switch (request.action) {
      case 'ensure_comfy_for': return { available: true }
      case 'install_workflow_setup': throw new Error('Could not check workflow dependencies')
      case 'create_project_checkpoint': return { success: true, checkpoint: { id: 'cp-1' } }
      case 'create_asset_folder': return { created: true, folder: { id: 'folder-sb', name: 'Fox' } }
      case 'queue_prompt_generation_batch': throw new Error('Missing required workflow dependencies for this prompt generation batch: Z Image Turbo (1 model).')
      default: throw new Error(`unexpected ${request.action}`)
    }
  })
  server.updateSnapshot(createSnapshot())
  const preview = parse(await server.callTool('plan_storyboard', { brief: 'A fox runs through snow.', shotCount: 1 }))
  const result = await server.callTool('plan_storyboard', preview.suggestedApplyCall.arguments)
  assert.equal(result.isError, true)
  const body = JSON.parse(result.content[0].text)
  assert.match(body.message, /Z Image Turbo \(1 model\)/)
  assert.match(body.message, /folder was left in place/)
  assert.deepEqual(body.steps.map((step) => [step.tool, step.success]), [
    ['create_project_checkpoint', true],
    ['create_asset_folder', true],
    ['queue_prompt_generation_batch', false],
  ])

  // queue_prompt_generation_batch on its own also answers with a tool error.
  const direct = await server.callTool('queue_prompt_generation_batch', { jobs: [{ workflowId: 'z-image-turbo', prompt: 'A fox' }], previewOnly: false })
  assert.equal(direct.isError, true)
  assert.match(direct.content[0].text, /No generation was queued\. Missing required workflow dependencies/)
})

test('every shot prompt stands alone: later beats name their subject and read as sentences', () => {
  const { request } = planner.normalizeStoryboardRequest({
    brief: 'A lighthouse keeper finds a message in a bottle. She reads it by candlelight. At dawn she rows out to sea.',
    targetSeconds: 12,
    shotCount: 3,
  })
  const { shots } = planner.buildStoryboardShotList(request)
  assert.equal(shots.length, 3)
  for (const shot of shots) {
    // No "Medium shot of She reads…": a framing is never glued to a capitalised clause.
    assert.doesNotMatch(shot.imagePrompt, / of [A-Z]/)
    assert.match(shot.imagePrompt, /lighthouse keeper/)
    assert.match(shot.videoPrompt, /lighthouse keeper/)
    assert.doesNotMatch(shot.imagePrompt, /\b(She|she)\b/)
  }
  assert.match(shots[1].imagePrompt, /^Medium shot\. The lighthouse keeper reads it by candlelight/)
  assert.match(shots[2].imagePrompt, /At dawn the lighthouse keeper rows out to sea/)
  // The shot descriptions keep the user's own words.
  assert.equal(shots[1].description, 'She reads it by candlelight')

  // Explicit shots with only descriptions get the same treatment.
  const provided = planner.buildStoryboardShotList({ ...request, providedShots: [{ description: 'A fox runs through snow' }, { description: 'He stops at a frozen river' }] })
  assert.match(provided.shots[1].imagePrompt, /The fox stops at a frozen river/)
})

test('a counted plural subject replaces "they" whole, not with its first word', () => {
  const { request } = planner.normalizeStoryboardRequest({
    brief: 'Two kids build a treehouse. They paint it red. A storm hits but it holds.',
    shotCount: 3,
  })
  const { shots } = planner.buildStoryboardShotList(request)
  assert.match(shots[1].imagePrompt, /^Medium shot\. The two kids paint it red/)
  assert.match(shots[1].videoPrompt, /The two kids paint it red/)
  assert.doesNotMatch(shots[1].imagePrompt, /\bTwo paint\b/)

  const few = planner.buildStoryboardShotList({ ...request, providedShots: [{ description: 'Several old friends meet at a bar' }, { description: 'They raise a glass' }] })
  assert.match(few.shots[1].imagePrompt, /The old friends raise a glass/)
  // A plural subject never stands in for "he" or "she".
  const mixed = planner.buildStoryboardShotList({ ...request, providedShots: [{ description: 'Three cats sleep on a sofa' }, { description: 'She wakes them up' }] })
  assert.doesNotMatch(mixed.shots[1].imagePrompt, /The three cats wakes/)
})
